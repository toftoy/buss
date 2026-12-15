import { test } from "node:test";
import assert from "node:assert/strict";
import { restyleOps, PALETTE, BUILDING_HEIGHT, labelContrastUnderHaze } from "../gamestyle.js";
import { LIBERTY } from "./liberty-layers.js";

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
test("restyle: low 3D buildings, untouched rail/paths/hospital, shops hidden but transit kept", () => {
  const ops = restyleOps(LAYERS);
  assert.deepEqual(get(ops, "building-3d", "fill-extrusion-height"), ["*", BUILDING_HEIGHT, ["coalesce", ["get", "render_height"], ["get", "height"], 6]]);
  assert.ok(BUILDING_HEIGHT < 1);
  for (const id of ["road_path_pedestrian", "road_major_rail", "landuse_hospital"]) assert.equal(ops.filter(o => o.id === id).length, 0, id);
  assert.deepEqual(ops.filter(o => o.id === "poi_r1"), [{ id: "poi_r1", kind: "layout", prop: "visibility", value: "none" }]);
  assert.equal(get(ops, "poi_transit", "text-color"), PALETTE.light.text);
  // its stop icons only zoomed out: where the coins show, no icon next to each coin
  assert.deepEqual(ops.filter(o => o.id === "poi_transit" && o.kind === "zoom").map(o => o.max), [14]);
  assert.deepEqual(restyleOps(undefined), []);
});

test("restyle covers the real liberty layers: land, water, roads, buildings and labels; leaves rail, paths and borders", () => {
  for (const dark of [false, true]) {
    const ops = restyleOps(LIBERTY, dark), touched = new Set(ops.map(o => o.id));
    const want = LIBERTY.filter(l => l.type === "background" || l.type === "fill-extrusion" || l.type === "symbol"
      || (l.type === "fill" && /^(park|landuse_residential|landcover_(wood|grass|ice|sand)|landuse_(pitch|cemetery)|water|building)$/.test(l.id))
      || (l.type === "line" && /^waterway_/.test(l.id))
      || (l.type === "line" && /^(road|tunnel|bridge)_/.test(l.id) && !/rail|path|pedestrian/.test(l.id)));
    const missed = want.filter(l => !touched.has(l.id)).map(l => l.id);
    assert.deepEqual(missed, [], "not repainted: " + missed.join());
    assert.ok(want.length > 70, String(want.length));
    for (const id of ["road_major_rail", "tunnel_transit_rail_hatching", "road_path_pedestrian", "boundary_2", "park_outline", "aeroway_runway", "natural_earth", "water_intermittent"])
      assert.ok(!touched.has(id), id + " left as is");
    assert.equal(get(ops, "tunnel_street_casing", "line-color"), (dark ? PALETTE.dark : PALETTE.light).casing);
    assert.equal(get(ops, "bridge_street", "line-color"), (dark ? PALETTE.dark : PALETTE.light).minor);
    assert.deepEqual(ops.filter(o => o.id === "poi_r20").map(o => o.value), ["none"]);
  }
});
test("street labels stay readable under the haze (3:1 or more), light and dark", () => {
  for (const c of [PALETTE.light, PALETTE.dark]) assert.ok(labelContrastUnderHaze(c) >= 3, `${c.haze}: ${labelContrastUnderHaze(c).toFixed(2)}`);
  assert.ok(labelContrastUnderHaze({ ...PALETTE.light, haze: "rgba(206,211,208,0.8)" }) < 3, "the old haze was too thick");
});
