// The game map's palette: the OpenFreeMap «liberty» style (as in the bus app's 3D view), repainted
// at load for a game look: a calm board with saturated soft greens, clear water, warm roads in a few
// weights, tinted low 3D houses, and the clutter gone (footways, hatching, shields, one-way arrows,
// shop icons). Pure: returns the changes, the map applies them (again when the light changes).

export const COIN_MINZOOM = 14;   // MapLibre zoom where stop coins appear (map-gl.js)
export const PATH_MINZOOM = 16;   // footways and paths: only zoomed well in, and then as faint lines
export const PALETTE = {
  light: { background: "#f4efe2", forest: "#79c47a", park: "#a7de8c", water: "#5ec3f3", ice: "#f4fbff", sand: "#f6e3a4", residential: "#efe6d2",
    building: "#e9dccb", building3d: "#f3e6d6", motorway: "#fff1dc", primary: "#fff5e6", secondary: "#fffaf2", minor: "#ffffff", casing: "#dcd3c6",
    path: "#fffdf6", plaza: "#efe8da", rail: "#a9adbc", transit: "#b88aa8",
    text: "#2b2a26", minorText: "#5d594f", halo: "#ffffff", haze: "rgba(236,242,249,0.6)" },
  dark: { background: "#1c231f", forest: "#1d5a34", park: "#2a6f40", water: "#1a65a6", ice: "#c9d6de", sand: "#8a7440", residential: "#242b26",
    building: "#3a342c", building3d: "#4b443a", motorway: "#6b6a63", primary: "#626460", secondary: "#585d59", minor: "#4a514c", casing: "#121614",
    path: "#4d5a50", plaza: "#2b322d", rail: "#6d7480", transit: "#b8506e",
    text: "#eef2ef", minorText: "#c5ccc7", halo: "#111614", haze: "rgba(14,20,30,0.58)" }
};
// 3D buildings at this share of their real height: the game map is a board, not a city model
export const BUILDING_HEIGHT = 0.5;
// A soft light on the 3D houses: walls a little darker than the roofs, not grey boxes
export const LIGHT = { anchor: "viewport", position: [1.5, 200, 35], color: "#ffffff", intensity: 0.22 };

// Layers the game map hides: dashed park and tunnel outlines, shields and route numbers,
// one-way arrows, footway names, bridge-footway casings, the cross-ties on tram lines (a plain line instead)
const HIDE = /^(park_outline|waterway_tunnel|road_one_way_arrow|road_one_way_arrow_opposite|highway-shield-non-us|highway-shield-us-interstate|road_shield_us|highway-name-path|bridge_path_pedestrian_casing|(road|bridge|tunnel)_transit_rail_hatching)$/;

// [{ id, kind: "paint" | "layout" | "zoom", prop, value, min, max }] for the style's layers; palette: a
// mood of the palette (ambience.js, by time of day and weather) instead of the plain light or dark one
export function restyleOps(layers, dark = false, palette = null) {
  const c = palette || (dark ? PALETTE.dark : PALETTE.light), ops = [];
  const paint = (id, prop, value) => ops.push({ id, kind: "paint", prop, value });
  const hide = id => ops.push({ id, kind: "layout", prop: "visibility", value: "none" });
  for (const l of layers || []) {
    const id = l.id || "", sl = l["source-layer"] || "", t = l.type, both = `${id} ${sl}`;
    if (HIDE.test(id)) { hide(id); continue; }
    if (t === "background") paint(id, "background-color", c.background);
    else if (t === "fill-extrusion") {
      if (!/building/.test(both)) continue;
      paint(id, "fill-extrusion-color", c.building3d);
      paint(id, "fill-extrusion-height", ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_height"], ["get", "height"], 6]]);
      paint(id, "fill-extrusion-base", ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_min_height"], ["get", "min_height"], 0]]);
      paint(id, "fill-extrusion-opacity", 1);
    } else if (t === "fill") {
      const col = /water|ocean|lake|river/.test(both) && !/intermittent/.test(id) ? c.water
        : /wood|forest/.test(both) ? c.forest
        : /park|grass|meadow|scrub|garden|pitch|golf|cemetery|recreation|wetland/.test(both) ? c.park
        : /ice|glacier/.test(both) ? c.ice
        : /sand|beach/.test(both) ? c.sand
        : /residential|suburb|neighbourhood/.test(both) ? c.residential
        : /building/.test(both) ? c.building
        : /area_pattern/.test(id) ? c.plaza : null;   // squares and pedestrian areas: plain paving, not hatching
      if (!col) continue;
      paint(id, "fill-color", col);
      paint(id, "fill-pattern", null);   // some areas are hatched; the game map is flat colour
      paint(id, "fill-opacity", col === c.residential ? 0.6 : /grass|wetland/.test(id) ? 0.75 : 1);
      if (/park|building/.test(id)) paint(id, "fill-outline-color", col);   // no darker outline
    } else if (t === "line") {
      if (/water|river|stream|canal/.test(both)) { paint(id, "line-color", c.water); continue; }
      if (!/transportation|^road|^highway|^bridge|^tunnel/.test(both) || /aeroway|ferry|area/.test(id)) continue;
      const tunnel = /^tunnel/.test(id);
      if (/path|pedestrian/.test(id)) {
        // footways and paths: faint thin solid lines, only zoomed well in (the old dashes were the loudest thing on the map)
        ops.push({ id, kind: "zoom", min: PATH_MINZOOM });
        paint(id, "line-color", c.path); paint(id, "line-dasharray", null);
        paint(id, "line-width", ["interpolate", ["linear"], ["zoom"], PATH_MINZOOM, 0.6, 18, 1.6, 20, 3]);
        paint(id, "line-opacity", tunnel ? 0 : 0.55);
        continue;
      }
      if (/rail/.test(id)) {
        paint(id, "line-color", /transit/.test(id) ? c.transit : c.rail);
        if (/transit_rail$/.test(id)) paint(id, "line-width", ["interpolate", ["linear"], ["zoom"], 13, 0.8, 16, 2, 20, 4]);
        if (tunnel) paint(id, "line-opacity", 0.35);
        continue;
      }
      if (tunnel) {   // roads in tunnels: a faint trace, no casing (the buses still show where they go)
        paint(id, "line-color", c.minor); paint(id, "line-opacity", /casing/.test(id) ? 0 : 0.3);
        continue;
      }
      paint(id, "line-color", /casing/.test(id) ? c.casing : /motorway/.test(id) ? c.motorway : /trunk|primary/.test(id) ? c.primary
        : /secondary|tertiary/.test(id) ? c.secondary : c.minor);
    } else if (t === "symbol") {
      if (sl === "poi" && !/transit|station|ferry|airport/i.test(id)) { hide(id); continue; }
      // the base map's own stop icons: only zoomed out, where the game's coins don't show (no icon + coin)
      if (sl === "poi" && /transit/i.test(id)) ops.push({ id, kind: "zoom", max: COIN_MINZOOM });
      const minor = /highway-name-minor/.test(id);
      paint(id, "text-color", minor ? c.minorText : c.text); paint(id, "text-halo-color", c.halo); paint(id, "text-halo-width", 1.5);
      if (minor) {   // fewer, calmer street names: smaller, further apart
        ops.push({ id, kind: "layout", prop: "text-size", value: ["interpolate", ["linear"], ["zoom"], 15, 10.5, 18, 12.5] });
        ops.push({ id, kind: "layout", prop: "symbol-spacing", value: 400 });
      }
    }
  }
  return ops;
}

// Contrast (WCAG ratio) of a street label (text on the land colour) under the haze
const rgb = c => { const m = /^#(..)(..)(..)$/.exec(c) || /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return [1, 2, 3].map(i => c.startsWith("#") ? parseInt(m[i], 16) : Number(m[i])); };
const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
export function labelContrastUnderHaze(c) {
  const a = Number(/,\s*([\d.]+)\)$/.exec(c.haze)[1]), h = rgb(c.haze), over = x => rgb(x).map((v, i) => a * h[i] + (1 - a) * v);
  const l1 = lum(over(c.text)), l2 = lum(over(c.background));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
