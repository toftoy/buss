import { test } from "node:test";
import assert from "node:assert/strict";
import "../../linesearch.js";
const LS = globalThis.LineSearch;

const raw = [
  { id: "SKY:Line:3", publicCode: "3", name: "Støbotn - Vadmyra", transportMode: "bus" },
  { id: "SKY:Line:30", publicCode: "30", name: "Tertnes - Åsane terminal", transportMode: "bus" },
  { id: "SKY:Line:300", publicCode: "300", name: "Knarvik-Åsane-Bergen", transportMode: "bus" },
  { id: "SKY:Line:31", publicCode: "31", name: "Ulset - Åsane terminal", transportMode: "bus" },
  { id: "SKY:Line:1", publicCode: "1", name: "Bergen lufthavn Flesland - Byparken", transportMode: "tram" },
  { id: "SKY:Line:5", publicCode: "5", name: "Sletten - Fyllingsdalen terminal", transportMode: "bus" },
  { id: "SKY:Line:50E", publicCode: "50E", name: "Sentrum - Søreide", transportMode: "bus" },
  { id: "SKY:FlexibleLine:abc", publicCode: "Skyss Bestilling", name: "Eidfjord - Øvre Eidfjord", transportMode: "bus" },
  { id: "ATB:Line:3", publicCode: "3", name: "Elsewhere", transportMode: "bus" }
];

test("buildCatalogue: only the region's ordinary lines, merged by public code", () => {
  const c = LS.buildCatalogue([...raw, { id: "SKY:Line:3b", publicCode: "3", name: "Vadmyra - Støbotn", transportMode: "bus" }], "SKY").lines;
  assert.deepEqual(c.map(l => l.code), ["1", "3", "5", "30", "31", "50E", "300"]);
  assert.equal(c.find(l => l.code === "3").name, "Støbotn - Vadmyra / Vadmyra - Støbotn");
  assert.equal(c.find(l => l.code === "1").mode, "tram");
});

const entries = LS.merge(LS.buildCatalogue(raw, "SKY").lines, new Map([["12", { n: 3, name: "Lyshovden - Sentrum" }]]));
const codes = (q, live) => LS.search(entries, q, { liveCount: new Map(live || []) }).map(e => e.code);

test("search by number: exact first, then numbers that start with it (shorter first)", () => {
  assert.deepEqual(codes("3"), ["3", "30", "31", "300"]);
  assert.deepEqual(codes("30"), ["30", "300"]);
  assert.deepEqual(codes("50e"), ["50E"]);
  assert.deepEqual(codes(" 300 "), ["300"]);
});

test("search: lines in traffic first among equal matches", () => {
  assert.deepEqual(codes("3", [["31", 2]]), ["3", "31", "30", "300"]);
  assert.deepEqual(codes("åsane", [["300", 5]]), ["300", "30", "31"]);
});

test("search by place: word starts, case and accents ignored, æøå kept but «asane» finds «Åsane»", () => {
  assert.deepEqual(codes("åsane"), ["30", "31", "300"]);
  assert.deepEqual(codes("ÅSANE TERM"), ["30", "31"]);
  assert.deepEqual(codes("asane"), ["30", "31", "300"]);
  assert.deepEqual(codes("søre"), ["50E"]);
  assert.deepEqual(codes("sore"), ["50E"]);
  assert.deepEqual(codes("flesland"), ["1"]);
  assert.deepEqual(codes("dalen"), ["5"]);          // inside a compound name (weaker)
  assert.deepEqual(codes("lyshovden"), ["12"]);     // a live line the catalogue lacks
  assert.deepEqual(codes("30 åsane"), ["30", "300"]);   // a number and a place
  assert.deepEqual(codes("xyz"), []);
  assert.deepEqual(codes(""), []);
});

test("merge / buildCatalogue skip codes a chip can't hold as written («4 N», «18-472», «50e»)", () => {
  const live = new Map([["4 N", { n: 1, name: "Nattbuss" }], ["18-472", { n: 1, name: "X" }], ["50e", { n: 1, name: "Y" }], ["7", { n: 2, name: "Z" }]]);
  assert.deepEqual(LS.merge([], live).map(e => e.code), ["7"]);
  assert.deepEqual(LS.buildCatalogue([{ id: "NOR:Line:1", publicCode: "4 N", name: "a" }, { id: "NOR:Line:2", publicCode: "9", name: "b" }], "NOR").lines.map(l => l.code), ["9"]);
  assert.ok(LS.addable("50E") && !LS.addable("50e") && !LS.addable("4 N"));
});

test("isCode / looksLikeNumber", () => {
  assert.ok(LS.isCode("50e") && LS.isCode(" 3 "));
  assert.ok(!LS.isCode("Åsane terminal"));
  assert.ok(LS.looksLikeNumber("999") && !LS.looksLikeNumber("asane"));
});

test("search by stop: lines that stop there come after the ones named for it, with the stop's name", () => {
  const q = (...n) => n.map(name => ({ name }));
  const c = LS.buildCatalogue([
    { id: "SKY:Line:86", publicCode: "86", name: "Bryggen - Mulen", quays: q("Mulen") },
    { id: "SKY:Line:12", publicCode: "12", name: "Lyshovden - Sentrum", quays: q("Bryggen", "Torget") },
    { id: "SKY:Line:3", publicCode: "3", name: "Støbotn - Vadmyra", quays: q("Handelshøyskolen", "Bryggen", "Bryggen") },
    { id: "SKY:Line:3b", publicCode: "3", name: "Støbotn - Vadmyra", quays: q("Tertneskrysset E39") },
    { id: "SKY:Line:7", publicCode: "7", name: "Uten stopp" }
  ], "SKY");
  assert.equal(c.stops.length, 5);   // each name once
  const stops = { names: c.stops, prepared: LS.stopWords(c.stops) }, e = LS.merge(c.lines, null);
  const find = (t, live) => LS.search(e, t, { stops, liveCount: new Map(live) }).map(r => [r.code, r.via]);
  assert.deepEqual(find("bryggen"), [["86", undefined], ["3", "Bryggen"], ["12", "Bryggen"]]);
  assert.deepEqual(find("bryggen", [["12", 2]])[1], ["12", "Bryggen"]);   // in traffic first
  assert.deepEqual(find("handelsh"), [["3", "Handelshøyskolen"]]);
  assert.deepEqual(find("handelshoyskolen"), [["3", "Handelshøyskolen"]]);
  assert.deepEqual(find("krysset e39"), [["3", "Tertneskrysset E39"]]);   // stops of all lines sharing the number
  assert.deepEqual(find("39"), []);   // a number is not looked for among the stops
  assert.deepEqual(LS.search(e, "handelsh"), []);   // without the stops: names only
});
