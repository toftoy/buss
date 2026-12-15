// Geometry helpers. Points are { lat, lon }. Local metric coordinates [x, y] (metres, x east,
// y north) around an origin { lat, lon }: good within a city or one bus line. The east-west scale
// is cos(origin latitude), so the origin must be near the points (originOf(points) for a route);
// Bergen is only the default.
const R = 6371000, rad = x => x * Math.PI / 180, deg = x => x * 180 / Math.PI;
export const BERGEN_ORIGIN = { lat: 60.39, lon: 5.33 };
const KY = R * Math.PI / 180, kx = o => Math.cos(rad(o.lat)) * KY;   // same sphere as dist()
// Middle of the points' bounding box, rounded so the same route always gets the same origin
export function originOf(points) {
  const ok = (points || []).filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!ok.length) return BERGEN_ORIGIN;
  const mid = k => (Math.min(...ok.map(p => p[k])) + Math.max(...ok.map(p => p[k]))) / 2;
  return { lat: Math.round(mid("lat") * 1e4) / 1e4, lon: Math.round(mid("lon") * 1e4) / 1e4 };
}

export function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
export function angleDiff(a, b) {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}
export const toXY = (p, o = BERGEN_ORIGIN) => [(p.lon - o.lon) * kx(o), (p.lat - o.lat) * KY];
export const fromXY = ([x, y], o = BERGEN_ORIGIN) => ({ lat: y / KY + o.lat, lon: x / kx(o) + o.lon });
export function cumulative(xy) {
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  return cum;
}
// Nearest point on the polyline: { d: metres along, dist: metres off, seg: segment index }
// xy must have been made with the same origin o. `minD`, `maxD`: only the part between them (a route that
// loops back past itself: the fix belongs to the pass the rider is on)
export function project(p, xy, cum, o = BERGEN_ORIGIN, minD = -Infinity, maxD = Infinity) {
  const [px, py] = toXY(p, o);
  let best = { d: 0, dist: Infinity, seg: 0 };
  for (let i = 0; i < xy.length - 1; i++) {
    if (cum[i + 1] < minD || cum[i] > maxD) continue;
    const [ax, ay] = xy[i], [bx, by] = xy[i + 1], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const L = Math.sqrt(L2), t0 = L ? Math.max(0, (minD - cum[i]) / L) : 0, t1 = L ? Math.min(1, (maxD - cum[i]) / L) : 0;
    const t = L2 ? Math.max(t0, Math.min(t1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
    const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (d < best.dist) best = { d: cum[i] + L * t, dist: d, seg: i };
  }
  return best;
}
export function pointAt(xy, cum, d, o = BERGEN_ORIGIN) {
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const span = cum[i] - cum[i - 1], f = span ? Math.max(0, Math.min(1, (d - cum[i - 1]) / span)) : 0;
  return fromXY([xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * f, xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * f], o);
}
export function decodePolyline(str) {
  const out = []; let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lon += d;
    }
    out.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return out;
}
