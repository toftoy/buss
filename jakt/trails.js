// The other buses as light trails during a ride («sporild»): each one's last few positions, from the
// vehicle list the ride's poll fetches anyway (no requests of its own). Pure: no screen, no network.
import { dist } from "./geo.js";

export const TRAILS = {
  MAX_AGE_MS: 3 * 60000,   // a trail shows the last ~3 min
  MAX_PTS: 18,             // and at most this many positions
  NEAR_M: 4000,            // only buses within ~4 km of the ride's bus (or in view)
  SAME_M: 4,               // a bus that has not moved: its last point is refreshed, not repeated
  BREAK_M: 400             // a jump longer than this between two polls is not drawn as a line: the trail breaks there
};
// A colour per line (the feed has no line colours): the same line always gets the same one. Only cool,
// luminous hues (cyan, sky blue, indigo, violet, teal), so a trail never clashes with the warm land, the
// roads, Bybanen's rose or the gold coins: the edge of a white-cored streak by day, the glow at night
export const HUES = ["#1ec8e6", "#3a9dff", "#5f6dff", "#9161ff", "#14b8a6", "#38bdf8", "#7c5cf0", "#22b8c8"];
export function trailColour(line) {
  let h = 0;
  for (const ch of String(line || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

// trails: Map vehicleId → { line, dest, pts: [{ lat, lon, t }] } (oldest first). Returns a new map.
//  - vehicles null (the poll failed): nothing changes but the age pruning
//  - a bus missing from a list that did arrive is gone: its trail is dropped
//  - skip: the ride's own bus; near(p): whether a position is close enough to be drawn
export function stepTrails(trails, vehicles, now, { skip = null, near = () => true, maxAgeMs = TRAILS.MAX_AGE_MS, maxPts = TRAILS.MAX_PTS } = {}) {
  const out = new Map();
  const prune = pts => { const keep = pts.filter(p => now - p.t <= maxAgeMs); return keep.slice(Math.max(0, keep.length - maxPts)); };
  if (!vehicles) {
    for (const [id, tr] of trails) { const pts = prune(tr.pts); if (pts.length) out.set(id, { ...tr, pts }); }
    return out;
  }
  for (const v of vehicles) {
    if (!v?.vehicleId || v.vehicleId === skip || !Number.isFinite(v.lat) || !Number.isFinite(v.lon)) continue;
    if (!near(v)) continue;
    const t = Math.min(now, Number.isFinite(v.updated) ? v.updated : now);
    const prev = trails.get(v.vehicleId)?.pts || [], last = prev.at(-1);
    let pts;
    if (last && dist(last, v) < TRAILS.SAME_M) pts = [...prev.slice(0, -1), { lat: last.lat, lon: last.lon, t: Math.max(last.t, t) }];
    else if (last && t < last.t) pts = prev;   // an older report than we have: ignore it
    else pts = [...prev, { lat: v.lat, lon: v.lon, t }];
    pts = prune(pts);
    if (pts.length) out.set(v.vehicleId, { line: v.line, dest: v.dest, bearing: Number.isFinite(v.bearing) ? v.bearing : null, pts });
  }
  return out;
}
// Whether a bus is close enough to draw: within NEAR_M of the ride's bus, or inside the view's bounds
export const nearTo = (centre, bounds = null, m = TRAILS.NEAR_M) => p =>
  (!!centre && dist(centre, p) <= m) || (!!bounds && p.lat >= bounds.minLat && p.lat <= bounds.maxLat && p.lon >= bounds.minLon && p.lon <= bounds.maxLon);

// GeoJSON for the map: each bus's trail as one line (oldest point first) to be drawn as a smoothed,
// tapering streak, with the opacity of its tail `a0` and its head `a1` by age; a jump of more than
// BREAK_M between two polls breaks it into separate lines (no straight line across town). A glowing
// head per bus with { line, dest, c, b } (b: the feed's bearing, degrees, or null). Only buses that have moved (two points or more: a bus that
// stands still keeps one): no glowing dots for parked buses.
export function trailFeatures(trails, now, maxAgeMs = TRAILS.MAX_AGE_MS) {
  const lines = [], heads = [];
  const alpha = p => Math.round(Math.max(0.08, 1 - Math.max(0, Math.min(1, (now - p.t) / maxAgeMs))) * 100) / 100;
  for (const [id, tr] of trails) {
    const c = trailColour(tr.line), n = tr.pts.length;
    if (n < 2) continue;
    let run = [tr.pts[0]];
    const flush = () => {
      if (run.length >= 2) lines.push({ type: "Feature", properties: { id, c, a0: Math.min(alpha(run[0]), 0.35), a1: alpha(run.at(-1)) },
        geometry: { type: "LineString", coordinates: run.map(p => [p.lon, p.lat]) } });
    };
    for (let i = 1; i < n; i++) {
      if (dist(tr.pts[i - 1], tr.pts[i]) > TRAILS.BREAK_M) { flush(); run = []; }
      run.push(tr.pts[i]);
    }
    flush();
    const h = tr.pts.at(-1);
    heads.push({ type: "Feature", properties: { id, line: tr.line, dest: tr.dest || "", c, b: Number.isFinite(tr.bearing) ? tr.bearing : null }, geometry: { type: "Point", coordinates: [h.lon, h.lat] } });
  }
  return { lines: { type: "FeatureCollection", features: lines }, heads: { type: "FeatureCollection", features: heads } };
}
// Changes when what trailFeatures draws changes (so the map is not handed the same trails again)
export const trailSig = trails => [...trails].filter(([, t]) => t.pts.length >= 2).map(([id, t]) => `${id}:${t.pts.length}:${t.pts[0].t}:${t.pts.at(-1).t}`).join();

// A trail on screen: a centripetal Catmull-Rom curve through the projected points [[x, y], …] (through
// every point, no corners cut short, no overshoot or loops), as points about 6 px apart
export function streak(p) {
  if (p.length < 3) return p;
  const out = [p[0]], d = (a, b) => Math.sqrt(Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1])));
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(p.length - 1, i + 2)];
    const t01 = d(p0, p1), t12 = d(p1, p2), t23 = d(p2, p3);
    // tangents (Barry–Goldman, centripetal), as cubic Bézier controls
    const m1 = [0, 1].map(k => (p2[k] - p1[k]) + t12 * ((p1[k] - p0[k]) / t01 - (p2[k] - p0[k]) / (t01 + t12)));
    const m2 = [0, 1].map(k => (p2[k] - p1[k]) + t12 * ((p3[k] - p2[k]) / t23 - (p3[k] - p1[k]) / (t12 + t23)));
    const c1 = [p1[0] + m1[0] / 3, p1[1] + m1[1] / 3], c2 = [p2[0] - m2[0] / 3, p2[1] - m2[1] / 3];
    const n = Math.max(2, Math.min(48, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 6)));
    for (let j = 1; j <= n; j++) {
      const t = j / n, u = 1 - t;
      out.push([0, 1].map(k => u * u * u * p1[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p2[k]));
    }
  }
  return out;
}
