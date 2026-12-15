import { test } from "node:test";
import assert from "node:assert/strict";
import { restyleOps, PALETTE, BUILDING_HEIGHT, PATH_MINZOOM, labelContrastUnderHaze } from "../gamestyle.js";
import { LIBERTY, PATTERNED, DASHED } from "./liberty-layers.js";
import { LABEL_FLOOR } from "../ambience.js";

// A cut of OpenFreeMap's «liberty» layer list
const LAYERS = [
  { id: "background", type: "background" },
  { id: "landcover_wood", type: "fill", "source-layer": "landcover" },
  { id: "park", type: "fill", "source-layer": "park" },
  { id: "landuse_residential", type: "fill", "source-layer": "landuse" },
  { id: "landuse_hospital", type: "fill", "source-layer": "landuse" },
  { id: "water", type: "fill", "source-layer": "water" },
  { id: "waterway_river", type: "line", "source-layer": "waterway" },
  { id: "road_minor_casing", type: "line", "source-layer": "transportation" },
  { id: "road_minor", type: "line", "source-layer": "transportation" },
  { id: "road_trunk_primary", type: "line", "source-layer": "transportation" },
  { id: "road_motorway", type: "line", "source-layer": "transportation" },
  { id: "road_secondary_tertiary", type: "line", "source-layer": "transportation" },
  { id: "road_path_pedestrian", type: "line", "source-layer": "transportation" },
  { id: "road_major_rail", type: "line", "source-layer": "transportation" },
  { id: "building", type: "fill", "source-layer": "building" },
  { id: "building-3d", type: "fill-extrusion", "source-layer": "building" },
  { id: "highway-name-major", type: "symbol", "source-layer": "transportation_name" },
  { id: "poi_r1", type: "symbol", "source-layer": "poi" },
  { id: "poi_transit", type: "symbol", "source-layer": "poi" }
];
const get = (ops, id, prop) => ops.find(o => o.id === id && o.prop === prop)?.value;

test("restyle: game colours for land, water and roads; light and dark", () => {
  for (const [dark, c] of [[false, PALETTE.light], [true, PALETTE.dark]]) {
    const ops = restyleOps(LAYERS, dark);
    assert.equal(get(ops, "background", "background-color"), c.background);
    assert.equal(get(ops, "landcover_wood", "fill-color"), c.forest);
    assert.equal(get(ops, "park", "fill-color"), c.park);
    assert.equal(get(ops, "park", "fill-pattern"), null);
    assert.equal(get(ops, "water", "fill-color"), c.water);
    assert.equal(get(ops, "waterway_river", "line-color"), c.water);
    assert.equal(get(ops, "landuse_residential", "fill-color"), c.residential);
    assert.equal(get(ops, "road_minor", "line-color"), c.minor);
    assert.equal(get(ops, "road_minor_casing", "line-color"), c.casing);
    assert.equal(get(ops, "road_trunk_primary", "line-color"), c.primary);
    assert.equal(get(ops, "road_motorway", "line-color"), c.motorway);
    assert.equal(get(ops, "road_secondary_tertiary", "line-color"), c.secondary);
    assert.equal(get(ops, "building", "fill-color"), c.building);
    assert.equal(get(ops, "building-3d", "fill-extrusion-color"), c.building3d);
    assert.equal(get(ops, "highway-name-major", "text-color"), c.text);
    assert.equal(get(ops, "highway-name-major", "text-halo-color"), c.halo);
  }
  assert.notEqual(PALETTE.light.water, PALETTE.dark.water);
});
test("restyle: low 3D buildings; footways faint, solid and only zoomed in; rails in their own colours; shops hidden but transit kept", () => {
  const ops = restyleOps(LAYERS), c = PALETTE.light;
  assert.deepEqual(get(ops, "building-3d", "fill-extrusion-height"), ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_height"], ["get", "height"], 6]]);
  assert.ok(BUILDING_HEIGHT < 1);
  assert.equal(ops.filter(o => o.id === "landuse_hospital").length, 0, "hospital left as is");
  // the footways were the loudest thing on the map (white dashes everywhere): now a faint thin solid line from PATH_MINZOOM
  assert.deepEqual(ops.filter(o => o.id === "road_path_pedestrian" && o.kind === "zoom").map(o => o.min), [PATH_MINZOOM]);
  assert.ok(PATH_MINZOOM >= 16);
  assert.equal(get(ops, "road_path_pedestrian", "line-dasharray"), null);
  assert.ok(ops.some(o => o.id === "road_path_pedestrian" && o.prop === "line-dasharray"), "the dashes are reset");
  assert.ok(get(ops, "road_path_pedestrian", "line-opacity") <= 0.6);
  assert.equal(get(ops, "road_path_pedestrian", "line-color"), c.path);
  assert.equal(get(ops, "road_major_rail", "line-color"), c.rail);
  assert.deepEqual(ops.filter(o => o.id === "poi_r1"), [{ id: "poi_r1", kind: "layout", prop: "visibility", value: "none" }]);
  assert.equal(get(ops, "poi_transit", "text-color"), c.text);
  // its stop icons only zoomed out: where the coins show, no icon next to each coin
  assert.deepEqual(ops.filter(o => o.id === "poi_transit" && o.kind === "zoom").map(o => o.max), [14]);
  assert.deepEqual(restyleOps(undefined), []);
});

const hidden = (ops, id) => ops.some(o => o.id === id && o.prop === "visibility" && o.value === "none");
test("restyle covers the real liberty layers: land, water, roads, rail, buildings and labels; leaves borders, airports and hospitals", () => {
  for (const dark of [false, true]) {
    const ops = restyleOps(LIBERTY, dark), touched = new Set(ops.map(o => o.id)), c = dark ? PALETTE.dark : PALETTE.light;
    const want = LIBERTY.filter(l => l.type === "background" || l.type === "fill-extrusion" || l.type === "symbol"
      || (l.type === "fill" && /^(park|landuse_residential|landcover_(wood|grass|ice|sand|wetland)|landuse_(pitch|cemetery)|water|building|road_area_pattern)$/.test(l.id))
      || (l.type === "line" && /^waterway_/.test(l.id))
      || (l.type === "line" && /^(road|tunnel|bridge)_/.test(l.id)));
    const missed = want.filter(l => !touched.has(l.id)).map(l => l.id);
    assert.deepEqual(missed, [], "not repainted: " + missed.join());
    assert.ok(want.length > 90, String(want.length));
    for (const id of ["boundary_2", "aeroway_runway", "natural_earth", "landuse_hospital", "landuse_school"])
      assert.ok(!touched.has(id), id + " left as is");
    assert.equal(get(ops, "road_minor_casing", "line-color"), c.casing);
    assert.equal(get(ops, "bridge_street", "line-color"), c.minor);
    assert.equal(get(ops, "road_transit_rail", "line-color"), c.transit, "Bybanen and trams: their own colour");
    assert.equal(get(ops, "road_major_rail", "line-color"), c.rail);
    // tunnels: a faint trace without a casing
    assert.ok(get(ops, "tunnel_street_casing", "line-opacity") === 0 && get(ops, "tunnel_minor", "line-opacity") <= 0.4);
    assert.deepEqual(ops.filter(o => o.id === "poi_r20").map(o => o.value), ["none"]);
  }
});
test("restyle declutters the real style: no hatching, no dashes but the rail ties, no shields, route numbers, one-way arrows or footway names", () => {
  const ops = restyleOps(LIBERTY);
  for (const id of ["highway-shield-non-us", "highway-shield-us-interstate", "road_shield_us", "road_one_way_arrow", "road_one_way_arrow_opposite",
    "highway-name-path", "park_outline", "road_transit_rail_hatching", "bridge_transit_rail_hatching", "tunnel_transit_rail_hatching"])
    assert.ok(hidden(ops, id), id + " hidden");
  // every hatched fill is hidden or painted flat (squares and pedestrian areas as plain paving)
  assert.ok(PATTERNED.includes("road_area_pattern") && PATTERNED.length >= 2);
  for (const id of PATTERNED) assert.ok(hidden(ops, id) || (ops.some(o => o.id === id && o.prop === "fill-pattern") && get(ops, id, "fill-pattern") === null), id);
  assert.equal(get(ops, "road_area_pattern", "fill-color"), PALETTE.light.plaza);
  // every dashed line is hidden, made solid or invisible; only the cross-ties of the main railway stay (and dashed borders)
  for (const id of DASHED) {
    if (/major_rail_hatching|^boundary/.test(id)) continue;
    const solid = ops.some(o => o.id === id && o.prop === "line-dasharray") && get(ops, id, "line-dasharray") === null;
    assert.ok(hidden(ops, id) || solid || get(ops, id, "line-opacity") === 0, id + " still dashed");
  }
  // fewer, calmer street names: smaller and further apart, in a softer colour than the main ones
  const minor = ops.filter(o => o.id === "highway-name-minor" && o.kind === "layout");
  assert.equal(minor.find(o => o.prop === "symbol-spacing").value, 400);
  assert.equal(get(ops, "highway-name-minor", "text-color"), PALETTE.light.minorText);
  assert.equal(get(ops, "highway-name-major", "text-color"), PALETTE.light.text);
});
test("street labels stay readable under the plain palettes' haze (LABEL_FLOOR, ~2:1, or more), light and dark", () => {
  for (const c of [PALETTE.light, PALETTE.dark]) assert.ok(labelContrastUnderHaze(c) >= LABEL_FLOOR, `${c.haze}: ${labelContrastUnderHaze(c).toFixed(2)}`);
  assert.ok(labelContrastUnderHaze({ ...PALETTE.light, haze: "rgba(206,211,208,0.9)" }) < LABEL_FLOOR, "a haze too thick is caught");
});
