import { test } from "node:test";
import assert from "node:assert/strict";
import { RIDE, candidates, startRide, stepRide, endRide, setZen, atTerminus, segmentKey, summarize } from "../ride.js";
import { parsePatterns } from "../data.js";

// A straight line north along lon 5.33 with 5 stops 500 m apart
const q = (i) => ({ id: "Q" + i, name: "Stopp " + i, latitude: 60.39 + i * 0.0045, longitude: 5.33, stopPlace: { id: "S" + i, name: "Stopp " + i } });
const patterns = parsePatterns({ data: { line: { publicCode: "27", journeyPatterns: [
  { id: "P", directionType: "outbound", quays: [0, 1, 2, 3, 4].map(q), pointsOnLink: null, serviceJourneys: [{ id: "a" }] }] } } });
const bus = (lat, extra = {}) => ({ vehicleId: "B1", line: "27", lineRef: "SKY:Line:27", dest: "Stopp 4", lat, lon: 5.33, bearing: 0, status: "IN_PROGRESS", sj: "SJ", updated: 0, ...extra });

test("candidates: within 80 m, nearest first, wrong direction penalised", () => {
  const me = { lat: 60.39, lon: 5.3301 };
  const vs = [bus(60.39, { vehicleId: "near" }), bus(60.3904, { vehicleId: "mid", bearing: 180 }), bus(60.3903, { vehicleId: "mid2" }), bus(60.40, { vehicleId: "far" })];
  const c = candidates(me, vs, 0);
  assert.deepEqual(c.map(x => x.vehicle.vehicleId), ["near", "mid2", "mid"]);
  assert.ok(c[0].distance < 10);
});

// Ride 60 s along with the bus, 10 s steps, ~55 m per step
function rideAlong(ride, steps, { start = 0, startLat = 60.39, me = (lat) => ({ lat, lon: 5.3301 }), atT = () => false } = {}) {
  const events = [];
  for (let i = 0; i <= steps; i++) {
    const lat = startLat + i * 0.0005;
    const r = stepRide(ride, { now: start + i * 10000, me: me(lat, i), bus: bus(lat), atTerminus: atT(i) });
    ride = r.ride; events.push(r.event);
  }
  return { ride, events };
}

test("ride is pending until 30 s and 150 m of following, then confirmed and recording", () => {
  const { ride, events } = rideAlong(startRide(bus(60.39), 0), 6);
  assert.equal(events.indexOf("confirmed"), 3);
  assert.equal(ride.state, "confirmed");
  assert.equal(ride.samples.length, 4);
});

test("three misses in a row end the ride; tunnel freeze is not a miss", () => {
  let { ride } = rideAlong(startRide(bus(60.39), 0), 4);
  // bus keeps going, I stay behind
  let r;
  for (let i = 1; i <= 3; i++) r = stepRide(r?.ride || ride, { now: 40000 + i * 10000, me: { lat: 60.392, lon: 5.3301 }, bus: bus(60.392 + i * 0.002), atTerminus: false });
  assert.equal(r.event, "ended");
  assert.equal(r.ride.endReason, "left");

  // bus position stands still (tunnel or queue): no misses even if I'm 300 m away, for longer than 3 steps
  ({ ride } = rideAlong(startRide(bus(60.39), 0), 4));
  let t = 40000, fr = { ride };
  for (let i = 1; i <= 8; i++) fr = stepRide(fr.ride, { now: t += 10000, me: { lat: 60.395, lon: 5.3301 }, bus: bus(60.392), atTerminus: false });
  assert.notEqual(fr.ride.state, "ended");
  // bus reappears far away (out of the tunnel) and I'm with it: counts as a tunnel passage
  fr = stepRide(fr.ride, { now: t += 10000, me: { lat: 60.402, lon: 5.3301 }, bus: bus(60.402), atTerminus: false });
  assert.equal(fr.ride.tunnelPassages, 1);
  assert.equal(fr.ride.misses, 0);
});

test("no bus in the feed pauses the ride", () => {
  const r = stepRide(startRide(bus(60.39), 0), { now: 10000, me: { lat: 60.39, lon: 5.33 }, bus: null, atTerminus: false });
  assert.equal(r.event, "paused");
  assert.equal(r.ride.misses, 0);
});

test("arriving at the terminus ends a confirmed ride", () => {
  const { ride, events } = rideAlong(startRide(bus(60.39), 0), 6, { atT: i => i === 6 });
  assert.equal(events.at(-1), "ended");
  assert.equal(ride.endReason, "terminus");
});

test("atTerminus: bus heading for the pattern's last stop and within 150 m of it", () => {
  assert.equal(atTerminus(bus(60.408), patterns), true);
  assert.equal(atTerminus(bus(60.400), patterns), false);
  assert.equal(atTerminus(bus(60.408, { dest: "Et annet sted" }), patterns), false);
});

test("summarize: stops and segments passed while confirmed, with zen flags", () => {
  let ride = startRide(bus(60.39), 0), t = 0, r;
  // follow from Stopp 0 to past Stopp 3, zen switched on between Stopp 2 and Stopp 3
  for (let i = 0; i <= 30; i++) {
    if (i === 20) ride = setZen(ride, true);
    const lat = 60.39 + i * 0.0005;
    r = stepRide(ride, { now: t += 10000, me: { lat, lon: 5.3301 }, bus: bus(lat), atTerminus: false }); ride = r.ride;
  }
  ride = endRide(ride, t, "manual");
  const s = summarize(ride, patterns);
  // confirmed from step 3 (lat 60.3915), so Stopp 0 (60.39) is not passed while confirmed
  assert.deepEqual(s.stops.map(x => x.id), ["S1", "S2", "S3"]);
  assert.deepEqual(s.segments.map(x => x.key), [segmentKey("27", "S1", "S2"), segmentKey("27", "S2", "S3")]);
  assert.equal(s.segments[0].zen, false);
  assert.equal(s.segments[1].zen, true);
  assert.equal(s.allZen, false);
  assert.equal(segmentKey("27", "S2", "S1"), segmentKey("27", "S1", "S2"));
  assert.ok(s.path.length > 10 && s.path.every(p => "zen" in p));
});
