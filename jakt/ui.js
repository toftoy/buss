// Screens and wiring for Bussjakt.
import { fetchVehicles, fetchPatterns, fetchStopsInBox, fetchLandmarks, fetchStopLineCounts, fetchRailDepartures, fetchRailTunnels, backoffMs, RETRY_MAX } from "./data.js";
import { RIDE, candidates, startRide, stepRide, endRide, setZen, expireIfStale, atTerminus, summarize, fitPattern } from "./ride.js";
import { emptyState, dateKey, dailyTreasures, applyRide, rarityFromLineCount, badgeName, strength, BADGES } from "./game.js";
import { liveScore, freshToasts, toastText, zenNote as zenNoteOf, zenNoteText, xpBar, confirmProgress, plural as pluralOf, textOn } from "./live.js";
import { openStore } from "./store.js";
import { tunnelList, nearTunnel, railTunnelList } from "./tunnels.js";
import { RAIL, railName, railColour, groupDepartures, departureText, pickPattern, startRailRide, stepRailRide, railConfirmProgress, departureCache } from "./rail.js";
import { dist } from "./geo.js";
import { REGIONS, DEFAULT_REGION, regionById, nearestRegion, cellOf, cellKey, cellBox, cellFromKey, pinCell, nearPin, prunePins, unsupportedAt } from "./region.js";
import { exploredModel, geoFromRides, addToGeo, liveExplored, exploredCells, coverage, gameCellKm, exploredText, coinFeatures, chestMarkers, landmarkFeatures, livePickups, segmentShapes } from "./explore.js";
import { glAvailable, createGlMap } from "./map-gl.js";
import { createLeafletMap } from "./map-leaflet.js";
import { lightOf, lightsOf, chipOf } from "./ambience.js";
import { TRAILS, stepTrails, trailFeatures, trailSig, nearTo } from "./trails.js";

const POLL_MS = Number(new URLSearchParams(location.search).get("poll")) || 10000;
const WEEK = 7 * 86400000;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let store;
try { store = await openStore(); }
catch {
  $("panel").innerHTML = `<p>Spillet får ikke lagret noe i denne nettleseren (privat modus?). Tillat lagring for siden og last den inn på nytt.</p>`;
  await new Promise(() => {});   // stop here: nothing below works without storage
}
let state = (await store.getState()) || emptyState();
let ride = await store.getActive();
let patterns = [];          // patterns of the ride's line
const NEARBY_MS = 15000, NEARBY_IDLE_MS = 120000, NEARBY_MINZOOM = 12;   // nearby trails (see nearbyTrails)
let lookedAt = performance.now(), nearbyAt = -Infinity, nearbyBusy = false;
let me = null, myHeading = null, vehicles = [], lastEvent = null, zenStart = null, wakeLock = null, zenNote = null, inflight = null;
let hiddenGap = false;      // the page was hidden (app switched, phone locked) since the last recorded sample
// Live score (in memory only, never stored): the dry run of the final scoring after each poll
let early = null;   // tentative points of a bus ride not yet confirmed (counted from boarding)
let live = null, seenToasts = new Set(), primeToasts = false, lastBus = null;
let rideRarity = { id: null, map: {}, status: "pending" };   // card rarity for the stops of the ride's line, fetched once per ride

// ---------- Area (Entur codespace) ----------
// Automatic from the first GPS fix (nearest area centre within 150 km, else Skyss), or the
// player's own choice from the start screen (kept in localStorage).
const REGION_KEY = "jakt.region";
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
let regionChoice = REGIONS.some(r => r.id === lsGet(REGION_KEY)) ? lsGet(REGION_KEY) : "auto";
let autoRegion = null, autoBlocked = null;   // autoBlocked: in an area without bus positions (Oslo)
const blocked = () => regionChoice === "auto" ? autoBlocked : null;
const region = () => regionChoice !== "auto" ? regionById(regionChoice) : autoRegion || regionById(DEFAULT_REGION);
// During a ride, the ride's own line decides (also right after a reload, before GPS is back)
const codespace = () => { const cs = (ride?.lineRef || "").split(":")[0]; return /^[A-Z]{3}$/.test(cs) ? cs : region().id; };
const patternsFor = async r => { try { return await fetchPatterns(r.lineRef || `${codespace()}:Line:${r.line}`); } catch { return []; } };

// ---------- Map ----------
// The game map (MapLibre, map-gl.js) when MapLibre loads and WebGL works. Otherwise, or if its style
// does not load or WebGL is lost, the plain Leaflet map (map-leaflet.js), fetched only then. Both have
// one interface. Nothing waits for them: the page starts with no map and draws everything on it once
// one is there.
const MAPLIBRE = "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl", LEAFLET = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min";
const LOAD_MS = 8000;
const loadFile = (src, ms = LOAD_MS) => new Promise((resolve, reject) => {
  const css = src.endsWith(".css"), el = document.createElement(css ? "link" : "script");
  const timer = setTimeout(() => reject(new Error("Fikk ikke lastet " + src + " i tide")), ms);
  el.crossOrigin = "anonymous";
  if (css) { el.rel = "stylesheet"; el.href = src; } else el.src = src;
  el.onload = () => { clearTimeout(timer); resolve(); };
  el.onerror = () => { clearTimeout(timer); reject(new Error("Fikk ikke lastet " + src)); };
  document.head.append(el);
});
// No map (still loading, or offline and no Leaflet): the game works without one
const noMap = () => ({ kind: "none", on() {}, getZoom: () => 14, setView() {}, setMe() {}, setMeStale() {}, setBus() {}, setRideLines() {}, setRideStops() {}, clearRide() {}, follow() {},
  setTreasures() {}, setStretches() {}, setExplore() {}, setCoins() {}, setLandmarks() {}, setTrails() {}, setAmbience() {}, destroy() {} });
const mapCentre = () => me || lastBus || { lat: region().centre[0], lon: region().centre[1] };
// Each map gets its own box in #map, so a fallback can be built while the failed one is still there
function inBox(make) {
  const box = document.createElement("div"); box.className = "mapbox"; $("map").append(box);
  try { const m = make(box), destroy = m.destroy; m.destroy = () => { destroy(); box.remove(); }; return m; }
  catch (e) { box.remove(); throw e; }
}
async function leafletMap() {
  const at = mapCentre();
  try { if (!window.L) await Promise.all([loadFile(LEAFLET + ".css"), loadFile(LEAFLET + ".js")]); return inBox(box => createLeafletMap(box, { centre: [at.lat, at.lon], zoom: me ? 16 : 14 })); }
  catch (e) { console.warn("Kart:", e.message); return noMap(); }
}
async function gameMap() {
  try {
    if (!window.maplibregl) await Promise.all([loadFile(MAPLIBRE + ".css"), loadFile(MAPLIBRE + ".js")]);
    if (glAvailable()) {
      const at = mapCentre();
      return inBox(box => createGlMap(box, { centre: [at.lat, at.lon], zoom: me ? 16 : 14, controls: $("mapctl"),
        canBounce: () => !(ride && following), onFail: () => useMap(leafletMap()) }));
    }
  } catch (e) { console.warn("Spillkart:", e.message); }
  return leafletMap();
}
let mv = noMap(), nextMap = null, booted = false;
function useMap(p) { p.then(m => { nextMap?.destroy(); nextMap = m; if (booted) adoptMap(); }); }
// A map is ready (or replaces one that failed): everything the game shows goes onto it
function adoptMap() {
  if (!nextMap) return;
  mv.destroy(); mv = nextMap; nextMap = null;
  mv.on("*", onMapEvent);
  coinSig = liveSig = chestSig = null; drawnSig = null;
  showMe(); markStale(); if (me && !(ride && following)) centreOnMe();
  drawTreasures(); refreshExplore(); drawRide();
  showChip(); trailsDrawn = null; ambience(); drawTrails();   // the plain map (a fallback) has no chip, mood or trails
}
useMap(gameMap());
// Jump to the player: once on the first fix (unless they already moved the map), and on the button
let centredOnce = false, wantCentre = false;
// During a ride the map follows the bus until the player drags it or zooms; «Følg bussen» resumes.
// The map views tell the player's own moves from the page's.
let following = true;
const stopFollowing = () => { if (ride && following) { following = false; followBtn(); } };
function onMapEvent(type, data) {
  if (type === "drag") { centredOnce = true; stopFollowing(); }
  else if (type === "zoom") stopFollowing();
  else if (type === "view") { viewBounds = data.bounds; loadViewPools(data); looked(); }
}
const centreOnMe = () => mv.setView(me, Math.max(mv.getZoom(), 16));
// (not in zen: the dot also clears the fog around it, and nothing on the map is drawn behind the zen screen)
const showMe = () => { if ($("zen").hidden) mv.setMe(me && !onBus() ? { ...me, heading: myHeading } : null); };
$("locate").onclick = () => { stopFollowing(); if (me) centreOnMe(); else wantCentre = true; };   // during a ride: look at me, not the bus
$("follow").onclick = () => { following = true; followBtn(); if (lastBus) mv.setView(lastBus, Math.max(mv.getZoom(), 15)); };
const followBtn = () => { $("follow").hidden = !ride || following; $("follow").textContent = ride?.kind === "rail" ? "Følg turen" : "Følg bussen"; };

// ---------- Location ----------
// iOS WebKit can stop delivering fixes (after the page was hidden, or after a timeout error) without
// telling us, which left the dot standing at the stop. So: remember when the last fix came, restart the
// watch when it goes quiet or the page comes back, and grey the dot out while it is stale.
const GPS_STALE_MS = 30000, GPS_RESTART_MS = 20000;
let lastFixAt = 0, watchId = null, gpsDenied = false;
// Only an accurate fix (≤ 100 m) away from tunnels can count as leaving the bus: in a tunnel the phone has
// no fix or only a coarse cell-tower guess, and the bus's reported position runs ahead or freezes.
const GOOD_FIX_M = 100;
let lastFixGood = false, lastFixAcc = 0;
const freshMe = () => me && Date.now() - lastFixAt <= GPS_STALE_MS ? me : null;
function markStale() {
  const stale = !!me && Date.now() - lastFixAt > GPS_STALE_MS;
  mv.setMeStale(stale);   // the dot goes grey on either map
  return stale;
}
function startWatch() {
  if (!("geolocation" in navigator) || gpsDenied) return;
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}
function onFixError(e) {
  if (e?.code === 1) { gpsDenied = true; me = null; showMe(); return; }   // permission denied: no dot at all
  markStale();   // timeout / unavailable: keep the last fix on the map, but grey; the watchdog restarts the watch
}
setInterval(() => {
  if (document.hidden) return;
  markStale();
  if (Date.now() - lastFixAt > GPS_RESTART_MS) startWatch();
}, 10000);
function onFix(p) {
  lastFixAt = Date.now();
  lastFixGood = !(p.coords.accuracy > GOOD_FIX_M); lastFixAcc = Number(p.coords.accuracy) || 0;
  const next = { lat: p.coords.latitude, lon: p.coords.longitude };
  if (typeof p.coords.heading === "number" && !isNaN(p.coords.heading)) myHeading = p.coords.heading;
  me = next; showMe();
  $("locate").classList.add("on");
  if (!centredOnce || wantCentre) { centredOnce = true; wantCentre = false; centreOnMe(); }
  if (!autoRegion && !autoBlocked) {
    autoBlocked = unsupportedAt(me);
    autoRegion = autoBlocked ? null : nearestRegion(me) || regionById(DEFAULT_REGION);
    if (autoBlocked && !ride && $("region")) showStart(); else refreshRegionPicker();
  }
  pinHere(me); prefetchLandmarks(me);
  const wa = weatherAt();
  if (Weather && wa && Weather.cellOf(wa.lat, wa.lon).key !== wxCell) ambience();   // into another weather cell
  if (treasureSig() !== drawnSig) drawTreasures();   // first fix, a new day, or moved to another area
  markStale();
  if (ride) showRide();   // clears «Venter på GPS» at once
}
startWatch();

// ---------- Daily treasures and landmarks (cached per grid cell) ----------
// Only the cell around the player is fetched (cell + ~6 km, cached a week), never a whole region.
const uniqueById = list => [...new Map(list.map(x => [x.id, x])).values()];
// Landmarks: fetched in the background when the player comes into a cell, so ending a ride never
// waits on Overpass. Scoring uses what is cached for the ride's cells (possibly none yet).
// Per cell: { busy, done, fails, next }. A failed fetch (429, timeout, reset) waits backoffMs
// before the next try, and a cell gets at most RETRY_MAX tries per page load: GPS fixes come
// every few seconds and must not turn into one Overpass request each.
const landmarkTries = new Map();
function prefetchLandmarks(p) {
  const c = cellOf(p), k = cellKey(c);
  const t = landmarkTries.get(k) || { busy: false, done: false, fails: 0, next: 0 };
  landmarkTries.set(k, t);
  if (t.busy || t.done || t.fails >= RETRY_MAX || Date.now() < t.next) return;
  t.busy = true;
  (async () => {
    try {
      if (!(await store.getCache("landmarks:" + k))) { const list = await fetchLandmarks(cellBox(c)); await store.setCache("landmarks:" + k, list, WEEK); landmarkPools.set(k, list); refreshLandmarks(); }
      t.done = true;
    } catch { t.fails++; t.next = Date.now() + backoffMs(t.fails); }
    finally { t.busy = false; }
  })();
}
async function cachedLandmarks(pts) {
  const keys = [...new Set(pts.filter(Boolean).map(p => cellKey(cellOf(p))))], out = [];
  for (const k of keys) { const v = await store.getCache("landmarks:" + k); if (v) out.push(...v); }
  return uniqueById(out);
}
// Treasures: drawn from the stops within ~6 km of the day's pinned point (see pinCell): stable
// while the player moves around, and only one cell's stops are fetched per area. The pins of the
// last two days are kept in localStorage ({ day: pins }), for rides scored after midnight.
const PIN_KEY = "jakt.treasurePins";
let pinsByDay = (() => { try { return prunePins(JSON.parse(lsGet(PIN_KEY))); } catch { return {}; } })();
const pinsOf = day => pinsByDay[day] || [];
const treasureSig = () => { const day = dateKey(Date.now()); return `${day}|${pinsOf(day).map(x => x.k + "@" + x.lat + "," + x.lon).join()}`; };
function pinHere(p) {
  const day = dateKey(Date.now()), before = pinsOf(day), pins = pinCell(before, p);
  if (pins !== before) { pinsByDay = prunePins({ ...pinsByDay, [day]: pins }); lsSet(PIN_KEY, JSON.stringify(pinsByDay)); }
}
// One fetch per cell at a time: callers that come while it runs (the map arriving, a GPS fix) share it
// One request per cell gives the bus stops (coins, treasures) and the rail stops (rail check-in) together
const stopFetches = new Map();
function fetchCellStops(key) {
  if (!stopFetches.has(key)) stopFetches.set(key, (async () => {
    try {
      const s = await fetchStopsInBox(cellBox(cellFromKey(key)));
      await store.setCache("stops:" + key, s.bus, WEEK); await store.setCache("railstops:" + key, s.rail, WEEK);
      return s;
    } finally { stopFetches.delete(key); }
  })());
  return stopFetches.get(key);
}
// Rail stops of a cell; throws when they can't be fetched (so a failure isn't remembered as "no stops")
async function railStopPool(key) { return (await store.getCache("railstops:" + key)) || (await fetchCellStops(key)).rail; }
async function stopPool(key) {
  let pool = await store.getCache("stops:" + key);
  if (!pool) pool = await fetchCellStops(key).then(s => s.bus, () => []);
  if (pool.length && pools.get(key) !== pool) { pools.set(key, pool); refreshCoins(); }
  return pool;
}
// fallback: where to draw from when the day has no pins (e.g. the ride's last sample)
async function treasuresFor(ms = Date.now(), fallback = null) {
  const day = dateKey(ms);
  if (me && day === dateKey(Date.now())) pinHere(me);
  let pins = pinsOf(day);
  if (!pins.length && fallback) pins = pinCell([], fallback);
  const lists = await Promise.all(pins.map(async pin => dailyTreasures(day, nearPin(await stopPool(pin.k), pin))));
  return uniqueById(lists.flat());
}
let drawnSig = null, todays = [];
async function drawTreasures() {
  // Around the player, or (no GPS right now) around today's pinned point; nothing before any fix
  if (!me && !pinsOf(dateKey(Date.now())).length) return;
  drawnSig = treasureSig();
  todays = await treasuresFor();
  chestSig = null; showChests();
}
// Chests: found ones open (the plain map hides them), and on the game map also those picked up on this ride
let chestSig = null;
function showChests() {
  const got = livePickups(ride && onBus() ? live : null).treasures, sig = [todays.map(t => t.id).join(), Object.keys(state.treasures).length, [...got].join()].join("|");
  if (sig === chestSig) return;
  chestSig = sig; mv.setTreasures(chestMarkers(todays, state, got));
}

// ---------- Game map: explored area (fog of war), coins, landmarks ----------
// Everything here comes from what is stored or cached already: no requests of its own.
let explored = { lines: [], dots: [], km: 0 }, cellsMemo = null, liveSig = null, coinSig = null;
const pools = new Map(), landmarkPools = new Map();   // grid cell key → cached stops / landmarks (null: not cached)
const exploredCellsNow = () => cellsMemo?.of === explored ? cellsMemo.cells : (cellsMemo = { of: explored, cells: exploredCells(explored) }).cells;
// The geometry record (stop positions, stretch shapes) grows only with new stops and stretches; it is
// built from the stored rides once, for players who rode before it existed
let geo = null;
async function loadGeo() {
  if (geo) return geo;
  let g = null; try { g = await store.getExplore(); } catch {}
  if (!g) { g = geoFromRides(await store.listRides()); try { await store.saveExplore(g); } catch {} }
  return geo ||= g;
}
async function refreshExplore() {
  let g; try { g = await loadGeo(); } catch { return; }   // storage failure: keep the fog as it was
  explored = exploredModel(g, state, Date.now());
  mv.setStretches(explored.lines);
  liveSig = null; mv.setExplore(explored, liveExplored(null)); showLive();
  coinSig = null; refreshCoins(); refreshLandmarks();
}
// The ride so far clears the fog as it goes, turns its stops' coins gold and opens its chests
function showLive() {
  const l = ride && onBus() ? live : null, lx = liveExplored(l), last = lx.lines[0]?.coords.at(-1);
  const sig = [lx.lines[0]?.coords.length, last?.join(), lx.dots.length].join("|");
  if (sig !== liveSig) { liveSig = sig; mv.setExplore(null, lx); }
  refreshCoins(); showChests();
}
function refreshCoins() {
  if (mv.kind !== "gl") return;
  const got = livePickups(ride && onBus() ? live : null).stops, list = [...pools.values()].filter(Boolean);
  const sig = [list.length, Object.keys(state.cards).length, [...got].join()].join("|");
  if (sig === coinSig) return;
  coinSig = sig; mv.setCoins(coinFeatures(list, state, got));
}
function refreshLandmarks() {
  if (mv.kind !== "gl") return;
  mv.setLandmarks(landmarkFeatures([...landmarkPools.values()].filter(Boolean).flat(), state, exploredCellsNow()));
}
// The game map moved: read the cached stops and landmarks of the grid cells in view (never fetched here)
async function loadViewPools(v) {
  if (v.zoom < 13) return;
  const b = v.bounds, keys = new Set([[b.minLat, b.minLon], [b.minLat, b.maxLon], [b.maxLat, b.minLon], [b.maxLat, b.maxLon]].map(([lat, lon]) => cellKey(cellOf({ lat, lon }))));
  let stops = false, marks = false;
  for (const k of keys) {
    if (!pools.has(k)) { pools.set(k, null); const p = await store.getCache("stops:" + k); if (p?.length && !pools.get(k)) { pools.set(k, p); stops = true; } }
    if (!landmarkPools.has(k)) { landmarkPools.set(k, null); const l = await store.getCache("landmarks:" + k); if (l?.length && !landmarkPools.get(k)) { landmarkPools.set(k, l); marks = true; } }
  }
  if (stops) refreshCoins();
  if (marks) refreshLandmarks();
}

// ---------- Panel screens ----------
const panel = $("panel");
function showStart(note = "") {
  const b = blocked();   // Oslo: no check-in, but the area can still be chosen by hand
  panel.innerHTML = `${note ? `<p class="muted">${esc(note)}</p>` : ""}${b ? `<p class="status warn" id="unsupported">${esc(b.note)}</p>` : ""}
    <button class="big" id="checkin" type="button">${esc(checkInLabel())}</button>
    <label class="muted regionpick">Område <select id="region"></select></label>`;
  $("checkin").onclick = checkIn;
  refreshRegionPicker();
  $("region").onchange = e => {
    const was = blocked();
    regionChoice = e.target.value; lsSet(REGION_KEY, regionChoice === "auto" ? "" : regionChoice);
    if (!me) mv.setView({ lat: region().centre[0], lon: region().centre[1] }, mv.getZoom());
    if (blocked() !== was) showStart();
  };
}
function refreshRegionPicker() {
  const sel = $("region");
  if (!sel) return;
  const auto = autoBlocked ? `Automatisk (${autoBlocked.name}: ingen bussposisjoner)` : autoRegion ? `Automatisk (${autoRegion.name})` : "Automatisk (etter posisjon)";
  sel.innerHTML = `<option value="auto">${esc(auto)}</option>` + REGIONS.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join("");
  sel.value = regionChoice;
}
// Rail without real-time positions (Bybanen, trikk, T-bane): departures from the stops within 150 m,
// fetched only on the check-in tap and at most once a minute (see departureCache). The nearest stops are
// found on the phone, in the cell's stop list (fetched for the whole cell, like the bus stops), and only
// their ids are sent: the player's position is not.
const railDepartures = departureCache(async p => {
  const near = (await railStopPool(cellKey(cellOf(p)))).map(s => ({ id: s.id, distance: dist(p, s) }))
    .filter(s => s.distance <= RAIL.STOP_M).sort((a, b) => a.distance - b.distance).slice(0, 6);
  return fetchRailDepartures(near, { now: Date.now(), pastMs: RAIL.PAST_MS });
}, dist);
// Areas with rail that sends no positions: Bybanen in Bergen; Oslo (rail only) is `blocked()`
const railHere = () => region().id === "SKY";
const checkInLabel = () => blocked() ? "Jeg er på trikken eller T-banen" : railHere() ? "Jeg er på bussen eller Bybanen" : "Jeg er på bussen";
async function checkIn() {
  const b = blocked();   // Oslo: no bus positions, rail only
  if (!me) { showStart("Spillet trenger posisjonen din for å se hvilken buss du er på. Tillat posisjon for siden og prøv igjen."); return; }
  const [vs, deps] = await Promise.all([b ? [] : fetchVehicles(codespace(), fetch, cellBox(cellOf(me))).catch(() => []), railDepartures(me, Date.now())]);
  vehicles = vs;
  const list = b ? [] : candidates(me, vehicles, myHeading, Date.now());
  // a rail line that does send positions (AtB's tram) is checked in on as a bus, above
  const withPos = new Set(vehicles.map(v => v.lineRef).filter(Boolean)), now = Date.now();
  const rail = groupDepartures(deps.filter(d => !withPos.has(d.lineRef)), now);
  if (!list.length && !rail.length) {
    showStart(b ? "Fant ingen trikke- eller T-banestopp innen 150 m. Prøv igjen ved et stopp." : `Fant ingen buss innen 80 m${railHere() ? " og ingen Bybanen-avgang innen 150 m" : ""}. Gå nærmere eller vent til bussen kjører.`); return;
  }
  const title = !rail.length ? "Hvilken buss er du på?" : !list.length ? "Hvilken avgang er du på?" : "Hvilken buss eller bane er du på?";
  panel.innerHTML = `<div class="status">${title}</div><ul class="sheet">${list.map((c, i) =>
    `<li><button class="btn" data-i="${i}" type="button">${esc(c.vehicle.line)} mot ${esc(c.vehicle.dest)} · ${Math.round(c.distance)} m</button></li>`).join("")}${rail.map((d, i) =>
    `<li><button class="btn dep" data-r="${i}" type="button" style="--c:${esc(railColourOf(d))}">${esc(departureText(d, now))}</button></li>`).join("")}</ul>
    ${rail.length ? `<p class="muted">Banen har ingen sanntidsposisjon: turen bekreftes av at posisjonen din følger linja.</p>` : ""}
    <button class="btn" id="cancel" type="button">Avbryt</button>`;
  panel.querySelectorAll("[data-i]").forEach(el => el.onclick = () => { const v = list[Number(el.dataset.i)].vehicle; begin(startRide(v, Date.now()), v); });
  panel.querySelectorAll("[data-r]").forEach(el => el.onclick = () => { if (me) begin(startRailRide(rail[Number(el.dataset.r)], Date.now()), null, me); });
  $("cancel").onclick = () => showStart();
}
// `bus`: the ride's bus (null on rail: the marker comes with the first fix on the route); `at`: where to look
async function begin(newRide, bus, at = bus) {
  ride = newRide; hiddenGap = false; patterns = [];
  live = null; seenToasts = new Set(); rarityTries = 0; lastBus = bus; following = true;
  mv.setView(at, Math.max(mv.getZoom(), 16));
  await store.setActive(ride);
  if (ride.kind === "rail") loadRailTunnels(at);
  const id = ride.id, p = await patternsFor(ride);
  if (ride?.id !== id) return;   // ended while loading
  patterns = p; ensureRarity();
  keepAwake();
  drawRide(); showRide();
}
const STATUS = { pending: ["Bekrefter at du er på bussen …", ""], confirmed: ["På bussen ✓", "ok"], uncertain: ["Mister bussen litt av syne …", "warn"], paused: ["Venter på sanntid …", "warn"], gps: ["Venter på GPS-posisjonen din …", "warn"] };
// A rail ride: «Bybanen», «trikken», «T-banen»
const railThe = r => ({ Bybanen: "Bybanen", Trikk: "trikken", "T-bane": "T-banen" })[railName(r)];
const RAIL_STATUS = r => ({ pending: [`Bekrefter at du er på ${railThe(r)} …`, ""], confirmed: [`På ${railThe(r)} ✓`, "ok"], uncertain: ["Du er litt utenfor linja …", "warn"], wrongway: ["Du ser ut til å kjøre feil vei", "warn"], paused: ["Henter ruten …", "warn"], gps: STATUS.gps });
const statusOf = (r, k) => (r?.kind === "rail" ? RAIL_STATUS(r) : STATUS)[k];
const railColourOf = d => railColour(d) || cssVar("--accent") || "#1f7a4d";
function onBus() { return ride?.state === "confirmed"; }
// Line colour from Entur when the area has one (most don't), else the accent
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
// Cached per ride and route (it is read several times per poll); a light/dark switch clears it
let colourCache = { key: null, value: null };
const lineColour = () => {
  const key = `${ride?.id}|${patterns.map(p => p.id).join()}`;
  if (colourCache.key !== key) colourCache = { key, value: patterns.find(p => p.colour)?.colour || ride?.colour || cssVar("--accent") || "#1f7a4d" };
  return colourCache.value;
};
matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => { colourCache.key = null; if (ride) { drawRide(); showRide(); } });
const minSec = s => s >= 60 ? `${Math.floor(s / 60)} min${s % 60 >= 30 ? " 30 s" : ""}` : `${Math.round(s)} s`;
const km = new Intl.NumberFormat("nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const plural = (n, one, many) => pluralOf(n, one, many, x => `<b>${x}</b>`);
// The ride panel. Its frame is only rebuilt when the state changes; the numbers are updated in place
// (aria-live off: the toasts announce what was earned, not every tick of the counter).
function showRide() {
  if (!ride) return;
  const warn = !gpsDenied && !freshMe() ? "gps" : lastEvent === "uncertain" || lastEvent === "miss" ? "uncertain" : lastEvent === "wrongway" ? "wrongway" : lastEvent === "paused" ? "paused" : null;
  const pending = ride.state !== "confirmed", shape = [ride.id, ride.state, warn, zenNote, lineColour()].join("|");
  if (panel.dataset.shape !== shape || !$("hud")) {
    panel.dataset.shape = shape;
    const rail = ride.kind === "rail", [text, cls] = statusOf(ride, ride.state) || statusOf(ride, "pending");
    panel.innerHTML = `<div class="hud${pending ? " pending" : ""}" id="hud" style="--c:${lineColour()};--ct:${textOn(lineColour())}">
        <div class="hud-top">
          <span class="linebadge${rail ? " rail" : ""}" aria-hidden="true">${esc(ride.line)}</span>
          <div class="hud-what"><div class="status hud-state ${cls}">${esc(text)}</div><div class="hud-dest">${rail ? esc(railName(ride)) : "Linje"} ${esc(ride.line)} mot ${esc(ride.dest)}</div></div>
          ${pending ? (rail ? "" : `<div class="hud-score tentative" aria-live="off"><b id="earlyPoints">+0</b><span>venter på bekreftelse</span></div>`) : `<div class="hud-score" aria-live="off"><span class="min" id="liveMin" hidden>minst</span><b id="livePoints">+0</b><span>poeng så langt</span></div>`}
        </div>
        ${warn ? `<div class="status warn">${esc(statusOf(ride, warn)[0])}</div>` : ""}
        ${pending ? `<div class="confirm" aria-live="off"><div class="meter" id="confirmMeter" role="progressbar" aria-label="Bekreftet" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="confirmBar"></i></div><div class="muted" id="confirmText"></div>
            <div class="muted">${rail ? "Poengene begynner å telle når turen er bekreftet." : "Poengene telles fra du gikk på, og blir dine når turen er bekreftet."}</div></div>`
          : `<div class="hud-stats" id="hudStats" aria-live="off"></div><div class="hud-next" id="hudNext" aria-live="off"></div>`}
      </div>
      <div class="row"><button class="btn" id="zenBtn" type="button">Zen-modus</button>${rail ? "" : `<button class="btn" id="shareRide" type="button">Del turen</button>`}<button class="btn" id="off" type="button">Gå av</button></div>
      ${zenNote ? `<div><b>Mens du var i zen:</b> ${esc(zenNote)}</div>` : ""}
      <p class="muted">Hold siden åpen med skjermen på under turen.</p>`;
    $("zenBtn").onclick = enterZen;
    if ($("shareRide")) $("shareRide").onclick = shareRide;
    $("off").onclick = () => { if (ride) finish(endRide(ride, Date.now(), "manual")); };
  }
  if (pending) {
    const rail = ride.kind === "rail", c = rail ? railConfirmProgress(ride) : confirmProgress(ride, RIDE);
    $("confirmBar").style.width = `${Math.round(100 * c.f)}%`; $("confirmMeter").setAttribute("aria-valuenow", Math.round(100 * c.f));
    if ($("earlyPoints")) $("earlyPoints").textContent = `+${early ?? 0}`;
    $("confirmText").textContent = rail ? `Bekrefter … ${c.m}/${c.mOf} m langs linja, raskere enn gange` : `Bekrefter … ${c.m}/${c.mOf} m · ${c.s}/${c.sOf} s sammen med bussen`;
  } else {
    const l = live || { points: 0, stops: 0, cards: 0, treasures: 0, km: 0, zenPoints: 0, progress: null };
    $("livePoints").textContent = `+${l.points}`;
    $("liveMin").hidden = !l.atLeast;   // rarity never came: the end may give more
    $("hudStats").innerHTML = `<span>${plural(l.stops, "stopp", "stopp")}</span><span>${plural(l.cards, "nytt kort", "nye kort")}</span>
      <span>${plural(l.treasures, "skatt", "skatter")}</span><span><b>${km.format(l.km)}</b> km</span>`
      + (ride.zen || l.zenPoints ? `<span class="zenchip">Zen +25 %${l.zenPoints ? ` · ${l.zenPoints} p` : ""}</span>` : "")
      + (l.queueing ? `<span class="zenchip">I kø · +1 per 20 s</span>` : "");
    const next = l.progress?.next;
    $("hudNext").innerHTML = next ? `Neste stopp: <b>${esc(next.name)}</b>` : patterns.length ? "" : `<span class="muted">Henter ruten …</span>`;
  }
}

// «Del turen»: the same link as «Del denne bussen» on the bus map, where the receiver follows the bus.
// Only the bus's id and area go in it, never the player's position.
async function shareRide() {
  if (!ride || ride.kind === "rail" || !ride.vehicleId) return;
  const url = new URL(`index.html?bussid=${encodeURIComponent(ride.vehicleId)}&region=${codespace()}`, location.href).href;
  const text = `Jeg er på buss ${ride.line}${ride.dest ? " mot " + ride.dest : ""}. Følg bussen her:`;
  if (navigator.share) {
    try { await navigator.share({ title: `Buss ${ride.line}`, text, url }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const b = $("shareRide");
  try { await navigator.clipboard.writeText(url); if (b) b.textContent = "Lenken er kopiert"; }
  catch { prompt("Kopier lenken:", url); }
}

// ---------- Live score, toasts and the ride on the map ----------
const toastBox = $("toasts");
function showToasts(list) {
  for (const e of list) {
    const t = toastText(e), el = document.createElement("div");
    el.className = `toast ${e.type}`;
    el.innerHTML = `<div class="tt"><div class="t1">${esc(t.title)}</div>${t.sub ? `<div class="t2">${esc(t.sub)}</div>` : ""}</div>${t.points ? `<b>+${t.points}</b>` : ""}`;
    toastBox.append(el);
    while (toastBox.children.length > 3) toastBox.firstElementChild.remove();
    setTimeout(() => el.remove(), 4500);
  }
}
// The scoring context for the live score: the same sources finish() uses, read again only when
// something they depend on changed (day/area, cells ridden through, landmarks fetched, rarity, route)
let liveCtx = { sig: null, value: {} };
async function refreshLiveCtx(r = ride) {
  const pts = [me, ...r.samples].filter(Boolean);
  const cells = [...new Set(pts.map(p => cellKey(cellOf(p))))].sort().join();
  const done = [...landmarkTries.values()].filter(t => t.done).length;
  const sig = [r.id, treasureSig(), cells, done, patterns.map(p => p.id).join(), rideRarity.id, rideRarity.status].join("|");
  if (sig === liveCtx.sig) return;
  const value = { landmarks: await cachedLandmarks(pts), treasures: await treasuresFor(Date.now(), r.samples.at(-1)),
    rarity: rideRarity.id === r.id ? rideRarity.map : {}, lineStops: Object.fromEntries(patterns.map(p => [p.line, p.quays.map(q => q.stopPlaceId)])), tunnels: tunnelsNow() };
  if (ride?.id === r.id) liveCtx = { sig, value };
}
// Card rarity for the line's stops: one request per ride (not per poll), so the live score can
// show the same points as the end; finish() reuses it.
let rarityTries = 0;
async function ensureRarity() {
  if (!ride || rideRarity.id === ride.id || !patterns.length || rarityTries >= 3) return;
  const id = ride.id, ids = [...new Set(patterns.flatMap(p => p.quays.map(q => q.stopPlaceId)))].filter(x => !state.cards["stop:" + x]);
  rideRarity = { id, map: {}, status: "pending" }; rarityTries++;
  try {
    const counts = await fetchStopLineCounts(ids);
    if (rideRarity.id === id) rideRarity = { id, map: Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, rarityFromLineCount(n)])), status: "ready" };
  } catch { if (rideRarity.id === id) rideRarity = rarityTries >= 3 ? { id, map: {}, status: "failed" } : { id: null, map: {}, status: "pending" }; }
}
// For liveScore: "ready", "pending" (no card rarity or card points yet) or "failed" (a lower bound)
const rarityStatus = () => ride && rideRarity.id === ride.id ? rideRarity.status : "pending";
async function updateLive() {
  if (!ride) return;
  const id = ride.id, pend = ride.state === "pending" && ride.early?.length ? { ...ride, samples: ride.early } : null;
  if (ride.samples.length || pend) await refreshLiveCtx(pend || ride);
  if (ride?.id !== id) return;
  // pending: what the ride has earned since boarding, shown as waiting; it becomes the ride's on confirmation
  early = pend ? liveScore(state, pend, patterns, liveCtx.value, Date.now(), { rarity: rarityStatus() }).points : null;
  live = liveScore(state, ride, patterns, liveCtx.value, Date.now(), { rarity: rarityStatus() });
  const r = freshToasts(seenToasts, live); seenToasts = r.seen;
  if (!primeToasts && zen.hidden) showToasts(r.toasts);   // in zen the screen stays black: the zen note sums them up
  primeToasts = false;
  renderHeader(); drawRide();
}
// The ride on the map: the bus (the player on it once confirmed), the part ridden, the route ahead,
// the stops passed and the next one. The map views only change what changed since the last poll.
function drawRide() {
  if (!ride) { mv.clearRide(); showMe(); followBtn(); showLive(); return; }   // the player's own dot comes back after the ride
  if (!zen.hidden) return;   // zen: the screen is black, so no map work; leaving zen redraws
  const c = lineColour();
  if (lastBus) mv.setBus(lastBus, { line: ride.line, colour: c, text: textOn(c), withMe: onBus(), rail: ride.kind === "rail" });
  showMe();
  const pr = onBus() ? live?.progress : null;
  mv.setRideLines({ ahead: pr?.ahead, ridden: pr?.ridden, colour: c, casing: cssVar("--panel") || "#fff" });
  const stops = [];
  if (pr) {
    for (const q of pr.upcoming.slice(1)) stops.push({ key: "a:" + q.stopPlaceId, lat: q.lat, lon: q.lon, cls: "ahead" });
    for (const st of live.summary.stops) stops.push({ key: "p:" + st.id, lat: st.lat, lon: st.lon, cls: "passed", text: "✓", title: st.name });
    if (pr.next) stops.push({ key: "n:" + pr.next.stopPlaceId, lat: pr.next.lat, lon: pr.next.lon, cls: "next", tip: `Neste: ${pr.next.name}` });
  }
  mv.setRideStops(stops);
  if (following && lastBus) mv.follow(lastBus, pr?.next);   // the bus centred, the next stop in view
  followBtn();
  showLive();
}

// ---------- Mood: time of day, the weather, the other buses ----------
// The sun (weather.js) at the player and the weather of their cell (met.no via weather.js's fetcher:
// cached to Expires, backoff, 4 decimals) set the game map's mood; a chip shows the weather. Checked
// once a minute while the page shows and not in zen; the map repaints only when the light step changes.
const Weather = globalThis.Weather || null;
let wx = null, wxCell = null, trails = new Map(), viewBounds = null;
const wxFetcher = Weather?.createFetcher({ storage: (() => { try { return localStorage; } catch { return null; } })(), maxPerView: 2 });
const weatherAt = () => (ride && lastBus) || me;   // the player's cell only (no weather before a position)
async function ambience() {
  if (!Weather || document.hidden || !zen.hidden || mv.kind !== "gl") return;
  const at = weatherAt();
  if (at) {
    const cell = Weather.cellOf(at.lat, at.lon), pt = { lat: at.lat, lon: at.lon, cell };
    if (cell.key !== wxCell) wx = null;
    wxCell = cell.key;
    try { wx = (await wxFetcher.update([pt]))[0]?.s || wxFetcher.peek(pt) || wx; } catch {}
    if (wxCell !== cell.key || !zen.hidden) return;   // moved on, or zen, while waiting
  }
  const p = at || mapCentre(), sun = Weather.solarPosition(new Date(Date.now()), p.lat, p.lon);
  const light = lightOf(sun.elevation, wx), lights = lightsOf(light, wx);
  showChip();
  mv.setAmbience(light, lights);   // the map skips what did not change
}
function showChip() {
  const el = $("wxchip"), c = mv.kind === "gl" ? chipOf(wx, Date.now()) : null;
  el.hidden = !c;
  if (c && el.textContent !== c.short) { el.textContent = c.short; el.setAttribute("aria-label", c.long); el.title = c.long; }
}
let trailsDrawn = null;   // what the map has: the map is only handed trails that changed
function drawTrails() {
  if (!zen.hidden) return;   // zen: no map work; leaving zen draws them
  const sig = trailSig(trails);
  if (sig === trailsDrawn) return;
  trailsDrawn = sig;
  mv.setTrails(sig ? trailFeatures(trails, Date.now()) : null);
}
setInterval(ambience, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) ambience(); });

// Buses nearby as trails also off a bus (and on a rail ride, which polls no vehicles): the vehicles of the
// grid cell being looked at (~20 km box: no position more precise than that leaves the phone), every
// 15 s while the game map shows, zoomed in to the town, and the player has touched it in the last 2 min.
// Nothing while hidden, in zen, idle, or on a bus ride (that poll feeds the trails already).
const lookCentre = () => viewBounds ? { lat: (viewBounds.minLat + viewBounds.maxLat) / 2, lon: (viewBounds.minLon + viewBounds.maxLon) / 2 } : me;
const TRAIL_AGE_S = TRAILS.MAX_AGE_MS / 1000;   // a bus silent for longer has no trail left anyway
async function nearbyTrails() {
  if (nearbyBusy || (ride && ride.kind !== "rail") || document.hidden || !zen.hidden || mv.kind !== "gl" || blocked()) return;
  if (mv.getZoom() < NEARBY_MINZOOM || (!ride && performance.now() - lookedAt > NEARBY_IDLE_MS)) return;
  const c = lookCentre();
  if (!c || performance.now() - nearbyAt < NEARBY_MS - 1000) return;
  nearbyAt = performance.now(); nearbyBusy = true;
  try {
    const vs = await fetchVehicles(region().id, fetch, cellBox(cellOf(c)), { maxAgeS: TRAIL_AGE_S });
    if (ride && ride.kind !== "rail") return;   // a bus ride started meanwhile: its poll feeds the trails
    trails = stepTrails(trails, vs, Date.now(), { near: nearTo(ride?.at || me || c, viewBounds) });
    drawTrails();
  } catch (e) { console.warn("Bussjakt: nearby", e); } finally { nearbyBusy = false; }
}
setInterval(nearbyTrails, NEARBY_MS);
function looked() { const idle = performance.now() - lookedAt > NEARBY_IDLE_MS; lookedAt = performance.now(); if (idle) nearbyTrails(); }
document.addEventListener("pointerdown", looked, { passive: true });
document.addEventListener("visibilitychange", () => { if (!document.hidden) { lookedAt = performance.now(); nearbyTrails(); } });

// ---------- Zen mode ----------
const zen = $("zen");
// Black the whole screen, including the browser's own bars where it follows theme-color (Safari does)
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')];
themeMetas.forEach(m => { m.dataset.normal = m.content; });
function showZen(on) {
  zen.hidden = !on;
  document.documentElement.classList.toggle("zen", on);
  themeMetas.forEach(m => { m.content = on ? "#000000" : m.dataset.normal; });
  if (!on) exitFullscreen();   // leaving zen, or the ride ended during it
}
// Full screen with zen, where the browser allows it (Android, desktop). It must be asked for in the tap
// itself, before anything is awaited. iPhone browsers have no full screen for pages: there, the game
// opened from the Home Screen already fills the screen, and the zen screen says how to get there.
const standalone = () => matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const canFullscreen = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
let zenFullscreen = false;
function enterFullscreen() {
  if (standalone() || fsElement() || !canFullscreen()) return;
  const el = document.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
  try {
    const p = req.call(el, { navigationUI: "hide" });
    zenFullscreen = true;
    p?.catch?.(() => { zenFullscreen = false; });   // refused: zen works without it
  } catch { zenFullscreen = false; }
}
function exitFullscreen() {
  if (!zenFullscreen) return;
  zenFullscreen = false;
  if (!fsElement()) return;   // already left with the system's own gesture
  try { (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {}); } catch {}
}
let holdTimer = null;
async function enterZen() {
  if (!ride) return;
  enterFullscreen();   // first: only allowed straight from the tap
  zenNote = null;
  ride = setZen(ride, true);
  zenStart = { samples: ride.samples.length };
  await store.setActive(ride);
  if (!ride) return;
  $("zenLine").textContent = `${ride.line} mot ${ride.dest} · zen · +25 %`;
  $("zenHint").hidden = standalone() || canFullscreen();
  showZen(true);
}
async function leaveZen() {
  holdTimer = null;
  if (!ride) return;   // the ride ended during the hold
  showZen(false);
  ambience(); drawTrails(); showMe();   // nothing of the mood, the trails or the dot was drawn behind the zen screen
  ride = setZen(ride, false);
  const from = zenStart?.samples || 0; zenStart = null;
  await store.setActive(ride);
  if (!ride) return;
  // «Mens du var i zen: 6 strekninger, 2 nye kort, 1 skatt, +48 poeng med +25 %»: what counted as zen,
  // from the same dry run as the live score (so it matches the end of the ride). Toasts held back during
  // zen are not replayed: this note sums them up.
  if (ride.samples.length) await refreshLiveCtx();
  if (!ride) return;
  zenNote = zenNoteText(zenNoteOf(state, ride, from, patterns, liveCtx.value, Date.now(), { rarity: rarityStatus() }));
  await updateLive();
  showRide();
}
zen.addEventListener("pointerdown", () => { clearTimeout(holdTimer); holdTimer = setTimeout(leaveZen, 2000); });
for (const ev of ["pointerup", "pointercancel", "pointerleave"]) zen.addEventListener(ev, () => clearTimeout(holdTimer));

// ---------- Ride loop ----------
// Tunnels near the player or the bus: no misses there (the list is read once per area, not per poll)
let tunnelsFor = null;
function tunnelsNow() {
  const cs = codespace();
  if (tunnelsFor?.cs !== cs) { let ls = null; try { ls = localStorage; } catch {} tunnelsFor = { cs, list: tunnelList(ls, cs) }; }
  if (ride?.kind !== "rail") return tunnelsFor.list;
  if (railTunnels.of !== railTunnels.cells.size) railTunnels = { ...railTunnels, of: railTunnels.cells.size, list: railTunnelList([...railTunnels.cells.values()].flat(), cs) };
  return [...tunnelsFor.list, ...railTunnels.list];
}
// Rail tunnels from OpenStreetMap per grid cell the rail ride passes (cached a week), in the background:
// Overpass is often down, so a failed cell is tried once more 10 min later, and no more this page load;
// Bybanen's hand-made ones always count too.
let railTunnels = { cells: new Map(), of: -1, list: [] };
const railTunnelTries = new Map();   // cell key → { busy, done, tries, next }
const RAIL_TUNNEL_RETRY_MS = 10 * 60000;
async function loadRailTunnels(p) {
  if (!p) return;
  const c = cellOf(p), k = cellKey(c), t = railTunnelTries.get(k) || { busy: false, done: false, tries: 0, next: 0 };
  railTunnelTries.set(k, t);
  if (t.busy || t.done || t.tries >= 2 || Date.now() < t.next) return;
  t.busy = true;
  try {
    let list = await store.getCache("railtunnels:" + k);
    if (!list) { t.tries++; list = await fetchRailTunnels(cellBox(c)); await store.setCache("railtunnels:" + k, list, WEEK); }
    t.done = true;
    if (list.length) { railTunnels.cells.set(k, list); railTunnels.of = -1; }
  } catch { t.next = Date.now() + RAIL_TUNNEL_RETRY_MS; }
  finally { t.busy = false; }
}
const inTunnelArea = (...pts) => pts.some(p => nearTunnel(p, tunnelsNow()));
function poll() { return inflight ||= pollOnce().finally(() => { inflight = null; }); }
async function pollOnce() {
  if (!ride || ride.state === "ended") return;
  if (!patterns.length) { const id = ride.id, p = await patternsFor(ride); if (ride?.id === id) patterns = p; }   // failed at check-in: try again
  ensureRarity();   // once per ride (in the background); no-op once done
  // Rail without positions: no vehicle request at all, the phone's own fix is followed along the route
  const rail = ride.kind === "rail";
  if (rail) loadRailTunnels(freshMe());
  // The ride's bus, and (for the trails) the ones that have moved lately in the grid cell the bus is in.
  // In zen the screen is black: only the ride's bus
  const dark = !zen.hidden, near = lastBus || me;
  if (!rail) try { vehicles = await fetchVehicles(codespace(), fetch, near ? cellBox(cellOf(near)) : null, { maxAgeS: TRAIL_AGE_S, own: ride.vehicleId, onlyOwn: dark }); } catch { vehicles = null; }
  if (!ride || ride.state === "ended") return;   // another poll ended the ride while we waited
  const bus = !rail && vehicles ? vehicles.find(v => v.vehicleId === ride.vehicleId) || null : null;
  // First sample after the page was hidden: the stretch passed meanwhile gets no zen bonus (spec)
  const gap = hiddenGap && ride.zen, before = ride.samples.length, from = gap ? setZen(ride, false) : ride;
  const r = rail ? stepRailRide(from, { now: Date.now(), me: freshMe(), fixAt: lastFixAt, acc: lastFixAcc, good: lastFixGood && !inTunnelArea(me), tunnel: inTunnelArea(me), hidden: hiddenGap, pattern: pickPattern(patterns, from) })
    : stepRide(from, { now: Date.now(), me: freshMe(), meNew: lastFixGood && !inTunnelArea(me, bus), bus, atTerminus: bus ? atTerminus(bus, patterns) : false });
  ride = gap ? setZen(r.ride, true) : r.ride; lastEvent = r.event;
  if (ride.samples.length > before) hiddenGap = false;
  if (rail ? ride.at : bus) lastBus = rail ? ride.at : bus;
  // the other buses from the same list: no request of their own (a rail ride polls no vehicles: the
  // nearby-trails loop feeds them then)
  if (!rail) { trails = stepTrails(trails, dark ? null : vehicles, Date.now(), { skip: ride.vehicleId, near: nearTo(lastBus || me, viewBounds) }); drawTrails(); }
  await store.setActive(ride);
  if (!ride) return;   // «Gå av» while saving
  if (ride.state === "ended") return finish(ride);
  await updateLive();
  if (ride && zen.hidden) showRide();
}
async function finish(ended) {
  clearTimeout(holdTimer); holdTimer = null;
  zenNote = null; zenStart = null; hiddenGap = false;
  ride = null; live = null; early = null; seenToasts = new Set(); lastBus = null; liveCtx = { sig: null, value: {} };
  trails = new Map(); drawTrails(); nearbyAt = -Infinity;   // the ride's trails go; the nearby ones start over
  drawRide(); showZen(false); await store.setActive(null); releaseAwake();
  if (ended.state !== "ended") ended = endRide(ended, Date.now(), "manual");
  if (!ended.samples.length) { showStart("Turen ble ikke bekreftet, så den gir ingen poeng."); return; }
  const pats = patterns.length ? patterns : await patternsFor(ended);   // last try if route data never came
  const fit = fitPattern(ended.samples, pats), summary = summarize(ended, pats, fit);
  // rarity: fetched once during the ride for the line's stops (the live score used the same); only what is missing is asked for now
  const known = rideRarity.id === ended.id ? rideRarity.map : {};
  const newIds = summary.stops.map(s => s.id).filter(id => !state.cards["stop:" + id] && !(id in known));
  let counts = {}; try { counts = await fetchStopLineCounts(newIds); } catch {}
  const rarity = { ...known, ...Object.fromEntries(Object.entries(counts).map(([id, n]) => [id, rarityFromLineCount(n)])) };
  const lineStops = Object.fromEntries(pats.map(p => [p.line, p.quays.map(q => q.stopPlaceId)]));
  for (const p of [me, ended.samples.at(-1)]) if (p) prefetchLandmarks(p);   // background only: never wait on Overpass here
  const res = applyRide(state, summary, { landmarks: await cachedLandmarks([me, ...ended.samples]), treasures: await treasuresFor(ended.endedAt, ended.samples.at(-1)), rarity, lineStops, tunnels: tunnelsNow() });
  const prevXp = state.xp;
  state = res.state;
  const { path, ...stored } = summary;   // the GPS track is never stored (privacy, R7)
  await store.saveState(state);
  // a failed write must not hide the result: «Turen er ferdig» always shows
  try { await store.addRide(stored); } catch (e) { console.warn("Bussjakt: turen ble ikke lagret", e); }
  // the route between the stops (timetable geometry, not GPS) lets the explored area follow the road
  try { geo = addToGeo(await loadGeo(), summary, segmentShapes(summary, fit?.p)); await store.saveExplore(geo); } catch (e) { console.warn("Bussjakt:", e); }
  renderHeader(); drawTreasures(); refreshExplore();
  const reason = { left: "Du gikk av.", terminus: ended.kind === "rail" ? `${railThe(ended).replace(/^./, c => c.toUpperCase())} kom til endeholdeplassen.` : "Bussen kom til endeholdeplassen.", manual: "Du gikk av.", stale: "Siden var lukket for lenge, så turen ble avsluttet der den slapp." }[ended.endReason] || "";
  const label = e => e.type === "card" ? `Nytt kort: ${e.name}` : e.type === "landmark" ? `Landemerke: ${e.name}` : e.type === "treasure" ? `Skatt: ${e.item} ved ${e.name}`
    : e.type === "segment" ? (e.isNew ? "Ny strekning" : "Strekning kjørt igjen") : e.type === "badge" ? `Merke: ${e.name}`
    : e.type === "boarding" ? "Påstigning" : e.type === "distance" ? `Kjørt ${km.format(e.metres / 1000)} km`
    : e.type === "queue" ? `I kø ${minSec(e.seconds)}` : `Nivå ${e.level}!`;
  const total = res.state.xp - prevXp;
  panel.dataset.shape = "";
  panel.innerHTML = `<div class="status ok">Turen er ferdig${total ? ` · +${total} poeng` : ""}</div><div class="muted">${esc(reason)}</div>
    <ul class="events">${res.events.map(e => `<li><span>${esc(label(e))}${e.zen ? " · zen" : ""}</span>${e.points ? `<b>+${e.points}</b>` : ""}</li>`).join("")}</ul>
    <button class="big" id="again" type="button">${esc(checkInLabel())}</button>`;
  $("again").onclick = checkIn;
}

// ---------- Wake lock ----------
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { wakeLock = null; } }
function releaseAwake() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastFixAt > 5000) startWatch();   // WebKit may have dropped the watch while hidden
  if (!ride) return;
  if (document.hidden) { hiddenGap = true; return; }   // the ride pauses; no zen bonus for this part
  keepAwake(); poll();
});

// ---------- Header ----------
// During a ride the provisional XP shows as a lighter segment on top of the stored XP
function renderHeader() {
  const b = xpBar(state.xp, live?.xp ?? state.xp), pct = f => `${Math.round(100 * f)}%`;
  $("lvl").textContent = b.levelAfter > b.level ? `Nivå ${b.level}→${b.levelAfter}` : `Nivå ${b.level}`;
  $("xp").style.width = pct(b.stored); $("xpGhost").style.width = pct(b.ghost);
}

// ---------- Collection ----------
async function openCollection() {
  const el = document.createElement("div"); el.id = "collection";
  el.innerHTML = `<header><h1>Samling</h1><button class="btn" id="closeColl" type="button">Lukk</button></header>
    <div class="tabs" role="tablist">${["Kort", "Skatter", "Strekninger", "Merker"].map((t, i) => `<button role="tab" type="button" aria-selected="${i === 0}" data-t="${t}">${t}</button>`).join("")}</div>
    <div class="coll" id="coll"></div>`;
  document.body.appendChild(el);
  $("closeColl").onclick = () => el.remove();
  const tabs = el.querySelectorAll("[role=tab]");
  const show = async t => {
    tabs.forEach(b => b.setAttribute("aria-selected", b.dataset.t === t));
    const now = Date.now(), coll = $("coll");
    const empty = msg => `<p class="muted">${esc(msg)}</p>`;
    if (t === "Kort") {
      const cards = Object.entries(state.cards).sort((a, b) => b[1].at - a[1].at);
      const rName = { rare: "Sjelden", uncommon: "Uvanlig", common: "Vanlig" };
      coll.innerHTML = cards.length ? cards.map(([, c]) => `<div class="card"><span>${esc(c.name)}${c.type === "landmark" ? " · landemerke" : ""}</span><span class="r ${c.rarity}">${rName[c.rarity] || ""}</span></div>`).join("") : empty("Ingen kort ennå. Ta en tur!");
    } else if (t === "Skatter") {
      const list = await treasuresFor();
      coll.innerHTML = list.length ? list.map(x => `<div class="card"><span>${esc(x.item)} ved ${esc(x.name)}</span><span class="r ${state.treasures[x.id] ? "uncommon" : "common"}">${state.treasures[x.id] ? "funnet" : "ikke funnet"}</span></div>`).join("") : empty("Ingen skatter funnet i dag.");
    } else if (t === "Strekninger") {
      const names = new Map(); for (const r of await store.listRides()) for (const s of r.stops) names.set(s.id, s.name);
      const rows = Object.keys(state.segments).map(k => { const i = k.indexOf(":"), line = k.slice(0, i), pair = k.slice(i + 1); const [a, b] = pair.split("~"); return { line, a: names.get(a) || a, b: names.get(b) || b, n: strength(state, k, now) }; })
        .sort((x, y) => y.n - x.n);
      // how much of the grid cell around the player (about 11 × 11 km) lies within 200 m of what they have ridden
      const at = me || pinsOf(dateKey(now)).at(-1) || { lat: region().centre[0], lon: region().centre[1] }, gc = cellOf(at);
      const head = `<p class="explored" id="explored">${esc(exploredText(coverage(exploredCellsNow(), gc), explored.km, gameCellKm(gc)))}</p>`;
      coll.innerHTML = head + (rows.length ? rows.map(r => `<div class="card"><span>${esc(r.line)}: ${esc(r.a)} – ${esc(r.b)} · ${r.n} turer siste 14 dager</span></div>`).join("") : empty("Ingen strekninger ennå."));
    } else {
      const got = Object.keys(state.badges);
      coll.innerHTML = got.length ? got.map(id => `<div class="card"><span>${esc(badgeName(id))}</span></div>`).join("")
        + `<p class="muted">Ikke tatt ennå: ${Object.keys(BADGES).filter(id => !state.badges[id]).map(id => esc(BADGES[id])).join(", ")}</p>` : empty("Ingen merker ennå.");
    }
  };
  tabs.forEach(b => b.onclick = () => show(b.dataset.t));
  show("Kort");
}
$("openCollection").onclick = openCollection;

// ---------- Start ----------
renderHeader(); drawTreasures(); refreshExplore();
booted = true; adoptMap();   // everything above is set up: a map that is ready can be used
const expired = ride && ride.state !== "ended" ? expireIfStale(ride, Date.now()) : null;
if (expired?.state === "ended") finish(expired);   // left for over 10 min: score it as it was, then clear
else if (ride && ride.state !== "ended") {
  if (ride.zen) { ride = setZen(ride, false); await store.setActive(ride); }   // overlay is not showing after a reload
  patterns = await patternsFor(ride);
  following = true; primeToasts = true; ensureRarity();   // what was earned before the reload is not toasted again
  keepAwake(); await updateLive(); showRide();
} else showStart();
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
// Nothing on the map moves while the page is hidden (CSS animations are paused on html.away)
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("away", document.hidden));
window.__jakt = { poll, ambience, nearby: () => { nearbyAt = -Infinity; return nearbyTrails(); }, trails: () => trails, wx: () => wx, state: () => state, ride: () => ride, live: () => live, store, view: () => mv, me: () => me, dropGps: () => { me = null; } };   // dropGps, view, me: tests
