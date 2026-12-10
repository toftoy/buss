// The game map's palette: the OpenFreeMap «liberty» style (as in the bus app's 3D view), repainted
// at load for a game look: saturated greens, bright water, warm roads, light and low 3D buildings,
// readable labels. Pure: returns the changes, the map applies them (again when light/dark switches).

export const PALETTE = {
  light: { background: "#f6efd9", forest: "#3faf52", park: "#7fd86d", water: "#38b6f5", ice: "#f4fbff", sand: "#f5dc8c", residential: "#efe5cf",
    building: "#e6d3bb", building3d: "#f4e7d5", motorway: "#ff7847", primary: "#ffa64a", secondary: "#ffd166", minor: "#ffffff", casing: "#d89d68",
    text: "#2b2a26", halo: "#ffffff", haze: "rgba(224,226,222,0.68)" },
  dark: { background: "#1c231f", forest: "#1f6d38", park: "#2d8c45", water: "#1a6db1", ice: "#c9d6de", sand: "#8a7440", residential: "#242b26",
    building: "#3a342c", building3d: "#4b443a", motorway: "#e8622b", primary: "#d98a2e", secondary: "#b99a3c", minor: "#4a514c", casing: "#121614",
    text: "#eef2ef", halo: "#111614", haze: "rgba(14,18,16,0.64)" }
};
// 3D buildings at this share of their real height: the game map is a board, not a city model
export const BUILDING_HEIGHT = 0.5;

// [{ id, kind: "paint" | "layout", prop, value }] for the style's layers
export function restyleOps(layers, dark = false) {
  const c = dark ? PALETTE.dark : PALETTE.light, ops = [];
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
      paint(id, "text-color", c.text); paint(id, "text-halo-color", c.halo); paint(id, "text-halo-width", 1.5);
    }
  }
  return ops;
}
