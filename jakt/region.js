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
