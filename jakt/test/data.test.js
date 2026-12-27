import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVehicles, parsePatterns, parseBusStops, parseRailStops, fetchRailDepartures, parseLandmarks, parseStopLineCounts, fetchVehicles, backoffMs, RETRY_MAX } from "../data.js";

const veh = (id, status, updated, extra = {}) => ({
  vehicleId: id, vehicleStatus: status, lastUpdated: updated, destinationName: "Åsane terminal", bearing: 10,
  serviceJourney: { id: "SJ" + id + status }, line: { lineRef: "SKY:Line:27", publicCode: "27" },
  location: { latitude: 60.39, longitude: 5.33 }, ...extra
});

test("parseVehicles keeps the entry that applies now when a bus has several", () => {
  const json = { data: { vehicles: [
    veh("A", "COMPLETED", "2026-12-09T15:00:00Z", { destinationName: "Haukeland sjukehus" }),
    veh("A", "IN_PROGRESS", "2026-12-09T14:59:00Z"),
    veh("B", "AT_ORIGIN", "2026-12-09T15:00:00Z"),
    veh("B", "COMPLETED", "2026-12-09T15:01:00Z"),
    veh("C", "IN_PROGRESS", "2026-12-09T15:00:00Z"),
    veh("C", "IN_PROGRESS", "2026-12-09T15:00:30Z", { destinationName: "Newer" }),
    { vehicleId: "D", line: { publicCode: "3" }, location: null }
  ] } };
  const out = parseVehicles(json);
  const byId = Object.fromEntries(out.map(v => [v.vehicleId, v]));
  assert.deepEqual(Object.keys(byId).sort(), ["A", "B", "C"]);
  assert.equal(byId.A.status, "IN_PROGRESS");
  assert.equal(byId.A.dest, "Åsane terminal");
  assert.equal(byId.B.status, "AT_ORIGIN");
  assert.equal(byId.C.dest, "Newer");
  assert.equal(byId.A.line, "27");
  assert.equal(byId.A.lat, 60.39);
  assert.equal(typeof byId.A.updated, "number");
});

test("parsePatterns builds distances along and drops rare detours", () => {
  const q = (id, sp, name, lat, lon) => ({ id, name, latitude: lat, longitude: lon, stopPlace: { id: sp, name } });
  const quays = [q("Q1", "S1", "A", 60.39, 5.33), q("Q2", "S2", "B", 60.40, 5.33), q("Q3", "S3", "C", 60.41, 5.33)];
  const line = { data: { line: { publicCode: "27", journeyPatterns: [
    { id: "P1", directionType: "outbound", quays, pointsOnLink: null, serviceJourneys: Array(40).fill({ id: "x" }) },
    { id: "P2", directionType: "outbound", quays: quays.slice(0, 2), pointsOnLink: null, serviceJourneys: [{ id: "y" }] }
  ] } } };
  const pats = parsePatterns(line);
  assert.equal(pats.length, 1);
  const p = pats[0];
  assert.equal(p.line, "27");
  assert.equal(p.trips, 40);
  assert.deepEqual(p.quays.map(x => x.stopPlaceId), ["S1", "S2", "S3"]);
  assert.equal(p.quays[0].d, 0);
  assert.ok(Math.abs(p.quays[1].d - 1105) < 15 && Math.abs(p.quays[2].d - 2211) < 25, JSON.stringify(p.quays.map(x => x.d)));
  assert.equal(p.xy.length, 3);
});

test("parseBusStops, parseLandmarks, parseStopLineCounts", () => {
  assert.deepEqual(parseBusStops({ data: { stopPlacesByBbox: [
    { id: "NSR:StopPlace:1", name: "Torget", latitude: 60.395, longitude: 5.3245, transportMode: ["bus"] },
    { id: "NSR:StopPlace:2", name: "Byparken", latitude: 60.392, longitude: 5.325, transportMode: ["tram"] }
  ] } }), [{ id: "NSR:StopPlace:1", name: "Torget", lat: 60.395, lon: 5.3245 }]);
  assert.deepEqual(parseLandmarks({ elements: [
    { type: "node", id: 1, lat: 60.397, lon: 5.324, tags: { name: "Bryggen", wikidata: "Q1" } },
    { type: "way", id: 2, center: { lat: 60.396, lon: 5.328 }, tags: { name: "Fløibanen", wikidata: "Q2" } },
    { type: "node", id: 3, lat: 60.3, lon: 5.3, tags: { wikidata: "Q3" } }
  ] }), [
    { id: "osm:node:1", name: "Bryggen", lat: 60.397, lon: 5.324 },
    { id: "osm:way:2", name: "Fløibanen", lat: 60.396, lon: 5.328 }
  ]);
  assert.deepEqual(parseStopLineCounts({ data: { stopPlaces: [
    { id: "S1", quays: [{ lines: [{ id: "L1" }, { id: "L2" }] }, { lines: [{ id: "L2" }, { id: "L3" }] }] },
    { id: "S2", quays: [{ lines: [] }] }
  ] } }), { S1: 3, S2: 0 });
});

test("parsePatterns drops patterns left with under two located quays (finding 7)", () => {
  const q = (id, lat) => ({ id, name: id, latitude: lat, longitude: lat == null ? null : 5.33, stopPlace: { id: "S" + id, name: id } });
  const line = { data: { line: { publicCode: "27", journeyPatterns: [
    { id: "OK", quays: [q("A", 60.39), q("B", 60.40)], pointsOnLink: null, serviceJourneys: [{ id: "x" }] },
    { id: "BAD", quays: [q("C", null), q("D", null), q("E", 60.40)], pointsOnLink: null, serviceJourneys: [{ id: "y" }] }
  ] } } };
  assert.deepEqual(parsePatterns(line).map(p => p.id), ["OK"]);
});

test("fetchVehicles asks for one codespace only (SKY by default)", async () => {
  const queries = [];
  const fake = async (url, opt) => { queries.push(JSON.parse(opt.body).query); return { ok: true, json: async () => ({ data: { vehicles: [veh("1", "IN_PROGRESS", "2026-01-01T10:00:00Z")] } }) }; };
  assert.equal((await fetchVehicles(undefined, fake)).length, 1);
  await fetchVehicles("ATB", fake);
  assert.match(queries[0], /vehicles\(codespaceId: "SKY"\)/);
  assert.match(queries[1], /vehicles\(codespaceId: "ATB"\)/);
  await assert.rejects(fetchVehicles('X") { x } #', fake));
  assert.equal(queries.length, 2);
  // the ride's bus whatever its age, the others only when they have reported lately; in zen nothing but the bus
  await fetchVehicles("SKY", fake, { minLat: 60, minLon: 5, maxLat: 61, maxLon: 6 }, { maxAgeS: 180, own: "B1" });
  assert.match(queries[2], /boundingBox: \{ minLat: 60, .*maxDataAge: "PT180S"/);
  assert.match(queries[2], /own: vehicles\(codespaceId: "SKY", vehicleId: "B1"\)/);
  await fetchVehicles("SKY", fake, null, { own: "B1", onlyOwn: true });
  assert.equal(queries[3].match(/vehicles\(/g).length, 1); assert.match(queries[3], /^\{ vehicles\(codespaceId: "SKY", vehicleId: "B1"\)/);
});

test("parsePatterns measures distances along the route right in Tromsø (local projection)", () => {
  const qs = [0, 1, 2].map(i => ({ id: "Q" + i, name: "S" + i, latitude: 69.65, longitude: 18.95 + i * 0.02, stopPlace: { id: "SP" + i, name: "S" + i } }));
  const [p] = parsePatterns({ data: { line: { publicCode: "20", journeyPatterns: [{ id: "P", directionType: "outbound", quays: qs, pointsOnLink: null }] } } });
  const want = 2 * 2 * 6371000 * Math.asin(Math.cos(69.65 * Math.PI / 180) * Math.sin(0.01 * Math.PI / 180));   // haversine, 0.04° east
  assert.ok(Math.abs(p.quays[2].d - want) < 3, `${p.quays[2].d} vs ${want}`);
  assert.ok(Math.abs(p.origin.lat - 69.65) < 0.01);
});

test("backoffMs: 60 s, doubling, capped at 10 min; at most 5 tries", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(backoffMs), [60000, 120000, 240000, 480000, 600000, 600000, 600000]);
  assert.equal(RETRY_MAX, 5);
});

test("parsePatterns: line colour from Entur when it has one (Ruter), else null (Skyss)", () => {
  const quays = [0, 1].map(i => ({ id: "Q" + i, name: "S" + i, latitude: 59.9 + i * 0.01, longitude: 10.7, stopPlace: { id: "S" + i, name: "S" + i } }));
  const line = c => ({ data: { line: { publicCode: "31", presentation: { colour: c }, journeyPatterns: [{ id: "P", quays, pointsOnLink: null }] } } });
  assert.equal(parsePatterns(line("E60000"))[0].colour, "#E60000");
  assert.equal(parsePatterns(line(null))[0].colour, null);
  assert.equal(parsePatterns(line("red;x"))[0].colour, null);
});

test("rail stops come from the same cell list as bus stops; the departures request names stops, never a position", async () => {
  const json = { data: { stopPlacesByBbox: [
    { id: "A", name: "Busstopp", latitude: 60.39, longitude: 5.33, transportMode: ["bus"] },
    { id: "B", name: "Bybanestopp", latitude: 60.38, longitude: 5.34, transportMode: ["tram"] },
    { id: "C", name: "Begge", latitude: 60.37, longitude: 5.35, transportMode: ["bus", "metro"] }] } };
  assert.deepEqual(parseBusStops(json).map(s => s.id), ["A", "C"]);
  assert.deepEqual(parseRailStops(json).map(s => s.id), ["B", "C"]);
  let sent = null;
  const fake = async (url, opts) => { sent = JSON.parse(opts.body); return { ok: true, json: async () => ({ data: { stopPlaces: [] } }) }; };
  assert.deepEqual(await fetchRailDepartures([{ id: "B", distance: 40 }], { now: 0 }, fake), []);
  assert.deepEqual(sent.variables.ids, ["B"]);
  assert.ok(!/lat|lon/i.test(JSON.stringify(sent.variables)), "no coordinates in the request: " + JSON.stringify(sent.variables));
  sent = null;
  assert.deepEqual(await fetchRailDepartures([], {}, fake), []);
  assert.equal(sent, null, "no stops near: no request");
});
