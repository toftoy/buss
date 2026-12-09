import { test } from "node:test";
import assert from "node:assert/strict";
import { REGIONS, DEFAULT_REGION, regionById, nearestRegion, cellOf, cellKey, cellBox, cellFromKey, inBox, pinCell, nearPin, prunePins, unsupportedAt } from "../region.js";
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

test("cellFromKey / inBox", () => {
  const c = cellOf({ lat: 60.395, lon: 5.3245 });
  assert.deepEqual(cellFromKey(cellKey(c)), c);
  assert.equal(cellFromKey("junk"), null);
  assert.ok(inBox({ lat: 60.395, lon: 5.3245 }, cellBox(c)));
  assert.ok(!inBox({ lat: 60.6, lon: 5.3245 }, cellBox(c)));
});

test("pinCell: the day's pin (cell + point) stays within 6 km, so crossing a cell edge changes nothing", () => {
  const torget = { lat: 60.3950, lon: 5.3245 }, northOfEdge = { lat: 60.4030, lon: 5.3270 };   // ~900 m apart, across 60.4°
  assert.notEqual(cellKey(cellOf(torget)), cellKey(cellOf(northOfEdge)));
  let pins = pinCell([], torget);
  assert.deepEqual(pins, [{ k: cellKey(cellOf(torget)), lat: 60.395, lon: 5.3245 }]);
  assert.equal(pinCell(pins, northOfEdge), pins);                     // same array: nothing to save
  assert.equal(pinCell(pins, { lat: 60.44, lon: 5.3245 }), pins);     // 5 km away: still the same pin
  const far = { lat: 60.62, lon: 5.33 };                              // Knarvik area, 25 km
  pins = pinCell(pins, far);
  assert.equal(pins.length, 2);
  assert.equal(pins[1].k, cellKey(cellOf(far)));
  const back = pinCell(pins, northOfEdge);                            // back in town: the earlier pin (its own point) comes back
  assert.deepEqual(back.map(x => x.k), [cellKey(cellOf(far)), cellKey(cellOf(torget))]);
  assert.equal(back[1].lat, 60.395);
});

test("nearPin: only stops within 6 km of the pinned point", () => {
  const pin = { k: "c:603:26", lat: 60.395, lon: 5.3245 };
  const pool = [{ id: "a", lat: 60.40, lon: 5.33 }, { id: "b", lat: 60.44, lon: 5.3245 }, { id: "c", lat: 60.46, lon: 5.3245 }, { id: "d", lat: 60.395, lon: 5.45 }];
  assert.deepEqual(nearPin(pool, pin).map(s => s.id), ["a", "b"]);   // c: 7.2 km north, d: 6.9 km east
});

test("prunePins keeps the two newest days", () => {
  const m = { "2026-12-07": [1], "2026-12-09": [3], "2026-12-08": [2] };
  assert.deepEqual(prunePins(m), { "2026-12-08": [2], "2026-12-09": [3] });
  assert.deepEqual(prunePins(null), {});
  assert.deepEqual(prunePins({ x: "bad", "2026-12-09": [3] }), { "2026-12-09": [3] });
});

test("unsupportedAt: Oslo (Ruter sends no positions) within 25 km of Oslo S, not Drammen or Bergen", () => {
  assert.match(unsupportedAt({ lat: 59.9111, lon: 10.7528 })?.note || "", /Ruter \(Oslo\) deler ikke bussposisjoner med Entur/);
  assert.ok(unsupportedAt({ lat: 59.95, lon: 10.60 }));                // Bærum-ish
  assert.equal(unsupportedAt({ lat: 59.7439, lon: 10.2045 }), null);  // Drammen
  assert.equal(unsupportedAt({ lat: 60.39, lon: 5.33 }), null);
  assert.equal(unsupportedAt(null), null);
});
