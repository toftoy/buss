// Road tunnels, so a ride survives them: inside, the phone has no GPS (or only a coarse guess) and the
// bus's reported position runs ahead or freezes, so "the player is far from the bus" means nothing there.
// The bus map (index.html) caches the real tunnel geometry for the Bergen area from OpenStreetMap under
// the same key; without it, a rough Fløyfjellstunnelen (the long one) is used, with the normal margin only:
// a wider one would cover the streets of the city centre beside it.
import { toXY } from "./geo.js";

export const TUNNEL_CACHE_KEY = "bb.tunnels.v1";
export const TUNNEL_MARGIN_M = 300;   // around the tunnel's line: the portals and the approach roads
const FALLBACK = [{ name: "Fløyfjellstunnelen", pts: [[60.3855, 5.3437], [60.4172, 5.3290]], radius: 300 }];

// Tunnels to use: the cached real ones when present, else the fallback (Bergen only)
export function tunnelList(storage, codespace) {
  try {
    const c = JSON.parse(storage?.getItem(TUNNEL_CACHE_KEY) || "null");
    if (Array.isArray(c?.list) && c.list.length) return c.list;
  } catch {}
  return codespace === "SKY" ? FALLBACK : [];
}

// Is the point within the tunnel's margin (its line, portals included)?
export function nearTunnel(p, list) {
  if (!p) return false;
  for (const t of list || []) {
    const margin = Math.max(TUNNEL_MARGIN_M, t.radius || 0);
    const xy = (t.pts || []).map(([lat, lon]) => toXY({ lat, lon }, p));   // metres, with p at the origin
    for (let i = 0; i < xy.length; i++) {
      const [ax, ay] = xy[i];
      if (Math.hypot(ax, ay) <= margin) return true;
      if (i === 0) continue;
      const [bx, by] = xy[i - 1], dx = ax - bx, dy = ay - by, l2 = dx * dx + dy * dy;
      const k = l2 ? Math.max(0, Math.min(1, -(bx * dx + by * dy) / l2)) : 0;
      if (Math.hypot(bx + k * dx, by + k * dy) <= margin) return true;
    }
  }
  return false;
}

// Rail tunnels, for rides on Bybanen, trikk or T-bane: from OpenStreetMap per grid cell (cached a week,
// see fetchRailTunnels), plus this rough hand-made list along Bybanen's route (Bergen only).
export const RAIL_FALLBACK = [
  { name: "Kristianborgtunnelen", pts: [[60.36, 5.351], [60.3591, 5.3532], [60.3593, 5.3562], [60.3587, 5.3589], [60.3573, 5.3589]] },
  { name: "Nattlandsfjellet", pts: [[60.3447, 5.3527], [60.3426, 5.3527], [60.3406, 5.3523], [60.3389, 5.3502], [60.3374, 5.3474]] },
  { name: "Fyllingsdalstunnelen", pts: [[60.3488, 5.2888], [60.3471, 5.2961], [60.3474, 5.3014], [60.3488, 5.3062], [60.3503, 5.311], [60.3518, 5.3158],
    [60.3533, 5.3205], [60.3548, 5.3253], [60.3562, 5.3301], [60.3577, 5.3349]] }
];
// Both together: OSM may lack a tunnel, and the hand-made one only adds a margin where Bybanen runs
export function railTunnelList(cached, codespace) {
  return [...(Array.isArray(cached) ? cached : []), ...(codespace === "SKY" ? RAIL_FALLBACK : [])];
}
