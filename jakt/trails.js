// The other buses as light trails during a ride («sporild»): each one's last few positions, from the
// vehicle list the ride's poll fetches anyway (no requests of its own). Pure: no screen, no network.
import { dist } from "./geo.js";

export const TRAILS = {
  MAX_AGE_MS: 3 * 60000,   // a trail shows the last ~3 min
  MAX_PTS: 18,             // and at most this many positions
  NEAR_M: 4000,            // only buses within ~4 km of the ride's bus (or in view)
  SAME_M: 4                // a bus that has not moved: its last point is refreshed, not repeated
};
// A soft colour per line (the feed has no line colours): the same line always gets the same one
const HUES = ["#ffd27a", "#7fd6ff", "#ff9bb3", "#a9f08a", "#c9a7ff", "#ffb470"];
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
    if (pts.length) out.set(v.vehicleId, { line: v.line, dest: v.dest, pts });
  }
  return out;
}
// Whether a bus is close enough to draw: within NEAR_M of the ride's bus, or inside the view's bounds
export const nearTo = (centre, bounds = null, m = TRAILS.NEAR_M) => p =>
  (!!centre && dist(centre, p) <= m) || (!!bounds && p.lat >= bounds.minLat && p.lat <= bounds.maxLat && p.lon >= bounds.minLon && p.lon <= bounds.maxLon);

// GeoJSON for the map: one short line per step with its opacity `a` (old → faint), and a glowing head
// per bus with { line, dest, c }. Only buses that have moved (two points or more: a bus that stands
// still keeps one): no glowing dots for parked buses.
export function trailFeatures(trails, now, maxAgeMs = TRAILS.MAX_AGE_MS) {
  const segs = [], heads = [];
  for (const [id, tr] of trails) {
    const c = trailColour(tr.line), n = tr.pts.length;
    if (n < 2) continue;
    for (let i = 1; i < n; i++) {
      const a = tr.pts[i - 1], b = tr.pts[i];
      const age = Math.max(0, Math.min(1, (now - b.t) / maxAgeMs)), rank = i / (n - 1 || 1);
      segs.push({ type: "Feature", properties: { c, a: Math.round(Math.max(0.08, Math.min(1 - age, rank)) * 100) / 100 },
        geometry: { type: "LineString", coordinates: [[a.lon, a.lat], [b.lon, b.lat]] } });
    }
    const h = tr.pts.at(-1);
    heads.push({ type: "Feature", properties: { id, line: tr.line, dest: tr.dest || "", c }, geometry: { type: "Point", coordinates: [h.lon, h.lat] } });
  }
  return { segs: { type: "FeatureCollection", features: segs }, heads: { type: "FeatureCollection", features: heads } };
}
// Changes when what trailFeatures draws changes (so the map is not handed the same trails again)
export const trailSig = trails => [...trails].filter(([, t]) => t.pts.length >= 2).map(([id, t]) => `${id}:${t.pts.length}:${t.pts[0].t}:${t.pts.at(-1).t}`).join();
