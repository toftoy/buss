import { test } from "node:test";
import assert from "node:assert/strict";
import { stepTrails, trailFeatures, trailSig, nearTo, trailColour, TRAILS } from "../trails.js";

const T0 = Date.parse("2026-03-01T18:00:00Z");
const v = (id, lat, t = T0, o = {}) => ({ vehicleId: id, line: "3", dest: "Sentrum", lat, lon: 5.33, updated: t, ...o });

test("stepTrails: positions add up per bus; the ride's own bus is skipped", () => {
  let tr = new Map();
  for (let i = 0; i < 4; i++) tr = stepTrails(tr, [v("A", 60.39 + i * 0.001, T0 + i * 10000), v("ME", 60.4, T0 + i * 10000)], T0 + i * 10000, { skip: "ME" });
  assert.deepEqual([...tr.keys()], ["A"]);
  assert.equal(tr.get("A").pts.length, 4);
  assert.equal(tr.get("A").pts.at(-1).lat, 60.393);
  assert.equal(tr.get("A").line, "3");
});
test("stepTrails: pruned by age (~3 min) and by count (18 points)", () => {
  let tr = new Map();
  for (let i = 0; i < 40; i++) tr = stepTrails(tr, [v("A", 60.39 + i * 0.001, T0 + i * 10000)], T0 + i * 10000);
  const pts = tr.get("A").pts;
  assert.equal(pts.length, TRAILS.MAX_PTS);
  assert.ok(pts.every(p => T0 + 39 * 10000 - p.t <= TRAILS.MAX_AGE_MS));
  assert.equal(pts.at(-1).lat, 60.429);
  // every 20 s: the 3-minute limit bites first
  tr = new Map();
  for (let i = 0; i < 20; i++) tr = stepTrails(tr, [v("B", 60.39 + i * 0.001, T0 + i * 20000)], T0 + i * 20000);
  assert.equal(tr.get("B").pts.length, 10);
});
test("stepTrails: a bus standing still refreshes its point instead of repeating it; an older report is ignored", () => {
  let tr = stepTrails(new Map(), [v("A", 60.39, T0)], T0);
  tr = stepTrails(tr, [v("A", 60.39, T0 + 10000)], T0 + 10000);
  assert.equal(tr.get("A").pts.length, 1); assert.equal(tr.get("A").pts[0].t, T0 + 10000);
  tr = stepTrails(tr, [v("A", 60.391, T0 + 5000)], T0 + 20000);
  assert.equal(tr.get("A").pts.length, 1);
});
test("stepTrails: vanished buses are dropped; a failed poll keeps the trails (only ageing them out)", () => {
  let tr = stepTrails(new Map(), [v("A", 60.39), v("B", 60.40)], T0);
  tr = stepTrails(tr, null, T0 + 10000);
  assert.deepEqual([...tr.keys()].sort(), ["A", "B"]);
  tr = stepTrails(tr, [v("A", 60.391, T0 + 20000)], T0 + 20000);
  assert.deepEqual([...tr.keys()], ["A"], "B is gone from the feed");
  tr = stepTrails(tr, null, T0 + 20000 + TRAILS.MAX_AGE_MS + 1);
  assert.equal(tr.size, 0, "all too old");
});
test("stepTrails + nearTo: only buses within ~4 km of the ride's bus or in view", () => {
  const bus = { lat: 60.39, lon: 5.33 }, view = { minLat: 60.5, maxLat: 60.52, minLon: 5.3, maxLon: 5.4 };
  const tr = stepTrails(new Map(), [v("near", 60.42), v("far", 60.45), v("inview", 60.51), v("ME", 60.39)], T0, { skip: "ME", near: nearTo(bus, view) });
  assert.deepEqual([...tr.keys()].sort(), ["inview", "near"]);
  // a bus that drives out of range loses its trail
  const tr2 = stepTrails(tr, [v("near", 60.43, T0 + 10000)], T0 + 10000, { near: nearTo(bus, null) });
  assert.equal(tr2.size, 0);
});
test("trailFeatures: a fading line per step and a head per bus, in the line's colour", () => {
  let tr = new Map();
  for (let i = 0; i < 5; i++) tr = stepTrails(tr, [v("A", 60.39 + i * 0.001, T0 + i * 10000), v("C", 60.4, T0 + i * 10000, { line: "50E" })], T0 + i * 10000);
  const { segs, heads } = trailFeatures(tr, T0 + 40000);
  assert.equal(segs.features.length, 4, "C stood still: no line");
  const a = segs.features.map(f => f.properties.a);
  assert.ok(a.every((x, i) => i === 0 || x >= a[i - 1]), "older steps fainter: " + a);
  assert.equal(a.at(-1), 1);
  assert.deepEqual(heads.features.map(f => f.properties.id), ["A"], "no glowing dot for the parked bus C");
  const h = heads.features.find(f => f.properties.id === "A");
  assert.deepEqual(h.geometry.coordinates, [5.33, 60.394]);
  assert.equal(h.properties.c, trailColour("3"));
  assert.equal(h.properties.dest, "Sentrum");
  assert.equal(trailColour("3"), trailColour("3"));
});
test("trailSig: changes with what is drawn, not with a parked bus's refreshed point", () => {
  let tr = stepTrails(new Map(), [v("A", 60.39), v("P", 60.40)], T0);
  assert.equal(trailSig(tr), "", "nothing has moved yet");
  tr = stepTrails(tr, [v("A", 60.391, T0 + 10000), v("P", 60.40, T0 + 10000)], T0 + 10000);
  const s1 = trailSig(tr);
  assert.notEqual(s1, "");
  const tr2 = stepTrails(tr, [v("A", 60.391, T0 + 10000), v("P", 60.40, T0 + 20000)], T0 + 20000);
  assert.equal(trailSig(tr2), s1, "only P's standing point was refreshed");
  assert.notEqual(trailSig(stepTrails(tr2, [v("A", 60.392, T0 + 30000)], T0 + 30000)), s1);
});
