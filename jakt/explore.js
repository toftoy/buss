// Exploration (fog of war) and the game map's markers. Pure: no screen, no network, no storage.
// Explored = within LINE_M of a stretch the player has ridden (stored segment keys, drawn along the
// route between its two stops when the ride stored its shape, else a straight line) and within
// STOP_M of a stop whose card they have. Derived from stored rides only: no GPS track is kept.
import { dist, toXY } from "./geo.js";
import { routeSlice } from "./live.js";
import { strength } from "./game.js";

export const EXPLORE = {
  LINE_M: 200, STOP_M: 150,
  FINE_LAT: 0.001, FINE_LON: 0.002,       // exploration cells: ~111 m × ~111 m at 60° N; 100 × 100 per game cell
  MAX_CELLS: 100000,                      // in memory only, never stored: ~1200 km² explored
  SHAPE_TOL_M: 8, SHAPE_MAX_PTS: 40       // a stored stretch shape: simplified, at most 40 points
};

// Douglas–Peucker in local metres; keeps the ends
export function simplify(coords, tolM = EXPLORE.SHAPE_TOL_M) {
  if (coords.length <= 2) return coords.slice();
  const o = { lat: coords[0][0], lon: coords[0][1] }, xy = coords.map(c => toXY({ lat: c[0], lon: c[1] }, o));
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bestD = tolM;
    for (let i = a + 1; i < b; i++) { const d = segDist(xy[i], xy[a], xy[b]); if (d > bestD) { best = i; bestD = d; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return coords.filter((_, i) => keep[i]);
}
function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
const r5 = x => Math.round(x * 1e5) / 1e5;
// Fewer points when simplifying was not enough: every k-th point, ends kept
const cap = (c, n) => c.length <= n ? c : c.filter((_, i) => i === c.length - 1 || i % Math.ceil(c.length / (n - 1)) === 0);

// The route between each two stops of a ride, from the pattern the ride was fitted to (timetable
// geometry, not GPS): { segmentKey: [[lat, lon], …] }. Stored with the ride so the fog follows the road.
export function segmentShapes(summary, pattern) {
  const out = {};
  if (!pattern?.quays?.length || !(pattern.xy?.length >= 2)) return out;
  const qs = pattern.quays;
  for (const sg of summary.segments || []) {
    const k = qs.findIndex((q, i) => i + 1 < qs.length && ((q.stopPlaceId === sg.a && qs[i + 1].stopPlaceId === sg.b) || (q.stopPlaceId === sg.b && qs[i + 1].stopPlaceId === sg.a)));
    if (k < 0) continue;
    const slice = routeSlice(pattern, qs[k].d, qs[k + 1].d);
    if (slice.length < 2) continue;
    const straight = dist({ lat: slice[0][0], lon: slice[0][1] }, { lat: slice.at(-1)[0], lon: slice.at(-1)[1] });
    let len = 0; for (let i = 1; i < slice.length; i++) len += dist({ lat: slice[i - 1][0], lon: slice[i - 1][1] }, { lat: slice[i][0], lon: slice[i][1] });
    if (len > 4 * straight + 200) continue;   // a loop or broken data: the straight line is better
    out[sg.key] = cap(simplify(slice), EXPLORE.SHAPE_MAX_PTS).map(([la, lo]) => [r5(la), r5(lo)]);
  }
  return out;
}

const bboxOf = coords => {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [la, lo] of coords) { if (la < minLat) minLat = la; if (la > maxLat) maxLat = la; if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo; }
  return { minLat, maxLat, minLon, maxLon };
};
const lengthM = coords => { let m = 0; for (let i = 1; i < coords.length; i++) m += dist({ lat: coords[i - 1][0], lon: coords[i - 1][1] }, { lat: coords[i][0], lon: coords[i][1] }); return m; };

// The geometry of what has been explored, kept in one bounded record (not per ride): where each stop
// is and the route shape of each stretch, once per stop id and per segment key:
// { v: 1, stops: { id: [lat, lon] }, shapes: { segmentKey: [[lat, lon], …] } }
export const emptyGeo = () => ({ v: 1, stops: {}, shapes: {} });
// Add a finished ride's stops and the shapes of stretches not seen before (a new object)
export function addToGeo(geo, summary, shapes = {}) {
  const g = { v: 1, stops: { ...geo?.stops }, shapes: { ...geo?.shapes } };
  for (const s of summary.stops || []) if (Number.isFinite(s.lat) && !g.stops[s.id]) g.stops[s.id] = [s.lat, s.lon];
  for (const [k, c] of Object.entries(shapes)) if (!g.shapes[k] && c?.length >= 2) g.shapes[k] = c;
  return g;
}
// Once, for players with rides stored before the record existed (newest first, as listRides gives them)
export const geoFromRides = rides => [...(rides || [])].reverse().reduce((g, r) => addToGeo(g, r, r.shapes || {}), emptyGeo());
// The two stop ids of a segment key «line:a~b» (stop ids may contain colons, line codes do not)
export const segmentStops = key => key.slice(key.indexOf(":") + 1).split("~");

// What has been explored, from the state (segment keys, stop cards) and the geometry record:
// { lines: [{ key, coords, n (rides in the last 14 days), bbox }], dots: [{ id, lat, lon }], km }
export function exploredModel(geo, state, now) {
  const at = id => { const p = geo?.stops?.[id]; return p ? { lat: p[0], lon: p[1] } : null; };
  const lines = [], dots = [];
  for (const key of Object.keys(state.cards)) if (key.startsWith("stop:")) { const id = key.slice(5), p = at(id); if (p) dots.push({ id, ...p }); }
  for (const key of Object.keys(state.segments)) {
    const shape = geo?.shapes?.[key], [a, b] = segmentStops(key).map(at);
    const coords = shape?.length >= 2 ? shape : a && b ? [[a.lat, a.lon], [b.lat, b.lon]] : null;
    if (coords) lines.push({ key, coords, n: strength(state, key, now), bbox: bboxOf(coords) });
  }
  return { lines, dots, km: lines.reduce((a, l) => a + lengthM(l.coords), 0) / 1000 };
}

// The part of the current ride that would be explored if it ended now (from the live score)
export function liveExplored(live) {
  const ridden = live?.progress?.ridden;
  return {
    lines: ridden?.length >= 2 ? [{ key: "live", coords: ridden, n: 1, bbox: bboxOf(ridden) }] : [],
    dots: (live?.summary?.stops || []).map(s => ({ id: s.id, lat: s.lat, lon: s.lon }))
  };
}

// ---------- Exploration cells (for «Utforsket: x %» and which landmarks have been seen) ----------
export const fineOf = p => ({ i: Math.floor(p.lat / EXPLORE.FINE_LAT + 1e-9), j: Math.floor(p.lon / EXPLORE.FINE_LON + 1e-9) });
export const fineKey = c => `${c.i}:${c.j}`;
// Cells whose centre is within LINE_M of an explored line or STOP_M of an explored stop
export function exploredCells(model, { lineM = EXPLORE.LINE_M, stopM = EXPLORE.STOP_M, max = EXPLORE.MAX_CELLS } = {}) {
  const out = new Set(), FL = EXPLORE.FINE_LAT, FO = EXPLORE.FINE_LON;
  const cover = (o, xa, xb, r, bb) => {
    const dLat = r / 110540, dLon = r / (111320 * Math.cos(o.lat * Math.PI / 180));
    const i0 = Math.floor((bb.minLat - dLat) / FL), i1 = Math.floor((bb.maxLat + dLat) / FL);
    const j0 = Math.floor((bb.minLon - dLon) / FO), j1 = Math.floor((bb.maxLon + dLon) / FO);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = `${i}:${j}`;
      if (out.has(k)) continue;
      if (segDist(toXY({ lat: (i + 0.5) * FL, lon: (j + 0.5) * FO }, o), xa, xb) <= r) { out.add(k); if (out.size >= max) return true; }
    }
    return false;
  };
  // stops first: if the cap is hit, the places the player collected are in
  const capped = () => { out.capped = true; return out; };
  for (const d of model.dots || []) if (cover(d, [0, 0], [0, 0], stopM, { minLat: d.lat, maxLat: d.lat, minLon: d.lon, maxLon: d.lon })) return capped();
  for (const l of model.lines || []) for (let s = 1; s < l.coords.length; s++) {
    const a = { lat: l.coords[s - 1][0], lon: l.coords[s - 1][1] }, b = { lat: l.coords[s][0], lon: l.coords[s][1] };
    const bb = { minLat: Math.min(a.lat, b.lat), maxLat: Math.max(a.lat, b.lat), minLon: Math.min(a.lon, b.lon), maxLon: Math.max(a.lon, b.lon) };
    if (cover(a, [0, 0], toXY(b, a), lineM, bb)) return capped();
  }
  return out;
}
export const isExplored = (cells, p) => cells.has(fineKey(fineOf(p)));
// Share of a game cell (region.js: 0.1° × 0.2°, 100 × 100 exploration cells) that is explored
export function coverage(cells, gameCell) {
  const ni = Math.round(0.1 / EXPLORE.FINE_LAT), nj = Math.round(0.2 / EXPLORE.FINE_LON), i0 = gameCell.i * ni, j0 = gameCell.j * nj;
  let n = 0;
  for (const k of cells) { const c = k.indexOf(":"), i = Number(k.slice(0, c)) - i0, j = Number(k.slice(c + 1)) - j0; if (i >= 0 && i < ni && j >= 0 && j < nj) n++; }
  return { explored: n, total: ni * nj, f: n / (ni * nj), atLeast: !!cells.capped };   // capped: the share is a lower bound
}
// Size of a game cell on the ground, in km (rounded): { ns, ew }
export const gameCellKm = gameCell => ({ ns: Math.round(0.1 * 111.2), ew: Math.round(0.2 * 111.32 * Math.cos(((gameCell.i + 0.5) * 0.1) * Math.PI / 180)) });

// ---------- Markers ----------
// Stops as coins: grey until the card is collected (or passed on this ride), then gold with a rim by
// rarity. `pools` are cached stop lists ([{ id, name, lat, lon }]); `liveIds` the stops passed on the ride.
export function coinFeatures(pools, state, liveIds = new Set()) {
  const seen = new Set(), out = [];
  for (const pool of pools) for (const s of pool || []) {
    if (seen.has(s.id) || !Number.isFinite(s.lat)) continue;
    seen.add(s.id);
    const card = state.cards["stop:" + s.id];
    const coin = card ? "coin-" + (card.rarity || "common") : liveIds.has(s.id) ? "coin-common" : "coin-grey";
    out.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: { id: s.id, name: s.name, coin, got: coin !== "coin-grey", rank: coin === "coin-grey" ? 0 : coin === "coin-rare" ? 3 : coin === "coin-uncommon" ? 2 : 1 } });
  }
  return out;
}
// Today's treasures as chests: `found` = stored in the state, `opened` = found or picked up on this ride
export const chestMarkers = (treasures, state, liveIds = new Set()) =>
  (treasures || []).map(t => ({ id: t.id, lat: t.lat, lon: t.lon, item: t.item, name: t.name, found: !!state.treasures[t.id], opened: !!state.treasures[t.id] || liveIds.has(t.id) }));
// Landmarks shown once collected (bright) or seen: inside the explored area (faded)
export function landmarkFeatures(landmarks, state, cells) {
  const out = [], seen = new Set();
  for (const l of landmarks || []) {
    if (seen.has(l.id)) continue; seen.add(l.id);
    const got = !!state.cards["landmark:" + l.id];
    if (got || isExplored(cells, l)) out.push({ type: "Feature", geometry: { type: "Point", coordinates: [l.lon, l.lat] }, properties: { id: l.id, name: l.name, got } });
  }
  return out;
}
// What the live score has picked up so far: stop ids passed, treasure ids found
export function livePickups(live) {
  return { stops: new Set((live?.summary?.stops || []).map(s => s.id)), treasures: new Set((live?.events || []).filter(e => e.type === "treasure").map(e => e.id)) };
}

// «Utforsket: 3,2 % av kartruta (ca. 11 × 11 km) · 12,4 km strekninger»
export function exploredText(cov, km, size) {
  const f = new Intl.NumberFormat("nb-NO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `Utforsket: ${cov.atLeast ? "minst " : ""}${f.format(100 * cov.f)} % av kartruta (ca. ${size.ns} × ${size.ew} km) · ${f.format(km)} km strekninger`;
}

// ---------- Fog drawing (used by the MapLibre map; pure apart from the callbacks) ----------
// The explored lines and stops as screen-space strokes, grouped by radius so a whole frame takes a
// few canvas strokes. project(lat, lon) → [x, y] in CSS px; radiusAt(y, metres) → px at that screen
// height (a pitched map shows more metres per pixel towards the top); view: bbox to cull against.
export function fogStrokes(lines, dots, project, radiusAt, view, { lineM = EXPLORE.LINE_M, stopM = EXPLORE.STOP_M } = {}) {
  // ~1 km margin plus the widest feather pass (1.7 × the corridor, map-gl.js): corridors just outside
  // the view still reach in with their soft edge
  const buckets = new Map(), pad = 0.01 + 1.7 * Math.max(lineM, stopM) / 111320;
  const bucket = r => { const k = Math.max(0, Math.round(Math.log(Math.max(r, 0.5)) / Math.log(1.15))); let b = buckets.get(k); if (!b) buckets.set(k, b = { r: 1.15 ** k, segs: [], dots: [] }); return b; };
  const visible = bb => !(bb.maxLat < view.minLat - pad || bb.minLat > view.maxLat + pad || bb.maxLon < view.minLon - 2 * pad || bb.minLon > view.maxLon + 2 * pad);
  let points = 0;
  for (const l of lines) {
    if (!visible(l.bbox)) continue;
    let prev = null;
    for (let i = 0; i < l.coords.length; i++) {
      const p = project(l.coords[i][0], l.coords[i][1]); points++;
      const r = radiusAt(p[1], lineM);
      // a bend smaller than a fifth of the corridor's width does not show: skip the point (not the last)
      if (prev && i < l.coords.length - 1 && Math.abs(p[0] - prev.x) + Math.abs(p[1] - prev.y) < 0.4 * r) continue;
      if (prev) bucket((r + prev.r) / 2).segs.push(prev.x, prev.y, p[0], p[1]);   // round caps close the joints
      prev = { x: p[0], y: p[1], r };
    }
  }
  for (const d of dots) {
    if (!visible({ minLat: d.lat, maxLat: d.lat, minLon: d.lon, maxLon: d.lon })) continue;
    const p = project(d.lat, d.lon); points++;
    bucket(radiusAt(p[1], stopM)).dots.push(p[0], p[1]);
  }
  return { buckets: [...buckets.values()], points };
}
