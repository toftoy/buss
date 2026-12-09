// Geometry helpers. Points are { lat, lon }. Local metric coordinates [x, y] (metres, x east,
// y north) around Bergen are good enough within the city.
const R = 6371000, rad = x => x * Math.PI / 180, deg = x => x * 180 / Math.PI;
const LAT0 = 60.39, LON0 = 5.33, KX = Math.cos(rad(LAT0)) * 111320, KY = 110540;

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
export const toXY = p => [(p.lon - LON0) * KX, (p.lat - LAT0) * KY];
export const fromXY = ([x, y]) => ({ lat: y / KY + LAT0, lon: x / KX + LON0 });
export function cumulative(xy) {
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  return cum;
}
// Nearest point on the polyline: { d: metres along, dist: metres off, seg: segment index }
export function project(p, xy, cum) {
  const [px, py] = toXY(p);
  let best = { d: 0, dist: Infinity, seg: 0 };
  for (let i = 0; i < xy.length - 1; i++) {
    const [ax, ay] = xy[i], [bx, by] = xy[i + 1], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
    const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (d < best.dist) best = { d: cum[i] + Math.sqrt(L2) * t, dist: d, seg: i };
  }
  return best;
}
export function pointAt(xy, cum, d) {
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const span = cum[i] - cum[i - 1], f = span ? Math.max(0, Math.min(1, (d - cum[i - 1]) / span)) : 0;
  return fromXY([xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * f, xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * f]);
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
