// Which Entur area (codespace) the player is in, and the grid cell used for stops, treasures and
// landmarks. Cells are fixed (0.1° lat × 0.2° lon), so the cache key stays the same while you move
// around inside one; the area fetched is the cell plus about 6 km on every side.
import "../regions.js";
import { dist } from "./geo.js";

export const REGIONS = globalThis.REGIONS;
export const DEFAULT_REGION = globalThis.DEFAULT_REGION;
export const regionById = id => REGIONS.find(r => r.id === id) || REGIONS.find(r => r.id === DEFAULT_REGION);

// Nearest area centre within maxM metres, else null (keep the current/default area)
export function nearestRegion(p, maxM = 150000) {
  if (!p) return null;
  let best = null, bestD = Infinity;
  for (const r of REGIONS) {
    const d = dist(p, { lat: r.centre[0], lon: r.centre[1] });
    if (d < bestD) { best = r; bestD = d; }
  }
  return bestD <= maxM ? best : null;
}

export const CELL_LAT = 0.1, CELL_LON = 0.2, CELL_MARGIN_M = 6100;
export const cellOf = p => ({ i: Math.floor(p.lat / CELL_LAT + 1e-9), j: Math.floor(p.lon / CELL_LON + 1e-9) });
export const cellKey = c => `c:${c.i}:${c.j}`;
const r4 = x => Math.round(x * 1e4) / 1e4;
export function cellBox({ i, j }) {
  const minLat = i * CELL_LAT, maxLat = (i + 1) * CELL_LAT, dLat = CELL_MARGIN_M / 110540;
  const poleward = Math.max(Math.abs(minLat - dLat), Math.abs(maxLat + dLat));
  const dLon = CELL_MARGIN_M / (111320 * Math.cos(poleward * Math.PI / 180));
  return { minLat: r4(minLat - dLat), minLon: r4(j * CELL_LON - dLon), maxLat: r4(maxLat + dLat), maxLon: r4((j + 1) * CELL_LON + dLon) };
}
export function cellFromKey(k) {
  const m = /^c:(-?\d+):(-?\d+)$/.exec(k || "");
  return m ? { i: Number(m[1]), j: Number(m[2]) } : null;
}
export const inBox = (p, b) => p.lat >= b.minLat && p.lat <= b.maxLat && p.lon >= b.minLon && p.lon <= b.maxLon;

// Daily treasure pins: [{ k: cell key, lat, lon }], newest last. The newest stays while the player
// is within PIN_M of its point, so walking a few hundred metres over a cell edge never changes the
// treasures. Further away: an earlier pin of the day within PIN_M comes back, else a new pin here.
export const PIN_M = 6000;
export function pinCell(pins, p) {
  const near = x => dist(p, x) <= PIN_M;
  if (pins.length && near(pins.at(-1))) return pins;
  const pin = pins.find(near) || { k: cellKey(cellOf(p)), lat: p.lat, lon: p.lon };
  return [...pins.filter(x => x !== pin), pin];
}
// The stops treasures are drawn from: within PIN_M of the pinned point (the cell's fetch covers it)
export const nearPin = (pool, pin) => (pool || []).filter(s => dist(s, pin) <= PIN_M);
// { "YYYY-MM-DD": pins } → only the two newest days (a ride can end after midnight, or be scored late)
export function prunePins(m) {
  const days = Object.keys(m && typeof m === "object" ? m : {}).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Array.isArray(m[d])).sort().slice(-2);
  return Object.fromEntries(days.map(d => [d, m[d]]));
}

// Places without bus positions in Entur (rail check-in only, see rail.js), checked before nearestRegion
export const UNSUPPORTED = [
  { id: "RUT", name: "Ruter (Oslo)", centre: [59.9111, 10.7528], radiusM: 25000,
    note: "Ruter (Oslo) deler ikke bussposisjoner med Entur, så her kan du bare sjekke inn på trikk og T-bane." }
];
export function unsupportedAt(p) {
  if (!p) return null;
  return UNSUPPORTED.find(u => dist(p, { lat: u.centre[0], lon: u.centre[1] }) <= u.radiusM) || null;
}
