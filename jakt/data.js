// Data from Entur (real-time positions, routes, stops) and OpenStreetMap (landmarks).
// Parsers are pure so they can be tested; fetch* wrappers only do the HTTP.
import { toXY, cumulative, project, decodePolyline, originOf } from "./geo.js";

export const CLIENT_NAME = "privat-bergen-bussmap";
export const VEHICLES_URL = "https://api.entur.io/realtime/v2/vehicles/graphql";
export const JOURNEY_URL = "https://api.entur.io/journey-planner/v3/graphql";
export const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
export const BERGEN_BBOX = { minLat: 60.33, minLon: 5.20, maxLat: 60.48, maxLon: 5.42 };   // only a default; the game asks per grid cell (region.js)

const gql = async (url, query, variables, fetchImpl) => {
  const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", "ET-Client-Name": CLIENT_NAME }, body: JSON.stringify({ query, variables }) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const json = await res.json();
  if (json.errors?.length && !json.data) throw new Error(json.errors[0].message);
  return json;
};

// The feed can hold several entries per bus, one per trip (the one just finished next to the one
// it is on). Keep the one that applies now: in progress, then at origin, assigned, ..., completed.
const STATUS_RANK = { IN_PROGRESS: 0, AT_ORIGIN: 1, ASSIGNED: 2, OFF_ROUTE: 3, COMPLETED: 5, CANCELLED: 6 };
export function parseVehicles(json) {
  const best = new Map();
  for (const v of json?.data?.vehicles || []) {
    if (!v?.vehicleId || !v.location || !v.line?.publicCode) continue;
    const rank = x => STATUS_RANK[x.vehicleStatus] ?? 4, cur = best.get(v.vehicleId);
    if (!cur || rank(v) < rank(cur) || (rank(v) === rank(cur) && Date.parse(v.lastUpdated) > Date.parse(cur.lastUpdated))) best.set(v.vehicleId, v);
  }
  return [...best.values()].map(v => ({
    vehicleId: v.vehicleId, line: v.line.publicCode, lineRef: v.line.lineRef || "", dest: v.destinationName || "",
    lat: v.location.latitude, lon: v.location.longitude,
    bearing: typeof v.bearing === "number" ? v.bearing : null, status: v.vehicleStatus || null,
    sj: v.serviceJourney?.id || null, updated: Date.parse(v.lastUpdated) || Date.now()
  }));
}
// Always one codespace: the whole national feed is far too much data for a phone (and the vehicle API
// does not compress its answers).
// `bbox` (optional): only the vehicles in that box, e.g. a grid cell (~20 km: a third of the data in Bergen)
// `maxAgeS`: only the ones that have reported in the last so many seconds
// `own`: a vehicle id wanted whatever its place and age (the ride's bus) · `onlyOwn`: nothing but that one
export async function fetchVehicles(codespace = "SKY", fetchImpl = fetch, bbox = null, { maxAgeS = null, own = null, onlyOwn = false } = {}) {
  if (!/^[A-Z]{3}$/.test(codespace)) throw new Error("ugyldig område " + codespace);
  const box = bbox && [bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon].every(Number.isFinite)
    ? `, boundingBox: { minLat: ${bbox.minLat}, minLon: ${bbox.minLon}, maxLat: ${bbox.maxLat}, maxLon: ${bbox.maxLon} }` : "";
  const age = Number.isFinite(maxAgeS) ? `, maxDataAge: "PT${Math.ceil(maxAgeS)}S"` : "";
  const sel = `{ vehicleId destinationName bearing lastUpdated vehicleStatus
    serviceJourney { id } line { lineRef publicCode } location { latitude longitude } }`;
  const mine = own ? `vehicles(codespaceId: "${codespace}", vehicleId: ${JSON.stringify(own)}) ${sel}` : "";
  const q = own && onlyOwn ? `{ ${mine} }` : `{ vehicles(codespaceId: "${codespace}"${box}${age}) ${sel}${mine ? ` own: ${mine}` : ""} }`;
  const { data } = await gql(VEHICLES_URL, q, {}, fetchImpl);
  return parseVehicles({ data: { vehicles: [...(data?.vehicles || []), ...(data?.own || [])] } });
}

// Route variants of a line. Variants with under 15 % of the busiest variant's trips are detours.
export function parsePatterns(lineJson) {
  const line = lineJson?.data?.line;
  // Quays without a position are dropped first, so every pattern kept has at least two located quays
  const pats = (line?.journeyPatterns || []).map(p => ({ ...p, quays: (p.quays || []).filter(q => q.latitude != null && q.longitude != null) }))
    .filter(p => p.quays.length > 1);
  const trips = p => Array.isArray(p.serviceJourneys) ? p.serviceJourneys.length : null;
  const most = Math.max(1, ...pats.map(p => trips(p) ?? 0));
  const colour = /^[0-9a-f]{6}$/i.test(line?.presentation?.colour || "") ? "#" + line.presentation.colour : null;   // most areas have none (Skyss)
  return pats.filter(p => trips(p) == null || trips(p) >= most * 0.15).map(p => {
    const quays = p.quays.map(q => ({
      id: q.id, stopPlaceId: q.stopPlace?.id || q.id, name: q.stopPlace?.name || q.name, lat: q.latitude, lon: q.longitude, d: 0 }));
    let shape = p.pointsOnLink?.points ? decodePolyline(p.pointsOnLink.points) : [];
    if (shape.length < 2) shape = quays.map(q => ({ lat: q.lat, lon: q.lon }));
    const origin = originOf(shape);   // local projection: right east-west scale anywhere in Norway
    const xy = shape.map(s => toXY(s, origin)), cum = cumulative(xy);
    let prev = 0;
    for (const q of quays) { q.d = Math.max(prev, project(q, xy, cum, origin).d); prev = q.d; }
    return { id: p.id, line: line.publicCode, colour, direction: p.directionType || "", trips: trips(p), quays, xy, cum, origin };
  });
}
export async function fetchPatterns(lineRef, fetchImpl = fetch) {
  const q = `query($id: ID!) { line(id: $id) { publicCode presentation { colour } journeyPatterns { id directionType
    quays { id name latitude longitude stopPlace { id name } } pointsOnLink { points } serviceJourneys { id } } } }`;
  return parsePatterns(await gql(JOURNEY_URL, q, { id: lineRef }, fetchImpl));
}

const stopsOfMode = (json, modes) => (json?.data?.stopPlacesByBbox || [])
  .filter(s => (s.transportMode || []).some(m => modes.includes(m)) && s.latitude != null)
  .map(s => ({ id: s.id, name: s.name, lat: s.latitude, lon: s.longitude }));
export const parseBusStops = json => stopsOfMode(json, ["bus"]);
// Tram and metro stops (Bybanen, trikk, T-bane): the check-in finds the nearest ones on the phone, so the
// player's position never has to be sent anywhere
export const parseRailStops = json => stopsOfMode(json, ["tram", "metro"]);
// One request per grid cell (cell + margin, ~20 km across) gives both the bus stops and the rail stops
export async function fetchStopsInBox(bbox = BERGEN_BBOX, fetchImpl = fetch) {
  const q = `{ stopPlacesByBbox(minimumLatitude: ${bbox.minLat}, minimumLongitude: ${bbox.minLon}, maximumLatitude: ${bbox.maxLat}, maximumLongitude: ${bbox.maxLon}) { id name latitude longitude transportMode } }`;
  const json = await gql(JOURNEY_URL, q, {}, fetchImpl);
  return { bus: parseBusStops(json), rail: parseRailStops(json) };
}
export async function fetchBusStops(bbox = BERGEN_BBOX, fetchImpl = fetch) { return (await fetchStopsInBox(bbox, fetchImpl)).bus; }

// Well-known places: only those with a Wikidata entry
export function parseLandmarks(json) {
  return (json?.elements || []).filter(e => e.tags?.name && e.tags?.wikidata).map(e => ({
    id: `osm:${e.type}:${e.id}`, name: e.tags.name, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon
  })).filter(l => l.lat != null && l.lon != null);
}
export async function fetchLandmarks(bbox = BERGEN_BBOX, fetchImpl = fetch) {
  const b = `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`;
  const q = `[out:json][timeout:30];(nwr["wikidata"]["tourism"~"attraction|museum|viewpoint|artwork"](${b});nwr["wikidata"]["historic"](${b}););out center 1000;`;   // cap: the cell + 6 km box is ~3x the old Bergen box (400)
  const res = await fetchImpl(OVERPASS_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return parseLandmarks(await res.json());
}

// Wait before retry n (1, 2, …) of a failed background fetch: 60 s, doubling, at most 10 min
export const RETRY_MAX = 5;
export const backoffMs = n => Math.min(60000 * 2 ** Math.max(0, n - 1), 600000);

// How many lines serve each stop place (for card rarity)
export function parseStopLineCounts(json) {
  const out = {};
  for (const s of json?.data?.stopPlaces || []) out[s.id] = new Set((s.quays || []).flatMap(q => (q.lines || []).map(l => l.id))).size;
  return out;
}
export async function fetchStopLineCounts(ids, fetchImpl = fetch) {
  if (!ids.length) return {};
  const q = `query($ids: [String]!) { stopPlaces(ids: $ids) { id quays { lines { id } } } }`;
  return parseStopLineCounts(await gql(JOURNEY_URL, q, { ids }, fetchImpl));
}

// Departures from tram and metro stops near the player (rail without real-time positions): one request,
// only when the player taps to check in. It names the stops (found on the phone from the cell's stop list),
// never the player's position. From PAST_MS ago, so the one just boarded is still there.
// `stops`: [{ id, distance }] — the distance is the phone's own, kept for sorting.
export function parseRailDepartures(json, stops = []) {
  const out = [], distOf = new Map(stops.map(s => [s.id, s.distance]));
  for (const s of json?.data?.stopPlaces || []) {
    if (!s?.id) continue;
    for (const c of s.estimatedCalls || []) {
      const sj = c?.serviceJourney, line = sj?.line, time = Date.parse(c?.expectedDepartureTime);
      if (!sj?.id || !line?.id || !line.publicCode || !Number.isFinite(time) || c.cancellation) continue;
      if (line.transportMode !== "tram" && line.transportMode !== "metro") continue;
      const colour = /^[0-9a-f]{6}$/i.test(line.presentation?.colour || "") ? "#" + line.presentation.colour : null;
      out.push({ sj: sj.id, line: line.publicCode, lineRef: line.id, mode: line.transportMode, colour, dest: c.destinationDisplay?.frontText || "",
        patternId: sj.journeyPattern?.id || null, direction: sj.journeyPattern?.directionType || "", stopId: s.id, stopName: s.name,
        distance: Number(distOf.get(s.id)) || 0, time });
    }
  }
  return out;
}
export async function fetchRailDepartures(stops, { now = Date.now(), pastMs = 180000 } = {}, fetchImpl = fetch) {
  if (!stops.length) return [];
  const q = `query($ids: [String]!, $start: DateTime) { stopPlaces(ids: $ids) { id name
    estimatedCalls(startTime: $start, timeRange: 3600, numberOfDepartures: 30, arrivalDeparture: departures, whiteListedModes: [tram, metro]) {
    expectedDepartureTime cancellation destinationDisplay { frontText }
    serviceJourney { id journeyPattern { id directionType } line { id publicCode transportMode presentation { colour } } } } } }`;
  return parseRailDepartures(await gql(JOURNEY_URL, q, { ids: stops.map(s => s.id), start: new Date(now - pastMs).toISOString() }, fetchImpl), stops);
}

// Rail tunnels from OpenStreetMap (tram, light rail, metro), for the area around a rail ride
export function parseRailTunnels(json) {
  return (json?.elements || []).filter(e => e.type === "way" && Array.isArray(e.geometry) && e.geometry.length >= 2)
    .map(e => ({ name: e.tags?.name || e.tags?.["tunnel:name"] || "", pts: e.geometry.map(g => [Math.round(g.lat * 1e5) / 1e5, Math.round(g.lon * 1e5) / 1e5]) }));
}
export async function fetchRailTunnels(bbox, fetchImpl = fetch) {
  const b = `${bbox.minLat},${bbox.minLon},${bbox.maxLat},${bbox.maxLon}`;
  const q = `[out:json][timeout:30];way["railway"~"^(tram|light_rail|subway)$"]["tunnel"="yes"](${b});out geom;`;
  const res = await fetchImpl(OVERPASS_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return parseRailTunnels(await res.json());
}
