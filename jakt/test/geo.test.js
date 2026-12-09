import { test } from "node:test";
import assert from "node:assert/strict";
import { dist, bearing, angleDiff, toXY, fromXY, cumulative, project, pointAt, decodePolyline } from "../geo.js";

const torget = { lat: 60.3950, lon: 5.3245 };
const bryggen = { lat: 60.3975, lon: 5.3240 };

test("dist: Torget–Bryggen is about 280 m", () => {
  const d = dist(torget, bryggen);
  assert.ok(d > 270 && d < 290, `got ${d}`);
});

test("bearing: due north is 0, due east is 90", () => {
  assert.ok(Math.abs(bearing({ lat: 60, lon: 5 }, { lat: 61, lon: 5 })) < 0.5);
  assert.ok(Math.abs(bearing({ lat: 60, lon: 5 }, { lat: 60, lon: 5.1 }) - 90) < 0.5);
});

test("angleDiff wraps around", () => {
  assert.equal(angleDiff(350, 10), 20);
  assert.equal(angleDiff(10, 350), 20);
  assert.equal(angleDiff(90, 270), 180);
});

test("toXY/fromXY round trip", () => {
  const p = fromXY(toXY(torget));
  assert.ok(dist(p, torget) < 0.01);
});

test("project onto a polyline gives distance along and offset", () => {
  const xy = [toXY({ lat: 60.39, lon: 5.33 }), toXY({ lat: 60.40, lon: 5.33 })];
  const cum = cumulative(xy);
  assert.ok(Math.abs(cum[1] - 1105) < 10, `length ${cum[1]}`);
  const r = project({ lat: 60.395, lon: 5.331 }, xy, cum);
  assert.ok(Math.abs(r.d - 552) < 10, `d ${r.d}`);
  assert.ok(r.dist > 50 && r.dist < 60, `dist ${r.dist}`);
  assert.equal(r.seg, 0);
  const mid = pointAt(xy, cum, cum[1] / 2);
  assert.ok(Math.abs(mid.lat - 60.395) < 0.0005);
});

test("decodePolyline decodes Google format (precision 5)", () => {
  // "_p~iF~ps|U_ulLnnqC_mqNvxq`@" = (38.5,-120.2),(40.7,-120.95),(43.252,-126.453)
  const pts = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.deepEqual(pts.map(p => [p.lat, p.lon]), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
});
