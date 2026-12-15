// The game map's palette: the OpenFreeMap «liberty» style (as in the bus app's 3D view), repainted
// at load for a game look: saturated greens, bright water, warm roads, light and low 3D buildings,
// readable labels. Pure: returns the changes, the map applies them (again when light/dark switches).

export const COIN_MINZOOM = 14;   // MapLibre zoom where stop coins appear (map-gl.js)
export const PALETTE = {
  light: { background: "#f6efd9", forest: "#3faf52", park: "#7fd86d", water: "#38b6f5", ice: "#f4fbff", sand: "#f5dc8c", residential: "#efe5cf",
    building: "#e6d3bb", building3d: "#f4e7d5", motorway: "#ff7847", primary: "#ffa64a", secondary: "#ffd166", minor: "#ffffff", casing: "#d89d68",
    text: "#2b2a26", halo: "#ffffff", haze: "rgba(206,211,208,0.5)" },
  dark: { background: "#1c231f", forest: "#1f6d38", park: "#2d8c45", water: "#1a6db1", ice: "#c9d6de", sand: "#8a7440", residential: "#242b26",
    building: "#3a342c", building3d: "#4b443a", motorway: "#e8622b", primary: "#d98a2e", secondary: "#b99a3c", minor: "#4a514c", casing: "#121614",
    text: "#eef2ef", halo: "#111614", haze: "rgba(8,11,10,0.55)" }
};
// 3D buildings at this share of their real height: the game map is a board, not a city model
export const BUILDING_HEIGHT = 0.5;

// [{ id, kind: "paint" | "layout", prop, value }] for the style's layers; palette: a mood of the
// palette (ambience.js, by time of day and weather) instead of the plain light or dark one
export function restyleOps(layers, dark = false, palette = null) {
  const c = palette || (dark ? PALETTE.dark : PALETTE.light), ops = [];
  const paint = (id, prop, value) => ops.push({ id, kind: "paint", prop, value });
  for (const l of layers || []) {
    const id = l.id || "", sl = l["source-layer"] || "", t = l.type, both = `${id} ${sl}`;
    if (t === "background") paint(id, "background-color", c.background);
    else if (t === "fill-extrusion") {
      if (!/building/.test(both)) continue;
      paint(id, "fill-extrusion-color", c.building3d);
      paint(id, "fill-extrusion-height", ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_height"], ["get", "height"], 6]]);
      paint(id, "fill-extrusion-base", ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_min_height"], ["get", "min_height"], 0]]);
      paint(id, "fill-extrusion-opacity", 0.9);
    } else if (t === "fill") {
      const col = /water|ocean|lake|river/.test(both) && !/intermittent/.test(id) ? c.water
        : /wood|forest/.test(both) ? c.forest
        : /park|grass|meadow|scrub|garden|pitch|golf|cemetery|recreation/.test(both) ? c.park
        : /ice|glacier/.test(both) ? c.ice
        : /sand|beach/.test(both) ? c.sand
        : /residential|suburb|neighbourhood/.test(both) ? c.residential
        : /building/.test(both) ? c.building : null;
      if (!col) continue;
      paint(id, "fill-color", col);
      paint(id, "fill-pattern", null);   // some areas are hatched; the game map is flat colour
      paint(id, "fill-opacity", col === c.residential ? 0.7 : 1);
    } else if (t === "line") {
      if (/water|river|stream|canal/.test(both)) { paint(id, "line-color", c.water); continue; }
      if (!/transportation|^road|^highway|^bridge|^tunnel/.test(both) || /rail|transit|path|pedestrian|aeroway|ferry|area/.test(id)) continue;
      paint(id, "line-color", /casing/.test(id) ? c.casing : /motorway/.test(id) ? c.motorway : /trunk|primary/.test(id) ? c.primary
        : /secondary|tertiary/.test(id) ? c.secondary : c.minor);
    } else if (t === "symbol") {
      if (sl === "poi" && !/transit|station|ferry|airport/i.test(id)) { ops.push({ id, kind: "layout", prop: "visibility", value: "none" }); continue; }
      // the base map's own stop icons: only zoomed out, where the game's coins don't show (no icon + coin)
      if (sl === "poi" && /transit/i.test(id)) ops.push({ id, kind: "zoom", max: COIN_MINZOOM });
      paint(id, "text-color", c.text); paint(id, "text-halo-color", c.halo); paint(id, "text-halo-width", 1.5);
    }
  }
  return ops;
}

// Contrast (WCAG ratio) of a street label (text on the land colour) under the haze: kept at 3:1 or more
const rgb = c => { const m = /^#(..)(..)(..)$/.exec(c) || /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return [1, 2, 3].map(i => c.startsWith("#") ? parseInt(m[i], 16) : Number(m[i])); };
const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
export function labelContrastUnderHaze(c) {
  const a = Number(/,\s*([\d.]+)\)$/.exec(c.haze)[1]), h = rgb(c.haze), over = x => rgb(x).map((v, i) => a * h[i] + (1 - a) * v);
  const l1 = lum(over(c.text)), l2 = lum(over(c.background));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
