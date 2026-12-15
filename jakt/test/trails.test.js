import { test } from "node:test";
import assert from "node:assert/strict";
import { stepTrails, trailFeatures, trailSig, nearTo, trailColour, streak, TRAILS, HUES } from "../trails.js";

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
test("trailFeatures: one line per bus (drawn as a smoothed streak), fading towards the tail, and a head per bus, in the line's colour", () => {
  let tr = new Map();
  for (let i = 0; i < 5; i++) tr = stepTrails(tr, [v("A", 60.39 + i * 0.001, T0 + i * 10000), v("C", 60.4, T0 + i * 10000, { line: "50E" })], T0 + i * 10000);
  const { lines, heads } = trailFeatures(tr, T0 + 40000);
  assert.equal(lines.features.length, 1, "C stood still: no line");
  const [f] = lines.features;
  assert.equal(f.geometry.coordinates.length, 5, "one line through all of A's points, no line per step");
  assert.deepEqual(f.geometry.coordinates.at(-1), [5.33, 60.394]);
  assert.ok(f.properties.a0 < f.properties.a1, "the tail fainter than the head: " + JSON.stringify(f.properties));
  assert.equal(f.properties.a1, 1);
  assert.equal(f.properties.c, trailColour("3"));
  assert.deepEqual(heads.features.map(f => f.properties.id), ["A"], "no glowing dot for the parked bus C");
  const h = heads.features.find(f => f.properties.id === "A");
  assert.deepEqual(h.geometry.coordinates, [5.33, 60.394]);
  assert.equal(h.properties.c, trailColour("3"));
  assert.equal(h.properties.dest, "Sentrum");
  assert.equal(h.properties.b, null, "no bearing in the feed: none on the head (the map turns it along its trail)");
  assert.equal(trailColour("3"), trailColour("3"));
});
test("trailFeatures: the head carries the feed's latest bearing, when there is one", () => {
  let tr = new Map();
  for (let i = 0; i < 3; i++) tr = stepTrails(tr, [v("A", 60.39 + i * 0.001, T0 + i * 10000, { bearing: 10 * i }), v("B", 60.40 + i * 0.001, T0 + i * 10000, { bearing: "?" })], T0 + i * 10000);
  const b = Object.fromEntries(trailFeatures(tr, T0 + 20000).heads.features.map(f => [f.properties.id, f.properties.b]));
  assert.deepEqual(b, { A: 20, B: null });
});
test("trailFeatures: a jump of more than ~400 m between two polls breaks the trail (no straight line across town)", () => {
  let tr = new Map();
  const lats = [60.39, 60.391, 60.392, 60.3975, 60.3985, 60.3995];   // 60.392 → 60.3975: ~610 m
  lats.forEach((lat, i) => { tr = stepTrails(tr, [v("A", lat, T0 + i * 15000)], T0 + i * 15000); });
  const { lines, heads } = trailFeatures(tr, T0 + 5 * 15000);
  assert.deepEqual(lines.features.map(f => f.geometry.coordinates.map(c => c[1])), [[60.39, 60.391, 60.392], [60.3975, 60.3985, 60.3995]]);
  assert.equal(heads.features.length, 1);
  assert.ok(TRAILS.BREAK_M >= 300 && TRAILS.BREAK_M <= 500);
  // a lone point between two jumps draws nothing
  tr = new Map();
  [60.39, 60.391, 60.40, 60.391, 60.392].forEach((lat, i) => { tr = stepTrails(tr, [v("B", lat, T0 + i * 15000)], T0 + i * 15000); });
  assert.deepEqual(trailFeatures(tr, T0 + 60000).lines.features.map(f => f.geometry.coordinates.length), [2, 2]);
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
test("streak: a smooth curve through every point of the trail, without overshoot, a few pixels between samples", () => {
  const p = [[0, 0], [100, 0], [100, 100], [110, 300], [400, 310]];   // a right angle, an uneven step, a long one
  const s = streak(p);
  for (const q of p) assert.ok(s.some(r => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-6), "passes through " + q);
  assert.deepEqual(s[0], p[0]); assert.deepEqual(s.at(-1).slice(0, 2), p.at(-1));
  for (let i = 1; i < s.length; i++) assert.ok(Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]) <= 13, "gap at " + i);
  // stays within the trail's box, give or take a few per cent (no loops or wide swings past the corners)
  assert.ok(s.every(([x, y]) => x >= -16 && x <= 416 && y >= -16 && y <= 326), JSON.stringify(s.find(([x, y]) => x < -16 || x > 416 || y < -16 || y > 326)));
  assert.ok(s.length > 40);
  assert.deepEqual(streak([[0, 0], [5, 5]]), [[0, 0], [5, 5]], "two points: a straight line");
});
test("trailColour: only cool, luminous hues (teal to violet), whatever the line — never red, orange, yellow or pink", () => {
  const hsl = c => { const n = parseInt(c.slice(1), 16), [r, g, b] = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => v / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const h = d === 0 ? 0 : mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    return { h: (h + 360) % 360, s: d / (1 - Math.abs(mx + mn - 1) || 1), l: (mx + mn) / 2 }; };
  assert.ok(HUES.length >= 5);
  const lines = [...Array(300).keys()].map(String).concat(["50E", "1", "2", "3", "4", "5", "6", "20", "N60", "", null, "Flybussen"]);
  const used = new Set();
  for (const line of lines) {
    const c = trailColour(line), { h, s, l } = hsl(c);
    used.add(c);
    assert.ok(HUES.includes(c));
    assert.ok(h >= 165 && h <= 275, `${line}: ${c} hue ${h.toFixed(0)}`);
    assert.ok(s >= 0.6 && l >= 0.4 && l <= 0.75, `${line}: ${c} luminous`);
  }
  assert.ok(used.size >= 5, "lines spread over the hues: " + used.size);
});
