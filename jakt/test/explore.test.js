import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPLORE, simplify, segmentShapes, exploredModel, emptyGeo, addToGeo, geoFromRides, segmentStops, liveExplored, exploredCells, isExplored, coverage, gameCellKm, coinFeatures, chestMarkers,
  landmarkFeatures, livePickups, exploredText, fogStrokes, fineOf, fineKey } from "../explore.js";
import { emptyState } from "../game.js";
import { toXY, cumulative, originOf, dist } from "../geo.js";
import { cellOf } from "../region.js";

const DAY = 86400000;
// A pattern like parsePatterns makes: the road bends east between stop A and stop B
function pattern(shape, quays) {
  const origin = originOf(shape), xy = shape.map(p => toXY(p, origin)), cum = cumulative(xy);
  const d = q => { let best = 0, bd = Infinity; shape.forEach((p, i) => { const x = dist(p, q); if (x < bd) { bd = x; best = cum[i]; } }); return best; };
  return { id: "P", line: "27", quays: quays.map(q => ({ ...q, d: d(q) })), xy, cum, origin };
}
const A = { stopPlaceId: "A", name: "A", lat: 60.39, lon: 5.33 }, B = { stopPlaceId: "B", name: "B", lat: 60.40, lon: 5.33 }, C = { stopPlaceId: "C", name: "C", lat: 60.41, lon: 5.33 };
const bendy = pattern([{ lat: 60.39, lon: 5.33 }, { lat: 60.395, lon: 5.345 }, { lat: 60.40, lon: 5.33 }, { lat: 60.41, lon: 5.33 }], [A, B, C]);

test("simplify keeps the ends and corners, drops points on a straight line", () => {
  const line = [[60, 5], [60.001, 5], [60.002, 5], [60.003, 5]];
  assert.deepEqual(simplify(line), [[60, 5], [60.003, 5]]);
  const corner = [[60, 5], [60.001, 5], [60.002, 5], [60.002, 5.004], [60.002, 5.008]];
  assert.deepEqual(simplify(corner), [[60, 5], [60.002, 5], [60.002, 5.008]]);
  assert.deepEqual(simplify([[1, 2]]), [[1, 2]]);
});

test("segmentShapes: the route between the two stops of each segment, simplified and rounded; either direction", () => {
  const summary = { segments: [{ key: "27:A~B", a: "A", b: "B" }, { key: "27:B~C", a: "C", b: "B" }, { key: "27:A~X", a: "A", b: "X" }] };
  const s = segmentShapes(summary, bendy);
  assert.deepEqual(Object.keys(s).sort(), ["27:A~B", "27:B~C"], "a stop not on the pattern gives no shape");
  const ab = s["27:A~B"];
  assert.ok(ab.length >= 3 && ab.length <= EXPLORE.SHAPE_MAX_PTS, JSON.stringify(ab));
  assert.ok(ab.some(([, lo]) => lo > 5.34), "follows the bend, not the straight line");
  assert.deepEqual(ab[0], [60.39, 5.33]); assert.deepEqual(ab.at(-1), [60.4, 5.33]);
  assert.ok(ab.flat().every(x => Math.abs(x * 1e5 - Math.round(x * 1e5)) < 1e-6), "5 decimals");
  assert.equal(s["27:B~C"].length, 2);
  assert.deepEqual(segmentShapes(summary, null), {});
});

test("segmentShapes caps a long wiggly route at SHAPE_MAX_PTS points", () => {
  const shape = []; for (let i = 0; i <= 400; i++) shape.push({ lat: 60.39 + i * 0.00005, lon: 5.33 + (i % 2) * 0.0003 });
  const p = pattern(shape, [{ ...A }, { stopPlaceId: "Z", name: "Z", lat: shape.at(-1).lat, lon: shape.at(-1).lon }]);
  const s = segmentShapes({ segments: [{ key: "k", a: "A", b: "Z" }] }, p).k;
  assert.ok(s && s.length <= EXPLORE.SHAPE_MAX_PTS && s.length >= 10, String(s?.length));
});

// Two stored rides (newest first), the newer one with a shape for A~B
const stopsABC = [{ id: "A", name: "A", lat: 60.39, lon: 5.33 }, { id: "B", name: "B", lat: 60.40, lon: 5.33 }, { id: "C", name: "C", lat: 60.41, lon: 5.33 }];
function played(now) {
  const state = emptyState();
  for (const id of ["A", "B", "C"]) state.cards["stop:" + id] = { type: "stop", name: id, rarity: id === "C" ? "rare" : "common", at: now };
  state.segments["27:A~B"] = [now - DAY, now]; state.segments["27:B~C"] = [now - 20 * DAY];
  const rides = [
    { id: "r2", stops: stopsABC.slice(0, 2), segments: [{ key: "27:A~B", a: "A", b: "B" }], shapes: { "27:A~B": [[60.39, 5.33], [60.395, 5.345], [60.40, 5.33]] } },
    { id: "r1", stops: stopsABC, segments: [{ key: "27:A~B", a: "A", b: "B" }, { key: "27:B~C", a: "B", b: "C" }] }
  ];
  return { state, rides };
}

test("geometry record: one entry per stop and per segment key, first shape kept; rebuilt once from old rides", () => {
  const now = Date.parse("2026-12-10T12:00:00Z"), { rides } = played(now);
  let g = addToGeo(emptyGeo(), rides[1], {});
  g = addToGeo(g, rides[0], rides[0].shapes);
  g = addToGeo(g, rides[0], { "27:A~B": [[1, 1], [2, 2]] });   // a later ride does not replace or duplicate it
  assert.deepEqual(g.stops, { A: [60.39, 5.33], B: [60.40, 5.33], C: [60.41, 5.33] });
  assert.deepEqual(Object.keys(g.shapes), ["27:A~B"]); assert.equal(g.shapes["27:A~B"].length, 3);
  assert.deepEqual(geoFromRides(rides), g);
  assert.deepEqual(segmentStops("27:NSR:StopPlace:1~NSR:StopPlace:2"), ["NSR:StopPlace:1", "NSR:StopPlace:2"]);
});

test("exploredModel: one line per segment in the state (stored shape, else straight), stops with cards, strength, km", () => {
  const now = Date.parse("2026-12-10T12:00:00Z"), { state, rides } = played(now), geo = geoFromRides(rides);
  const m = exploredModel(geo, state, now);
  const by = Object.fromEntries(m.lines.map(l => [l.key, l]));
  assert.deepEqual(Object.keys(by).sort(), ["27:A~B", "27:B~C"]);
  assert.equal(by["27:A~B"].coords.length, 3, "the shape");
  assert.deepEqual(by["27:B~C"].coords, [[60.40, 5.33], [60.41, 5.33]], "straight between the stops");
  assert.equal(by["27:A~B"].n, 2); assert.equal(by["27:B~C"].n, 0, "older than 14 days");
  assert.deepEqual(by["27:A~B"].bbox, { minLat: 60.39, maxLat: 60.40, minLon: 5.33, maxLon: 5.345 });
  assert.deepEqual(m.dots.map(d => d.id).sort(), ["A", "B", "C"]);
  assert.ok(m.km > 2.9 && m.km < 3.3, String(m.km));   // ~2 km round the bend + 1.1 km straight
  // only what the state has: a segment or stop card not in it is not explored
  const s2 = { ...state, segments: { "27:B~C": state.segments["27:B~C"] }, cards: { "stop:B": state.cards["stop:B"] } };
  const m2 = exploredModel(geo, s2, now);
  assert.deepEqual([m2.lines.map(l => l.key), m2.dots.map(d => d.id)], [["27:B~C"], ["B"]]);
  // a stop with no known position is left out, not drawn at 0,0
  assert.deepEqual(exploredModel(emptyGeo(), state, now), { lines: [], dots: [], km: 0 });
  assert.deepEqual(exploredModel(null, emptyState(), now), { lines: [], dots: [], km: 0 });
});

test("liveExplored: the ridden part and the stops passed so far", () => {
  assert.deepEqual(liveExplored(null), { lines: [], dots: [] });
  const live = { progress: { ridden: [[60.39, 5.33], [60.392, 5.33]] }, summary: { stops: [{ id: "A", name: "A", lat: 60.39, lon: 5.33 }] } };
  const x = liveExplored(live);
  assert.equal(x.lines.length, 1); assert.deepEqual(x.lines[0].coords, live.progress.ridden);
  assert.deepEqual(x.dots, [{ id: "A", lat: 60.39, lon: 5.33 }]);
  assert.deepEqual(liveExplored({ progress: { ridden: [[60.39, 5.33]] }, summary: { stops: [] } }).lines, [], "one point is no line");
});

// ---------- fog of war cells ----------
const north = { lines: [{ key: "k", coords: [[60.39, 5.33], [60.40, 5.33]], n: 1 }], dots: [] };
test("exploredCells: cells within 200 m of a ridden line are explored, further ones not", () => {
  const cells = exploredCells(north);
  const east = m => ({ lat: 60.395, lon: 5.33 + m / (111320 * Math.cos(60.395 * Math.PI / 180)) });
  // a cell counts when its centre is within 200 m: test at cell centres
  const centre = p => { const c = fineOf(p); return { lat: (c.i + 0.5) * EXPLORE.FINE_LAT, lon: (c.j + 0.5) * EXPLORE.FINE_LON }; };
  assert.ok(isExplored(cells, east(0)));
  assert.ok(dist(centre(east(120)), { lat: centre(east(120)).lat, lon: 5.33 }) <= 200 ? isExplored(cells, east(120)) : true);
  assert.ok(!isExplored(cells, east(400)));
  assert.ok(!isExplored(cells, { lat: 60.405, lon: 5.33 }), "past the end of the line (> 200 m)");
  // a 1.1 km line with a 200 m corridor: about 1.5 km × 0.4 km ≈ 0.55 km² ≈ 45 cells of ~110 × 111 m
  assert.ok(cells.size > 30 && cells.size < 70, String(cells.size));
  for (const k of cells) assert.match(k, /^-?\d+:-?\d+$/);
});
test("exploredCells: stops cover 150 m around them; the set is capped", () => {
  const dot = exploredCells({ lines: [], dots: [{ id: "A", lat: 60.3905, lon: 5.331 }] });
  assert.ok(dot.size >= 3 && dot.size <= 9, String(dot.size));
  assert.ok(isExplored(dot, { lat: 60.3905, lon: 5.331 }));
  assert.ok(!isExplored(dot, { lat: 60.3905 + 0.004, lon: 5.331 }));
  const capped = exploredCells({ ...north, dots: [{ id: "far", lat: 61, lon: 6 }] }, { max: 10 });
  assert.equal(capped.size, 10); assert.equal(capped.capped, true);
  assert.ok(isExplored(capped, { lat: 61, lon: 6 }), "stops first: a collected stop is in even when the cap is hit");
  assert.equal(exploredCells(north).capped, undefined);
  const cov = coverage(capped, cellOf({ lat: 61, lon: 6 }));
  assert.equal(cov.atLeast, true);
  assert.match(exploredText(cov, 1, { ns: 11, ew: 11 }), /^Utforsket: minst \d+,\d % av kartruta/);
  assert.equal(exploredCells({ lines: [], dots: [] }).size, 0);
});
test("coverage: the share of the game cell (100 × 100 exploration cells) that is explored", () => {
  const inside = { lines: [{ key: "k", coords: [[60.35, 5.33], [60.36, 5.33]], n: 1 }], dots: [] };   // well inside the cell 60.3–60.4
  const gc = cellOf({ lat: 60.355, lon: 5.33 }), cells = exploredCells(inside);
  const c = coverage(cells, gc);
  assert.equal(c.total, 10000);
  assert.equal(c.explored, cells.size, "the line lies inside the cell");
  assert.equal(c.f, cells.size / 10000);
  assert.equal(coverage(cells, { i: gc.i + 1, j: gc.j }).explored, 0);
  const edge = exploredCells(north);   // 60.39–60.40 plus 200 m: part of it lies in the next cell north
  assert.ok(coverage(edge, gc).explored + coverage(edge, { i: gc.i + 1, j: gc.j }).explored === edge.size && coverage(edge, { i: gc.i + 1, j: gc.j }).explored > 0);
  assert.deepEqual(gameCellKm(gc), { ns: 11, ew: 11 });
  assert.equal(exploredText({ f: 0.0321 }, 12.44, { ns: 11, ew: 11 }), "Utforsket: 3,2 % av kartruta (ca. 11 × 11 km) · 12,4 km strekninger");
});

// ---------- coins, chests, landmarks ----------
test("coins: grey until the card is collected, gold with the card's rarity; passed on this ride counts; one per stop", () => {
  const state = emptyState();
  state.cards["stop:A"] = { rarity: "common" }; state.cards["stop:C"] = { rarity: "rare" }; state.cards["stop:D"] = { rarity: "uncommon" };
  const poolA = [{ id: "A", name: "A", lat: 60.39, lon: 5.33 }, { id: "B", name: "B", lat: 60.40, lon: 5.33 }, { id: "C", name: "C", lat: 60.41, lon: 5.33 }];
  const poolB = [{ id: "C", name: "C", lat: 60.41, lon: 5.33 }, { id: "D", name: "D", lat: 60.42, lon: 5.33 }, { id: "E", name: "E", lat: 60.43, lon: 5.33 }, { id: "X", name: "X", lat: null, lon: null }];
  const f = coinFeatures([poolA, poolB, null], state, new Set(["E"]));
  const coin = Object.fromEntries(f.map(x => [x.properties.id, x.properties.coin]));
  assert.deepEqual(coin, { A: "coin-common", B: "coin-grey", C: "coin-rare", D: "coin-uncommon", E: "coin-common" });
  assert.deepEqual(f[0].geometry, { type: "Point", coordinates: [5.33, 60.39] });
  assert.deepEqual(f.map(x => x.properties.got), [true, false, true, true, true]);
  assert.ok(f.find(x => x.properties.id === "C").properties.rank > f.find(x => x.properties.id === "B").properties.rank, "gold drawn over grey");
});
test("chests: found (stored) and opened (stored or picked up on this ride)", () => {
  const state = emptyState(); state.treasures["d:A"] = { item: "måke" };
  const list = [{ id: "d:A", lat: 1, lon: 2, item: "måke", name: "A" }, { id: "d:B", lat: 3, lon: 4, item: "paraply", name: "B" }, { id: "d:C", lat: 5, lon: 6, item: "fiskekake", name: "C" }];
  assert.deepEqual(chestMarkers(list, state, new Set(["d:B"])).map(c => [c.id, c.found, c.opened]), [["d:A", true, true], ["d:B", false, true], ["d:C", false, false]]);
  assert.deepEqual(chestMarkers(null, state), []);
});
test("landmarks: shown once collected, or seen (inside the explored area); others stay hidden", () => {
  const state = emptyState(); state.cards["landmark:osm:node:1"] = { type: "landmark" };
  const cells = exploredCells(north);
  const marks = [{ id: "osm:node:1", name: "Far but collected", lat: 61, lon: 6 }, { id: "osm:node:2", name: "Seen", lat: 60.395, lon: 5.3301 },
    { id: "osm:node:3", name: "Unseen", lat: 60.5, lon: 5.5 }, { id: "osm:node:2", name: "Seen", lat: 60.395, lon: 5.3301 }];
  assert.deepEqual(landmarkFeatures(marks, state, cells).map(f => [f.properties.name, f.properties.got]), [["Far but collected", true], ["Seen", false]]);
});
test("livePickups: the stops passed and the treasures found so far on the ride", () => {
  const p = livePickups({ summary: { stops: [{ id: "A" }, { id: "B" }] }, events: [{ type: "treasure", id: "d:B" }, { type: "card", id: "stop:A" }] });
  assert.deepEqual([[...p.stops], [...p.treasures]], [["A", "B"], ["d:B"]]);
  assert.deepEqual([...livePickups(null).stops], []);
});

// ---------- fog strokes ----------
test("fogStrokes: lines and stops in view become strokes grouped by radius; far ones are culled", () => {
  // a flat map: 1 px = 10 m, origin at (60.39, 5.33), y down
  const project = (lat, lon) => { const [x, y] = toXY({ lat, lon }, { lat: 60.39, lon: 5.33 }); return [x / 10, -y / 10]; };
  const view = { minLat: 60.38, maxLat: 60.42, minLon: 5.30, maxLon: 5.36 };
  const lines = [{ coords: [[60.39, 5.33], [60.395, 5.33], [60.40, 5.33]], bbox: { minLat: 60.39, maxLat: 60.40, minLon: 5.33, maxLon: 5.33 } },
    { coords: [[61, 6], [61.1, 6]], bbox: { minLat: 61, maxLat: 61.1, minLon: 6, maxLon: 6 } }];
  const dots = [{ lat: 60.39, lon: 5.33 }, { lat: 62, lon: 7 }];
  const flat = fogStrokes(lines, dots, project, (y, m) => m / 10, view);
  assert.equal(flat.points, 4, "3 line points + 1 stop; the far line and stop are culled");
  const segs = flat.buckets.reduce((a, b) => a + b.segs.length / 4, 0), discs = flat.buckets.reduce((a, b) => a + b.dots.length / 2, 0);
  assert.deepEqual([segs, discs], [2, 1]);
  const radii = flat.buckets.map(b => b.r).sort((a, b) => a - b);
  assert.ok(Math.abs(radii[0] - 15) / 15 < 0.08 && Math.abs(radii.at(-1) - 20) / 20 < 0.08, JSON.stringify(radii));   // 150 m and 200 m at 10 m/px
  // pitched: fewer px per metre towards the top of the screen (smaller y) gives thinner strokes there
  const pitched = fogStrokes(lines.slice(0, 1), [], project, (y, m) => m / (10 + Math.max(0, -y) / 20), view);
  assert.ok(pitched.buckets.length >= 2, "radius varies along the line");
  // the margin covers ~1 km plus the widest feather pass (1.7 × a 200 m corridor): a stop 1.3 km beyond
  // the top edge still reaches in, one 2 km beyond does not
  const edge = fogStrokes([], [{ lat: 60.42 + 0.0117, lon: 5.33 }, { lat: 60.42 + 0.018, lon: 5.33 }], project, (y, m) => m / 10, view);
  assert.equal(edge.points, 1);
});
