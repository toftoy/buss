import { test } from "node:test";
import assert from "node:assert/strict";
import { RAIL, railName, railColour, whenText, departureText, groupDepartures, pickPattern, startRailRide, stepRailRide, railConfirmProgress, BYBANEN_RED } from "../rail.js";
import { parsePatterns, parseRailDepartures, parseRailTunnels } from "../data.js";
import { summarize, fitPattern, endRide } from "../ride.js";
import { applyRide, emptyState } from "../game.js";
import { railTunnelList, nearTunnel } from "../tunnels.js";

// Bybanen-like line north along lon 5.33: 5 stops 500 m apart (2 km), and the same back
const q = i => ({ id: "Q" + i, name: "Stopp " + i, latitude: 60.39 + i * 0.0045, longitude: 5.33, stopPlace: { id: "S" + i, name: "Stopp " + i } });
const patterns = parsePatterns({ data: { line: { publicCode: "1", journeyPatterns: [
  { id: "OUT", directionType: "outbound", quays: [0, 1, 2, 3, 4].map(q), pointsOnLink: null, serviceJourneys: [{ id: "a" }] },
  { id: "IN", directionType: "inbound", quays: [4, 3, 2, 1, 0].map(q), pointsOnLink: null, serviceJourneys: [{ id: "b" }] }] } } });
const dep = (extra = {}) => ({ sj: "SKY:ServiceJourney:1", line: "1", lineRef: "SKY:Line:1", mode: "tram", colour: null, dest: "Stopp 4",
  patternId: "OUT", direction: "outbound", stopId: "S0", stopName: "Stopp 0", distance: 40, time: 0, ...extra });
const M = 1 / 111195;   // degrees latitude per metre

// Ride along: one fix per 10 s, `mps` metres per second, from `lat0`; returns the ride and the events
function go(ride, steps, { t0 = 0, lat0 = 60.39, mps = 5.5, lon = 5.3301, good = () => true, me } = {}) {
  const events = [], pattern = pickPattern(patterns, ride);
  for (let i = 0; i < steps; i++) {
    const t = t0 + i * 10000, lat = lat0 + i * 10 * mps * M;
    const r = stepRailRide(ride, { now: t, me: me ? me(i, lat) : { lat, lon }, good: good(i), pattern });
    ride = r.ride; events.push(r.event);
  }
  return { ride, events };
}

test("departures: parsed from nearest + estimatedCalls; cancelled, bus and broken calls left out", () => {
  const call = (sj, code, mode, min, extra = {}) => ({ expectedDepartureTime: new Date(Date.UTC(2026, 0, 1, 8, min)).toISOString(), cancellation: false,
    destinationDisplay: { frontText: "Byparken" }, serviceJourney: { id: sj, journeyPattern: { id: "JP", directionType: "inbound" },
      line: { id: "SKY:Line:" + code, publicCode: code, transportMode: mode, presentation: { colour: null } } }, ...extra });
  const json = { data: { nearest: { edges: [{ node: { distance: 62.4, place: { id: "NSR:StopPlace:31374", name: "Kronstad", estimatedCalls: [
    call("a", "1", "tram", 3), call("b", "2", "tram", 4, { cancellation: true }), call("c", "20", "bus", 5), { expectedDepartureTime: "x" }] } } }] } } };
  const list = parseRailDepartures(json);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { sj: "a", line: "1", lineRef: "SKY:Line:1", mode: "tram", colour: null, dest: "Byparken", patternId: "JP", direction: "inbound",
    stopId: "NSR:StopPlace:31374", stopName: "Kronstad", distance: 62.4, time: Date.UTC(2026, 0, 1, 8, 3) });
  assert.deepEqual(parseRailDepartures(null), []);
});

test("departures: grouped by line and direction, the next two of each, one entry per trip, recent ones kept", () => {
  const now = 1e9, min = 60000;
  const list = [
    dep({ sj: "o1", time: now + 1 * min }), dep({ sj: "o2", time: now + 6 * min }), dep({ sj: "o3", time: now + 11 * min }),
    dep({ sj: "i1", direction: "inbound", dest: "Byparken", time: now + 3 * min }), dep({ sj: "i1", direction: "inbound", dest: "Byparken", time: now + 3 * min, stopId: "other" }),
    dep({ sj: "gone", direction: "inbound", dest: "Byparken", time: now - 10 * min }),
    dep({ sj: "just", direction: "inbound", dest: "Byparken", time: now - 2 * min }),
    dep({ sj: "two", line: "2", lineRef: "SKY:Line:2", dest: "Fyllingsdalen terminal", time: now + 2 * min, distance: 120 })
  ];
  const g = groupDepartures(list, now);
  assert.deepEqual(g.map(d => d.sj), ["just", "i1", "o1", "o2", "two"]);
  assert.deepEqual(g.map(d => departureText(d, now)), [
    "Bybanen 1 mot Byparken · gikk for 2 min siden", "Bybanen 1 mot Byparken · om 3 min",
    "Bybanen 1 mot Stopp 4 · om 1 min", "Bybanen 1 mot Stopp 4 · om 6 min", "Bybanen 2 mot Fyllingsdalen terminal · om 2 min"]);
  assert.equal(whenText(now + 20000, now), "nå");
});

test("names and colours: Bybanen in Bergen (red when Entur has no colour), Trikk and T-bane elsewhere", () => {
  assert.equal(railName(dep()), "Bybanen");
  assert.equal(railName(dep({ lineRef: "RUT:Line:17" })), "Trikk");
  assert.equal(railName(dep({ lineRef: "RUT:Line:4", mode: "metro" })), "T-bane");
  assert.equal(railName(dep({ lineRef: "ATB:Line:2_9" })), "Trikk");
  assert.equal(railColour(dep()), BYBANEN_RED);
  assert.equal(railColour(dep({ lineRef: "RUT:Line:4", mode: "metro", colour: "#ec700c" })), "#ec700c");
  assert.equal(railColour(dep({ lineRef: "RUT:Line:17" })), null);
});

test("pattern: the departure's own, else the same direction, else any", () => {
  assert.equal(pickPattern(patterns, { patternId: "IN" }).id, "IN");
  assert.equal(pickPattern(patterns, { patternId: "minor", direction: "inbound" }).id, "IN");
  assert.equal(pickPattern(patterns, { patternId: "minor", direction: "" }).id, "OUT");
  assert.equal(pickPattern([], { patternId: "OUT" }), null);
});

test("confirms after 300 m along the route at tram speed; the confirming stretch is scored", () => {
  const { ride, events } = go(startRailRide(dep(), 0), 9);
  const at = events.indexOf("confirmed");
  assert.equal(at, 6);   // 6 steps × 55 m = 330 m
  assert.equal(events.filter(e => e === "miss").length, 0);
  assert.equal(ride.state, "confirmed");
  assert.equal(ride.samples.length, 2 + 2);   // the start of the run, the confirming fix, then one per poll
  assert.ok(Math.abs(ride.samples[0].lon - 5.33) < 1e-6, "samples lie on the route, not on the raw fix");
  // the boarding stop (Stopp 0) counts though the first fix came 55 m past it; another stop's departure does not pull the start back
  assert.equal(summarize(endRide(ride, 90000, "manual"), patterns).stops[0].id, "S0");
  const late = go(startRailRide(dep({ stopId: "S9" }), 0), 9, { lat0: 60.3905 }).ride;
  assert.equal(summarize(endRide(late, 90000, "manual"), patterns).stops[0].id, "S1");
  assert.equal(ride.samples[0].t, 0);
  const p = railConfirmProgress(go(startRailRide(dep(), 0), 4).ride);
  assert.equal(p.mOf, 300); assert.ok(p.m > 150 && p.m < 300, JSON.stringify(p));
});

test("waiting at the stop first, then riding: confirms once moving (the wait does not drag the average down)", () => {
  let { ride } = go(startRailRide(dep(), 0), 12, { mps: 0 });   // 2 min at the stop
  assert.equal(ride.state, "pending");
  ({ ride } = go(ride, 8, { t0: 120000 }));
  assert.equal(ride.state, "confirmed");
});

test("walking along the line never confirms, however far", () => {
  const { ride, events } = go(startRailRide(dep(), 0), 60, { mps: 1.5 });   // 10 min, 900 m
  assert.equal(ride.state, "pending");
  assert.ok(!events.includes("confirmed") && !events.includes("miss"));
  assert.ok(ride.followM > 300);   // far enough, but too slow
});

test("off the route: three good fixes over 150 m away end the ride; coarse fixes and tunnels never count", () => {
  let { ride } = go(startRailRide(dep(), 0), 8);
  const off = (i, lat) => ({ lat, lon: 5.336 });   // ~320 m east of the line
  let r = go(ride, 2, { t0: 80000, lat0: 60.393, me: off });
  assert.deepEqual(r.events, ["miss", "miss"]);
  r = go(r.ride, 1, { t0: 100000, lat0: 60.394 });   // back on the line: misses reset
  assert.equal(r.ride.misses, 0);
  const coarse = go(r.ride, 5, { t0: 110000, lat0: 60.395, me: off, good: () => false });
  assert.ok(coarse.events.every(e => e === "uncertain"));
  assert.equal(coarse.ride.state, "confirmed");
  r = go(coarse.ride, 3, { t0: 160000, lat0: 60.396, me: off });
  assert.equal(r.events.at(-1), "ended");
  assert.equal(r.ride.endReason, "left");
});

test("the wrong way: never confirms, and 300 m back along the route are misses that end the ride", () => {
  const { ride, events } = go(startRailRide(dep(), 0), 12, { lat0: 60.404, mps: -6 });   // south on the northbound pattern
  assert.ok(!events.includes("confirmed"));
  assert.deepEqual(events.filter(e => e === "miss" || e === "ended"), ["miss", "miss", "ended"]);
  assert.equal(ride.state, "ended"); assert.equal(ride.endReason, "left");
  // a confirmed ride that turns back is left too
  let r = go(startRailRide(dep(), 0), 10);
  r = go(r.ride, 10, { t0: 100000, lat0: 60.39 + 10 * 55 * M, mps: -8 });
  assert.equal(r.ride.state, "ended");
});

test("a tunnel: no fix for a minute, then one far along the route — no miss, a tunnel passage, distance kept", () => {
  let { ride } = go(startRailRide(dep(), 0), 8);   // confirmed at ~440 m
  const pattern = pickPattern(patterns, ride);
  let t = 80000;
  for (let i = 0; i < 6; i++) { const r = stepRailRide(ride, { now: t += 10000, me: null, pattern }); ride = r.ride; assert.equal(r.event, "uncertain"); }
  const r = stepRailRide(ride, { now: t += 10000, me: { lat: 60.39 + 1500 * M, lon: 5.3301 }, pattern });
  assert.equal(r.event, null); assert.equal(r.ride.misses, 0);
  assert.equal(r.ride.tunnelPassages, 1);
  const s = summarize(endRide(r.ride, t, "manual"), patterns);
  assert.deepEqual(s.stops.map(x => x.id), ["S0", "S1", "S2", "S3"]);
  assert.equal(s.mode, "tram");
});

test("ends at the terminus; the summary scores like a bus ride and earns «Skinner»", () => {
  const { ride, events } = go(startRailRide(dep(), 0), 60, { mps: 8 });
  assert.equal(events.at(-1) === "ended" || ride.state === "ended", true);
  assert.equal(ride.endReason, "terminus");
  const s = summarize(ride, patterns, fitPattern(ride.samples, patterns));
  assert.deepEqual(s.stops.map(x => x.id), ["S0", "S1", "S2", "S3", "S4"]);
  assert.equal(s.segments[0].key, "1:S0~S1");
  const { state, events: ev } = applyRide(emptyState(), s);
  assert.ok(ev.some(e => e.type === "badge" && e.id === "rail"));
  assert.ok(ev.some(e => e.type === "boarding") && ev.some(e => e.type === "distance"));
  assert.equal(state.cards["stop:S0"].type, "stop");
  // a bus ride gives no «Skinner»
  const bus = applyRide(emptyState(), { ...s, mode: undefined });
  assert.ok(!bus.events.some(e => e.id === "rail"));
});

test("standing still between stops counts as queue, as on a bus", () => {
  let { ride } = go(startRailRide(dep(), 0), 9);   // ~500 m: between Stopp 1 (500 m) and … well past it
  ({ ride } = go(ride, 7, { t0: 90000, lat0: 60.39 + 700 * M, mps: 0 }));   // 70 s still at 700 m
  ({ ride } = go(ride, 3, { t0: 160000, lat0: 60.39 + 720 * M }));
  const s = summarize(endRide(ride, 190000, "manual"), patterns);
  const ev = applyRide(emptyState(), s).events;
  assert.ok(ev.some(e => e.type === "queue" && e.points >= 3), JSON.stringify(ev.filter(e => e.type === "queue")));
});

test("no route data yet: the ride waits, nothing counts", () => {
  const r = stepRailRide(startRailRide(dep(), 0), { now: 1, me: { lat: 60.39, lon: 5.33 }, pattern: null });
  assert.equal(r.event, "paused"); assert.equal(r.ride.state, "pending");
});

test("rail tunnels: parsed from Overpass ways; the cached list wins, else Bybanen's in Bergen only", () => {
  const list = parseRailTunnels({ elements: [{ type: "way", id: 1, tags: { name: "Fyllingsdalstunnelen" }, geometry: [{ lat: 60.35, lon: 5.3 }, { lat: 60.355, lon: 5.32 }] },
    { type: "node", id: 2, lat: 1, lon: 2 }, { type: "way", id: 3, geometry: [{ lat: 1, lon: 1 }] }] });
  assert.deepEqual(list, [{ name: "Fyllingsdalstunnelen", pts: [[60.35, 5.3], [60.355, 5.32]] }]);
  assert.deepEqual(railTunnelList(list, "SKY"), list);
  assert.ok(railTunnelList([], "SKY").length >= 3);
  assert.deepEqual(railTunnelList(null, "RUT"), []);
  assert.equal(nearTunnel({ lat: 60.3533, lon: 5.3205 }, railTunnelList(null, "SKY")), true);   // inside Løvstakken, on line 2
  assert.equal(nearTunnel({ lat: 60.3920, lon: 5.3240 }, railTunnelList(null, "SKY")), false);  // Byparken
});
