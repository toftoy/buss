import { test } from "node:test";
import assert from "node:assert/strict";
import { RIDE, candidates, startRide, stepRide, endRide, setZen, atTerminus, segmentKey, summarize, expireIfStale } from "../ride.js";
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
  assert.equal(ride.samples.length, 8, "from boarding (the check-in position, then the pending steps) once confirmed");
  assert.equal(ride.samples[0].lat, 60.39);
  assert.deepEqual(ride.early, []);
});

test("a late confirmation (tunnels, no GPS) still counts from where the bus was at check-in: the stops in between are passed", () => {
  let ride = startRide(bus(60.39), 0), t = 0;
  // GPS gone (a tunnel) from check-in at Stopp 0 until past Stopp 2: no following, no confirmation; then confirmed by Stopp 3
  for (let lat = 60.3905; lat <= 60.4; lat += 0.0005) ride = stepRide(ride, { now: t += 10000, me: null, bus: bus(lat) }).ride;
  assert.equal(ride.state, "pending");
  for (let lat = 60.4005, i = 0; i < 8; i++, lat += 0.0005) ride = stepRide(ride, { now: t += 10000, me: { lat, lon: 5.3301 }, bus: bus(lat) }).ride;
  assert.equal(ride.state, "confirmed");
  assert.equal(ride.samples[0].lat, 60.39, "from the check-in");
  assert.deepEqual(summarize(endRide(ride, t, "manual"), patterns).stops.map(x => x.id), ["S0", "S1", "S2", "S3"]);
});

test("while pending the ride is kept aside (early), not in samples; a ride never confirmed keeps none", () => {
  let { ride } = rideAlong(startRide(bus(60.39), 0), 2);
  assert.equal(ride.state, "pending");
  assert.equal(ride.samples.length, 0, "no points before confirmation");
  assert.equal(ride.early.length, 3);
  // away from the bus: that step is not kept
  ride = stepRide(ride, { now: 30000, me: { lat: 60.39, lon: 5.34 }, bus: bus(60.3915) }).ride;
  assert.equal(ride.early.length, 3);
  ride = endRide(ride, 40000, "manual");
  assert.equal(ride.samples.length, 0, "never confirmed: nothing to score");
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

test("tunnel: the bus drives on while the phone has no good fix — no misses, the ride goes on", () => {
  const { ride } = rideAlong(startRide(bus(60.39), 0), 4);
  let r = { ride }, t = 40000;
  // the phone's last fix stays at the tunnel mouth; the bus's reported position keeps moving away
  for (let i = 1; i <= 10; i++) r = stepRide(r.ride, { now: t += 10000, me: { lat: 60.392, lon: 5.3301 }, meNew: false, bus: bus(60.392 + i * 0.002), atTerminus: false });
  assert.equal(r.event, "uncertain");
  assert.equal(r.ride.state, "confirmed");
  assert.equal(r.ride.misses, 0);
  // out of the tunnel: a good fix next to the bus again
  r = stepRide(r.ride, { now: t += 10000, me: { lat: 60.414, lon: 5.3301 }, bus: bus(60.414), atTerminus: false });
  assert.equal(r.ride.state, "confirmed");
  assert.equal(r.ride.misses, 0);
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
  // confirmed at step 3, but it counts from boarding: Stopp 0 (60.39) was passed too
  assert.deepEqual(s.stops.map(x => x.id), ["S0", "S1", "S2", "S3"]);
  assert.deepEqual(s.segments.map(x => x.key), [segmentKey("27", "S0", "S1"), segmentKey("27", "S1", "S2"), segmentKey("27", "S2", "S3")]);
  assert.equal(s.segments[1].zen, false);
  assert.equal(s.segments[2].zen, true);
  assert.equal(s.allZen, false);
  assert.equal(segmentKey("27", "S2", "S1"), segmentKey("27", "S1", "S2"));
  assert.ok(s.path.length > 10 && s.path.every(p => "zen" in p));
});

// --- final-review fixes ---
const M = 1 / 110540;   // one metre of latitude in degrees (roughly)

test("lagging bus positions: speed × lag is tolerated, so a fresh ride on a fast road is not 'left' (finding 1)", () => {
  // 40 km/h ≈ 11 m/s; the feed's position is 13.5 s old, so the player is ~150 m ahead of it
  let { ride } = rideAlong(startRide(bus(60.39), 0), 4);
  assert.equal(ride.state, "confirmed");
  let t = 40000, lat = 60.392, r = { ride };
  for (let i = 1; i <= 6; i++) {
    lat += 110 * M; t += 10000;
    r = stepRide(r.ride, { now: t, me: { lat: lat + 150 * M, lon: 5.3301 }, bus: bus(lat, { updated: t - 13500 }), atTerminus: false });
    assert.notEqual(r.event, "miss", `step ${i}`);
  }
  assert.equal(r.ride.state, "confirmed");
  assert.ok(r.ride.busSpeed > 10 && r.ride.busSpeed < 12, String(r.ride.busSpeed));
});

test("lag tolerance is capped: a very old position does not hide that the player left (finding 1)", () => {
  let { ride } = rideAlong(startRide(bus(60.39), 0), 4);
  let t = 40000, lat = 60.392, r = { ride };
  for (let i = 1; i <= 3; i++) {
    lat += 220 * M; t += 10000;   // 80 km/h, position 10 minutes old, player 1 km away
    r = stepRide(r.ride, { now: t, me: { lat: lat + 1000 * M, lon: 5.3301 }, bus: bus(lat, { updated: t - 600000 }), atTerminus: false });
  }
  assert.equal(r.event, "ended");
  assert.equal(r.ride.endReason, "left");
});

test("candidates: a lagging bus counts within 80 m plus speed × lag (finding 1)", () => {
  const me = { lat: 60.39, lon: 5.3301 }, now = 1e12;
  const v = bus(60.39 + 140 * M, { updated: now - 15000 });   // ~140 m away, 15 s old
  assert.equal(candidates(me, [v], null).length, 0, "without now: plain 80 m");
  assert.equal(candidates(me, [{ ...v, updated: now }], null, now).length, 0, "fresh position: plain 80 m");
  const c = candidates(me, [v], null, now);
  assert.equal(c.length, 1);
  assert.ok(c[0].distance > 130, "distance shown is the real one");
  assert.equal(candidates(me, [bus(60.39 + 400 * M, { updated: now - 600000 })], null, now).length, 0, "capped");
});

test("a bus frozen in place for more than STILL_MAX_MS no longer excuses misses (finding 2)", () => {
  let { ride } = rideAlong(startRide(bus(60.39), 0), 4);
  let t = 40000, r = { ride };
  const off = { lat: 60.392 + 500 * M, lon: 5.3301 };   // player got off and walked away
  // a few minutes of frozen bus: still uncertain, not ended (could be a tunnel or a queue)
  while (t < 40000 + RIDE.STILL_MAX_MS - 10000) { t += 10000; r = stepRide(r.ride, { now: t, me: off, bus: bus(60.392), atTerminus: false }); assert.equal(r.event, "uncertain"); }
  // after that, misses count and the ride ends after MAX_MISSES polls
  const events = [];
  for (let i = 0; i < 6 && r.ride.state !== "ended"; i++) { t += 10000; r = stepRide(r.ride, { now: t, me: off, bus: bus(60.392), atTerminus: false }); events.push(r.event); }
  assert.equal(r.ride.state, "ended");
  assert.equal(r.ride.endReason, "left");
  assert.ok(events.length <= RIDE.MAX_MISSES + 1, events.join());
  // standing next to a frozen bus for a long time (queue) is fine
  ({ ride } = rideAlong(startRide(bus(60.39), 0), 4)); t = 40000; r = { ride };
  for (let i = 0; i < 60; i++) { t += 10000; r = stepRide(r.ride, { now: t, me: { lat: 60.392, lon: 5.3301 }, bus: bus(60.392), atTerminus: false }); }
  assert.equal(r.ride.state, "confirmed");
});

test("standing next to a waiting bus with GPS jitter does not confirm the ride (finding 3)", () => {
  let r = { ride: startRide(bus(60.39), 0) };
  for (let i = 0; i <= 18; i++) {   // 3 minutes, the phone jumps ±25 m every poll
    const me = { lat: 60.39 + (i % 2 ? 25 : -25) * M, lon: 5.3301 };
    r = stepRide(r.ride, { now: i * 10000, me, bus: bus(60.39), atTerminus: false });
  }
  assert.equal(r.ride.state, "pending");
  assert.equal(r.ride.followM, 0);
});

test("followM counts the bus's movement while the player is near it (finding 3)", () => {
  // the phone's GPS barely moves (bad fix), but the bus drives 55 m per poll with the player next to it
  let r = { ride: startRide(bus(60.39), 0) };
  for (let i = 0; i <= 3; i++) r = stepRide(r.ride, { now: i * 10000, me: { lat: 60.3908, lon: 5.3301 }, bus: bus(60.39 + i * 0.0005), atTerminus: false });
  assert.equal(r.ride.state, "confirmed");
  assert.ok(r.ride.followM > 150 && r.ride.followM < 180, String(r.ride.followM));
});

test("patterns without quays or shape don't break atTerminus or summarize (finding 7)", () => {
  const broken = { id: "X", line: "27", direction: "", trips: 1, quays: [], xy: [], cum: [] };
  assert.equal(atTerminus(bus(60.408), [broken]), false);
  assert.equal(atTerminus(bus(60.408), [broken, ...patterns]), true);
  const { ride } = rideAlong(startRide(bus(60.39), 0), 30);
  const s = summarize(endRide(ride, 300000, "manual"), [broken, ...patterns]);
  assert.ok(s.stops.length >= 3, JSON.stringify(s.stops));
  assert.doesNotThrow(() => summarize(endRide(ride, 300000, "manual"), [broken]));
});

test("expireIfStale: a ride not stepped for over RESUME_MAX_MS ends where it was last seen (finding 5)", () => {
  const { ride } = rideAlong(startRide(bus(60.39), 0), 6);   // last step at 60 s
  assert.equal(expireIfStale(ride, 60000 + RIDE.RESUME_MAX_MS), ride);
  const e = expireIfStale(ride, 60000 + RIDE.RESUME_MAX_MS + 1);
  assert.equal(e.state, "ended");
  assert.equal(e.endedAt, 60000);
  assert.equal(e.endReason, "stale");
  const fresh = startRide(bus(60.39), 1000);   // never stepped: counts from startedAt
  assert.equal(expireIfStale(fresh, 1000 + RIDE.RESUME_MAX_MS + 1).endedAt, 1000);
});

test("startRide keeps the line's lineRef so route data can be re-fetched (finding 7)", () => {
  assert.equal(startRide(bus(60.39), 0).lineRef, "SKY:Line:27");
});
