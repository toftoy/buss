import test from "node:test";
import assert from "node:assert/strict";
import "../../feed.js";
const F = globalThis.BusFeed;
const e = (id, sj, code, u = "2026-01-01T10:00:00Z", s = "IN_PROGRESS") => ({ i: id, u, s, j: { id: sj }, l: { r: "SKY:Line:" + code, c: code }, p: { a: 60, o: 5 } });
const ids = m => [...m.values()].map(v => v.vehicleId + ":" + v.serviceJourney.id).sort();

test("vehiclesQuery: only what is asked for; a full region needs nothing else", () => {
  assert.equal(F.vehiclesQuery("SKY", {}), null);
  const q = F.vehiclesQuery("SKY", { refs: ["SKY:Line:3", 'x"y'], bus: "B1", region: 24.2 });
  assert.match(q, /all: vehicles\(codespaceId: "SKY", maxDataAge: "PT25S"\)/);
  assert.match(q, /l0: vehicles\(codespaceId: "SKY", lineRef: "SKY:Line:3"\)/);
  assert.match(q, /lineRef: "x\\"y"/);   // escaped
  assert.match(q, /bus: vehicles\(codespaceId: "SKY", vehicleId: "B1"\)/);
  const full = F.vehiclesQuery("SKY", { refs: ["a"], region: "full" });
  assert.doesNotMatch(full, /maxDataAge|l0:/);
});

test("mergeVehicles: a full answer replaces all, a line's answer its line, a recent one only adds", () => {
  let k = F.mergeVehicles(new Map(), { all: [e("A", "1", "3"), e("B", "2", "3"), e("C", "3", "5")] }, { region: "full" });
  assert.deepEqual(ids(k), ["A:1", "B:2", "C:3"]);
  const v = [...k.values()][0];
  assert.deepEqual([v.line.publicCode, v.location, v.vehicleStatus], ["3", { latitude: 60, longitude: 5 }, "IN_PROGRESS"]);
  // B is gone from line 3 and A is on its next trip; line 5 was not asked for and stays; D reported lately
  k = F.mergeVehicles(k, { l0: [e("A", "9", "3")], all: [e("D", "4", "7")] }, { refs: ["SKY:Line:3"], region: 20 });
  assert.deepEqual(ids(k), ["A:9", "C:3", "D:4"]);
  // a line whose part of the answer failed is left as it was
  assert.deepEqual(ids(F.mergeVehicles(k, { l0: null }, { refs: ["SKY:Line:3"] })), ["A:9", "C:3", "D:4"]);
  // the bus looked for is not in the feed any more
  assert.deepEqual(ids(F.mergeVehicles(k, { bus: [] }, { bus: "C" })), ["A:9", "D:4"]);
  assert.deepEqual(ids(F.mergeVehicles(k, { all: [] }, { region: "full" })), []);
});

test("trips: Journey Planner for many trips with a date, its times joined on trip and day", () => {
  const head = (id, date) => ({ j: { id, date }, i: "B" + id, s: null, x: null, f: null, t: "Sentrum" });
  const many = Array.from({ length: 16 }, (_, i) => head(String(i), "2026-12-28"));
  assert.equal(F.useJourneyPlanner(many), true);
  assert.equal(F.useJourneyPlanner(many.slice(1)), false);
  assert.equal(F.useJourneyPlanner([...many, head("x", null)]), false);
  const heads = [head("1", "2026-12-28"), head("1", "2026-12-27"), head("2", "2026-12-28"), head("gone", "2026-12-28")], dates = F.datesOf(heads);
  assert.deepEqual(dates, ["2026-12-27", "2026-12-28"]);
  const q = F.timesQuery([{ ref: "SKY:Line:12", dates }]);
  assert.match(q, /l0: line\(id: "SKY:Line:12"\).*d0: estimatedCalls\(date: "2026-12-27"\).*d1: estimatedCalls\(date: "2026-12-28"\)/s);
  const c = (p, t) => ({ p, ad: t, ed: t, dd: null, aa: t, ea: t, da: null, q: { name: "S" + p } });
  const out = F.joinTimes(heads, { serviceJourneys: [{ id: "1", d0: [c(0, "y0"), c(1, "y1")], d1: [c(1, "t1"), c(0, "t0")] }, { id: "2", d0: [], d1: [] }] }, dates);
  assert.deepEqual(out.map(t => t.calls.map(x => [x.order, x.stopPoint.name, x.aimedDepartureTime, x.aimedArrivalTime])),
    [[[1, "S0", "t0", null], [2, "S1", null, "t1"]], [[1, "S0", "y0", null], [2, "S1", null, "y1"]]]);
  assert.equal(out[0].vehicleId, "B1");
  assert.deepEqual(F.joinTimes(heads, null, dates), []);
});
