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

test("points from boarding on, and one per 250 m driven (zen metres count 1.25×; feed glitches don't)", async () => {
  const { applyRide, emptyState, POINTS } = await import("../game.js");
  const at = (km, zen = false) => ({ lat: 60.39 + km / 111.2, lon: 5.33, zen });
  const sum = path => ({ line: "27", startedAt: 0, endedAt: 1, tunnelPassages: 0, allZen: false, path, stops: [], segments: [] });
  const pts = (ev, type) => ev.filter(e => e.type === type).reduce((a, e) => a + e.points, 0);
  // just confirmed: one sample, boarding only
  let { events } = applyRide(emptyState(), sum([at(0)]));
  assert.equal(pts(events, "boarding"), POINTS.boarding);
  assert.equal(pts(events, "distance"), 0);
  // 1.1 km: 4 points
  ({ events } = applyRide(emptyState(), sum([at(0), at(0.5), at(1.1)])));
  assert.equal(pts(events, "distance"), 4);
  // 1 km plain + 1 km zen: 4 + 5 (a hair over, against rounding)
  ({ events } = applyRide(emptyState(), sum([at(0), at(1.01), at(2.01, true)])));
  assert.deepEqual(events.filter(e => e.type === "distance").map(e => [e.id, e.zen, e.points]), [["distance", false, 4], ["distance:zen", true, 5]]);
  // a 10 km jump in the feed counts nothing
  ({ events } = applyRide(emptyState(), sum([at(0), at(10)])));
  assert.equal(pts(events, "distance"), 0);
});
