// Game rules: turns ride summaries into cards, treasures, stretches, badges and points.
// Pure: no screen, no network, no storage.
import { dist } from "./geo.js";
import { nearTunnel } from "./tunnels.js";

export const POINTS = { stop: 10, landmark: 25, treasure: 30, newSegment: 5, segment: 1, boarding: 5, distance: 1 };
// Points from boarding (the steps before the bus is confirmed count once it is; ride.js keeps them aside), then one per DISTANCE_STEP_M the bus drives with
// the player on it, so the counter keeps ticking on a stretch ridden many times. A jump longer than
// DISTANCE_JUMP_M between two samples (a glitch in the feed) is not counted; a tunnel's ~4 km is.
export const DISTANCE_STEP_M = 100, DISTANCE_JUMP_M = 6000;
// Queue: time on the bus while it crawls (under 2 m/s) away from stops and tunnels gives one point per
// 20 s, so a jam pays too. Standing at a stop is not queue; in a tunnel the bus's position freezes, so
// that isn't either. One standstill counts at most 5 min (some buses report one position for half an hour),
// and a gap of over a minute between samples (page hidden, no feed) counts nothing.
export const QUEUE = { MAX_MPS: 2, STEP_S: 20, STOP_M: 40, RUN_MAX_S: 300, GAP_MAX_S: 60 };
// Queue seconds along the path, split by zen, and whether the latest step was queue (for the HUD)
export function queueTime(path, stops = [], tunnels = []) {
  const out = { plain: 0, zen: 0, now: false };
  let run = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], dt = (b.t - a.t) / 1000;
    out.now = false;
    if (!(dt > 0) || dt > QUEUE.GAP_MAX_S) { run = 0; continue; }
    if (dist(a, b) / dt >= QUEUE.MAX_MPS) { run = 0; continue; }
    if (stops.some(s => dist(s, a) <= QUEUE.STOP_M && dist(s, b) <= QUEUE.STOP_M)) continue;   // a stop: not queue, not a break either
    if (nearTunnel(b, tunnels)) continue;
    const s = Math.min(dt, Math.max(0, QUEUE.RUN_MAX_S - run));
    run += dt;
    if (s > 0) { out[b.zen ? "zen" : "plain"] += s; out.now = true; }
  }
  return out;
}
export const RARITY_MULT = { common: 1, uncommon: 2, rare: 3 };
export const ZEN_BONUS = 1.25;
export const LANDMARK_M = 300;
export const STRENGTH_DAYS = 14;
export const TREASURE_COUNT = 15;
export const ITEMS = ["måke", "regnjakke", "skillingsbolle", "paraply", "fiskekake"];
const DAY = 86400000, CHAIN_GAP_MS = 20 * 60000;
export const BADGES = {
  "first-ride": "Første tur",
  "tunnel": "Gjennom fjellet",
  "zen-ride": "Skjermfri",
  "lines-5": "Fem linjer",
  "night": "Nattbuss",
  "streak-7": "Sju dager på rad",
  "transfers-3": "Tre busser på én tur",
  "rail": "Skinner"
};
export const badgeName = id => BADGES[id] || (id.startsWith("line:") ? `Alle stopp på linje ${id.slice(5)}` : id);

export const emptyState = () => ({ version: 1, xp: 0, rides: 0, cards: {}, treasures: {}, segments: {}, badges: {}, rideDays: [], linesRidden: {}, lastRideEnd: null, chain: 0 });
export const dateKey = ms => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(new Date(ms));
const osloHour = ms => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Oslo", hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));
export const level = xp => Math.floor(Math.sqrt(xp / 50)) + 1;
export const rarityFromLineCount = n => n <= 1 ? "rare" : n <= 5 ? "uncommon" : "common";

// Seeded random so every player gets the same treasures on the same day
function seeded(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
export function dailyTreasures(day, stopPool, count = TREASURE_COUNT) {
  const pool = [...stopPool].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rnd = seeded("jakt:" + day), out = [];
  while (out.length < Math.min(count, pool.length)) {
    const s = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
    out.push({ id: `${day}:${s.id}`, stopPlaceId: s.id, name: s.name, lat: s.lat, lon: s.lon, item: ITEMS[Math.floor(rnd() * ITEMS.length)] });
  }
  return out;
}

export const strength = (state, key, now) => (state.segments[key] || []).filter(t => now - t <= STRENGTH_DAYS * DAY).length;
export const lineOwned = (state, keys, now) => keys.length > 0 && keys.every(k => strength(state, k, now) > 0);

export function applyRide(prev, summary, ctx = {}) {
  const { landmarks = [], treasures = [], rarity = {}, lineStops = {}, tunnels = [] } = ctx;
  const state = structuredClone(prev), events = [], now = summary.endedAt;
  const pts = (base, zen) => Math.round(base * (zen ? ZEN_BONUS : 1));
  const levelBefore = level(state.xp);
  state.rides++;
  state.linesRidden[summary.line] = (state.linesRidden[summary.line] || 0) + 1;
  const day = dateKey(now);
  if (!state.rideDays.includes(day)) state.rideDays.push(day);
  state.chain = state.lastRideEnd != null && summary.startedAt - state.lastRideEnd <= CHAIN_GAP_MS ? state.chain + 1 : 1;
  state.lastRideEnd = now;

  events.push({ type: "boarding", id: "boarding", line: summary.line, zen: !!summary.path[0]?.zen, points: POINTS.boarding });
  // distance: zen metres count ZEN_BONUS times; two events so the zen part shows as zen
  const m = { plain: 0, zen: 0 };
  for (let i = 1; i < summary.path.length; i++) {
    const d = dist(summary.path[i - 1], summary.path[i]);
    if (d <= DISTANCE_JUMP_M) m[summary.path[i].zen ? "zen" : "plain"] += d;
  }
  const plainPts = Math.floor(m.plain / DISTANCE_STEP_M) * POINTS.distance;
  const zenPts = Math.floor((m.plain + m.zen * ZEN_BONUS) / DISTANCE_STEP_M) * POINTS.distance - plainPts;
  if (plainPts > 0) events.push({ type: "distance", id: "distance", metres: Math.round(m.plain), zen: false, points: plainPts });
  if (zenPts > 0) events.push({ type: "distance", id: "distance:zen", metres: Math.round(m.zen), zen: true, points: zenPts });
  const q = queueTime(summary.path, summary.stops, tunnels);
  const qPlain = Math.floor(q.plain / QUEUE.STEP_S), qZen = Math.floor((q.plain + q.zen * ZEN_BONUS) / QUEUE.STEP_S) - qPlain;
  if (qPlain > 0) events.push({ type: "queue", id: "queue", seconds: Math.round(q.plain), zen: false, points: qPlain });
  if (qZen > 0) events.push({ type: "queue", id: "queue:zen", seconds: Math.round(q.zen), zen: true, points: qZen });
  for (const s of summary.stops) {
    const id = "stop:" + s.id;
    if (state.cards[id]) continue;
    const r = rarity[s.id] || "common";
    state.cards[id] = { type: "stop", name: s.name, rarity: r, at: now };
    events.push({ type: "card", id, name: s.name, rarity: r, zen: s.zen, points: pts(POINTS.stop * RARITY_MULT[r], s.zen) });
  }
  for (const l of landmarks) {
    const id = "landmark:" + l.id;
    if (state.cards[id]) continue;
    const near = summary.path.find(p => dist(p, l) <= LANDMARK_M);
    if (!near) continue;
    state.cards[id] = { type: "landmark", name: l.name, rarity: "rare", at: now };
    events.push({ type: "landmark", id, name: l.name, zen: near.zen, points: pts(POINTS.landmark, near.zen) });
  }
  const passed = new Map(summary.stops.map(s => [s.id, s]));
  for (const t of treasures) {
    if (state.treasures[t.id] || !passed.has(t.stopPlaceId)) continue;
    const zen = passed.get(t.stopPlaceId).zen;
    state.treasures[t.id] = { item: t.item, name: t.name, at: now };
    events.push({ type: "treasure", id: t.id, name: t.name, item: t.item, zen, points: pts(POINTS.treasure, zen) });
  }
  for (const sg of summary.segments) {
    const isNew = !(state.segments[sg.key] || []).length;
    state.segments[sg.key] = [...(state.segments[sg.key] || []), now];
    events.push({ type: "segment", id: sg.key, isNew, zen: sg.zen, points: pts(isNew ? POINTS.newSegment : POINTS.segment, sg.zen) });
  }
  const earn = id => { if (!state.badges[id]) { state.badges[id] = now; events.push({ type: "badge", id, name: badgeName(id), points: 0 }); } };
  earn("first-ride");
  if (summary.tunnelPassages > 0) earn("tunnel");
  if (summary.allZen) earn("zen-ride");
  if (summary.mode === "tram" || summary.mode === "metro") earn("rail");   // the first ride on Bybanen, trikk or T-bane
  if (Object.keys(state.linesRidden).length >= 5) earn("lines-5");
  const h = osloHour(now); if (h >= 0 && h < 5) earn("night");
  if (state.chain >= 3) earn("transfers-3");
  const days = [...state.rideDays].sort();
  let run = 1;
  for (let i = 1; i < days.length; i++) { run = Date.parse(days[i]) - Date.parse(days[i - 1]) === DAY ? run + 1 : 1; if (run >= 7) earn("streak-7"); }
  for (const [line, ids] of Object.entries(lineStops)) if (ids.length && ids.every(id => state.cards["stop:" + id])) earn("line:" + line);

  state.xp += events.reduce((a, e) => a + (e.points || 0), 0);
  if (level(state.xp) > levelBefore) events.push({ type: "level", id: "level", level: level(state.xp), points: 0 });
  return { state, events };
}
