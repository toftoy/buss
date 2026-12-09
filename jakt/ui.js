// Screens and wiring for Bussjakt.
import { fetchVehicles, fetchPatterns, fetchBusStops, fetchLandmarks, fetchStopLineCounts, BERGEN_BBOX } from "./data.js";
import { candidates, startRide, stepRide, endRide, setZen, atTerminus, summarize } from "./ride.js";
import { emptyState, dateKey, dailyTreasures, applyRide, level, rarityFromLineCount, badgeName, strength, BADGES } from "./game.js";
import { openStore } from "./store.js";

const POLL_MS = Number(new URLSearchParams(location.search).get("poll")) || 10000;
const WEEK = 7 * 86400000;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const store = await openStore();
let state = (await store.getState()) || emptyState();
let ride = await store.getActive();
let patterns = [];          // patterns of the ride's line
let me = null, myHeading = null, vehicles = [], lastEvent = null, zenStart = null, wakeLock = null, zenNote = null, inflight = null;

// ---------- Map ----------
const map = L.map("map", { zoomControl: false }).setView([60.392, 5.324], 14);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
const meMarker = L.circleMarker([0, 0], { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 });
const busMarker = L.circleMarker([0, 0], { radius: 10, color: "#fff", weight: 3, fillColor: "#1f7a4d", fillOpacity: 1 });
const treasureLayer = L.layerGroup().addTo(map);

// ---------- Location ----------
if ("geolocation" in navigator) navigator.geolocation.watchPosition(p => {
  const next = { lat: p.coords.latitude, lon: p.coords.longitude };
  if (typeof p.coords.heading === "number" && !isNaN(p.coords.heading)) myHeading = p.coords.heading;
  me = next; meMarker.setLatLng([me.lat, me.lon]).addTo(map);
}, () => { me = null; }, { enableHighAccuracy: true, maximumAge: 5000 });

// ---------- Daily treasures and landmarks (cached) ----------
async function treasuresToday() {
  let pool = await store.getCache("stops");
  if (!pool) { try { pool = await fetchBusStops(BERGEN_BBOX); await store.setCache("stops", pool, WEEK); } catch { pool = []; } }
  return dailyTreasures(dateKey(Date.now()), pool);
}
async function landmarks() {
  let l = await store.getCache("landmarks");
  if (!l) { try { l = await fetchLandmarks(BERGEN_BBOX); await store.setCache("landmarks", l, WEEK); } catch { l = []; } }
  return l;
}
async function drawTreasures() {
  treasureLayer.clearLayers();
  for (const t of await treasuresToday()) if (!state.treasures[t.id])
    L.circleMarker([t.lat, t.lon], { radius: 6, color: "#c08a1a", weight: 2, fillColor: "#ffd166", fillOpacity: 1 }).bindTooltip(`${t.item} ved ${t.name}`).addTo(treasureLayer);
}

// ---------- Panel screens ----------
const panel = $("panel");
function showStart(note = "") {
  panel.innerHTML = `${note ? `<p class="muted">${esc(note)}</p>` : ""}<button class="big" id="checkin" type="button">Jeg er på bussen</button>`;
  $("checkin").onclick = checkIn;
}
async function checkIn() {
  if (!me) { showStart("Spillet trenger posisjonen din for å se hvilken buss du er på. Tillat posisjon for siden og prøv igjen."); return; }
  try { vehicles = await fetchVehicles(); } catch { vehicles = []; }
  const list = candidates(me, vehicles, myHeading);
  if (!list.length) { showStart("Fant ingen buss innen 80 m. Gå nærmere eller vent til bussen kjører."); return; }
  panel.innerHTML = `<div class="status">Hvilken buss er du på?</div><ul class="sheet">${list.map((c, i) =>
    `<li><button class="btn" data-i="${i}" type="button">${esc(c.vehicle.line)} mot ${esc(c.vehicle.dest)} · ${Math.round(c.distance)} m</button></li>`).join("")}</ul>
    <button class="btn" id="cancel" type="button">Avbryt</button>`;
  panel.querySelectorAll("[data-i]").forEach(b => b.onclick = () => begin(list[Number(b.dataset.i)].vehicle));
  $("cancel").onclick = () => showStart();
}
async function begin(vehicle) {
  ride = startRide(vehicle, Date.now());
  await store.setActive(ride);
  try { patterns = await fetchPatterns(vehicle.lineRef || `SKY:Line:${vehicle.line}`); } catch { patterns = []; }
  keepAwake();
  showRide();
}
const STATUS = { pending: ["Bekrefter at du er på bussen …", ""], confirmed: ["På bussen ✓", "ok"], uncertain: ["Mister bussen litt av syne …", "warn"], paused: ["Venter på sanntid …", "warn"] };
function showRide() {
  const key = lastEvent === "uncertain" || lastEvent === "miss" ? "uncertain" : lastEvent === "paused" ? "paused" : ride.state;
  const [text, cls] = STATUS[key] || STATUS.pending;
  panel.innerHTML = `<div class="status ${cls}">${esc(text)}</div>
    <div>${esc(ride.line)} mot ${esc(ride.dest)}</div>
    <div class="row"><button class="btn" id="zenBtn" type="button">Zen-modus</button><button class="btn" id="off" type="button">Gå av</button></div>
    ${zenNote ? `<div><b>Mens du var i zen:</b> ${esc(zenNote)}</div>` : ""}
    <p class="muted">Hold siden åpen med skjermen på under turen.</p>`;
  $("zenBtn").onclick = enterZen;
  $("off").onclick = () => finish(endRide(ride, Date.now(), "manual"));
}

// ---------- Zen mode ----------
const zen = $("zen");
let holdTimer = null;
async function enterZen() {
  zenNote = null;
  ride = setZen(ride, true); await store.setActive(ride);
  zenStart = { samples: ride.samples.length };
  $("zenLine").textContent = `${ride.line} mot ${ride.dest} · zen · +25 %`;
  zen.hidden = false;
}
async function leaveZen() {
  zen.hidden = true;
  ride = setZen(ride, false); await store.setActive(ride);
  const s = summarize({ ...ride, samples: ride.samples.slice(zenStart?.samples || 0) }, patterns);
  zenStart = null;
  zenNote = `${s.segments.length} strekninger, ${s.stops.length} stopp, +25 %`;
  showRide();
}
zen.addEventListener("pointerdown", () => { clearTimeout(holdTimer); holdTimer = setTimeout(leaveZen, 2000); });
for (const ev of ["pointerup", "pointercancel", "pointerleave"]) zen.addEventListener(ev, () => clearTimeout(holdTimer));

// ---------- Ride loop ----------
function poll() { return inflight ||= pollOnce().finally(() => { inflight = null; }); }
async function pollOnce() {
  if (!ride || ride.state === "ended") return;
  try { vehicles = await fetchVehicles(); } catch { vehicles = null; }
  if (!ride || ride.state === "ended") return;   // another poll ended the ride while we waited
  const bus = vehicles ? vehicles.find(v => v.vehicleId === ride.vehicleId) || null : null;
  const r = stepRide(ride, { now: Date.now(), me, bus, atTerminus: bus ? atTerminus(bus, patterns) : false });
  ride = r.ride; lastEvent = r.event;
  if (bus) busMarker.setLatLng([bus.lat, bus.lon]).addTo(map);
  await store.setActive(ride);
  if (ride.state === "ended") return finish(ride);
  if (zen.hidden) showRide();
}
async function finish(ended) {
  zenNote = null;
  ride = null; zen.hidden = true; await store.setActive(null); releaseAwake();
  if (ended.state !== "ended") ended = endRide(ended, Date.now(), "manual");
  if (!ended.samples.length) { showStart("Turen ble ikke bekreftet, så den gir ingen poeng."); return; }
  const summary = summarize(ended, patterns);
  const newIds = summary.stops.map(s => s.id).filter(id => !state.cards["stop:" + id]);
  let counts = {}; try { counts = await fetchStopLineCounts(newIds); } catch {}
  const rarity = Object.fromEntries(Object.entries(counts).map(([id, n]) => [id, rarityFromLineCount(n)]));
  const lineStops = Object.fromEntries(patterns.map(p => [p.line, p.quays.map(q => q.stopPlaceId)]));
  const res = applyRide(state, summary, { landmarks: await landmarks(), treasures: await treasuresToday(), rarity, lineStops });
  state = res.state;
  await store.saveState(state); await store.addRide({ ...summary, path: undefined });
  renderHeader(); drawTreasures(); drawStretches();
  const reason = { left: "Du gikk av.", terminus: "Bussen kom til endeholdeplassen.", manual: "Du gikk av." }[ended.endReason] || "";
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
document.addEventListener("visibilitychange", () => { if (!document.hidden && ride) { keepAwake(); poll(); } });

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
      const list = await treasuresToday();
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
if (ride && ride.state !== "ended") {
  if (ride.zen) { ride = setZen(ride, false); await store.setActive(ride); }   // overlay is not showing after a reload
  try { patterns = await fetchPatterns(`SKY:Line:${ride.line}`); } catch { patterns = []; }
  keepAwake(); showRide();
} else showStart();
setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
window.__jakt = { poll, state: () => state, ride: () => ride };
