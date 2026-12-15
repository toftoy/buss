import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, dateKey, dailyTreasures, applyRide, level, strength, lineOwned, rarityFromLineCount, POINTS, ZEN_BONUS } from "../game.js";

const T = Date.parse("2026-12-09T15:00:00Z");
const stop = (id, lat, zen = false) => ({ id, name: "Stopp " + id, lat, lon: 5.33, zen });
const seg = (a, b, zen = false) => ({ key: `27:${[a, b].sort().join("~")}`, line: "27", a, b, zen });
const summary = (extra = {}) => ({ id: "r1", line: "27", vehicleId: "B1", dest: "X", startedAt: T - 600000, endedAt: T, tunnelPassages: 0, allZen: false,
  path: [{ lat: 60.39, lon: 5.33, zen: false }, { lat: 60.40, lon: 5.33, zen: false }],
  stops: [stop("S1", 60.39), stop("S2", 60.395, true)], segments: [seg("S1", "S2", true)], ...extra });

test("dateKey uses Oslo time", () => {
  assert.equal(dateKey(Date.parse("2026-12-09T23:30:00Z")), "2026-12-10");
  assert.equal(dateKey(Date.parse("2026-12-09T10:00:00Z")), "2026-12-09");
});

test("dailyTreasures is deterministic per day and differs between days", () => {
  const pool = Array.from({ length: 200 }, (_, i) => ({ id: "S" + i, name: "Stopp " + i, lat: 60.39, lon: 5.33 }));
  const a = dailyTreasures("2026-12-09", pool), b = dailyTreasures("2026-12-09", [...pool].reverse()), c = dailyTreasures("2026-12-10", pool);
  assert.equal(a.length, 15);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.map(t => t.stopPlaceId), c.map(t => t.stopPlaceId));
  assert.equal(new Set(a.map(t => t.stopPlaceId)).size, 15);
  assert.ok(a.every(t => t.id.startsWith("2026-12-09:") && typeof t.item === "string"));
});

test("applyRide: new cards, segment, zen bonus, treasure, landmark", () => {
  const ctx = { landmarks: [{ id: "L1", name: "Bryggen", lat: 60.3995, lon: 5.331 }, { id: "L2", name: "Langt unna", lat: 60.5, lon: 5.33 }],
    treasures: [{ id: "2026-12-09:S2", stopPlaceId: "S2", name: "Stopp S2", item: "måke" }], rarity: { S1: "common", S2: "rare" }, lineStops: {} };
  const { state, events } = applyRide(emptyState(), summary(), ctx);
  const byType = t => events.filter(e => e.type === t);
  assert.deepEqual(byType("card").map(e => [e.id, e.points]), [["stop:S1", 10], ["stop:S2", Math.round(10 * 3 * ZEN_BONUS)]]);
  assert.deepEqual(byType("landmark").map(e => e.id), ["landmark:L1"]);
  assert.deepEqual(byType("treasure").map(e => e.id), ["2026-12-09:S2"]);
  assert.equal(byType("segment")[0].points, Math.round(POINTS.newSegment * ZEN_BONUS));
  assert.ok(byType("badge").some(e => e.id === "first-ride"));
  assert.equal(state.rides, 1);
  assert.equal(state.xp, events.filter(e => e.points).reduce((a, e) => a + e.points, 0));
  assert.ok(state.cards["stop:S2"].rarity === "rare");
  assert.deepEqual(state.segments[summary().segments[0].key], [T]);
  // second ride on the same stretch: no new cards, segment gives 1 point
  const second = applyRide(state, summary({ id: "r2", startedAt: T + 1e6, endedAt: T + 2e6, segments: [seg("S1", "S2")] }), { ...ctx, treasures: [] });
  assert.equal(second.events.filter(e => e.type === "card").length, 0);
  assert.equal(second.events.find(e => e.type === "segment").points, POINTS.segment);
});

test("strength counts rides in the last 14 days; lineOwned needs every stretch", () => {
  const s = emptyState(); const k1 = "27:S1~S2", k2 = "27:S2~S3", day = 86400000;
  s.segments[k1] = [T - 20 * day, T - 3 * day, T - day];
  s.segments[k2] = [T - 15 * day];
  assert.equal(strength(s, k1, T), 2);
  assert.equal(strength(s, k2, T), 0);
  assert.equal(lineOwned(s, [k1, k2], T), false);
  s.segments[k2].push(T);
  assert.equal(lineOwned(s, [k1, k2], T), true);
});

test("level and rarity", () => {
  assert.equal(level(0), 1);
  assert.equal(level(49), 1);
  assert.equal(level(50), 2);
  assert.equal(level(200), 3);
  assert.equal(rarityFromLineCount(1), "rare");
  assert.equal(rarityFromLineCount(3), "uncommon");
  assert.equal(rarityFromLineCount(8), "common");
});

test("badges: tunnel, zen ride, 5 lines, night, 7-day streak, line complete, 3 transfers", () => {
  let st = emptyState();
  const day = 86400000;
  const ctx = { landmarks: [], treasures: [], rarity: {}, lineStops: { "27": ["S1", "S2"] } };
  const all = [];
  for (let i = 0; i < 7; i++) {
    const r = applyRide(st, summary({ id: "d" + i, line: String(20 + i), startedAt: T - (6 - i) * day - 60000, endedAt: T - (6 - i) * day,
      tunnelPassages: i === 0 ? 1 : 0, allZen: i === 1, segments: [] }), ctx);
    st = r.state; all.push(...r.events.filter(e => e.type === "badge").map(e => e.id));
  }
  for (const b of ["first-ride", "tunnel", "zen-ride", "lines-5", "streak-7", "line:27"]) assert.ok(all.includes(b), b);
  // night: ends 02:00 Oslo
  const night = applyRide(emptyState(), summary({ endedAt: Date.parse("2026-12-09T01:00:00Z"), startedAt: Date.parse("2026-12-09T00:40:00Z") }), ctx);
  assert.ok(night.events.some(e => e.id === "night"));
  // three rides chained within 20 min of each other
  let ch = emptyState(), got = [];
  for (let i = 0; i < 3; i++) { const r = applyRide(ch, summary({ id: "c" + i, startedAt: T + i * 900000, endedAt: T + i * 900000 + 600000 }), ctx); ch = r.state; got.push(...r.events.map(e => e.id)); }
  assert.ok(got.includes("transfers-3"));
});

test("points from boarding on, and one per 100 m driven (zen metres count 1.25×; feed glitches don't)", async () => {
  const { applyRide, emptyState, POINTS } = await import("../game.js");
  const at = (km, zen = false) => ({ lat: 60.39 + km / 111.2, lon: 5.33, zen });
  const sum = path => ({ line: "27", startedAt: 0, endedAt: 1, tunnelPassages: 0, allZen: false, path, stops: [], segments: [] });
  const pts = (ev, type) => ev.filter(e => e.type === type).reduce((a, e) => a + e.points, 0);
  // just confirmed: one sample, boarding only
  let { events } = applyRide(emptyState(), sum([at(0)]));
  assert.equal(pts(events, "boarding"), POINTS.boarding);
  assert.equal(pts(events, "distance"), 0);
  // 1.15 km: 11 points
  ({ events } = applyRide(emptyState(), sum([at(0), at(0.5), at(1.15)])));
  assert.equal(pts(events, "distance"), 11);
  // 1 km plain + 1 km zen: 10 + 12 (a hair over, against rounding)
  ({ events } = applyRide(emptyState(), sum([at(0), at(1.001), at(2.001, true)])));
  assert.deepEqual(events.filter(e => e.type === "distance").map(e => [e.id, e.zen, e.points]), [["distance", false, 10], ["distance:zen", true, 12]]);
  // a 10 km jump in the feed counts nothing
  ({ events } = applyRide(emptyState(), sum([at(0), at(10)])));
  assert.equal(pts(events, "distance"), 0);
});

test("queue: crawling away from stops and tunnels pays 1 per 20 s; a stop, a tunnel, a gap or a frozen feed past 5 min doesn't", async () => {
  const { applyRide, emptyState, queueTime } = await import("../game.js");
  const P = (t, m, zen = false) => ({ t: t * 1000, lat: 60.37 + m / 111200, lon: 5.33, zen });
  const sum = (path, stops = []) => ({ line: "27", startedAt: 0, endedAt: 1, tunnelPassages: 0, allZen: false, path, stops, segments: [] });
  const queuePts = ev => ev.filter(e => e.type === "queue").reduce((a, e) => a + e.points, 0);
  // 2 min crawling 5 m per 10 s: 6 points, and the HUD flag is on
  const crawl = Array.from({ length: 13 }, (_, i) => P(i * 10, i * 5));
  assert.equal(queuePts(applyRide(emptyState(), sum(crawl)).events), 6);
  assert.equal(queueTime(crawl).now, true);
  // driving at 8 m/s: no queue
  const drive = Array.from({ length: 13 }, (_, i) => P(i * 10, i * 80));
  assert.equal(queuePts(applyRide(emptyState(), sum(drive)).events), 0);
  assert.equal(queueTime(drive).now, false);
  // standing at a stop: nothing
  const stop = { id: "S", name: "S", lat: 60.37, lon: 5.33 };
  assert.equal(queuePts(applyRide(emptyState(), sum(Array.from({ length: 7 }, (_, i) => P(i * 10, 0)), [stop])).events), 0);
  // in a tunnel: nothing
  const tunnels = [{ name: "T", pts: [[60.37, 5.33], [60.38, 5.33]], radius: 300 }];
  assert.equal(queuePts(applyRide(emptyState(), sum(crawl), { tunnels }).events), 0);
  // a 2 min gap between two samples (page hidden): nothing
  assert.equal(queuePts(applyRide(emptyState(), sum([P(0, 0), P(120, 5)])).events), 0);
  // a frozen position for 30 min counts 5 min at most: 15 points
  const frozen = Array.from({ length: 181 }, (_, i) => P(i * 10, 0));
  assert.equal(queuePts(applyRide(emptyState(), sum(frozen)).events), 15);
  // zen queue counts 1.25×: 2 min → 7
  const zenCrawl = crawl.map(p => ({ ...p, zen: true }));
  assert.equal(queuePts(applyRide(emptyState(), sum(zenCrawl)).events), 7);
});
