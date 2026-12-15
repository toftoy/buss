// Layer ids, types and source layers of OpenFreeMap’s «liberty» style, in its order, taken from the
// real style (https://tiles.openfreemap.org/styles/liberty, sprite ofm_f384, fetched 2026-12-15). Used to
// check that the game palette covers the land, water, roads, buildings and labels of the real style, and
// hides its clutter.
const L = (type, sl, ...ids) => ids.map(id => ({ id, type, "source-layer": sl }));
export const LIBERTY = [
  { id: "background", type: "background" },
  { id: "natural_earth", type: "raster" },
  ...L("fill", "park", "park"),
  ...L("line", "park", "park_outline"),
  ...L("fill", "landuse", "landuse_residential"),
  ...L("fill", "landcover", "landcover_wood", "landcover_grass", "landcover_ice", "landcover_wetland"),
  ...L("fill", "landuse", "landuse_pitch", "landuse_track", "landuse_cemetery", "landuse_hospital", "landuse_school"),
  ...L("line", "waterway", "waterway_tunnel", "waterway_river", "waterway_other"),
  ...L("fill", "water", "water"),
  ...L("fill", "landcover", "landcover_sand"),
  ...L("fill", "aeroway", "aeroway_fill"),
  ...L("line", "aeroway", "aeroway_runway", "aeroway_taxiway"),
  ...L("line", "transportation", "tunnel_motorway_link_casing", "tunnel_service_track_casing", "tunnel_link_casing", "tunnel_street_casing",
    "tunnel_secondary_tertiary_casing", "tunnel_trunk_primary_casing", "tunnel_motorway_casing", "tunnel_path_pedestrian",
    "tunnel_motorway_link", "tunnel_service_track", "tunnel_link", "tunnel_minor", "tunnel_secondary_tertiary", "tunnel_trunk_primary",
    "tunnel_motorway", "tunnel_major_rail", "tunnel_major_rail_hatching", "tunnel_transit_rail", "tunnel_transit_rail_hatching"),
  ...L("fill", "transportation", "road_area_pattern"),
  ...L("line", "transportation", "road_motorway_link_casing", "road_service_track_casing", "road_link_casing", "road_minor_casing",
    "road_secondary_tertiary_casing", "road_trunk_primary_casing", "road_motorway_casing", "road_path_pedestrian", "road_motorway_link",
    "road_service_track", "road_link", "road_minor", "road_secondary_tertiary", "road_trunk_primary", "road_motorway", "road_major_rail",
    "road_major_rail_hatching", "road_transit_rail", "road_transit_rail_hatching"),
  ...L("symbol", "transportation", "road_one_way_arrow", "road_one_way_arrow_opposite"),
  ...L("line", "transportation", "bridge_motorway_link_casing", "bridge_service_track_casing", "bridge_link_casing", "bridge_street_casing",
    "bridge_path_pedestrian_casing", "bridge_secondary_tertiary_casing", "bridge_trunk_primary_casing", "bridge_motorway_casing",
    "bridge_path_pedestrian", "bridge_motorway_link", "bridge_service_track", "bridge_link", "bridge_street", "bridge_secondary_tertiary",
    "bridge_trunk_primary", "bridge_motorway", "bridge_major_rail", "bridge_major_rail_hatching", "bridge_transit_rail",
    "bridge_transit_rail_hatching"),
  ...L("fill", "building", "building"),
  ...L("fill-extrusion", "building", "building-3d"),
  ...L("line", "boundary", "boundary_3", "boundary_2", "boundary_disputed"),
  ...L("symbol", "waterway", "waterway_line_label"),
  ...L("symbol", "water_name", "water_name_point_label", "water_name_line_label"),
  ...L("symbol", "poi", "poi_r20", "poi_r7", "poi_r1", "poi_transit"),
  ...L("symbol", "transportation_name", "highway-name-path", "highway-name-minor", "highway-name-major", "highway-shield-non-us",
    "highway-shield-us-interstate", "road_shield_us"),
  ...L("symbol", "aerodrome_label", "airport"),
  ...L("symbol", "place", "label_other", "label_village", "label_town", "label_state", "label_city", "label_city_capital", "label_country_3",
    "label_country_2", "label_country_1"),
];
// The layers the real style draws with a fill pattern (hatching) or a dashed line
export const PATTERNED = ["landcover_wetland", "road_area_pattern"];
export const DASHED = ["park_outline", "waterway_tunnel", "tunnel_motorway_link_casing", "tunnel_service_track_casing", "tunnel_motorway_casing", "tunnel_path_pedestrian", "tunnel_major_rail_hatching", "tunnel_transit_rail_hatching", "road_path_pedestrian", "road_major_rail_hatching", "road_transit_rail_hatching", "bridge_path_pedestrian_casing", "bridge_path_pedestrian", "bridge_major_rail_hatching", "bridge_transit_rail_hatching", "boundary_3", "boundary_disputed"];
