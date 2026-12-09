import { test } from "node:test";
import assert from "node:assert/strict";
import { REGIONS, DEFAULT_REGION, regionById, nearestRegion, cellOf, cellKey, cellBox } from "../region.js";
import { dist } from "../geo.js";

test("REGIONS: default is Skyss, no Ruter, every entry has a centre", () => {
  assert.equal(DEFAULT_REGION, "SKY");
  assert.equal(REGIONS[0].id, "SKY");
  assert.ok(!REGIONS.some(r => r.id === "RUT"));
  for (const r of REGIONS) assert.ok(r.name && r.centre.length === 2 && r.zoom > 0, r.id);
});

test("regionById: known id, unknown falls back to Skyss", () => {
  assert.equal(regionById("ATB").id, "ATB");
  assert.equal(regionById("nope").id, "SKY");
  assert.equal(regionById(null).id, "SKY");
});

test("nearestRegion: picks the nearest centre", () => {
  assert.equal(nearestRegion({ lat: 60.39, lon: 5.33 })?.id, "SKY");     // Bergen
  assert.equal(nearestRegion({ lat: 63.42, lon: 10.40 })?.id, "ATB");    // Trondheim
  assert.equal(nearestRegion({ lat: 58.85, lon: 5.73 })?.id, "KOL");     // Sandnes
  assert.equal(nearestRegion({ lat: 69.65, lon: 18.96 })?.id, "TRO");    // Tromsø
});

test("nearestRegion: null when every centre is too far (Oslo, abroad)", () => {
  assert.equal(nearestRegion({ lat: 59.91, lon: 10.75 }, 30000), null);  // Oslo: Drammen is ~35 km away
  assert.equal(nearestRegion({ lat: 52.52, lon: 13.40 }), null);         // Berlin
  assert.equal(nearestRegion(null), null);
});

test("cellOf / cellKey: stable for nearby points, different across a cell edge", () => {
  const a = cellOf({ lat: 60.391, lon: 5.321 }), b = cellOf({ lat: 60.399, lon: 5.399 });
  assert.equal(cellKey(a), cellKey(b));
  assert.notEqual(cellKey(a), cellKey(cellOf({ lat: 60.401, lon: 5.321 })));
  assert.notEqual(cellKey(a), cellKey(cellOf({ lat: 60.391, lon: 5.401 })));
  assert.equal(cellKey(cellOf({ lat: 60.3, lon: 5.2 })), cellKey(cellOf({ lat: 60.3000001, lon: 5.2000001 })));
  assert.match(cellKey(a), /^c:-?\d+:-?\d+$/);
});

test("cellBox: covers at least 6 km around any point in the cell", () => {
  for (const p of [{ lat: 60.391, lon: 5.321 }, { lat: 60.399, lon: 5.399 }, { lat: 69.651, lon: 18.95 }, { lat: 58.1, lon: 7.99 }]) {
    const b = cellBox(cellOf(p));
    assert.ok(b.minLat < p.lat && p.lat < b.maxLat && b.minLon < p.lon && p.lon < b.maxLon);
    for (const edge of [{ lat: b.minLat, lon: p.lon }, { lat: b.maxLat, lon: p.lon }, { lat: p.lat, lon: b.minLon }, { lat: p.lat, lon: b.maxLon }])
      assert.ok(dist(p, edge) >= 5990, `${JSON.stringify(p)} → ${JSON.stringify(edge)}: ${dist(p, edge)}`);
    // …but not much more: the stop query stays small (under ~35 km across)
    assert.ok(dist({ lat: b.minLat, lon: p.lon }, { lat: b.maxLat, lon: p.lon }) < 35000);
    assert.ok(dist({ lat: p.lat, lon: b.minLon }, { lat: p.lat, lon: b.maxLon }) < 35000);
  }
});
