import { test } from "node:test";
import assert from "node:assert/strict";
import { dist, bearing, angleDiff, toXY, fromXY, cumulative, project, pointAt, decodePolyline, originOf } from "../geo.js";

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

test("projection uses the local latitude: Tromsø, Alta and Trondheim lengths match haversine", () => {
  for (const a of [{ lat: 69.6492, lon: 18.9553 }, { lat: 69.9689, lon: 23.2716 }, { lat: 63.4305, lon: 10.3951 }]) {
    const b = { lat: a.lat, lon: a.lon + 0.05 }, c = { lat: a.lat + 0.01, lon: a.lon + 0.05 };
    const o = originOf([a, b, c]);
    const xy = [a, b, c].map(p => toXY(p, o)), cum = cumulative(xy);
    const ab = dist(a, b), bc = dist(b, c);   // Tromsø: ~1940 m east-west
    assert.ok(Math.abs(cum[1] - ab) / ab < 0.003, `${a.lat}: east-west ${cum[1]} vs ${ab}`);
    assert.ok(Math.abs(cum[2] - cum[1] - bc) / bc < 0.003, `${a.lat}: north-south ${cum[2] - cum[1]} vs ${bc}`);
    const r = project({ lat: a.lat + 0.001, lon: a.lon + 0.025 }, xy, cum, o);
    assert.ok(Math.abs(r.d - ab / 2) < 3 && Math.abs(r.dist - dist(a, { lat: a.lat + 0.001, lon: a.lon })) < 3, JSON.stringify(r));
    const mid = pointAt(xy, cum, ab / 2, o);
    assert.ok(dist(mid, { lat: a.lat, lon: a.lon + 0.025 }) < 1);
  }
  // Known value: 0.05° of longitude at 69.6492°N is 1933.5 m (haversine)
  assert.ok(Math.abs(dist({ lat: 69.6492, lon: 18.9553 }, { lat: 69.6492, lon: 19.0053 }) - 1933.5) < 0.5);
});
