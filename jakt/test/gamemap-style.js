// A small stand-in for the OpenFreeMap «liberty» style, for browser tests and screenshots: the same
// layer ids (so the game palette applies), with inline GeoJSON around the test line in Bergen
// (lon 5.33, lat 60.39–60.41) instead of vector tiles. No glyphs or sprites, so no network at all.
const box = (w, s, e, n, props = {}) => ({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });
const line = (coords, props = {}) => ({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: coords } });
const fc = features => ({ type: "geojson", data: { type: "FeatureCollection", features } });
const S = 60.375, N = 60.425;

export function testStyle() {
  const minor = [], buildings = [];
  for (let lat = 60.377; lat < N; lat += 0.0022) minor.push(line([[5.317, lat], [5.3445, lat]]));
  for (const lon of [5.3225, 5.3265, 5.3385]) minor.push(line([[lon, S], [lon, N]]));
  let h = 7;
  for (let lat = 60.3775; lat < N - 0.001; lat += 0.0011) for (const lon of [5.3185, 5.3235, 5.3275, 5.3318, 5.3398, 5.3418]) {
    if (lon > 5.334 && lon < 5.343 && lat > 60.396 && lat < 60.402) continue;   // the park
    h = (h * 7 + 5) % 29;
    buildings.push(box(lon, lat, lon + 0.0011, lat + 0.00045, { render_height: 6 + h, render_min_height: 0 }));
  }
  return {
    version: 8, name: "liberty (test stand-in)",
    sources: {
      openmaptiles: { ...fc([]), attribution: "© OpenMapTiles © OpenStreetMap (testdata)" },
      wood: fc([box(5.29, S, 5.317, N), box(5.317, 60.412, 5.322, N)]),
      park: fc([box(5.334, 60.396, 5.343, 60.402)]),
      residential: fc([box(5.317, S, 5.3445, N)]),
      water: fc([box(5.3445, S, 5.39, N), box(5.338, 60.404, 5.3445, 60.409)]),
      roads: fc([line([[5.33, S], [5.33, N]], { kind: "primary" }), ...minor]),
      buildings: fc(buildings)
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#f8f4f0" } },
      { id: "landuse_residential", type: "fill", source: "residential", paint: { "fill-color": "#e0dfdf" } },
      { id: "landcover_wood", type: "fill", source: "wood", paint: { "fill-color": "#a0d06f" } },
      { id: "park", type: "fill", source: "park", paint: { "fill-color": "#d8e8c8" } },
      { id: "water", type: "fill", source: "water", paint: { "fill-color": "#a0c8f0" } },
      { id: "road_minor_casing", type: "line", source: "roads", filter: ["!=", ["get", "kind"], "primary"], paint: { "line-color": "#cfcdca", "line-width": 7 } },
      { id: "road_trunk_primary_casing", type: "line", source: "roads", filter: ["==", ["get", "kind"], "primary"], paint: { "line-color": "#e9ac77", "line-width": 12 } },
      { id: "road_minor", type: "line", source: "roads", filter: ["!=", ["get", "kind"], "primary"], paint: { "line-color": "#ffffff", "line-width": 5 } },
      { id: "road_trunk_primary", type: "line", source: "roads", filter: ["==", ["get", "kind"], "primary"], paint: { "line-color": "#ffeeaa", "line-width": 9 } },
      { id: "building", type: "fill", source: "buildings", maxzoom: 14, paint: { "fill-color": "#dfdbd7" } },
      { id: "building-3d", type: "fill-extrusion", source: "buildings", minzoom: 14, paint: { "fill-extrusion-color": "#e0dbd6", "fill-extrusion-height": ["get", "render_height"] } }
    ]
  };
}
