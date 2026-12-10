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
