// Live score during a ride: a dry run of the final scoring (summarize → applyRide) on what the ride
// has recorded so far, plus where on the route the bus is. Pure: nothing is stored, nothing is fetched.
import { summarize, fitPattern } from "./ride.js";
import { applyRide, level, LANDMARK_M, queueTime } from "./game.js";
import { dist, fromXY, pointAt, project } from "./geo.js";

const NEAR_M = 30;   // a stop counts as passed 30 m before it (as in summarize)

export const rideKm = samples => { let m = 0; for (let i = 1; i < samples.length; i++) m += dist(samples[i - 1], samples[i]); return m / 1000; };

// The route between d0 and d1 metres along pattern p, as [[lat, lon], …]
export function routeSlice(p, d0, d1) {
  if (!(d1 > d0)) return [];
  const ll = q => [q.lat, q.lon], out = [ll(pointAt(p.xy, p.cum, d0, p.origin))];
  for (let i = 0; i < p.xy.length; i++) if (p.cum[i] > d0 && p.cum[i] < d1) out.push(ll(fromXY(p.xy[i], p.origin)));
  out.push(ll(pointAt(p.xy, p.cum, d1, p.origin)));
  return out;
}

// Where the bus is on the fitted pattern: the part ridden, the rest, the stops still to come
export function progressOf(fit) {
  if (!fit) return null;
  const { p, pr } = fit, ds = pr.map(x => x.d), forward = ds.at(-1) >= ds[0];
  const lo = Math.min(...ds), hi = Math.max(...ds), end = p.cum.at(-1);
  const upcoming = forward ? p.quays.filter(q => q.d > hi + NEAR_M) : p.quays.filter(q => q.d < lo - NEAR_M).reverse();
  return { pattern: p, forward, ridden: routeSlice(p, lo, hi), ahead: forward ? routeSlice(p, hi, end) : routeSlice(p, 0, lo), upcoming, next: upcoming[0] || null };
}

// The provisional result: exactly what finishing the ride now would score, with the same context.
// `now` stands in for the ride's end time (used for the day, streaks and the night badge).
// It runs every poll, so two things are kept cheap without changing the result: a sample's projection
// on a pattern is computed once (samples never change once recorded), and landmarks far outside the
// ride's bounding box are left out before applyRide measures every sample against them.
const projections = new WeakMap();   // pattern → WeakMap(sample → projection)
function projectOnce(s, p) {
  let m = projections.get(p); if (!m) projections.set(p, m = new WeakMap());
  let r = m.get(s); if (!r) m.set(s, r = project(s, p.xy, p.cum, p.origin));
  return r;
}
export function nearBox(points, list, marginM) {
  if (!points.length || !list?.length) return [];
  const dLat = marginM / 111000 * 1.5, lats = points.map(p => p.lat), lons = points.map(p => p.lon);
  const minLat = Math.min(...lats) - dLat, maxLat = Math.max(...lats) + dLat, poleward = Math.max(Math.abs(minLat), Math.abs(maxLat));
  const dLon = dLat / Math.max(0.05, Math.cos(poleward * Math.PI / 180)), minLon = Math.min(...lons) - dLon, maxLon = Math.max(...lons) + dLon;
  return list.filter(l => l.lat >= minLat && l.lat <= maxLat && l.lon >= minLon && l.lon <= maxLon);
}
// Card rarity comes from one request per ride. `rarity` says where it stands:
//   "ready"   — known: the result is exactly the final one
//   "pending" — not here yet: stop cards are shown without rarity and give no points yet (they are
//               counted once it arrives; their toasts are not repeated)
//   "failed"  — never came: stop cards count as common, so the points are a lower bound (`atLeast`)
export function liveScore(state, ride, patterns, ctx = {}, now = ride.endedAt ?? ride.lastStepAt ?? ride.startedAt, { rarity = "ready" } = {}) {
  const fit = fitPattern(ride.samples, patterns, projectOnce);
  const summary = summarize({ ...ride, endedAt: ride.endedAt ?? now }, patterns, fit);
  const cx = { ...ctx, landmarks: nearBox(summary.path, ctx.landmarks, LANDMARK_M), ...(rarity === "ready" ? {} : { rarity: {} }) };
  const res = ride.samples.length ? applyRide(state, summary, cx) : { state, events: [] };   // unconfirmed: no points (as finish)
  let events = res.events, xp = res.state.xp;
  if (rarity !== "ready") {
    events = events.filter(e => e.type !== "level").map(e => e.type !== "card" ? e : { ...e, rarity: null, points: rarity === "pending" ? 0 : e.points });
    xp = state.xp + events.reduce((a, e) => a + (e.points || 0), 0);
    if (level(xp) > level(state.xp)) events.push({ type: "level", id: "level", level: level(xp), points: 0 });
  }
  const of = t => events.filter(e => e.type === t);
  return {
    summary, events, xp, points: xp - state.xp, atLeast: rarity === "failed" && of("card").length > 0,
    stops: summary.stops.length, cards: of("card").length + of("landmark").length, treasures: of("treasure").length,
    zenPoints: events.filter(e => e.zen).reduce((a, e) => a + e.points, 0),
    km: rideKm(ride.samples), progress: progressOf(fit),
    queueing: queueTime(summary.path, summary.stops, ctx.tunnels).now   // the bus crawls in a queue right now: the HUD says it pays
  };
}

// Keys that tell events apart between polls (a stretch ridden twice in one ride gives two events)
export function eventKeys(events) {
  const n = new Map();
  return events.map(e => { const k = `${e.type}:${e.id}`, i = n.get(k) || 0; n.set(k, i + 1); return `${k}#${i}`; });
}
// Events of `next` that were not in `prev` (both lists of events)
export function newEvents(prev, next) {
  const had = new Set(eventKeys(prev));
  return eventKeys(next).map((k, i) => had.has(k) ? null : next[i]).filter(Boolean);
}

// What is worth a toast during the ride: each stop passed (new card or one already owned), landmarks,
// treasures, new stretches and a level-up. Repeat stretches (+1) and badges wait for the ride's end.
export function toastables(live) {
  const cards = new Map(live.events.filter(e => e.type === "card").map(e => [e.id, e]));
  return [
    ...live.summary.stops.map(s => cards.get("stop:" + s.id) || { type: "stop", id: s.id, name: s.name, zen: s.zen, points: 0 }),
    ...live.events.filter(e => e.type === "boarding" || e.type === "landmark" || e.type === "treasure" || (e.type === "segment" && e.isNew) || e.type === "level")
  ];
}
// Toasts to show now: toastables not shown before. `seen` is a Set of keys, returned updated (a new Set).
export function freshToasts(seen, live) {
  const list = toastables(live), keys = eventKeys(list), out = [], next = new Set(seen);
  keys.forEach((k, i) => { if (!next.has(k)) { next.add(k); out.push(list[i]); } });
  return { toasts: out, seen: next };
}

const RARITY = { rare: "sjelden", uncommon: "uvanlig" };
// Toast text: { title, sub, points }
export function toastText(e) {
  const zen = e.zen ? " · zen" : "";
  switch (e.type) {
    case "card": return { title: e.name, sub: `Nytt kort${RARITY[e.rarity] ? ` (${RARITY[e.rarity]})` : ""}${zen}`, points: e.points };   // rarity null: not known yet
    case "stop": return { title: e.name, sub: "Passert · har kortet fra før", points: 0 };
    case "landmark": return { title: e.name, sub: `Landemerke${zen}`, points: e.points };
    case "treasure": return { title: "Skatt!", sub: `${e.item} ved ${e.name}${zen}`, points: e.points };
    case "segment": return { title: "Ny strekning", sub: e.zen ? "zen" : "", points: e.points };
    case "boarding": return { title: "Påstigning!", sub: `Linje ${e.line} · poengene teller fra nå`, points: e.points };
    case "level": return { title: `Nivå ${e.level}!`, sub: "innen rekkevidde – låses inn når du går av", points: 0 };
    default: return { title: e.name || e.type, sub: "", points: e.points || 0 };
  }
}

// What a zen stretch earned: events new since zen started that count as zen
export function zenRecap(before, after) {
  const z = newEvents(before, after).filter(e => e.zen);
  const n = t => z.filter(e => t.includes(e.type)).length;
  return { segments: n(["segment"]), cards: n(["card", "landmark"]), treasures: n(["treasure"]), points: z.reduce((a, e) => a + e.points, 0) };
}
// «Mens du var i zen: …» for the stretch from sample `from` on — the same numbers the final scoring gives
export function zenNote(state, ride, from, patterns, ctx = {}, now, opts) {
  const before = liveScore(state, { ...ride, samples: ride.samples.slice(0, from) }, patterns, ctx, now, opts);
  return zenRecap(before.events, liveScore(state, ride, patterns, ctx, now, opts).events);
}
// «1 nytt kort», «2 nye kort»; `num` can wrap the number (the HUD makes it bold)
export const plural = (n, one, many, num = String) => `${num(n)} ${n === 1 ? one : many}`;
export const zenNoteText = r => `${plural(r.segments, "strekning", "strekninger")}, ${plural(r.cards, "nytt kort", "nye kort")}, ${plural(r.treasures, "skatt", "skatter")}, +${r.points} poeng med +25 %`;

// White or black text on a line colour (#rrggbb), whichever contrasts more (WCAG relative luminance)
export function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return "#fff";
  const ch = i => { const c = parseInt(m[1].slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
  return L > 0.179 ? "#000" : "#fff";
}

// Header XP bar: stored XP, and the provisional XP as a ghost on top (full when the ride levels up)
export function xpBar(xp, provisional = xp) {
  const lv = level(xp), lo = 50 * (lv - 1) ** 2, hi = 50 * lv ** 2, f = x => Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return { level: lv, levelAfter: level(provisional), stored: f(xp), ghost: level(provisional) > lv ? 1 : f(provisional) };
}

// Before confirmation: how far along (0–1), and the two numbers shown
export function confirmProgress(ride, RIDE) {
  const m = Math.min(ride.followM, RIDE.CONFIRM_MOVE_M), s = Math.min(ride.followMs, RIDE.CONFIRM_MS);
  return { m: Math.round(m), mOf: RIDE.CONFIRM_MOVE_M, s: Math.round(s / 1000), sOf: RIDE.CONFIRM_MS / 1000, f: Math.min(m / RIDE.CONFIRM_MOVE_M, s / RIDE.CONFIRM_MS) };
}
