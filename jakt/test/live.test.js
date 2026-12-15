import { test } from "node:test";
import assert from "node:assert/strict";
import { startRide, stepRide, setZen } from "../ride.js";
import { parsePatterns } from "../data.js";
import { emptyState, applyRide } from "../game.js";
import { summarize } from "../ride.js";
import { zenNote } from "../live.js";

// Like line 27 through Bergen: two stops, then 5.5 km with no stop (Fløyfjellstunnelen), then two more
const q = i => ({ id: "Q" + i, name: "Stopp " + i, latitude: 60.39 + i * 0.0045, longitude: 5.33, stopPlace: { id: "S" + i, name: "Stopp " + i } });
const express = parsePatterns({ data: { line: { publicCode: "27", journeyPatterns: [
  { id: "P", directionType: "outbound", quays: [0, 1, 13, 14].map(q), pointsOnLink: null, serviceJourneys: [{ id: "a" }] }] } } });
const bus = lat => ({ vehicleId: "B1", line: "27", lineRef: "SKY:Line:27", dest: "Stopp 14", lat, lon: 5.33, bearing: 0, updated: 0 });

// Ride along north, 10 s and ~55 m per step, zen between the two latitudes; returns the ride and the zen start sample
function expressRide(zenFromLat, zenToLat, toLat = 60.39 + 14 * 0.0045 + 0.001) {
  let ride = startRide(bus(60.39), 0), from = null;
  for (let i = 0, lat = 60.39; lat <= toLat; i++, lat += 0.0005) {
    if (from == null && lat >= zenFromLat && ride.state === "confirmed") { ride = setZen(ride, true); from = ride.samples.length; }
    if (ride.zen && lat >= zenToLat) ride = setZen(ride, false);
    ride = stepRide(ride, { now: i * 10000, me: { lat, lon: 5.3301 }, bus: bus(lat) }).ride;
  }
  return { ride, from };
}
const zenCounts = events => ({ segments: events.filter(e => e.type === "segment" && e.zen).length, cards: events.filter(e => e.type === "card" && e.zen).length,
  treasures: events.filter(e => e.type === "treasure" && e.zen).length });

test("zenNote counts the stretch that ends in zen, as the final scoring does (line 27 express, step 0)", () => {
  // zen from just after Stopp 1 until just after Stopp 13: the stretch 1 → 13 ends in zen
  const { ride, from } = expressRide(60.39 + 0.0045 + 0.001, 60.39 + 13 * 0.0045 + 0.001);
  const ctx = { treasures: [{ id: "d:S13", stopPlaceId: "S13", name: "Stopp 13", item: "måke" }] };
  const final = applyRide(emptyState(), summarize({ ...ride, endedAt: ride.lastStepAt }, express), ctx);
  const expected = zenCounts(final.events);
  assert.deepEqual(expected, { segments: 1, cards: 1, treasures: 1 });
  const note = zenNote(emptyState(), ride, from, express, ctx);
  assert.deepEqual({ segments: note.segments, cards: note.cards, treasures: note.treasures }, expected);
});

import { RIDE, endRide } from "../ride.js";
import { liveScore, newEvents, eventKeys, freshToasts, toastText, xpBar, progressOf, confirmProgress, rideKm, zenRecap, zenNoteText } from "../live.js";
import { fitPattern } from "../ride.js";

// The plain 5-stop line of the other tests: 500 m apart, straight north
const five = parsePatterns({ data: { line: { publicCode: "27", journeyPatterns: [
  { id: "P", directionType: "outbound", quays: [0, 1, 2, 3, 4].map(q), pointsOnLink: null, serviceJourneys: [{ id: "a" }] }] } } });
function rideTo(lat, { zenFrom = Infinity } = {}) {
  let ride = startRide(bus(60.39), 0);
  for (let i = 0, l = 60.39; l <= lat + 1e-9; i++, l += 0.0005) {
    if (!ride.zen && l >= zenFrom && ride.state === "confirmed") ride = setZen(ride, true);
    ride = stepRide(ride, { now: i * 10000, me: { lat: l, lon: 5.3301 }, bus: bus(l) }).ride;
  }
  return ride;
}
const ctx = { landmarks: [{ id: "L", name: "Merket", lat: 60.399, lon: 5.3315 }], treasures: [{ id: "d:S2", stopPlaceId: "S2", name: "Stopp 2", item: "måke" }],
  rarity: { S3: "rare" }, lineStops: { 27: ["S0", "S1", "S2", "S3", "S4"] } };

test("liveScore: the dry run equals the final applyRide for the same samples, and stores nothing", () => {
  const state = emptyState(); state.cards["stop:S1"] = { type: "stop", name: "Stopp 1", rarity: "common", at: 0 };
  const frozen = structuredClone(state);
  const ride = rideTo(60.408, { zenFrom: 60.4 });
  const live = liveScore(state, ride, five, ctx, ride.lastStepAt);
  const ended = endRide(ride, ride.lastStepAt, "manual");
  const final = applyRide(state, summarize(ended, five), ctx);
  assert.deepEqual(live.events, final.events);
  assert.equal(live.xp, final.state.xp);
  assert.equal(live.points, final.state.xp - state.xp);
  assert.ok(live.points > 0 && live.zenPoints > 0 && live.zenPoints < live.points);
  assert.equal(live.stops, 5);                       // S0..S4: counted from boarding at S0
  assert.equal(live.treasures, 1);
  assert.equal(live.cards, 5);                        // S0, S2, S3, S4 (S1 owned) + the landmark
  assert.ok(Math.abs(live.km - rideKm(ride.samples)) < 1e-9 && live.km > 1.5 && live.km < 2.1, String(live.km));
  assert.deepEqual(state, frozen, "state untouched");
});

test("liveScore: no points before confirmation", () => {
  const ride = rideTo(60.391);   // two polls: still pending
  assert.equal(ride.state, "pending");
  const live = liveScore(emptyState(), ride, five, ctx);
  assert.deepEqual([live.points, live.events.length, live.stops, live.progress], [0, 0, 0, null]);
});

test("liveScore: points grow as stops are passed", () => {
  const pts = [60.392, 60.396, 60.4, 60.405].map(l => liveScore(emptyState(), rideTo(l), five, ctx).points);
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i] > pts[i - 1], JSON.stringify(pts));
});

test("eventKeys/newEvents: a stretch ridden twice is two events; only additions are new", () => {
  const a = { type: "segment", id: "k" }, b = { type: "card", id: "stop:S1" };
  assert.deepEqual(eventKeys([a, b, a]), ["segment:k#0", "card:stop:S1#0", "segment:k#1"]);
  assert.deepEqual(newEvents([a, b], [a, b, a, { type: "level", id: "level", level: 2 }]), [a, { type: "level", id: "level", level: 2 }]);
  assert.deepEqual(newEvents([a, b], [b]), []);
});

test("freshToasts: boarding at once, each stop, treasure and new stretch once; repeat stretches, distance and badges never", () => {
  const state = emptyState(); state.cards["stop:S1"] = { type: "stop", name: "Stopp 1", rarity: "common", at: 0 };
  state.segments["27:S0~S1"] = [0];
  let seen = new Set(), all = [];
  for (const l of [60.392, 60.395, 60.396, 60.4, 60.4]) {
    const r = freshToasts(seen, liveScore(state, rideTo(l), five, ctx)); seen = r.seen; all.push(r.toasts.map(t => t.type + ":" + (t.name || t.id)));
  }
  // Stopp 0 is where the player got on: it counts once the ride is confirmed (from boarding, as in the final score)
  assert.deepEqual(all, [["card:Stopp 0", "boarding:boarding"], ["stop:Stopp 1"], [], ["card:Stopp 2", "landmark:Merket", "treasure:Stopp 2", "segment:27:S1~S2", "level:level"], []]);
});

test("toastText: Norwegian labels", () => {
  assert.deepEqual(toastText({ type: "card", name: "Danmarksplass", rarity: "rare", points: 30 }), { title: "Danmarksplass", sub: "Nytt kort (sjelden)", points: 30 });
  assert.deepEqual(toastText({ type: "treasure", name: "Torget", item: "måke", points: 38, zen: true }), { title: "Skatt!", sub: "måke ved Torget · zen", points: 38 });
  assert.equal(toastText({ type: "level", level: 3 }).title, "Nivå 3!");
});

test("xpBar: ghost on top of stored XP, full on a level-up", () => {
  assert.deepEqual(xpBar(0, 25), { level: 1, levelAfter: 1, stored: 0, ghost: 0.5 });
  assert.deepEqual(xpBar(25, 60), { level: 1, levelAfter: 2, stored: 0.5, ghost: 1 });
  assert.deepEqual(xpBar(60), { level: 2, levelAfter: 2, stored: 10 / 150, ghost: 10 / 150 });
});

test("progressOf: ridden part, the next stop, and the rest of the route", () => {
  const ride = rideTo(60.3965);
  const pr = progressOf(fitPattern(ride.samples, five));
  assert.equal(pr.next.name, "Stopp 2");
  assert.deepEqual(pr.upcoming.map(s => s.name), ["Stopp 2", "Stopp 3", "Stopp 4"]);
  assert.ok(pr.ridden.length >= 2 && Math.abs(pr.ridden.at(-1)[0] - 60.3965) < 0.0002, JSON.stringify(pr.ridden));
  assert.ok(Math.abs(pr.ahead[0][0] - pr.ridden.at(-1)[0]) < 1e-9 && Math.abs(pr.ahead.at(-1)[0] - 60.408) < 1e-4);
  assert.equal(progressOf(null), null);
});

test("confirmProgress: metres and seconds toward confirmation", () => {
  assert.deepEqual(confirmProgress({ followM: 90, followMs: 20000 }, RIDE), { m: 90, mOf: 150, s: 20, sOf: 30, f: 0.6 });
  assert.equal(confirmProgress({ followM: 400, followMs: 90000 }, RIDE).f, 1);
});

test("zenRecap/zenNoteText: zen events only, with their points", () => {
  const r = zenRecap([], [{ type: "segment", id: "a", zen: true, points: 6 }, { type: "card", id: "c", zen: true, points: 13 }, { type: "card", id: "d", zen: false, points: 10 }]);
  assert.deepEqual(r, { segments: 1, cards: 1, treasures: 0, points: 19 });
  assert.equal(zenNoteText(r), "1 strekning, 1 nytt kort, 0 skatter, +19 poeng med +25 %");
  assert.equal(zenNoteText({ segments: 2, cards: 2, treasures: 1, points: 5 }), "2 strekninger, 2 nye kort, 1 skatt, +5 poeng med +25 %");
});

import { textOn, nearBox, toastables } from "../live.js";
import { toXY, cumulative, project, fromXY, originOf } from "../geo.js";
import { LANDMARK_M } from "../game.js";

test("liveScore with rarity pending / failed: no card rarity or points until known; a lower bound if it never comes", () => {
  const ride = rideTo(60.408), rare = { ...ctx, rarity: { S0: "rare", S1: "rare", S2: "rare", S3: "rare", S4: "rare" } };
  const ready = liveScore(emptyState(), ride, five, rare, ride.lastStepAt);
  const pending = liveScore(emptyState(), ride, five, rare, ride.lastStepAt, { rarity: "pending" });
  const failed = liveScore(emptyState(), ride, five, rare, ride.lastStepAt, { rarity: "failed" });
  const cards = l => l.events.filter(e => e.type === "card");
  assert.ok(cards(ready).every(e => e.rarity === "rare" && e.points === 30));
  const nc = cards(ready).length;
  assert.ok(nc >= 3 && cards(pending).length === nc && cards(pending).every(e => e.rarity === null && e.points === 0));
  assert.ok(cards(failed).every(e => e.rarity === null && e.points === 10));
  assert.equal(pending.points, ready.points - 30 * nc);
  assert.equal(failed.points, ready.points - 20 * nc);
  assert.deepEqual([ready.atLeast, pending.atLeast, failed.atLeast], [false, false, true]);
  // the level-up preview follows the points that are counted
  assert.equal(pending.events.some(e => e.type === "level"), pending.xp >= 50);
  // toasts: a card toasted while rarity was pending is not toasted again once it is known
  const first = freshToasts(new Set(), pending);
  assert.ok(first.toasts.filter(e => e.type === "card").every(e => toastText(e).sub === "Nytt kort" && toastText(e).points === 0));
  assert.deepEqual(freshToasts(first.seen, ready).toasts.filter(e => e.type === "card"), []);
});

test("textOn: white on dark line colours, black on light ones", () => {
  assert.equal(textOn("#1f7a4d"), "#fff");   // accent, light mode
  assert.equal(textOn("#4cc28a"), "#000");   // accent, dark mode
  assert.equal(textOn("#E60000"), "#fff");   // Ruter red
  assert.equal(textOn("#ffd166"), "#000");
  assert.equal(textOn("var(--x)"), "#fff");
});

test("nearBox: the pre-filtered landmarks give exactly the unfiltered applyRide result, also at the box edges and far north", () => {
  for (const lat0 of [60.39, 69.65]) {
    const pat = parsePatterns({ data: { line: { publicCode: "27", journeyPatterns: [{ id: "P", quays: [0, 1, 2, 3, 4].map(i => ({ ...q(i), latitude: lat0 + i * 0.0045 })), pointsOnLink: null }] } } });
    let ride = startRide(bus(lat0), 0);
    for (let i = 0, l = lat0; l <= lat0 + 0.018; i++, l += 0.0005) ride = stepRide(ride, { now: i * 10000, me: { lat: l, lon: 5.3301 }, bus: { ...bus(l) } }).ride;
    const s = ride.samples, o = originOf(s), first = toXY(s[0], o), last = toXY(s.at(-1), o), x0 = toXY(s[0], o)[0];
    // landmarks just inside and just outside 300 m: east and west of the line, beyond both ends, and off the corners
    const lm = [];
    for (const dm of [LANDMARK_M - 2, LANDMARK_M + 2]) {
      lm.push([x0 + dm, (first[1] + last[1]) / 2], [x0 - dm, (first[1] + last[1]) / 2], [x0, last[1] + dm], [x0, first[1] - dm],
        [x0 + dm * Math.SQRT1_2, last[1] + dm * Math.SQRT1_2], [x0 - dm * Math.SQRT1_2, first[1] - dm * Math.SQRT1_2]);
    }
    const landmarks = lm.map((xy, i) => ({ id: "L" + i, name: "L" + i, ...fromXY(xy, o) }));
    const c = { landmarks, treasures: [], rarity: {}, lineStops: {} };
    const live = liveScore(emptyState(), ride, pat, c, ride.lastStepAt);
    const final = applyRide(emptyState(), summarize({ ...ride, endedAt: ride.lastStepAt }, pat), c);
    assert.deepEqual(live.events, final.events, "lat " + lat0);
    const got = live.events.filter(e => e.type === "landmark").length;
    assert.ok(got >= 6 && got < 12, `${got} landmarks within 300 m at lat ${lat0}`);
    assert.equal(nearBox(s, landmarks, LANDMARK_M).length, 12, "nothing near the edge is cut");
  }
});

test("liveScore: under 50 ms per poll on a 60 min ride (generous budget, Node)", () => {
  // A winding 14 km route with 450 shape points and 12 stops, like line 27
  const origin = { lat: 60.40, lon: 5.33 }, shape = [];
  for (let i = 0; i < 450; i++) shape.push(fromXY([Math.sin(i / 20) * 400, i * 31], origin));
  const o = originOf(shape), xy = shape.map(p => toXY(p, o)), cum = cumulative(xy);
  const quays = Array.from({ length: 12 }, (_, k) => { const p = shape[Math.round(k * 449 / 11)];
    return { id: "Q" + k, stopPlaceId: "S" + k, name: "Stopp " + k, lat: p.lat, lon: p.lon, d: project(p, xy, cum, o).d }; });
  const pats = [{ id: "P", line: "27", quays, xy, cum, origin: o }, { id: "R", line: "27", quays: [...quays].reverse(), xy: [...xy].reverse(), cum: cumulative([...xy].reverse()), origin: o }];
  // 361 samples, 10 s apart, back and forth at ~30 km/h
  const L = cum.at(-1), samples = [];
  for (let i = 0; i <= 360; i++) { let d = (i * 83.3) % (2 * L); if (d > L) d = 2 * L - d;
    let j = 1; while (j < cum.length - 1 && cum[j] < d) j++; const f = (d - cum[j - 1]) / (cum[j] - cum[j - 1] || 1);
    const p = fromXY([xy[j - 1][0] + (xy[j][0] - xy[j - 1][0]) * f, xy[j - 1][1] + (xy[j][1] - xy[j - 1][1]) * f], o); samples.push({ t: i * 10000, lat: p.lat, lon: p.lon, zen: false }); }
  const state = emptyState();
  for (let i = 0; i < 300; i++) state.cards["stop:X" + i] = { type: "stop", name: "x", rarity: "common", at: 0 };
  for (let i = 0; i < 2000; i++) state.segments["9:a" + i] = Array(10).fill(0);
  const c = { landmarks: Array.from({ length: 1000 }, (_, i) => ({ id: "L" + i, name: "L", lat: 60.35 + (i % 50) * 0.003, lon: 5.25 + Math.floor(i / 50) * 0.008 })),
    treasures: quays.slice(0, 5).map(x => ({ id: "d:" + x.stopPlaceId, stopPlaceId: x.stopPlaceId, name: x.name, item: "måke" })), rarity: {}, lineStops: {} };
  const base = { ...startRide(bus(60.4), 0), state: "confirmed" };
  let seen = new Set(), total = 0, n = 0;
  const t0 = performance.now(); liveScore(state, { ...base, samples: samples.slice(0, 300) }, pats, c); const cold = performance.now() - t0;
  for (let k = 300; k <= 360; k++) {
    const t = performance.now(), l = liveScore(state, { ...base, samples: samples.slice(0, k + 1) }, pats, c);
    seen = freshToasts(seen, l).seen; total += performance.now() - t; n++;
  }
  assert.ok(total / n < 50, `${(total / n).toFixed(1)} ms per poll`);
  assert.ok(cold < 500, `${cold.toFixed(0)} ms for the first poll`);
});
