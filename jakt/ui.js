// Screens and wiring for Bussjakt.
import { fetchVehicles, fetchPatterns, fetchBusStops, fetchLandmarks, fetchStopLineCounts, backoffMs, RETRY_MAX } from "./data.js";
import { candidates, startRide, stepRide, endRide, setZen, expireIfStale, atTerminus, summarize } from "./ride.js";
import { emptyState, dateKey, dailyTreasures, applyRide, level, rarityFromLineCount, badgeName, strength, BADGES } from "./game.js";
import { openStore } from "./store.js";
import { REGIONS, DEFAULT_REGION, regionById, nearestRegion, cellOf, cellKey, cellBox, cellFromKey, pinCell, nearPin, prunePins, unsupportedAt } from "./region.js";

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
let me = null, myHeading = null, vehicles = [], lastEvent = null, zenStart = null, wakeLock = null, zenNote = null, inflight = null;
let hiddenGap = false;      // the page was hidden (app switched, phone locked) since the last recorded sample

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
const map = L.map("map", { zoomControl: false }).setView(region().centre, 14);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
const meMarker = L.circleMarker([0, 0], { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 });
const busMarker = L.circleMarker([0, 0], { radius: 10, color: "#fff", weight: 3, fillColor: "#1f7a4d", fillOpacity: 1 });
const treasureLayer = L.layerGroup().addTo(map);
// Jump to the player: once on the first fix (unless they already moved the map), and on the button
let centredOnce = false, wantCentre = false;
map.on("dragstart", () => { centredOnce = true; });
const centreOnMe = () => map.setView([me.lat, me.lon], Math.max(map.getZoom(), 16));
const LocateControl = L.Control.extend({
  options: { position: "topleft" },
  onAdd() {
    const wrap = L.DomUtil.create("div", "leaflet-bar");
    const b = L.DomUtil.create("button", "locate", wrap);
    b.type = "button"; b.id = "locate"; b.title = "Vis min posisjon"; b.setAttribute("aria-label", "Vis min posisjon");
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/></svg>';
    L.DomEvent.disableClickPropagation(wrap);
    L.DomEvent.on(b, "click", () => { if (me) centreOnMe(); else wantCentre = true; });
    return wrap;
  }
});
new LocateControl().addTo(map);

// ---------- Location ----------
if ("geolocation" in navigator) navigator.geolocation.watchPosition(p => {
  const next = { lat: p.coords.latitude, lon: p.coords.longitude };
  if (typeof p.coords.heading === "number" && !isNaN(p.coords.heading)) myHeading = p.coords.heading;
  me = next; meMarker.setLatLng([me.lat, me.lon]).addTo(map);
  document.getElementById("locate")?.classList.add("on");
  if (!centredOnce || wantCentre) { centredOnce = true; wantCentre = false; centreOnMe(); }
  if (!autoRegion && !autoBlocked) {
    autoBlocked = unsupportedAt(me);
    autoRegion = autoBlocked ? null : nearestRegion(me) || regionById(DEFAULT_REGION);
    if (autoBlocked && !ride && $("region")) showStart(); else refreshRegionPicker();
  }
  pinHere(me); prefetchLandmarks(me);
  if (treasureSig() !== drawnSig) drawTreasures();   // first fix, a new day, or moved to another area
}, () => { me = null; }, { enableHighAccuracy: true, maximumAge: 5000 });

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
      if (!(await store.getCache("landmarks:" + k))) await store.setCache("landmarks:" + k, await fetchLandmarks(cellBox(c)), WEEK);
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
async function stopPool(key) {
  let pool = await store.getCache("stops:" + key);
  if (!pool) { try { pool = await fetchBusStops(cellBox(cellFromKey(key))); await store.setCache("stops:" + key, pool, WEEK); } catch { pool = []; } }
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
let drawnSig = null;
async function drawTreasures() {
  // Around the player, or (no GPS right now) around today's pinned point; nothing before any fix
  if (!me && !pinsOf(dateKey(Date.now())).length) return;
  drawnSig = treasureSig();
  const list = await treasuresFor();
  treasureLayer.clearLayers();
  for (const t of list) if (!state.treasures[t.id])
    L.circleMarker([t.lat, t.lon], { radius: 6, color: "#c08a1a", weight: 2, fillColor: "#ffd166", fillOpacity: 1 }).bindTooltip(`${t.item} ved ${t.name}`).addTo(treasureLayer);
}

// ---------- Panel screens ----------
const panel = $("panel");
function showStart(note = "") {
  const b = blocked();   // Oslo: no check-in, but the area can still be chosen by hand
  panel.innerHTML = `${note ? `<p class="muted">${esc(note)}</p>` : ""}${b ? `<p class="status warn" id="unsupported">${esc(b.note)}</p>`
    : `<button class="big" id="checkin" type="button">Jeg er på bussen</button>`}
    <label class="muted regionpick">Område <select id="region"></select></label>`;
  if (!b) $("checkin").onclick = checkIn;
  refreshRegionPicker();
  $("region").onchange = e => {
    const was = blocked();
    regionChoice = e.target.value; lsSet(REGION_KEY, regionChoice === "auto" ? "" : regionChoice);
    if (!me) map.setView(region().centre, map.getZoom());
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
async function checkIn() {
  if (blocked()) { showStart(); return; }
  if (!me) { showStart("Spillet trenger posisjonen din for å se hvilken buss du er på. Tillat posisjon for siden og prøv igjen."); return; }
  try { vehicles = await fetchVehicles(codespace()); } catch { vehicles = []; }
  const list = candidates(me, vehicles, myHeading, Date.now());
  if (!list.length) { showStart("Fant ingen buss innen 80 m. Gå nærmere eller vent til bussen kjører."); return; }
  panel.innerHTML = `<div class="status">Hvilken buss er du på?</div><ul class="sheet">${list.map((c, i) =>
    `<li><button class="btn" data-i="${i}" type="button">${esc(c.vehicle.line)} mot ${esc(c.vehicle.dest)} · ${Math.round(c.distance)} m</button></li>`).join("")}</ul>
    <button class="btn" id="cancel" type="button">Avbryt</button>`;
  panel.querySelectorAll("[data-i]").forEach(b => b.onclick = () => begin(list[Number(b.dataset.i)].vehicle));
  $("cancel").onclick = () => showStart();
}
async function begin(vehicle) {
  ride = startRide(vehicle, Date.now()); hiddenGap = false; patterns = [];
  await store.setActive(ride);
  const id = ride.id, p = await patternsFor(ride);
  if (ride?.id !== id) return;   // ended while loading
  patterns = p;
  keepAwake();
  showRide();
}
const STATUS = { pending: ["Bekrefter at du er på bussen …", ""], confirmed: ["På bussen ✓", "ok"], uncertain: ["Mister bussen litt av syne …", "warn"], paused: ["Venter på sanntid …", "warn"] };
function showRide() {
  if (!ride) return;
  const key = lastEvent === "uncertain" || lastEvent === "miss" ? "uncertain" : lastEvent === "paused" ? "paused" : ride.state;
  const [text, cls] = STATUS[key] || STATUS.pending;
  panel.innerHTML = `<div class="status ${cls}">${esc(text)}</div>
    <div>${esc(ride.line)} mot ${esc(ride.dest)}</div>
    <div class="row"><button class="btn" id="zenBtn" type="button">Zen-modus</button><button class="btn" id="off" type="button">Gå av</button></div>
    ${zenNote ? `<div><b>Mens du var i zen:</b> ${esc(zenNote)}</div>` : ""}
    <p class="muted">Hold siden åpen med skjermen på under turen.</p>`;
  $("zenBtn").onclick = enterZen;
  $("off").onclick = () => { if (ride) finish(endRide(ride, Date.now(), "manual")); };
}

// ---------- Zen mode ----------
const zen = $("zen");
// Black the whole screen, including the browser's own bars where it follows theme-color (Safari does)
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')];
themeMetas.forEach(m => { m.dataset.normal = m.content; });
function showZen(on) {
  zen.hidden = !on;
  document.documentElement.classList.toggle("zen", on);
  themeMetas.forEach(m => { m.content = on ? "#000000" : m.dataset.normal; });
}
let holdTimer = null;
async function enterZen() {
  if (!ride) return;
  zenNote = null;
  ride = setZen(ride, true);
  zenStart = { samples: ride.samples.length };
  await store.setActive(ride);
  if (!ride) return;
  $("zenLine").textContent = `${ride.line} mot ${ride.dest} · zen · +25 %`;
  showZen(true);
}
async function leaveZen() {
  holdTimer = null;
  if (!ride) return;   // the ride ended during the hold
  showZen(false);
  ride = setZen(ride, false);
  const from = zenStart?.samples || 0; zenStart = null;
  await store.setActive(ride);
  if (!ride) return;
  // «Mens du var i zen: 6 strekninger, 2 nye kort, 1 skatt, +25 %» (only what counted as zen)
  const s = summarize({ ...ride, samples: ride.samples.slice(from) }, patterns);
  const stops = s.stops.filter(x => x.zen), ids = new Set(stops.map(x => x.id));
  const segs = s.segments.filter(x => x.zen).length, cards = stops.filter(x => !state.cards["stop:" + x.id]).length;
  const found = (await treasuresFor()).filter(t => !state.treasures[t.id] && ids.has(t.stopPlaceId)).length;
  if (!ride) return;
  zenNote = `${segs} ${segs === 1 ? "strekning" : "strekninger"}, ${cards} nye kort, ${found} ${found === 1 ? "skatt" : "skatter"}, +25 %`;
  showRide();
}
zen.addEventListener("pointerdown", () => { clearTimeout(holdTimer); holdTimer = setTimeout(leaveZen, 2000); });
for (const ev of ["pointerup", "pointercancel", "pointerleave"]) zen.addEventListener(ev, () => clearTimeout(holdTimer));

// ---------- Ride loop ----------
function poll() { return inflight ||= pollOnce().finally(() => { inflight = null; }); }
async function pollOnce() {
  if (!ride || ride.state === "ended") return;
  if (!patterns.length) { const id = ride.id, p = await patternsFor(ride); if (ride?.id === id) patterns = p; }   // failed at check-in: try again
  try { vehicles = await fetchVehicles(codespace()); } catch { vehicles = null; }
  if (!ride || ride.state === "ended") return;   // another poll ended the ride while we waited
  const bus = vehicles ? vehicles.find(v => v.vehicleId === ride.vehicleId) || null : null;
  // First sample after the page was hidden: the stretch passed meanwhile gets no zen bonus (spec)
  const gap = hiddenGap && ride.zen, before = ride.samples.length;
  const r = stepRide(gap ? setZen(ride, false) : ride, { now: Date.now(), me, bus, atTerminus: bus ? atTerminus(bus, patterns) : false });
  ride = gap ? setZen(r.ride, true) : r.ride; lastEvent = r.event;
  if (ride.samples.length > before) hiddenGap = false;
  if (bus) busMarker.setLatLng([bus.lat, bus.lon]).addTo(map);
  await store.setActive(ride);
  if (!ride) return;   // «Gå av» while saving
  if (ride.state === "ended") return finish(ride);
  if (zen.hidden) showRide();
}
async function finish(ended) {
  clearTimeout(holdTimer); holdTimer = null;
  zenNote = null; zenStart = null; hiddenGap = false;
  ride = null; showZen(false); await store.setActive(null); releaseAwake();
  if (ended.state !== "ended") ended = endRide(ended, Date.now(), "manual");
  if (!ended.samples.length) { showStart("Turen ble ikke bekreftet, så den gir ingen poeng."); return; }
  const pats = patterns.length ? patterns : await patternsFor(ended);   // last try if route data never came
  const summary = summarize(ended, pats);
  const newIds = summary.stops.map(s => s.id).filter(id => !state.cards["stop:" + id]);
  let counts = {}; try { counts = await fetchStopLineCounts(newIds); } catch {}
  const rarity = Object.fromEntries(Object.entries(counts).map(([id, n]) => [id, rarityFromLineCount(n)]));
  const lineStops = Object.fromEntries(pats.map(p => [p.line, p.quays.map(q => q.stopPlaceId)]));
  for (const p of [me, ended.samples.at(-1)]) if (p) prefetchLandmarks(p);   // background only: never wait on Overpass here
  const res = applyRide(state, summary, { landmarks: await cachedLandmarks([me, ...ended.samples]), treasures: await treasuresFor(ended.endedAt, ended.samples.at(-1)), rarity, lineStops });
  state = res.state;
  const { path, ...stored } = summary;   // the GPS track is never stored (privacy, R7)
  await store.saveState(state); await store.addRide(stored);
  renderHeader(); drawTreasures(); drawStretches();
  const reason = { left: "Du gikk av.", terminus: "Bussen kom til endeholdeplassen.", manual: "Du gikk av.", stale: "Siden var lukket for lenge, så turen ble avsluttet der den slapp." }[ended.endReason] || "";
  const label = e => e.type === "card" ? `Nytt kort: ${e.name}` : e.type === "landmark" ? `Landemerke: ${e.name}` : e.type === "treasure" ? `Skatt: ${e.item} ved ${e.name}`
    : e.type === "segment" ? (e.isNew ? "Ny strekning" : "Strekning kjørt igjen") : e.type === "badge" ? `Merke: ${e.name}` : `Nivå ${e.level}!`;
  panel.innerHTML = `<div class="status ok">Turen er ferdig</div><div class="muted">${esc(reason)}</div>
    <ul class="events">${res.events.map(e => `<li><span>${esc(label(e))}${e.zen ? " · zen" : ""}</span>${e.points ? `<b>+${e.points}</b>` : ""}</li>`).join("")}</ul>
    <button class="big" id="again" type="button">Jeg er på bussen</button>`;
  $("again").onclick = checkIn;
}

// ---------- Wake lock ----------
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { wakeLock = null; } }
function releaseAwake() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener("visibilitychange", () => {
  if (!ride) return;
  if (document.hidden) { hiddenGap = true; return; }   // the ride pauses; no zen bonus for this part
  keepAwake(); poll();
});

// ---------- Header ----------
function renderHeader() {
  const lv = level(state.xp), lo = 50 * (lv - 1) ** 2, hi = 50 * lv ** 2;
  $("lvl").textContent = `Nivå ${lv}`;
  $("xp").style.width = `${Math.round(100 * (state.xp - lo) / (hi - lo))}%`;
}

// ---------- Stretches on the map ----------
const stretchLayer = L.layerGroup().addTo(map);
async function drawStretches() {
  stretchLayer.clearLayers();
  const now = Date.now(), seen = new Set();
  for (const r of await store.listRides()) for (const sg of r.segments) {
    if (seen.has(sg.key)) continue; seen.add(sg.key);
    const a = r.stops.find(s => s.id === sg.a), b = r.stops.find(s => s.id === sg.b);
    if (!a || !b) continue;
    const n = strength(state, sg.key, now);
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: "#1f7a4d", weight: 3 + Math.min(6, n), opacity: n ? 0.85 : 0.25, className: "stretch" }).addTo(stretchLayer);
  }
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
      coll.innerHTML = rows.length ? rows.map(r => `<div class="card"><span>${esc(r.line)}: ${esc(r.a)} – ${esc(r.b)} · ${r.n} turer siste 14 dager</span></div>`).join("") : empty("Ingen strekninger ennå.");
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
renderHeader(); drawTreasures(); drawStretches();
const expired = ride && ride.state !== "ended" ? expireIfStale(ride, Date.now()) : null;
if (expired?.state === "ended") finish(expired);   // left for over 10 min: score it as it was, then clear
else if (ride && ride.state !== "ended") {
  if (ride.zen) { ride = setZen(ride, false); await store.setActive(ride); }   // overlay is not showing after a reload
  patterns = await patternsFor(ride);
  keepAwake(); showRide();
} else showStart();
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
window.__jakt = { poll, state: () => state, ride: () => ride, store, dropGps: () => { me = null; } };   // dropGps: tests only
