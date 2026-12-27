// Browser tests (Playwright). Run: npm run e2e
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import assert from "node:assert/strict";
import { serve } from "./serve.js";

// Playwright is installed globally (not in node_modules); fall back to the global root.
const req = createRequire(import.meta.url);
let playwright;
try { playwright = req("playwright"); }
catch { playwright = createRequire(execSync("npm root -g").toString().trim() + "/")("playwright"); }
const { chromium } = playwright;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const tests = [];
const t = (name, fn, contextOptions = {}, opts = {}) => tests.push({ name, fn, contextOptions, ...opts });

t("store: state, rides, active ride, cache", async ({ page, url }) => {
  await page.goto(url + "jakt/test/store.page.html");
  const out = await page.evaluate(() => window.runStoreTest());
  assert.equal(out.empty, null);
  assert.deepEqual(out.state, { xp: 5 });
  assert.deepEqual(out.rides, ["b", "a"]);
  assert.deepEqual(out.active, { id: "r" });
  assert.equal(out.activeAfter, null);
  assert.deepEqual(out.cache, [1, 2]);
  assert.equal(out.expired, null);
});

// --- page tests: a bus drives north along a line of 5 stops; the fake GPS follows it ---
import { readFile } from "node:fs/promises";
const LEAFLET = ROOT + "node_modules/leaflet/dist/";
const stops = [0, 1, 2, 3, 4].map(i => ({ id: "Q" + i, name: "Stopp " + i, latitude: 60.39 + i * 0.0045, longitude: 5.33, stopPlace: { id: "NSR:StopPlace:" + i, name: "Stopp " + i } }));
const lineJson = { data: { line: { publicCode: "27", journeyPatterns: [{ id: "P", directionType: "outbound", quays: stops, pointsOnLink: null, serviceJourneys: [{ id: "a" }] }] } } };
// A small GraphQL server for the bus map's mocks: it answers the query that was really asked, with
// its aliases and only the fields it names. roots: { field: args => data }
function answer(query, roots) {
  const tok = query.match(/"(?:[^"\\]|\\.)*"|[A-Za-z_]\w*|[{}():,]|\[[^\]]*\]|[\d.]+/g); let i = 0;
  const args = () => { const a = {}; i++; while (tok[i] !== ")") { const k = tok[i]; i += 2; a[k] = /^["[]/.test(tok[i]) ? JSON.parse(tok[i]) : tok[i]; i++; if (tok[i] === ",") i++; } i++; return a; };
  const selection = () => { const out = []; i++; while (tok[i] !== "}") { let name = tok[i++], as = name, a = {}, sel = null; if (tok[i] === ":") { name = tok[i + 1]; i += 2; } if (tok[i] === "(") a = args(); if (tok[i] === "{") sel = selection(); out.push({ as, name, a, sel }); } i++; return out; };
  const pick = (d, sel) => d == null ? null : Array.isArray(d) ? d.map(x => pick(x, sel)) : !sel ? d : Object.fromEntries(sel.map(f => [f.as, pick(typeof d[f.name] === "function" ? d[f.name](f.a) : d[f.name], f.sel)]));
  return { data: pick(roots, selection()) };
}
const feedOf = list => a => list.filter(v => (!a.lineRef || v.line?.lineRef === a.lineRef) && (!a.vehicleId || v.vehicleId === a.vehicleId));
const askedFor = r => JSON.parse(r.request().postData()).query;
// The page tests below run on the plain Leaflet map: MapLibre is refused, so the fallback path is
// what they test (the game map has its own test further down)
// met.no (weather for the game map's mood) is never asked in tests: a nowcast with `wx` for now, dry by default
const metno = (page, wx = {}) => page.route("**/api.met.no/**", r => {
  const now = new Date(), d = { air_temperature: 8, precipitation_rate: 0, wind_from_direction: 200, wind_speed: 4, ...wx.details };
  r.fulfill({ json: { properties: { timeseries: [{ time: new Date(now - 60000).toISOString(), data: { instant: { details: d }, next_1_hours: { summary: { symbol_code: wx.symbol || "clearsky_night" } } } }] } },
    headers: { Expires: new Date(wx.expires ?? Date.now() + 600000).toUTCString(), "Access-Control-Allow-Origin": "*" } });
});
async function setupPage({ page, context, url }, { busLat, failPatterns = 0, gl = false, sun, wx }) {
  await metno(page, wx);
  if (gl) await serveGameMap(page, { sun });
  else await page.route(/unpkg\.com\/maplibre-gl|tiles\.openfreemap/, r => r.abort());
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.js"), contentType: "text/javascript" }));
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.css"), contentType: "text/css" }));
  await page.route(/tile\.openstreetmap|fonts\.g/, r => r.abort());
  await page.route("**/overpass-api.de/**", r => r.fulfill({ json: { elements: [{ type: "node", id: 9, lat: 60.399, lon: 5.3315, tags: { name: "Testmerket", wikidata: "Q9" } }] } }));
  await page.route("**/realtime/v2/vehicles/graphql", r => r.fulfill({ json: { data: { vehicles: [
    { vehicleId: "B1", destinationName: "Stopp 4", bearing: 0, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS", serviceJourney: { id: "SJ" },
      line: { lineRef: "SKY:Line:27", publicCode: "27" }, location: { latitude: busLat(), longitude: 5.33 } }] } } }));
  await page.route("**/journey-planner/v3/graphql", async r => {
    const q = JSON.parse(r.request().postData()).query;
    if (q.includes("stopPlacesByBbox")) return r.fulfill({ json: { data: { stopPlacesByBbox: stops.map(s => ({ id: s.stopPlace.id, name: s.name, latitude: s.latitude, longitude: s.longitude, transportMode: ["bus"] })) } } });
    if (q.includes("stopPlaces(")) return r.fulfill({ json: { data: { stopPlaces: stops.map(s => ({ id: s.stopPlace.id, quays: [{ lines: [{ id: "L" }] }] })) } } });
    if (failPatterns > 0) { failPatterns--; return r.fulfill({ status: 503, body: "busy" }); }
    return r.fulfill({ json: lineJson });
  });
  await context.grantPermissions(["geolocation"]);
}

t("page: check in, confirm, collect, zen bonus, end", async ({ page, context, url }) => {
  let lat = 60.3905;
  await setupPage({ page, context, url }, { busLat: () => lat });
  await context.setGeolocation({ latitude: lat, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  await page.getByText("Bekrefter at du er på bussen").waitFor();
  for (let i = 1; i <= 4; i++) { lat += 0.0005; await context.setGeolocation({ latitude: lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  await page.getByText("På bussen ✓").waitFor();
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await page.getByText("27 mot Stopp 4 · zen · +25 %").waitFor();
  // the whole page and the browser bars (theme-color) go black in zen mode
  assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains("zen"), [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content)]), [true, ["#000000", "#000000"]]);
  // where the browser allows it, zen also goes full screen (from the same tap); no home-screen hint then
  await page.waitForFunction(() => !!document.fullscreenElement);
  assert.equal(await page.locator("#zenHint").isVisible(), false);
  for (let i = 0; i < 24; i++) { lat += 0.0005; await context.setGeolocation({ latitude: lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  // a short tap does nothing, a 2 s hold leaves zen mode
  await page.mouse.click(200, 300);
  assert.ok(await page.getByText("· zen ·").isVisible());
  await page.mouse.move(200, 300); await page.mouse.down(); await page.clock.runFor(2100); await page.mouse.up();
  await page.getByText("Mens du var i zen:").waitFor();
  assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains("zen"), [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content)]), [false, ["#ffffff", "#171e1b"]]);
  await page.waitForFunction(() => !document.fullscreenElement);   // and leaves full screen with zen
  // spec: «Mens du var i zen: 6 strekninger, 2 nye kort, 1 skatt, +48 poeng med +25 %»
  await page.getByText(/^Mens du var i zen: \d+ strekning(er)?, \d+ (nytt|nye) kort, \d+ skatt(er)?, \+\d+ poeng med \+25 %$/).waitFor();
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  // privacy (R7): the GPS track is never stored
  const stored = await page.evaluate(() => window.__jakt.store.listRides());
  assert.equal(stored.length, 1);
  assert.ok(stored.every(r => !("path" in r)), "stored ride has no path: " + Object.keys(stored[0]));
  assert.ok(stored[0].stops.length > 0);
  const st = await page.evaluate(() => window.__jakt.state());
  assert.ok(st.rides === 1 && st.xp > 0, JSON.stringify(st));
  assert.ok(Object.keys(st.cards).some(k => k.startsWith("stop:")));
  assert.ok(Object.keys(st.segments).length >= 2);
  assert.ok(st.cards["landmark:osm:node:9"], "landmark passed within 300 m");
});

t("page: «Del turen» on a bus ride shares the bus map link for the ride's bus", async ({ page, context, url }) => {
  const lat = 60.3905;
  await setupPage({ page, context, url }, { busLat: () => lat });
  await context.setGeolocation({ latitude: lat, longitude: 5.3301 });
  await page.goto(url + "jakt.html");
  await page.evaluate(() => { window.__shared = []; navigator.share = d => { window.__shared.push(d); return Promise.resolve(); }; });
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  await page.getByRole("button", { name: "Del turen" }).click();
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].url, url + "index.html?bussid=B1&region=SKY");
  assert.equal(shared[0].text, "Jeg er på buss 27 mot Stopp 4. Følg bussen her:");
});

t("page: walking away ends an unconfirmed ride without points", async ({ page, context, url }) => {
  const lat = 60.3905; let busLat = lat;   // the bus drives on (a standing bus never gives misses)
  await setupPage({ page, context, url }, { busLat: () => busLat });
  await context.setGeolocation({ latitude: lat, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  await context.setGeolocation({ latitude: lat - 0.01, longitude: 5.3301 });
  for (let i = 0; i < 3; i++) { busLat += 0.0005; await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  await page.getByText("Turen ble ikke bekreftet, så den gir ingen poeng.").waitFor();
  assert.equal((await page.evaluate(() => window.__jakt.state())).rides, 0);
});

t("page: no bus nearby shows the hint", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 60.45 });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(url + "jakt.html");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Fant ingen buss innen 80 m").waitFor();
});

t("page: collection shows cards, treasures, stretches and badges after a ride", async ({ page, context, url }) => {
  let lat = 60.3905;
  await setupPage({ page, context, url }, { busLat: () => lat });
  await context.setGeolocation({ latitude: lat, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  for (let i = 0; i < 20; i++) { lat += 0.0005; await context.setGeolocation({ latitude: lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  await page.getByRole("button", { name: "Samling" }).click();
  await page.getByRole("tab", { name: "Kort" }).click();
  await page.getByText("Stopp 2").first().waitFor();
  await page.getByRole("tab", { name: "Strekninger" }).click();
  await page.getByText(/27: Stopp \d – Stopp \d · 1 turer siste 14 dager/).first().waitFor();
  await page.getByRole("tab", { name: "Merker" }).click();
  await page.getByText("Første tur", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Skatter" }).click();
  assert.ok(await page.getByText(/ved Stopp \d/).count() >= 1);
  await page.getByRole("button", { name: "Lukk" }).click();
  assert.ok(await page.evaluate(() => document.querySelectorAll(".stretch").length) >= 1, "stretches drawn on the map");
});

// Ride along with the bus for n polls, 10 s apart (state in `pos`, shared with the bus feed)
async function rideAlong({ page, context }, pos, n) {
  for (let i = 0; i < n; i++) { pos.lat += 0.0005; await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
}
async function checkInAndConfirm(env, pos, opts = {}) {
  const { page, context, url } = env;
  await setupPage(env, { busLat: () => pos.lat, ...opts });
  await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  await page.getByText("Bekrefter at du er på bussen").waitFor();
  await rideAlong(env, pos, 4);
  await page.getByText("På bussen ✓").waitFor();
}
const setHidden = (page, hidden) => page.evaluate(h => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => h ? "hidden" : "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

t("page: holding the zen screen while the ride ends leaves no broken active ride (finding 4)", async env => {
  const { page, context } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos);
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await page.getByText("27 mot Stopp 4 · zen · +25 %").waitFor();
  await page.mouse.move(200, 300); await page.mouse.down();
  // the player walks away while the bus drives on: three misses end the ride during the hold
  await context.setGeolocation({ latitude: pos.lat - 0.02, longitude: 5.3301 });
  // the new fix arrives asynchronously: polling before it lands saw the player still on the bus (the flake)
  await page.waitForFunction(lat => window.__jakt.me()?.lat < lat, pos.lat - 0.01);
  for (let i = 0; i < 3; i++) { pos.lat += 0.0005; await page.evaluate(() => window.__jakt.poll()); }
  await page.getByText("Turen er ferdig").waitFor();
  await page.clock.runFor(2100); await page.mouse.up();
  await page.evaluate(() => new Promise(r => setTimeout(r, 0)));
  assert.equal(await page.evaluate(() => window.__jakt.store.getActive()), null);
  assert.equal(await page.evaluate(() => window.__jakt.ride()), null);
  assert.ok(await page.getByText("Turen er ferdig").isVisible());
});

t("page: a ride left for over 10 min is ended and scored on reopen, not resumed (finding 5)", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos);
  await rideAlong(env, pos, 12);
  await page.evaluate(async () => { const s = window.__jakt.store, r = await s.getActive(); r.lastStepAt -= 3600000; await s.setActive(r); });
  await page.reload();
  await page.getByText("Turen er ferdig").waitFor();
  await page.getByText("Siden var lukket for lenge").waitFor();
  assert.equal(await page.evaluate(() => window.__jakt.store.getActive()), null);
  const [stored] = await page.evaluate(() => window.__jakt.store.listRides());
  assert.ok(stored.stops.length > 0);
  assert.equal((await page.evaluate(() => window.__jakt.state())).rides, 1);
});

t("page: time with the page hidden gives no zen bonus (finding 6)", async env => {
  const { page, context } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos);                       // at 60.3925
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await rideAlong(env, pos, 8);                            // to 60.3965, passing Stopp 1 in zen
  await setHidden(page, true);
  pos.lat = 60.4005; await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301 });   // Stopp 2 passed while locked
  await page.clock.runFor(40000);
  await setHidden(page, false);
  await page.evaluate(() => window.__jakt.poll());
  await rideAlong(env, pos, 8);                            // to 60.4045, passing Stopp 3 in zen
  await page.mouse.move(200, 300); await page.mouse.down(); await page.clock.runFor(2100); await page.mouse.up();
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  const [stored] = await page.evaluate(() => window.__jakt.store.listRides());
  const zenOf = Object.fromEntries(stored.stops.map(s => [s.name, s.zen]));
  assert.deepEqual([zenOf["Stopp 1"], zenOf["Stopp 2"], zenOf["Stopp 3"]], [true, false, true], JSON.stringify(zenOf));
});

t("page: route data that fails at check-in is fetched again (finding 7)", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos, { failPatterns: 1 });
  await rideAlong(env, pos, 16);
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  assert.ok(Object.keys((await page.evaluate(() => window.__jakt.state())).cards).some(k => k.startsWith("stop:")));
});

t("page: area follows the first GPS fix; stops are fetched around the player; manual choice wins", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 63.43 });
  const vq = [], bq = [];
  await page.route("**/realtime/v2/vehicles/graphql", r => { vq.push(JSON.parse(r.request().postData()).query); r.fulfill({ json: { data: { vehicles: [] } } }); });
  page.on("request", r => { if (r.url().includes("journey-planner") && (r.postData() || "").includes("stopPlacesByBbox")) bq.push(JSON.parse(r.postData()).query); });
  await context.setGeolocation({ latitude: 63.4305, longitude: 10.3951 });   // Trondheim
  await page.goto(url + "jakt.html");
  await page.locator("#region option", { hasText: "Automatisk (AtB" }).waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Fant ingen buss innen 80 m").waitFor();
  assert.equal(vq.length, 1);
  assert.match(vq[0], /codespaceId: "ATB"/);
  await expectSoon(() => bq.length === 1);
  const [minLat, minLon, maxLat, maxLon] = ["minimumLatitude", "minimumLongitude", "maximumLatitude", "maximumLongitude"].map(k => Number(bq[0].match(new RegExp(k + ": ([0-9.]+)"))[1]));
  assert.ok(minLat < 63.4305 && 63.4305 < maxLat && minLon < 10.3951 && 10.3951 < maxLon, bq[0]);
  assert.ok(maxLat - minLat < 0.3 && maxLon - minLon < 0.6, bq[0]);
  // Manual choice: Skyss, kept after a reload
  await page.selectOption("#region", "SKY");
  await page.reload();
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Fant ingen buss innen 80 m").waitFor();
  assert.match(vq.at(-1), /codespaceId: "SKY"/);
  assert.equal(await page.inputValue("#region"), "SKY");
});
async function expectSoon(ok, ms = 5000) { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 50)); } }

t("page: in Oslo (no Ruter bus positions) the start screen offers rail check-in only; a manual area still works", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 59.91 });
  const vq = [], nq = [];
  await page.route("**/realtime/v2/vehicles/graphql", r => { vq.push(JSON.parse(r.request().postData()).query); r.fulfill({ json: { data: { vehicles: [] } } }); });
  await routeDepartures(page, nq, now => [
    railCall("RUT:ServiceJourney:t4", { id: "RUT:Line:4", publicCode: "4", transportMode: "metro", presentation: { colour: "EC700C" } }, "Vestli", now + 2 * 60000, "RUT:JourneyPattern:4", "inbound"),
    railCall("RUT:ServiceJourney:t17", { id: "RUT:Line:17", publicCode: "17", transportMode: "tram", presentation: { colour: "0B91EF" } }, "Rikshospitalet", now + 4 * 60000, "RUT:JourneyPattern:17", "outbound")], { name: "Jernbanetorget", at: [59.9112, 10.7520], id: "NSR:StopPlace:58366" });
  await context.setGeolocation({ latitude: 59.9111, longitude: 10.7528 });   // Oslo S
  await page.goto(url + "jakt.html");
  await page.getByText("Ruter (Oslo) deler ikke bussposisjoner med Entur, så her kan du bare sjekke inn på trikk og T-bane.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Jeg er på bussen" }).count(), 0);
  await page.getByRole("button", { name: "Jeg er på trikken eller T-banen" }).click();
  await page.getByText("T-bane 4 mot Vestli · om 2 min").waitFor();
  await page.getByText("Trikk 17 mot Rikshospitalet · om 4 min").waitFor();
  assert.equal(vq.length, 0, "no bus positions asked for in Oslo");
  assert.equal(nq.length, 1);
  await page.getByRole("button", { name: "Avbryt" }).click();
  await page.selectOption("#region", "BRA");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  // no Brakar bus within 80 m; the trams and metros nearby are still listed (fetched at most once a minute)
  await page.getByText("Hvilken avgang er du på?").waitFor();
  assert.equal(vq.length, 1); assert.match(vq[0], /codespaceId: "BRA"/);
  assert.equal(nq.length, 1, "departures are fetched at most once a minute");
  await page.getByRole("button", { name: "Avbryt" }).click();
  await page.selectOption("#region", "auto");
  await page.getByText("Ruter (Oslo) deler ikke").waitFor();
});

// --- rail without real-time positions (Bybanen): departures from the stop, the phone's own GPS confirms ---
const railCall = (sj, line, dest, time, jp, dir) => ({ expectedDepartureTime: new Date(time).toISOString(), cancellation: false, destinationDisplay: { frontText: dest },
  serviceJourney: { id: sj, journeyPattern: { id: jp, directionType: dir }, line } });
// One tram stop (at `at`) in the cell's stop list; the departures query answers with these calls there.
// Every departures request is logged in `log`.
async function routeDepartures(page, log, calls, { name = "Stopp 0", lineJson: lj = null, at = [60.39, 5.33], id = "NSR:StopPlace:0" } = {}) {
  await page.route("**/journey-planner/v3/graphql", async (r, req) => {
    const body = JSON.parse(r.request().postData());
    if (body.query.includes("stopPlacesByBbox"))
      return r.fulfill({ json: { data: { stopPlacesByBbox: [...stops.filter(s => s.stopPlace.id !== id).map(s => ({ id: s.stopPlace.id, name: s.name, latitude: s.latitude, longitude: s.longitude, transportMode: ["bus"] })),
        { id, name, latitude: at[0], longitude: at[1], transportMode: ["bus", "tram"] }] } } });
    if (body.query.includes("estimatedCalls")) {
      log.push(body.variables);
      return r.fulfill({ json: { data: { stopPlaces: [{ id, name, estimatedCalls: calls(Date.now()) }] } } });
    }
    if (lj && body.query.includes("journeyPatterns")) return r.fulfill({ json: lj });
    return r.fallback();
  });
}
const bybanen = { id: "SKY:Line:1", publicCode: "1", transportMode: "tram", presentation: { colour: null } };
const railLineJson = { data: { line: { publicCode: "1", presentation: { colour: null }, journeyPatterns: [
  { id: "SKY:JourneyPattern:1-OUT", directionType: "outbound", quays: stops, pointsOnLink: null, serviceJourneys: [{ id: "a" }, { id: "b" }] },
  { id: "SKY:JourneyPattern:1-IN", directionType: "inbound", quays: [...stops].reverse(), pointsOnLink: null, serviceJourneys: [{ id: "c" }, { id: "d" }] }] } } };
const RAIL_SHOTS = process.env.RAIL_SHOTS;
const railShot = (page, name) => RAIL_SHOTS ? page.screenshot({ path: `${RAIL_SHOTS}/rail-${name}.png`, animations: "disabled" }) : null;

t("rail: check in on a Bybanen departure, ride with GPS only, confirm, score and end", async ({ page, context, url }) => {
  const gl = !!RAIL_SHOTS && !!MAPLIBRE_DIR;   // screenshots on the game map; the test itself on the plain one
  await setupPage({ page, context, url }, { busLat: () => 60.45, gl });
  const vq = [], nq = [], lq = [];
  page.on("request", r => { if (r.url().includes("vehicles/graphql")) vq.push(1); if (r.url().includes("journey-planner") && (r.postData() || "").includes("journeyPatterns")) lq.push(1); });
  await page.route("**/realtime/v2/vehicles/graphql", r => r.fulfill({ json: { data: { vehicles: [] } } }));   // Bybanen sends no positions
  await routeDepartures(page, nq, now => [
    railCall("SKY:ServiceJourney:1-a", bybanen, "Stopp 4", now + 60000, "SKY:JourneyPattern:1-OUT", "outbound"),
    railCall("SKY:ServiceJourney:1-b", bybanen, "Stopp 4", now + 6 * 60000, "SKY:JourneyPattern:1-OUT", "outbound"),
    railCall("SKY:ServiceJourney:1-c", bybanen, "Stopp 4", now + 11 * 60000, "SKY:JourneyPattern:1-OUT", "outbound"),
    railCall("SKY:ServiceJourney:1-d", bybanen, "Byparken", now + 3 * 60000, "SKY:JourneyPattern:1-minor", "inbound")], { lineJson: railLineJson });
  const pos = { lat: 60.3905 };
  await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301, accuracy: 10 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  if (gl) await glReady(page);
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Hvilken avgang er du på?").waitFor();
  // grouped by line and direction, the next two of each
  assert.deepEqual(await page.locator(".sheet button").allTextContents(),
    ["Bybanen 1 mot Stopp 4 · om 1 min", "Bybanen 1 mot Stopp 4 · om 6 min", "Bybanen 1 mot Byparken · om 3 min"]);
  await railShot(page, "checkin");
  await page.getByText("Bybanen 1 mot Stopp 4 · om 1 min").click();
  await page.getByText("Bekrefter at du er på Bybanen").waitFor();
  assert.equal(await page.locator(".hud-dest").textContent(), "Bybanen 1 mot Stopp 4");
  const step = async (n, dLat = 0.0005) => { for (let i = 0; i < n; i++) { pos.lat += dLat; await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301, accuracy: 10 });
    await page.waitForFunction(lat => Math.abs(window.__jakt.me()?.lat - lat) < 1e-7, pos.lat); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); } };
  await step(3);   // 165 m at 5.5 m/s: not yet
  await page.getByText(/^Bekrefter … \d+\/300 m langs linja, raskere enn gange$/).waitFor();
  assert.equal(await page.locator("#livePoints").count(), 0, "no points before confirmation");
  await railShot(page, "confirming");
  await step(4);
  await page.getByText("På Bybanen ✓").waitFor();
  await step(8);
  await expectSoon(async () => Number((await page.locator("#livePoints").textContent()).replace("+", "")) > 5);
  assert.equal(await page.locator(".rbus.rail .b", { hasText: "1" }).count(), 1, "a tram badge on the map");
  assert.match(await page.locator("#hudNext").textContent(), /Neste stopp: Stopp \d/);
  await railShot(page, "riding");
  // a coarse fix far off the line (a tunnel, a cell-tower guess) is no miss
  await context.setGeolocation({ latitude: pos.lat, longitude: 5.345, accuracy: 900 });
  await page.waitForFunction(() => window.__jakt.me()?.lon > 5.34);
  for (let i = 0; i < 4; i++) { await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  assert.equal((await page.evaluate(() => window.__jakt.ride())).state, "confirmed");
  await step(2);
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  assert.equal(await page.evaluate(() => window.__jakt.store.getActive()), null, "the active record is cleared after a rail ride");
  assert.equal(vq.length, 1, "one vehicle request (the check-in list), none during the rail ride");
  assert.equal(nq.length, 1, "departures fetched once");
  // the departures request names the stop found on the phone, never the player's position
  assert.deepEqual(nq[0].ids, ["NSR:StopPlace:0"]);
  assert.ok(!/lat|lon/i.test(JSON.stringify(nq[0])), JSON.stringify(nq[0]));
  assert.equal(lq.length, 1, "the route is fetched once");
  const [stored] = await page.evaluate(() => window.__jakt.store.listRides());
  assert.ok(!("path" in stored), "the GPS track is never stored");
  assert.equal(stored.mode, "tram"); assert.equal(stored.line, "1");
  assert.deepEqual(stored.stops.map(x => x.name).slice(0, 3), ["Stopp 0", "Stopp 1", "Stopp 2"]);
  const st = await page.evaluate(() => window.__jakt.state());
  assert.ok(st.badges.rail, "«Skinner»"); assert.ok(st.xp > 20, String(st.xp));
  assert.ok(Object.keys(st.segments).every(k => k.startsWith("1:")));
  await page.getByText("Merke: Skinner").waitFor();
}, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

t("page: today's treasures stay the same when the player crosses a grid cell edge", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 60.39 });
  const boxes = [];
  page.on("request", r => { if (r.url().includes("journey-planner") && (r.postData() || "").includes("stopPlacesByBbox")) boxes.push(JSON.parse(r.postData()).query); });
  await context.setGeolocation({ latitude: 60.3950, longitude: 5.3245 });   // Torget, cell edge at 60.4
  await page.goto(url + "jakt.html");
  await expectSoon(() => boxes.length === 1);
  const pinned = await page.evaluate(() => localStorage.getItem("jakt.treasureCells"));
  await context.setGeolocation({ latitude: 60.4030, longitude: 5.3270 });   // ~900 m north, next cell
  await page.waitForTimeout(1500);
  assert.equal(boxes.length, 1);
  assert.equal(await page.evaluate(() => localStorage.getItem("jakt.treasureCells")), pinned);
});

t("bus map: Skyss by default; another area from the panel or a link, with its own lines and no tunnel fetch", async ({ page, url }) => {
  await page.route(/tile\.openstreetmap|fonts\.g|cdnjs|unpkg/, r => r.abort());   // registered first: later routes win
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.js"), contentType: "text/javascript" }));
  let overpass = 0; const vq = [];
  await page.route("**/overpass-api.de/**", r => { overpass++; r.fulfill({ json: { elements: [{ type: "way", id: 1, nodes: [1, 2], tags: { name: "Testtunnelen" },
    geometry: [{ lat: 60.38, lon: 5.33 }, { lat: 60.39, lon: 5.33 }] }] } }); });
  await page.route("**/realtime/v2/vehicles/graphql", r => {
    const cs = JSON.parse(r.request().postData()).query.match(/codespaceId: "(\w+)"/)[1]; vq.push(cs);
    r.fulfill({ json: answer(askedFor(r), { timetables: () => [], vehicles: feedOf([{ vehicleId: cs + "1", destinationName: "Sentrum", bearing: 0, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS",
      line: { lineRef: cs + ":Line:5", publicCode: "5" }, location: { latitude: 60, longitude: 8 } }]) }) });
  });
  await page.route("**/journey-planner/v3/graphql", r => r.fulfill({ json: { data: {} } }));
  const chips = () => page.$$eval("#chips .chip", l => l.map(c => c.id.slice(5)));
  const loaded = () => page.waitForFunction(() => /Oppdatert/.test(document.getElementById("status").textContent), null, { timeout: 5000 }).catch(async e => { throw new Error(e.message + " status=" + await page.textContent("#status") + " vq=" + vq); });
  await page.goto(url + "index.html"); await loaded();
  assert.deepEqual(await chips(), ["12", "19", "26", "27"]);
  assert.equal(await page.inputValue("#region"), "SKY");
  assert.equal(vq.at(-1), "SKY"); assert.equal(overpass, 1, "first load");
  assert.match(await page.evaluate(() => shareUrl({ vehicleId: "S1" })), /\?bussid=S1&region=SKY$/);
  // A shared link with another area: used for this load only, not saved
  await page.goto(url + "index.html?bussid=ATB1&region=ATB"); await loaded();
  assert.equal(vq.at(-1), "ATB"); assert.equal(overpass, 1, "ATB load");
  assert.deepEqual(await chips(), []);
  assert.equal(await page.isChecked("#showAll"), true);
  assert.equal(await page.textContent("h1"), "Bussene i Trondheim");
  assert.equal(await page.evaluate(() => localStorage.getItem("bb.region")), null);
  assert.match(await page.evaluate(() => shareUrl({ vehicleId: "ATB1" })), /\?bussid=ATB1&region=ATB$/);
  // Choosing an area in the panel saves it; Skyss lines come back when switching back
  await page.goto(url + "index.html"); await loaded();
  await page.fill("#addLine", "3"); await page.click("#addForm button");
  await Promise.all([page.waitForNavigation(), page.selectOption("#region", "KOL")]); await loaded();
  assert.equal(vq.at(-1), "KOL"); assert.deepEqual(await chips(), []);
  await page.fill("#addLine", "6"); await page.click("#addForm button");
  await Promise.all([page.waitForNavigation(), page.selectOption("#region", "SKY")]); await loaded();
  assert.equal(vq.at(-1), "SKY"); assert.deepEqual(await chips(), ["3", "12", "19", "26", "27"]);
  await page.goto(url + "index.html?region=KOL"); await loaded();
  assert.deepEqual(await chips(), ["6"]);
  // An old link (?bussid= without region) is a Skyss bus, even with another saved area; the saved area stays
  await page.evaluate(() => localStorage.setItem("bb.region", JSON.stringify("KOL")));
  await page.goto(url + "index.html?bussid=SKY1"); await loaded();
  assert.equal(vq.at(-1), "SKY"); assert.equal(await page.inputValue("#region"), "SKY");
  assert.equal(await page.evaluate(() => localStorage.getItem("bb.region")), '"KOL"');
  await page.goto(url + "index.html"); await loaded();
  assert.equal(vq.at(-1), "KOL");
  assert.equal(overpass, 1);   // tunnels: fetched once for Skyss, then cached; never for other areas
});

// --- bus map follow mode: a shared link (?bussid=) for bus B4 on line 4, driving north past 5 stops ---
// feed: { lat, status, gone } is read on every vehicles poll; the trip's real-time calls are fixed
async function routeFollow(page, feed) {
  await page.route(/tile\.openstreetmap|fonts\.g|cdnjs|unpkg/, r => r.abort());   // registered first: later routes win
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.js"), contentType: "text/javascript" }));
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.css"), contentType: "text/css" }));
  await page.route("**/overpass-api.de/**", r => r.fulfill({ json: { elements: [] } }));
  const now = Date.now(), min = 60000, iso = t => new Date(t).toISOString();
  // Stopp 0 and 1 passed, Stopp 2 next; expected times 1 min behind the timetable
  const calls = stops.map((s, i) => {
    const exp = now + (i - 1.5) * 3 * min, passed = i < 2;
    return { order: i + 1, stopPoint: { name: s.name }, aimedArrivalTime: iso(exp - min), expectedArrivalTime: iso(exp), aimedDepartureTime: iso(exp - min), expectedDepartureTime: iso(exp),
      actualArrivalTime: passed ? iso(exp) : null, actualDepartureTime: passed ? iso(exp) : null };
  });
  const journey = { serviceJourney: { id: "SJ4" }, vehicleId: "B4", vehicleStatus: "IN_PROGRESS", cancellation: false, originName: "Stopp 0", destinationName: "Stopp 4", calls };
  const counts = { vehicles: 0, timetables: 0 };
  await page.route("**/realtime/v2/vehicles/graphql", r => {
    const q = JSON.parse(r.request().postData()).query;
    if (q.includes("timetables(")) {
      counts.timetables++;
      return r.fulfill({ json: answer(q, { timetables: a => a.lineRef === "SKY:Line:4" ? [journey] : [] }) });
    }
    counts.vehicles++;
    r.fulfill({ json: answer(q, { vehicles: feedOf(feed.gone ? [] : [
      { vehicleId: "B4", destinationName: "Stopp 4", originName: "Stopp 0", bearing: 0, delay: 60, lastUpdated: new Date().toISOString(), vehicleStatus: feed.status || "IN_PROGRESS",
        serviceJourney: { id: "SJ4" }, monitoredCall: { order: 3, vehicleAtStop: false }, line: { lineRef: "SKY:Line:4", publicCode: "4" }, location: { latitude: feed.lat, longitude: 5.33 } },
      { vehicleId: "X1", destinationName: "Sentrum", bearing: 90, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS",
        line: { lineRef: "SKY:Line:12", publicCode: "12" }, location: { latitude: 60.395, longitude: 5.335 } }]) }) });
  });
  await page.route("**/journey-planner/v3/graphql", r => {
    const b = JSON.parse(r.request().postData());
    if (b.variables?.id === "SKY:Line:4") return r.fulfill({ json: { data: { line: { ...lineJson.data.line, publicCode: "4" } } } });
    r.fulfill({ json: { data: {} } });
  });
  return counts;
}
// Where the shared bus is on the map, relative to the map's middle (px), and the zoom
const busOffset = page => page.evaluate(() => {
  const p = map.latLngToContainerPoint(markers.get(keyOf(followBus())).getLatLng()), s = map.getSize();
  return { dx: Math.round(p.x - s.x / 2), dy: Math.round(p.y - s.y / 2), zoom: map.getZoom() };
});
const centred = page => page.waitForFunction(() => {
  const v = followBus(), m = v && markers.get(keyOf(v)); if (!m) return false;
  const p = map.latLngToContainerPoint(m.getLatLng()), s = map.getSize();
  return Math.abs(p.x - s.x / 2) < 4 && Math.abs(p.y - s.y / 2) < 4;
}, null, { timeout: 5000 });
const PHONE = { viewport: { width: 390, height: 844 } };

t("bus map follow: a shared link centres the bus at street level, follows it on each poll, a pan stops it until «Følg bussen»", async ({ page, url }) => {
  const feed = { lat: 60.3925 };
  const counts = await routeFollow(page, feed);
  await page.goto(url + "index.html?bussid=B4&region=SKY");
  const card = page.locator("#buswin.followcard");
  await card.getByText("mot Stopp 4").waitFor();
  await centred(page);
  const o = await busOffset(page);
  assert.ok(o.zoom >= 15 && o.zoom <= 16, "street level: " + o.zoom);
  // the panel gives way on a phone: the map fills the screen, and the card leaves most of it visible
  assert.equal(await page.locator("#panel").isVisible(), false);
  const box = await card.boundingBox();
  assert.ok(box.height < 844 * 0.32, "compact card: " + box.height);
  assert.ok(await page.locator(".bus.followed").isVisible(), "the shared bus stands out");
  // the bus moves: on the next poll the map follows
  feed.lat = 60.3940; await page.evaluate(() => poll());
  await page.waitForFunction(() => Math.abs(markers.get(keyOf(followBus())).getLatLng().lat - 60.394) < 1e-6);
  await centred(page);
  // a hand on the map stops following and offers «Følg bussen»
  assert.equal(await page.locator("#followBtn").isVisible(), false);
  await page.mouse.move(200, 250); await page.mouse.down(); await page.mouse.move(150, 200, { steps: 5 }); await page.mouse.move(120, 150, { steps: 5 }); await page.mouse.up();
  await page.locator("#followBtn").waitFor();
  await page.waitForTimeout(1000);   // the drag's inertia settles
  const before = await busOffset(page);
  feed.lat = 60.3955; await page.evaluate(() => poll());
  await page.waitForFunction(() => Math.abs(markers.get(keyOf(followBus())).getLatLng().lat - 60.3955) < 1e-6);
  await page.waitForTimeout(1200);
  const after = await busOffset(page);
  assert.ok(Math.abs(after.dx - before.dx) < 3 && after.dy < before.dy - 50, "not following: " + JSON.stringify([before, after]));
  await page.locator("#followBtn").click();
  await centred(page);
  assert.equal(await page.locator("#followBtn").isVisible(), false);
  // zooming keeps the bus in the middle
  await page.locator(".leaflet-control-zoom-out").click();
  await page.waitForTimeout(600);
  await centred(page);
  assert.equal(await page.locator("#followBtn").isVisible(), false);
  // no extra polling: timetables once at start (the bus's line rides along in that request)
  assert.ok(counts.timetables <= 2, "timetable requests: " + counts.timetables);
}, PHONE);

t("bus map follow: the compact card shows status, next stop and ETA; &stopp= gives «Fremme ved»; it expands to all stops and the details", async ({ page, url }) => {
  await routeFollow(page, { lat: 60.3925 });
  await page.goto(url + "index.html?bussid=B4&region=SKY&stopp=Stopp%203");
  const card = page.locator("#buswin.followcard");
  await card.getByText(/^Fremme ved Stopp 3 ca\. \d\d:\d\d/).waitFor();
  const text = await card.innerText();
  assert.match(text, /I rute/);
  assert.match(text, /Neste stopp\s+Stopp 2\s+ca\. \d\d:\d\d/);
  assert.match(text, /Endestopp\s+Stopp 4\s+ca\. \d\d:\d\d/);
  assert.match(text, /om \d+ min/);
  assert.doesNotMatch(text, /Turer i dag/);   // details only when expanded
  // the sharer's stop is marked on the map
  await page.locator(".my-stop", { hasText: "Stopp 3" }).waitFor();
  await card.getByRole("button", { name: /Stopp og flere detaljer/ }).click();
  await card.getByText("Kommende stopp").waitFor();
  assert.deepEqual(await card.locator(".stops li").evaluateAll(l => l.map(li => [li.children[1].textContent, li.className])),
    [["Stopp 2", ""], ["Stopp 3", "mine"], ["Stopp 4", "end"]]);
  assert.equal(await card.locator("h3", { hasText: "Kommende stopp" }).count(), 1);   // not twice (the details below have none)
  await card.getByText("Turer i dag").waitFor();
  assert.ok(await card.getByRole("button", { name: "Del denne bussen" }).isVisible());
  const big = await card.boundingBox();
  assert.ok(big.height > 400, "expanded: " + big.height);
  await card.getByRole("button", { name: /Færre detaljer/ }).click();
  await card.getByText("Kommende stopp").waitFor({ state: "detached" });
  // × leaves follow mode: the panel comes back
  await card.getByRole("button", { name: /Avslutt følging/ }).click();
  await page.locator("#panel").waitFor();
  assert.equal(await page.locator("#buswin").isVisible(), false);
}, PHONE);

t("bus map follow: an unknown stop falls back; a missing, vanished or finished bus gets a clear message", async ({ page, url }) => {
  const feed = { lat: 60.3925, gone: true };
  await routeFollow(page, feed);
  await page.goto(url + "index.html?bussid=B4&region=SKY&stopp=Nowhere");
  const card = page.locator("#buswin.followcard");
  await card.getByText("Finner ikke bussen akkurat nå").waitFor();
  feed.gone = false; await page.evaluate(() => poll());
  await card.getByText("Fant ikke «Nowhere» blant stoppene på denne turen.").waitFor();
  assert.match(await card.innerText(), /Neste stopp\s+Stopp 2/);
  feed.gone = true; await page.evaluate(() => poll());
  await card.getByText("Bussen sender ikke posisjon akkurat nå").waitFor();
  assert.match(await card.innerText(), /Sist sett kl\. \d\d:\d\d/);
  feed.gone = false; feed.status = "COMPLETED"; await page.evaluate(() => poll());
  await card.getByText("Bussen er fremme").waitFor();
}, PHONE);

t("bus map follow: the sharer's stop on a loop line, ambiguous names, and the next stop without actual times", async ({ page, url }) => {
  await routeFollow(page, { lat: 60.3925 });
  await page.goto(url + "index.html?bussid=B4&region=SKY");
  await page.waitForFunction(() => typeof matchStop === "function" && vehicles.size > 0);
  const r = await page.evaluate(() => {
    const c = (order, name) => ({ order, name });
    const loop = [c(1, "Torget"), c(2, "Sandviken"), c(3, "Åsane terminal"), c(4, "Åsane senter"), c(5, "Torget")];
    const now = Date.now(), min = 60000;
    const timed = [0, 1, 2, 3].map(i => ({ order: i + 1, name: "S" + i, aimed: now + (i - 2) * 3 * min, expected: now + (i - 2) * 3 * min + 30000, actual: null }));
    return {
      loopAhead: matchStop(loop, "Torget", null, 2),      // the bus is past the first Torget: the second one
      loopStart: matchStop(loop, "Torget", null, 0),
      loopDone: matchStop(loop.slice(0, 4), "Torget", null, 3),   // only passed: the last time before
      byNr: matchStop(loop, "Torget", "5", 0),
      nrWrongName: matchStop(loop, "Sandviken", "5", 0),   // the order no longer names that stop: by name
      ambiguous: matchStop(loop, "Åsane", null, 0),
      unique: matchStop(loop, "Sandv", null, 0),
      next: tripProgress({ calls: timed }, {}).idx,          // no actual times, no monitored call
      allPast: tripProgress({ calls: timed.map(x => ({ ...x, aimed: now - 9 * min, expected: now - 9 * min })) }, {}).idx
    };
  });
  assert.deepEqual(r, { loopAhead: 4, loopStart: 0, loopDone: 0, byNr: 4, nrWrongName: 1, ambiguous: -1, unique: 1, next: 2, allPast: 3 });
  // a link with &nr= picks that call
  await page.goto(url + "index.html?bussid=B4&region=SKY&stopp=Stopp%204&nr=5");
  await page.locator("#buswin.followcard").getByText(/^Fremme ved Stopp 4 ca\. \d\d:\d\d/).waitFor();
}, PHONE);

t("bus map: «Del denne bussen» asks «Hvor går du av?» and the link carries &stopp=", async ({ page, url }) => {
  await routeFollow(page, { lat: 60.3925 });
  await page.goto(url + "index.html");
  await page.waitForFunction(() => vehicles.has("B4|4"));
  await page.evaluate(() => { window.__shared = []; navigator.share = d => { window.__shared.push(d); return Promise.resolve(); }; openBus("B4|4"); });
  const win = page.locator("#buswin");
  assert.equal(await win.evaluate(w => w.classList.contains("followcard")), false);   // the full window, as before
  await win.getByText("Turer i dag").waitFor();
  await win.getByText("1 pågår", { exact: false }).waitFor();
  // «Mer om bussen» lists the coming stops with times (end stop marked), above the buttons and the details
  assert.deepEqual(await win.locator(".stops li").evaluateAll(l => l.map(li => [li.children[1].textContent, li.className])),
    [["Stopp 2", ""], ["Stopp 3", ""], ["Stopp 4", "end"]]);
  await page.setViewportSize({ width: 390, height: 664 });   // a phone: the window is a sheet that scrolls
  await win.getByRole("button", { name: "Del denne bussen" }).click();
  const sel = win.getByLabel("Hvor går du av?");
  // the picker opens right below the button and scrolls into view (it used to open out of sight at the bottom)
  await page.waitForFunction(() => { const r = document.querySelector(".sharepick").getBoundingClientRect(), w = document.getElementById("buswin").getBoundingClientRect(); return r.top >= w.top && r.bottom <= w.bottom + 1; });
  assert.ok(await page.evaluate(() => { const a = document.querySelector("#buswin .acts").getBoundingClientRect(), p = document.querySelector(".sharepick").getBoundingClientRect(), d = [...document.querySelectorAll("#buswin h3")].find(h => h.textContent === "Turer i dag").getBoundingClientRect(); return a.bottom <= p.top && p.bottom <= d.top; }));
  assert.deepEqual(await sel.locator("option").evaluateAll(o => o.map(x => [x.value, x.textContent.split(" · ")[0]])),
    [["", "Ikke oppgi stopp"], ["3", "Stopp 2"], ["4", "Stopp 3"], ["5", "Stopp 4"]]);
  await sel.selectOption("4");   // Stopp 3 (order 4)
  // the 10 s re-render leaves the picker alone: the same element, still focused (an open iOS picker stays open)
  await page.evaluate(() => { const s = document.querySelector(".pickstop"); s.focus(); window.__sel = s; });
  await page.evaluate(() => Promise.all([poll(), loadTimetables()]));
  await page.evaluate(() => render());
  assert.deepEqual(await page.evaluate(() => [window.__sel.isConnected, document.activeElement === window.__sel, window.__sel.value]), [true, true, "4"]);
  await win.getByRole("button", { name: "Del lenken" }).click();
  await win.locator(".sharepick").waitFor({ state: "detached" });
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.match(shared[0].url, /\?bussid=B4&region=SKY&stopp=Stopp%203&nr=4$/);
  assert.match(shared[0].text, /^Jeg er på buss 4 mot Stopp 4\. Fremme ved Stopp 3 ca\. \d\d:\d\d\. Følg bussen her:$/);
});

// --- bus map «Mine linjer» search: live lines 30 (2 buses), 300 (far north, in Knarvik), 5 and 12 ---
// opts.failCatalogue: Journey Planner refuses everything (catalogue and routes)
// opts.ids: catalogue ids that don't follow SKY:Line:<code> · opts.failEt: lineRefs whose trips can't be fetched
// log.catHold: a promise the catalogue's lines request waits for
async function routeSearch(page, { failCatalogue = false, ids = {}, failEt = [] } = {}) {
  await page.route(/tile\.openstreetmap|fonts\.g|cdnjs|unpkg/, r => r.abort());   // registered first: later routes win
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.js"), contentType: "text/javascript" }));
  await page.route("**/cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", async r => r.fulfill({ body: await readFile(LEAFLET + "leaflet.css"), contentType: "text/css" }));
  await page.route("**/overpass-api.de/**", r => r.fulfill({ json: { elements: [] } }));
  const log = { jp: [], et: [], vq: [], hold: null, catHold: null };
  const bus = (id, code, name, lat, lon) => ({ vehicleId: id, destinationName: "Sentrum", bearing: 0, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS",
    line: { lineRef: "SKY:Line:" + code, publicCode: code, lineName: name }, location: { latitude: lat, longitude: lon } });
  await page.route("**/realtime/v2/vehicles/graphql", r => {
    const q = JSON.parse(r.request().postData()).query;
    if (q.includes("timetables(")) {
      log.et.push(q);
      if (failEt.some(ref => q.includes(`"${ref}"`))) return r.fulfill({ status: 503, body: "busy" });
      return r.fulfill({ json: answer(q, { timetables: () => [] }) });
    }
    log.vq.push(q);
    r.fulfill({ json: answer(q, { vehicles: feedOf([bus("V30a", "30", "Tertnes - Åsane terminal", 60.465, 5.32), bus("V30b", "30", "Tertnes - Åsane terminal", 60.47, 5.33),
      bus("V300", "300", "Knarvik-Åsane-Bergen", 60.545, 5.29), bus("V5", "5", "Sletten - Fyllingsdalen terminal", 60.37, 5.35), bus("V12", "12", "Lyshovden - Sentrum", 60.39, 5.33)]) }) });
  });
  const catalogue = [["3", "Støbotn - Vadmyra"], ["5", "Sletten - Fyllingsdalen terminal"], ["12", "Lyshovden - Sentrum"], ["30", "Tertnes - Åsane terminal"],
    ["31", "Ulset - Åsane terminal"], ["300", "Knarvik-Åsane-Bergen"], ["1", "Bergen lufthavn Flesland - Byparken"]]
    .map(([c, name]) => ({ id: ids[c] || "SKY:Line:" + c, publicCode: c, name, transportMode: c === "1" ? "tram" : "bus", quays: [{ name: name.split(" - ")[0] }, ...(["3", "300"].includes(c) ? [{ name: "Handelshøyskolen" }] : [])] }))
    .concat([{ id: "SKY:FlexibleLine:x", publicCode: "Skyss Bestilling", name: "Åsane bestilling", transportMode: "bus" }]);
  await page.route("**/journey-planner/v3/graphql", async r => {
    const b = JSON.parse(r.request().postData());
    log.jp.push(b);
    if (failCatalogue) return r.fulfill({ status: 503, body: "busy" });
    if (b.query.includes("authorities { id }")) return r.fulfill({ json: { data: { authorities: [{ id: "ATB:Authority:2" }, { id: "SKY:Authority:SKY" }] } } });
    if (b.query.includes("lines(authorities:")) {
      assert.match(b.query, /lines\(authorities: \["SKY:Authority:SKY"\]\)/);   // only the region's operators
      if (log.catHold) await log.catHold;
      return r.fulfill({ json: { data: { lines: catalogue } } });
    }
    if (b.variables?.id) {
      if (log.hold) await log.hold;
      return r.fulfill({ json: { data: { line: { ...lineJson.data.line, publicCode: b.variables.id.split(":").pop() } } } });
    }
    r.fulfill({ json: { data: {} } });   // deviation messages
  });
  return log;
}
const mapReady = page => page.waitForFunction(() => /Oppdatert/.test(document.getElementById("status").textContent) && etLoaded, null, { timeout: 5000 });
const resultCodes = page => page.$$eval("#lineResults li .badge", l => l.map(b => b.textContent));
const routeAsks = log => log.jp.filter(b => b.variables?.id).map(b => b.variables.id);

t("bus map line search: number and place search show rows without network; a tap adds the chip at once, fetching only that line", async ({ page, url }) => {
  const log = await routeSearch(page);
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  assert.equal(await input.getAttribute("inputmode"), "search");
  await input.focus();
  // the region's lines are fetched once, on focus (operators, then their lines), and cached
  await page.waitForFunction(() => cat.state === "ok");
  assert.equal(log.jp.filter(b => /authorities/.test(b.query)).length, 2);
  // the empty field suggests lines in traffic (not the ones already chosen)
  await page.locator("#lineResults li").first().waitFor();
  const sugg = await resultCodes(page);
  assert.ok(sugg.includes("30") && !sugg.includes("12"), "suggestions: " + sugg);
  // on a phone the search covers the screen with the field at the top: the rows are in view, above where the keyboard goes
  const fb = await input.boundingBox(), rb = await page.locator("#lineResults li").first().boundingBox();
  assert.ok(fb.y < 200 && rb.y + rb.height < 844 / 2, JSON.stringify([fb, rb]));
  // typing «300» key by key: rows at once, and nothing fetched for 3, 30 or 300
  const jp0 = log.jp.length, et0 = log.et.length;
  await input.pressSequentially("3", { delay: 0 });
  assert.deepEqual(await resultCodes(page), ["3", "30", "300", "31"]);   // exact first, then the ones in traffic
  await input.pressSequentially("00", { delay: 120 });
  assert.deepEqual(await resultCodes(page), ["300"]);
  assert.match(await page.locator("#lineResults li").first().innerText(), /Knarvik-Åsane-Bergen\s+1 i trafikk nå/);
  await input.fill("30");
  assert.deepEqual(await resultCodes(page), ["30", "300"]);
  assert.match(await page.locator("#lineResults li").first().innerText(), /2 i trafikk nå/);
  // a place: by words, case and å ignored («asane»); the flexible line is not offered
  await input.fill("Åsane");
  assert.deepEqual(await resultCodes(page), ["30", "300", "31"]);
  await input.fill("asane term");
  assert.deepEqual(await resultCodes(page), ["30", "31"]);
  assert.match(await page.locator("#lineResults li").nth(1).innerText(), /Ulset - Åsane terminal\s+ikke i trafikk nå/);
  // a stop: the lines that stop there, the ones in traffic first, saying where
  await input.fill("handelsh");
  assert.deepEqual(await resultCodes(page), ["300", "3"]);
  assert.match(await page.locator("#lineResults li").first().innerText(), /Stopper ved Handelshøyskolen · 1 i trafikk nå/);
  await input.fill("flesland");
  assert.match(await page.locator("#lineResults li").first().innerText(), /Bybane · ikke i trafikk nå/);
  await page.waitForTimeout(700);
  assert.equal(log.jp.length, jp0, "no Journey Planner request while typing: " + JSON.stringify(log.jp.slice(jp0)));
  assert.equal(log.et.length, et0, "no timetables while typing");
  // the 10 s render keeps the list as it is while typing (only counts change in place)
  await input.fill("åsane");
  await page.evaluate(() => { window.__row = document.querySelector("#lineResults li"); render(); });
  assert.equal(await page.evaluate(() => document.querySelector("#lineResults li") === window.__row), true);
  // tap: the chip is there at once, saying it is fetching; the hint says what happened
  let release; log.hold = new Promise(r => { release = r; });
  await page.locator("#lineResults li", { hasText: "Knarvik" }).click();
  const chip = page.locator("#chip-300");
  await chip.waitFor();
  assert.equal(await chip.getAttribute("aria-busy"), "true");
  assert.match(await chip.innerText(), /henter …/);
  assert.equal(await page.textContent("#addHint"), "Linje 300 lagt til · 1 buss på kartet");
  assert.equal(await input.inputValue(), "");
  assert.equal(await page.locator("#lineResultsWrap").isVisible(), false);
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), "addLine");   // the keyboard goes away
  assert.ok(await page.evaluate(() => document.querySelector("#chip-300").classList.contains("fresh")));
  // the map goes to the new line's bus (it was out of view)
  await page.waitForFunction(() => map.getBounds().contains([60.545, 5.29]), null, { timeout: 3000 });
  // one timetables request, for the new line only; the route first, deviation messages later
  await expectSoon(async () => log.et.length === et0 + 1);
  assert.equal(log.et.at(-1).match(/timetables\(/g).length, 1);
  assert.match(log.et.at(-1), /lineRef: "SKY:Line:300"/);
  assert.deepEqual(routeAsks(log).slice(-2), ["SKY:Line:300", "SKY:Line:300"]);   // quick route, then with trip counts
  assert.equal(log.jp.slice(jp0).filter(b => /situations/.test(b.query)).length, 0, "deviations wait");
  release(); log.hold = null;
  await page.waitForFunction(() => document.getElementById("chip-300").getAttribute("aria-busy") === "false");
  assert.match(await chip.innerText(), /^300\s*1 buss$/);
  await expectSoon(async () => log.jp.some(b => /situations/.test(b.query)), 5000);
  await page.waitForTimeout(300);
  assert.equal(log.et.length, et0 + 1, "still one timetables request");
  // searching again: the line is marked as added
  await input.fill("300");
  assert.match(await page.locator("#lineResults li").first().innerText(), /Lagt til ✓/);
  // «Avbryt» closes the search and gives the map back
  await page.getByRole("button", { name: "Avbryt" }).click();
  assert.equal(await page.locator("#lineResultsWrap").isVisible(), false);
  assert.equal(await page.evaluate(() => document.body.classList.contains("searching")), false);
  // removing a line fetches nothing
  const before = [log.jp.length, log.et.length];
  await page.locator(".rm[aria-label='Fjern linje 300']").click();
  await page.waitForTimeout(300);
  assert.deepEqual([log.jp.length, log.et.length], before);
  assert.equal(await page.locator("#chip-300").count(), 0);
}, PHONE);

t("bus map line search: arrows + Enter, Enter on an exact number, several matches ask to choose, the limit", async ({ page, url }) => {
  await routeSearch(page);
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  await input.focus(); await page.waitForFunction(() => cat.state === "ok");
  await input.fill("åsane");
  await input.press("Enter");   // three match: nothing added, the first is highlighted
  assert.match(await page.textContent("#addHint"), /3 linjer passer/);
  assert.equal(await page.locator("#lineResults li[aria-selected=true]").count(), 1);
  await input.press("ArrowDown");
  assert.match(await page.locator("#lineResults li[aria-selected=true]").innerText(), /^300/);
  assert.equal(await input.getAttribute("aria-activedescendant"), "lr-1");
  await input.press("Enter");
  await page.locator("#chip-300").waitFor();
  await input.focus(); await input.fill("5"); await input.press("Enter");   // exact number
  await page.locator("#chip-5").waitFor();
  assert.match(await page.textContent("#addHint"), /^Linje 5 lagt til · 1 buss på kartet$/);
  await input.focus(); await input.fill("12"); await input.press("Enter");
  assert.equal(await page.textContent("#addHint"), "Linje 12 er allerede med.");
  // Escape closes the list
  await input.focus(); await input.fill("3");
  await input.press("Escape");
  assert.equal(await page.locator("#lineResultsWrap").isVisible(), false);
  // up to 8 lines
  await page.evaluate(() => { for (const c of ["30", "31"]) addLine(c); });
  await input.focus(); await input.fill("1"); await input.press("Enter");
  assert.equal(await page.textContent("#addHint"), "Du kan ha opptil 8 linjer. Fjern en først.");
  assert.equal(await page.locator("#chips .chip").count(), 8);
});

t("bus map line search: when the line list can't be fetched, live lines and a bare number still work; a failed route is shown", async ({ page, url }) => {
  const log = await routeSearch(page, { failCatalogue: true });
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  await input.focus();
  await page.locator("#lineResultsNote", { hasText: "Fikk ikke hentet linjelisten" }).waitFor();
  await input.fill("tertnes");   // the name from the live feed
  assert.deepEqual(await resultCodes(page), ["30"]);
  await input.fill("999");
  assert.match(await page.locator("#lineResults li").first().innerText(), /Legg til linje 999\s+ikke i trafikk nå/);
  await input.press("Enter");
  await page.locator("#chip-999").waitFor();
  // the route request fails: the chip and the hint say so
  await page.waitForFunction(() => document.getElementById("chip-999").getAttribute("aria-busy") === "false");
  assert.match(await page.locator("#chip-999").innerText(), /uten rute/);
  assert.match(await page.textContent("#addHint"), /^Linje 999 er lagt til, men ruten kunne ikke hentes \(Fikk ikke hentet stoppene \(HTTP 503\)\.\) Bussene vises likevel\.$/);
  // not asked again on every focus
  const n = log.jp.filter(b => /authorities/.test(b.query)).length;
  await input.blur(); await input.focus(); await page.waitForTimeout(200);
  assert.equal(log.jp.filter(b => /authorities/.test(b.query)).length, n);
});

t("bus map line search: on a phone, a chip, its × and «Tilbakestill» work while the search is open", async ({ page, url }) => {
  await routeSearch(page);
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  await page.evaluate(() => { for (const c of ["30", "300", "5", "31"]) addLine(c); });
  await input.click(); await page.waitForFunction(() => cat.state === "ok");
  await input.fill("åsane");
  assert.equal(await page.evaluate(() => document.body.classList.contains("searching")), true);
  const chips = () => page.$$eval("#chips .chip", l => l.map(c => c.id.slice(5)));
  // × removes the line; the search stays open and its rows say the line is no longer added
  await page.locator(".rm[aria-label='Fjern linje 30']").click();
  assert.deepEqual(await chips(), ["5", "12", "19", "26", "27", "31", "300"]);
  assert.ok(await page.locator("#lineResultsWrap").isVisible());
  assert.doesNotMatch(await page.locator("#lineResults li", { hasText: "Tertnes" }).innerText(), /Lagt til/);
  // a chip hides its line
  await page.locator("#chip-5").click();
  assert.equal(await page.locator("#chip-5").getAttribute("aria-pressed"), "false");
  // «Tilbakestill»
  await page.getByRole("button", { name: /Tilbakestill/ }).click();
  assert.deepEqual(await chips(), ["12", "19", "26", "27"]);
  // Escape closes; a tap on the field (still focused) opens it again
  await input.press("Escape");
  assert.equal(await page.locator("#lineResultsWrap").isVisible(), false);
  await input.click();
  assert.ok(await page.locator("#lineResultsWrap").isVisible());
  // a tap on the map side (search closed first with «Avbryt») does not reach the search
  await page.getByRole("button", { name: "Avbryt" }).click();
  assert.equal(await page.evaluate(() => document.body.classList.contains("searching")), false);
}, PHONE);

t("bus map line search: on a phone, the tap that opens the search doesn't close it, wherever the field stands", async ({ page, url }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await routeSearch(page);
  await page.goto(url + "index.html"); await mapReady(page);
  for (const block of ["end", "center"]) {   // the field jumps to the top on focus: the click lands on what is there now
    await page.evaluate(b => document.getElementById("addLine").scrollIntoView({ block: b }), block);
    const r = await page.locator("#addLine").boundingBox();
    await page.mouse.click(r.x + 40, r.y + r.height / 2);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => srch.open), true, block);
    await page.locator("#searchCancel").click();
    assert.equal(await page.evaluate(() => srch.open), false);
  }
});

t("bus map line search: a line with no bus out uses its id from the line list, kept with the line across reloads", async ({ page, url }) => {
  const log = await routeSearch(page, { ids: { "31": "SKY:Line:31_7" } });
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  await input.focus(); await page.waitForFunction(() => cat.state === "ok");
  await input.fill("ulset");
  await page.locator("#lineResults li", { hasText: "Ulset" }).click();
  await page.locator("#chip-31").waitFor();
  await expectSoon(async () => log.et.some(q => q.includes('"SKY:Line:31_7"')));
  assert.ok(routeAsks(log).includes("SKY:Line:31_7"), "route: " + routeAsks(log));
  assert.ok(!routeAsks(log).includes("SKY:Line:31"));
  await expectSoon(async () => log.jp.some(b => /situations/.test(b.query) && b.query.includes('"SKY:Line:31_7"')), 5000);
  assert.deepEqual(await page.evaluate(() => myLines.find(l => l.code === "31")), { code: "31", c: 4, id: "SKY:Line:31_7" });
  // after a reload, without the line list or a cached route, the saved id is used
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^bb\.(linecat|route)\./.test(k)) localStorage.removeItem(k); });
  log.et.length = 0; log.jp.length = 0;
  await page.reload(); await mapReady(page);
  assert.ok(routeAsks(log).includes("SKY:Line:31_7") && !routeAsks(log).includes("SKY:Line:31"), "route after reload: " + routeAsks(log));
  assert.ok(log.et.some(q => q.includes('"SKY:Line:31_7"')));
});

t("bus map line search: while the line list loads, the highlight stays on its line and Enter waits for the list", async ({ page, url }) => {
  const log = await routeSearch(page);
  let release; log.catHold = new Promise(r => { release = r; });
  await page.goto(url + "index.html"); await mapReady(page);
  const input = page.locator("#addLine");
  await input.focus();
  await page.locator("#lineResultsNote", { hasText: "Henter linjelisten" }).waitFor();
  await input.fill("3");
  await input.press("ArrowDown");
  assert.match(await page.locator("#lineResults li[aria-selected=true]").innerText(), /^30/);
  release();
  await page.waitForFunction(() => cat.state === "ok");
  assert.equal((await resultCodes(page))[0], "3");   // the rows reordered under the highlight…
  assert.match(await page.locator("#lineResults li[aria-selected=true]").innerText(), /^30\b/);   // …which stayed on 30
  await input.press("Enter");
  await page.locator("#chip-30").waitFor();
  assert.equal(await page.locator("#chip-3").count(), 0);
  // Enter on a place known only from the list: it waits for the list (no «Fant ingen»)
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload(); await mapReady(page);
  log.catHold = new Promise(r => { release = r; });
  await input.focus(); await page.waitForFunction(() => cat.state === "loading");
  await input.fill("ulset"); await input.press("Enter");
  assert.equal(await page.textContent("#addHint"), "Henter linjelisten …");
  release();
  await page.locator("#chip-31").waitFor();
});

t("bus map line search: a line's trips that fail are tried again, then the hint says so", async ({ page, url }) => {
  const log = await routeSearch(page, { failEt: ["SKY:Line:300"] });
  await page.goto(url + "index.html"); await mapReady(page);
  const et0 = log.et.length;
  await page.evaluate(() => addLine("300"));
  await page.locator("#addHint", { hasText: "Fikk ikke hentet avgangene for linje 300 (HTTP 503). Prøver igjen om litt." }).waitFor({ timeout: 9000 });
  assert.equal(log.et.length - et0, 2, "one retry");
});

t("bus map line search: the empty-field suggestions appear when the first positions arrive", async ({ page, url }) => {
  await routeSearch(page);
  let releaseVehicles; const gate = new Promise(r => { releaseVehicles = r; });
  await page.route("**/realtime/v2/vehicles/graphql", async r => { if (!JSON.parse(r.request().postData()).query.includes("timetables(")) await gate; r.fallback(); });
  await page.goto(url + "index.html");
  await page.locator("#addLine").focus();
  await page.waitForFunction(() => cat.state === "ok");   // the list is in, but no bus yet: nothing to suggest
  assert.equal(await page.locator("#lineResults li").count(), 0);
  releaseVehicles();
  await page.locator("#lineResults li").first().waitFor();
});

t("bus map data: the whole region now and then, else the chosen lines; everything recent while all lines are shown", async ({ page, url }) => {
  const log = await routeSearch(page);
  await page.goto(url + "index.html"); await mapReady(page);
  assert.match(log.vq[0], /all: vehicles\(codespaceId: "SKY"\)/);
  await page.evaluate(() => poll());
  assert.doesNotMatch(log.vq.at(-1), /all:/);   // only 12, 19, 26 and 27
  assert.equal(log.vq.at(-1).match(/lineRef: /g).length, 4);
  // the other lines' buses are remembered
  assert.equal(await page.evaluate(() => [...vehicles.values()].filter(v => v.line.publicCode === "30").length), 2);
  // «Vis alle andre linjer» asks at once for what has reported since, and draws them
  const n = log.vq.length;
  await page.evaluate(() => { const c = document.getElementById("showAll"); c.checked = true; c.onchange(); });
  await expectSoon(async () => log.vq.length === n + 1);
  assert.match(log.vq.at(-1), /all: vehicles\(codespaceId: "SKY", maxDataAge: "PT\d+S"\)/);
  // a minute later the region is asked for again also when hidden; after five minutes in full
  await page.evaluate(async () => { showAll = false; regionAt -= 61000; await poll(); });
  assert.match(log.vq.at(-1), /all: .*maxDataAge/);
  await page.evaluate(async () => { regionFullAt -= 301000; await poll(); });
  assert.match(log.vq.at(-1), /^\{ all: vehicles\(codespaceId: "SKY"\)/);
});

t("bus map data: with many trips the times come from Journey Planner, and from the vehicle API if that fails", async ({ page, url }) => {
  await routeSearch(page);
  const now = Date.now(), iso = m => new Date(now + m * 60000).toISOString(), date = iso(0).slice(0, 10);
  const time = (m, n) => ({ aimedDepartureTime: iso(m), expectedDepartureTime: iso(m), actualDepartureTime: null, aimedArrivalTime: iso(m), expectedArrivalTime: iso(m), actualArrivalTime: null, ...n });
  const trips = [...Array(20).keys()].map(i => ({ serviceJourney: { id: "T" + i, date }, vehicleId: "V" + i, destinationName: "Sentrum",
    calls: [time(5 + i, { order: 1, stopPoint: { name: "Et stopp" } }), time(25 + i, { order: 2, stopPoint: { name: "Sentrum" } })] }));
  const et = []; let down = false;
  await page.route("**/realtime/v2/vehicles/graphql", r => { const q = askedFor(r); if (!q.includes("timetables(")) return r.fallback(); et.push(q); r.fulfill({ json: answer(q, { timetables: a => a.lineRef === "SKY:Line:12" ? trips : [] }) }); });
  await page.route("**/journey-planner/v3/graphql", r => { const q = askedFor(r); if (!q.includes("estimatedCalls")) return r.fallback(); if (down) return r.fulfill({ status: 503, body: "" });
    r.fulfill({ json: answer(q, { line: () => ({ serviceJourneys: trips.map(t => ({ id: t.serviceJourney.id, estimatedCalls: () => t.calls.map(c => ({ ...c, stopPositionInPattern: c.order - 1, quay: c.stopPoint })) })) }) }) }); });
  const seen = () => page.evaluate(() => { const j = etByLine.get("12"); return [j.length, j[0].origin, j[0].calls.length, j[0].vehicleId, j[0].aimedDep, j[0].expArr]; });
  await page.goto(url + "index.html"); await mapReady(page);
  const viaJp = await seen();
  assert.deepEqual(viaJp, [20, "Et stopp", 2, "V0", now + 5 * 60000, now + 25 * 60000]);
  assert.equal(et.length, 1); assert.doesNotMatch(et[0], /calls/);   // only which trips and buses
  await page.locator("#departures .dep, .dep").first().waitFor();
  down = true;
  await page.evaluate(() => loadTimetables());
  assert.deepEqual(await seen(), viaJp);
  assert.equal(et.length, 3); assert.match(et[2], /calls/);
});

t("page: a stale ride from yesterday still scores yesterday's treasures (no pins: last sample's area)", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos);
  await rideAlong(env, pos, 28);   // passes Stopp 1-3: at least one of the day's 3 treasures (5 stops)
  await page.evaluate(async () => { const s = window.__jakt.store, r = await s.getActive(); r.lastStepAt -= 24 * 3600000; await s.setActive(r); localStorage.removeItem("jakt.treasurePins"); });
  await page.reload();
  await page.getByText("Turen er ferdig").waitFor();
  const yesterday = await page.evaluate(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(new Date(Date.now() - 24 * 3600000)));
  const ids = Object.keys((await page.evaluate(() => window.__jakt.state())).treasures);
  assert.ok(ids.length >= 1 && ids.every(id => id.startsWith(yesterday + ":")), JSON.stringify(ids));
});

t("page: ending a ride does not wait for landmarks from Overpass", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  await page.route("**/overpass-api.de/**", () => {});   // never answers
  await checkInAndConfirm(env, pos);
  await page.unroute("**/overpass-api.de/**");
  await page.route("**/overpass-api.de/**", () => {});   // setupPage's answer is replaced again: still never answers
  await rideAlong(env, pos, 8);
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(() => window.__jakt.state())).rides, 1);
});

t("page: after a ride ends without GPS, today's treasures are drawn around the pinned point", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  const shownNow = () => page.evaluate(() => document.querySelectorAll("path.leaflet-interactive[fill='#ffd166']").length);
  await checkInAndConfirm(env, pos);
  await rideAlong(env, pos, 28);                            // passes Stopp 1-3
  const before = await shownNow();
  await page.evaluate(() => { window.__jakt.dropGps(); });
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  const found = Object.keys((await page.evaluate(() => window.__jakt.state())).treasures).length;
  assert.ok(before >= 1 && found >= 1, `before ${before}, found ${found}`);
  await expectSoon(async () => (await shownNow()) === before - found);   // redrawn: the found ones are gone
});

t("page: a failing Overpass gets a bounded number of landmark requests, however many GPS fixes", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 60.39 });
  let calls = 0;
  await page.route("**/overpass-api.de/**", r => { calls++; r.fulfill({ status: 429, body: "slow down" }); });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html");
  for (let i = 0; i < 60; i++) {                            // 60 fixes over 30 min, same cell
    await context.setGeolocation({ latitude: 60.3905 + (i % 2) * 0.0002, longitude: 5.3301 });
    await page.clock.runFor(30000);
    await page.waitForTimeout(20);
  }
  assert.ok(calls >= 2 && calls <= 5, `${calls} Overpass requests`);
});

t("page: no storage shows a message instead of a blank page", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 60.39 });
  await page.addInitScript(() => { indexedDB.open = () => { throw new Error("blocked"); }; });
  await page.goto(url + "jakt.html");
  await page.getByText("Spillet får ikke lagret").waitFor();
});

// Live score during the ride. HUD_SHOTS=<dir> also saves screenshots (390×844 @2x) of each state.
const SHOTS = process.env.HUD_SHOTS;
const shot = (page, name) => SHOTS ? page.screenshot({ path: `${SHOTS}/hud-${name}.png`, animations: "disabled" }) : null;
t("page: live score during the ride — pending progress, counter, toasts, ghost XP, bus on the map, follow, zen recap", async env => {
  const { page, context, url } = env, pos = { lat: 60.3905 };
  await setupPage(env, { busLat: () => pos.lat });
  await context.setGeolocation({ latitude: pos.lat, longitude: 5.3301 });
  await page.clock.install();
  await page.goto(url + "jakt.html?poll=10000");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("27 mot Stopp 4").click();
  await page.getByText("Bekrefter at du er på bussen").waitFor();
  await rideAlong(env, pos, 2);
  await page.getByText(/^Bekrefter … \d+\/150 m · \d+\/30 s sammen med bussen$/).waitFor();
  assert.equal(await page.locator("#livePoints").count(), 0, "no points before confirmation");
  // … but they are counted from boarding, shown as waiting for confirmation
  const early = Number((await page.textContent("#earlyPoints")).replace("+", ""));
  assert.ok(early > 0, `waiting points from boarding: ${early}`);
  assert.match(await page.locator(".hud-score.tentative").textContent(), /venter på bekreftelse/);
  assert.ok(await page.locator(".rbus .b", { hasText: "27" }).count() === 1, "bus badge with the line number");
  await shot(page, "pending");
  assert.equal(await page.locator(".confirm").getAttribute("aria-live"), "off");
  const meter = page.getByRole("progressbar", { name: "Bekreftet" });
  assert.ok(Number(await meter.getAttribute("aria-valuenow")) > 0 && (await meter.getAttribute("aria-valuemax")) === "100");
  await rideAlong(env, pos, 2);
  await page.getByText("På bussen ✓").waitFor();
  assert.ok(Number((await page.textContent("#livePoints")).replace("+", "")) >= early, "confirmed: the waiting points are the ride's");
  assert.equal(await page.locator(".rbus .you").count(), 1, "the player sits on the bus");
  // from here on, polls ask only for bus positions: no route or stop requests (landmarks are
  // prefetched per grid cell on GPS fixes, as before the live score, so Overpass is not counted here)
  const other = []; page.on("request", r => { if (/journey-planner/.test(r.url())) other.push(r.url()); });
  await page.evaluate(() => new Promise(r => setTimeout(r, 0)));
  const points = async () => Number((await page.textContent("#livePoints")).replace("+", ""));
  const p0 = await points();
  await rideAlong(env, pos, 4);                            // passes Stopp 1
  await page.locator(".toast.card", { hasText: "Stopp 1" }).waitFor();
  assert.ok(await page.locator("#toasts .toast").count() >= 1);
  await shot(page, "toast");
  const p1 = await points();
  assert.ok(p1 > p0, `counter grows: ${p0} → ${p1}`);
  assert.equal(p1, await page.evaluate(() => window.__jakt.live().points));
  await page.getByText("Neste stopp: Stopp 2").waitFor();
  assert.ok(await page.locator(".route-ridden").count() >= 1, "ridden part drawn");
  assert.ok(await page.locator(".rstop.passed").count() >= 1 && await page.locator(".rstop.next").count() === 1, "passed and next stop");
  const [stored, ghost] = await page.evaluate(() => [document.getElementById("xp").style.width, document.getElementById("xpGhost").style.width].map(parseFloat));
  assert.ok(ghost > stored, `ghost XP ${ghost}% over stored ${stored}%`);
  await page.clock.runFor(5000);                           // toasts fade after 4.5 s
  assert.equal(await page.locator("#toasts .toast").count(), 0);
  await shot(page, "live");
  if (SHOTS) { await page.emulateMedia({ colorScheme: "dark" }); await shot(page, "live-dark"); await page.emulateMedia({ colorScheme: "light" }); }
  // dragging the map stops following the bus; «Følg bussen» resumes
  await page.mouse.move(195, 300); await page.mouse.down(); await page.mouse.move(120, 220, { steps: 5 }); await page.mouse.up();
  await page.getByRole("button", { name: "Følg bussen" }).click();
  assert.equal(await page.getByRole("button", { name: "Følg bussen" }).isVisible(), false);
  // the bus is followed again after the next poll, and that zoom-out/pan by the page is not "the player"
  await rideAlong(env, pos, 1);
  assert.equal(await page.getByRole("button", { name: "Følg bussen" }).isVisible(), false, "the page's own moves keep following");
  // a zoom by the player (wheel) stops following, and so does the locate button
  await page.mouse.move(195, 300); await page.mouse.wheel(0, -300); await page.clock.runFor(500);
  await page.getByRole("button", { name: "Følg bussen" }).waitFor();
  await page.getByRole("button", { name: "Følg bussen" }).click();
  await page.getByRole("button", { name: "Vis min posisjon" }).click();
  await page.getByRole("button", { name: "Følg bussen" }).waitFor();
  await page.getByRole("button", { name: "Følg bussen" }).click();
  // the confirmation meter is gone; the pending block was not a live region
  assert.equal(await page.locator("[role=progressbar]").count(), 0);
  // zen: no toasts while the screen is black; the recap on return has the same numbers as the end
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await rideAlong(env, pos, 10);                           // passes Stopp 2
  assert.equal(await page.locator("#toasts .toast").count(), 0, "no toasts in zen");
  await page.mouse.move(200, 300); await page.mouse.down(); await page.clock.runFor(2100); await page.mouse.up();
  const note = await page.getByText(/^Mens du var i zen: .*poeng med \+25 %$/).textContent();
  const m = note.match(/(\d+) strekning(?:er)?, (\d+) (?:nytt|nye) kort, (\d+) skatt(?:er)?, \+(\d+) poeng med \+25 %$/);
  assert.ok(m && Number(m[1]) >= 1 && Number(m[4]) > 0, note);
  assert.equal(await page.locator("#toasts .toast").count(), 0, "held-back toasts are not replayed");
  await shot(page, "zen-return");
  assert.deepEqual(other, [], "no extra requests per poll " + other.join(" "));
  // the end scores exactly what the counter said
  const before = await page.evaluate(() => window.__jakt.live().points), xp0 = (await page.evaluate(() => window.__jakt.state())).xp;
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText(`Turen er ferdig · +${before} poeng`).waitFor();
  const st = await page.evaluate(() => window.__jakt.state());
  assert.equal(st.xp - xp0, before);
  const zenPts = (await page.evaluate(() => [...document.querySelectorAll(".events li")].filter(li => li.textContent.includes("· zen")).map(li => Number(li.querySelector("b")?.textContent.replace("+", "") || 0))))
    .reduce((a, b) => a + b, 0);
  assert.equal(zenPts, Number(m[4]), "zen recap points = zen points at the end");
  assert.equal(await page.locator(".rbus").count(), 0, "bus badge gone after the ride");
  assert.equal(await page.locator("path.leaflet-interactive[fill='#2563eb']").count(), 1, "the player's blue dot is back after the ride");
}, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

t("page: reloading mid-ride does not toast again what was already earned", async env => {
  const { page } = env, pos = { lat: 60.3905 };
  await checkInAndConfirm(env, pos);
  await rideAlong(env, pos, 4);                            // passes Stopp 1: toasted once
  await page.locator(".toast.card", { hasText: "Stopp 1" }).waitFor();
  await page.clock.runFor(5000);
  const shown = [];
  await page.exposeFunction("__toastSeen", t => shown.push(t));
  const watch = () => page.evaluate(() => new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => window.__toastSeen(n.textContent))))
    .observe(document.getElementById("toasts"), { childList: true }));
  await page.reload();
  await page.getByText("På bussen ✓").waitFor();
  shown.push(...await page.$$eval("#toasts .toast", l => l.map(n => n.textContent)));   // toasts made while the page came back
  await watch();
  await page.evaluate(() => window.__jakt.poll());
  await rideAlong(env, pos, 10);                           // passes Stopp 2 (its toast is gone again 4.5 s later)
  assert.ok(shown.every(t => !t.includes("Stopp 1")), JSON.stringify(shown));
  assert.equal(shown.filter(t => t.includes("Stopp 2") && t.includes("Nytt kort")).length, 1, JSON.stringify(shown));
  assert.ok(await page.evaluate(() => window.__jakt.live().points) > 0);
});

// --- The game map (MapLibre): fog of war, coins, chests, the ride on it; falls back to Leaflet ---
// MapLibre comes from node_modules (devDependency) or MAPLIBRE_DIR; OpenFreeMap's style and tiles are
// replaced by a small inline style (gamemap-style.js), so nothing leaves the machine.
import { existsSync } from "node:fs";
import { testStyle } from "./gamemap-style.js";
const MAPLIBRE_DIR = [ROOT + "node_modules/maplibre-gl/dist/", process.env.MAPLIBRE_DIR && process.env.MAPLIBRE_DIR.replace(/\/?$/, "/")]
  .filter(Boolean).find(d => existsSync(d + "maplibre-gl.js"));
// sun: the sun's elevation the page sees (degrees; default 30, midday, so the look doesn't depend on when
// the tests run), or null for the real sun at the page's clock
async function serveGameMap(page, { style = testStyle(), sun = 30 } = {}) {
  if (sun != null) await page.addInitScript(elev => {
    let W = null;
    Object.defineProperty(globalThis, "Weather", { configurable: true, get: () => W, set: v => { W = v; v.solarPosition = () => ({ elevation: elev, azimuth: 180 }); } });
  }, sun);
  await page.route(/tile\.openstreetmap|fonts\.g/, r => r.abort());
  await page.route("**/unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js", async r => r.fulfill({ body: await readFile(MAPLIBRE_DIR + "maplibre-gl.js"), contentType: "text/javascript" }));
  await page.route("**/unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css", async r => r.fulfill({ body: await readFile(MAPLIBRE_DIR + "maplibre-gl.css"), contentType: "text/css" }));
  await page.route("**/tiles.openfreemap.org/styles/liberty", r => style ? r.fulfill({ json: style }) : r.fulfill({ status: 503, body: "down" }));
  // the page's own animation frames, to check that nothing runs while the map stands still
  await page.addInitScript(() => { const raf = window.requestAnimationFrame.bind(window); window.__rafs = 0; window.requestAnimationFrame = f => { window.__rafs++; return raf(f); }; });
}
const GSHOTS = process.env.GAMEMAP_SHOTS;
async function gshot(page, name) {
  if (!GSHOTS) return;
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme }); await settle(page);
    await page.screenshot({ path: `${GSHOTS}/gamemap-${name}-${scheme}.png`, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" }); await settle(page);
}
const glReady = page => page.waitForFunction(() => { const v = window.__jakt?.view(); return v?.kind === "gl" && v.map.loaded() && v.fogStats.draws > 0; }, null, { timeout: 15000 });
// The map has drawn everything it was asked to (and the fog with it)
const settle = page => page.evaluate(() => new Promise(r => { const m = window.__jakt.view().map; m.once("idle", () => setTimeout(r, 50)); m.triggerRepaint(); }));
const look = (page, lat, lon, z) => page.evaluate(([lat, lon, z]) => window.__jakt.view().setView({ lat, lon }, z), [lat, lon, z]).then(() => settle(page));
// Haze alpha (0–255) of the fog canvas over a place
const fogAt = (page, lat, lon) => page.evaluate(([lat, lon]) => {
  const [x, y] = window.__jakt.view().project({ lat, lon }), c = document.querySelector(".jakt-fog"), pr = c.width / parseFloat(c.style.width);
  return c.getContext("2d").getImageData(Math.round(x * pr), Math.round(y * pr), 1, 1).data[3];
}, [lat, lon]);
// Coins are HTML markers: their kind is in the class
const coinOf = (page, id) => page.evaluate(id => [...document.querySelector(`.coin[data-id="${id}"]`)?.classList || []].find(c => c.startsWith("coin-")), id);
const coins = page => page.evaluate(() => [...document.querySelectorAll(".coin")].map(e => [...e.classList].find(c => c.startsWith("coin-"))).sort());
// The colour on screen at a CSS pixel (from a real screenshot, decoded in the page)
async function pixelAt(page, x, y) {
  const png = (await page.screenshot({ clip: { x: x - 1, y: y - 1, width: 3, height: 3 }, animations: "disabled" })).toString("base64");
  return page.evaluate(async b64 => {
    const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const x = c.getContext("2d"); x.drawImage(img, 0, 0);
    return [...x.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data.slice(0, 3)];
  }, png);
}
const colourDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const centreOf = loc => loc.evaluate(e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
// Rides played in the page with the game's own pure modules (no waiting 30 s for real confirmation):
// along the test line from lat0 to lat1; `end` stores it as a finished ride, else it is left active
async function playRide(page, lat0, lat1, { end = true } = {}) {
  await page.evaluate(async ([lineJson, lat0, lat1, end]) => {
    const [{ parsePatterns }, R, { applyRide, emptyState, dailyTreasures, dateKey }, { segmentShapes, addToGeo, emptyGeo }] = await Promise.all(["data", "ride", "game", "explore"].map(m => import(`/jakt/${m}.js`)));
    const pats = parsePatterns(lineJson), steps = Math.round((lat1 - lat0) / 0.0005), t0 = Date.now() - (end ? 3600000 : steps * 10000);
    const bus = (lat, t) => ({ vehicleId: "B1", line: "27", lineRef: "SKY:Line:27", dest: "Stopp 4", lat, lon: 5.33, bearing: 0, updated: t });
    let ride = R.startRide(bus(lat0, t0), t0);
    for (let i = 0; i <= steps; i++) { const lat = lat0 + i * 0.0005, t = t0 + i * 10000; ride = R.stepRide(ride, { now: t, me: { lat, lon: 5.3301 }, bus: bus(lat, t) }).ride; }
    const s = window.__jakt.store;
    if (!end) return s.setActive(ride);
    ride = R.endRide(ride, ride.lastStepAt, "manual");
    const fit = R.fitPattern(ride.samples, pats), summary = R.summarize(ride, pats, fit);
    // today's treasures as the page draws them (all five test stops are in the pinned cell's pool)
    const pool = pats[0].quays.map(q => ({ id: q.stopPlaceId, name: q.name, lat: q.lat, lon: q.lon })), treasures = dailyTreasures(dateKey(Date.now()), pool);
    const res = applyRide((await s.getState()) || emptyState(), summary, { treasures, rarity: { "NSR:StopPlace:1": "rare", "NSR:StopPlace:2": "uncommon" } });
    const { path, ...stored } = summary;
    await s.saveState(res.state); await s.addRide(stored);
    await s.saveExplore(addToGeo((await s.getExplore()) || emptyGeo(), summary, segmentShapes(summary, fit?.p)));
  }, [lineJson, lat0, lat1, end]);
}

t("game map: stop signs that would overlap fold into one with «+N»; pressing it zooms in until they part", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.4045, gl: true });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html?poll=600000");
  await glReady(page);
  const f = (id, lat, lon, coin = "coin-grey", rank = 0) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { id, name: id, coin, rank } });
  const set = () => page.evaluate(l => window.__jakt.view().setCoins(l), [f("A", 60.3950, 5.3300), f("B", 60.39503, 5.33004, "coin-common", 2), f("C", 60.39506, 5.32996), f("D", 60.3980, 5.3360)]);
  await look(page, 60.3955, 5.332, 15); await set();
  const st = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".coin")].map(e => [e.dataset.id, e.classList.contains("tucked") ? "tucked" : e.dataset.more || "shown"])));
  assert.deepEqual(await st(), { A: "tucked", B: "+2", C: "tucked", D: "shown" }, "the gold sign stays and counts the two under it");
  assert.equal(await page.locator('.coin[data-id="B"] .more').textContent(), "+2");
  await page.locator('.coin[data-id="B"]').click();
  await settle(page); await set();
  await expectSoon(async () => (await page.evaluate(() => window.__jakt.view().getZoom())) > 16);
  await look(page, 60.39503, 5.33, 21); await set();
  assert.deepEqual(await st(), { A: "shown", B: "shown", C: "shown" }, "zoomed right in they part (D is out of view)");
});

t("game map: fresh player all fog; rides clear a corridor, coins turn gold, chests open; live ride clears as it goes; idle map does no work", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.4045, gl: true });
  const vq = []; page.on("request", r => { if (r.url().includes("vehicles/graphql")) vq.push(r.url()); });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html?poll=600000");
  await glReady(page);
  assert.equal(await page.locator(".leaflet-container").count(), 0, "no Leaflet");
  await page.locator("#locate.on").waitFor();
  await look(page, 60.399, 5.332, 15);
  // fresh player: haze everywhere, all coins grey (the cell's stops come from the treasure fetch), chests closed
  assert.ok(await fogAt(page, 60.395, 5.33) > 100 && await fogAt(page, 60.40, 5.336) > 100);
  await expectSoon(async () => (await coins(page)).length >= 4);   // the stops in view (Stopp 0 may be just below the edge)
  assert.ok((await coins(page)).every(c => c === "coin-grey"));
  assert.ok(await page.locator(".chest:not(.open)").count() >= 3, "closed chests");
  assert.equal(await page.locator(".chest.open").count(), 0);
  // coins and chests can be reached by keyboard and named
  assert.equal(await page.locator(".coin[role=button][tabindex='0'][aria-label$='ikke samlet ennå']").count(), (await coins(page)).length);
  assert.ok(await page.locator(".chest[role=button][tabindex='0'][aria-label^='Skatt: ']").count() >= 3);
  // an unexplored coin stands out from the haze around it (real pixels from a screenshot)
  const [cx, cy] = await page.evaluate(() => {   // an uncollected stop's sign well inside the map, with room for the haze sample beside it
    const m = document.getElementById("map").getBoundingClientRect();
    // the sign's plate (beside the white bus on it): the stop is a small sign on a pole, its plate at the top of the marker
    // (zoomed out only a small plain plate at the foot of the marker)
    const far = !!document.querySelector(".coins-far");
    return [...document.querySelectorAll(".coin.coin-grey")].map(e => { const r = e.getBoundingClientRect(); return far ? [Math.round(r.x + r.width / 2), Math.round(r.y + 28)] : [Math.round(r.x + 6), Math.round(r.y + 10)]; })
      .find(([x, y]) => x > m.left + 20 && x < m.right - 70 && y > m.top + 20 && y < m.bottom - 20);
  });
  await page.locator(".chest").evaluateAll(l => l.forEach(e => { e.style.visibility = "hidden"; }));   // a chest may stand over the coin
  const coinPx = await pixelAt(page, cx, cy), hazePx = await pixelAt(page, cx + 45, cy);
  await page.locator(".chest").evaluateAll(l => l.forEach(e => { e.style.visibility = ""; }));
  assert.ok(colourDist(coinPx, hazePx) > 60, `coin ${coinPx} vs haze ${hazePx}`);
  // the player's blue dot, and the locate button brings the map back to it
  assert.equal(await page.locator(".medot").count(), 1);
  // «you are here»: the halo pulses a few times after a fix (finite, CSS only), never endlessly
  assert.ok(await page.locator(".medot").evaluate(e => { const a = getComputedStyle(e); return a.animationName === "none" || a.animationIterationCount !== "infinite"; }));
  await page.getByRole("button", { name: "Vis min posisjon" }).click(); await settle(page);
  const [mx, my] = await centreOf(page.locator(".medot")), box = await page.locator("#map").boundingBox();
  assert.ok(Math.abs(mx - (box.x + box.width / 2)) < 3 && Math.abs(my - (box.y + box.height / 2)) < 3, `dot at ${mx},${my}`);
  await look(page, 60.399, 5.332, 15);
  // idle: no animation frames once the map stands still, and the chests stop bouncing after a few hops
  await page.waitForTimeout(3600);
  const rafs0 = await page.evaluate(() => window.__rafs); await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => window.__rafs) - rafs0, 0, "requestAnimationFrame while idle");
  assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").length), 0, "CSS animations while idle");
  // the chests hop when the player moves the map, not when the page does, and at most once a minute
  assert.equal(await page.locator(".bounce-a, .bounce-b").count(), 0, "no hop without the player");
  const drag = async () => { await page.mouse.move(195, 400); await page.mouse.down(); await page.mouse.move(185, 380, { steps: 4 }); await page.mouse.up(); await settle(page); };
  await drag();
  assert.equal(await page.locator(".bounce-a, .bounce-b").count(), 1, "hop after the player's move");
  assert.ok(await page.evaluate(() => document.getAnimations().length) >= 3);
  await page.waitForTimeout(3700);
  assert.equal(await page.locator(".bounce-a, .bounce-b").count(), 0, "and then still");
  await drag();
  assert.equal(await page.locator(".bounce-a, .bounce-b").count(), 0, "not again within a minute");
  await look(page, 60.399, 5.332, 15);
  await gshot(page, "fresh");

  // two rides: Stopp 0 → 2 (a corridor along the road), then reload
  await playRide(page, 60.3905, 60.3995);
  await page.reload(); await glReady(page); await page.locator("#locate.on").waitFor();
  await look(page, 60.399, 5.332, 15);
  assert.equal(await fogAt(page, 60.395, 5.3305), 0, "ridden: clear");
  assert.equal(await fogAt(page, 60.395, 5.3315), 0, "~60 m off the road: clear");
  assert.ok(await fogAt(page, 60.395, 5.338) > 100, "~420 m off: fog");
  assert.ok(await fogAt(page, 60.4065, 5.3305) > 100, "Stopp 4, not ridden: fog");
  const got = await coins(page);
  assert.ok(got.includes("coin-rare") && got.includes("coin-uncommon") && got.includes("coin-grey"), "gold coins by rarity for the stops ridden, grey ahead: " + JSON.stringify(got));
  assert.ok(await page.locator(".chest.open").count() >= 1, "found chests are open");
  await page.getByRole("button", { name: "Samling" }).click();
  await page.getByRole("tab", { name: "Strekninger" }).click();
  await page.getByText(/^Utforsket: \d+,\d % av kartruta \(ca\. 11 × 11 km\) · \d+,\d km strekninger$/).waitFor();
  await page.getByRole("button", { name: "Lukk" }).click();
  await gshot(page, "explored");

  // mid-ride: confirmed on Stopp 2 → 3, then a few polls on to Stopp 4; the ride clears the fog live
  await playRide(page, 60.3995, 60.4040, { end: false });
  let busLat = 60.4040;
  await page.unroute("**/realtime/v2/vehicles/graphql");
  await page.route("**/realtime/v2/vehicles/graphql", r => r.fulfill({ json: { data: { vehicles: [
    { vehicleId: "B1", destinationName: "Stopp 4", bearing: 10, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS", serviceJourney: { id: "SJ" },
      line: { lineRef: "SKY:Line:27", publicCode: "27" }, location: { latitude: busLat, longitude: 5.33 } }] } } }));
  await context.setGeolocation({ latitude: busLat, longitude: 5.3301 });
  await page.reload(); await glReady(page);
  await page.getByText("På bussen ✓").waitFor();
  const other = []; page.on("request", r => { if (!/vehicles\/graphql|127\.0\.0\.1/.test(r.url())) other.push(r.url()); });
  const vBefore = vq.length;
  for (let i = 0; i < 3; i++) { busLat += 0.0005; await context.setGeolocation({ latitude: busLat, longitude: 5.3301 }); await page.evaluate(() => window.__jakt.poll()); }
  assert.equal(vq.length - vBefore, 3, "one bus request per poll");
  assert.deepEqual(other.filter(u => !/overpass/.test(u)), [], "no other requests during the ride");
  await page.locator(".rbus .b", { hasText: "27" }).waitFor();
  assert.equal(await page.locator(".rbus .you").count(), 1);
  assert.equal(await page.locator(".medot").count(), 0, "the player sits on the bus");
  assert.equal(await page.locator(".bounce-a, .bounce-b").count(), 0, "no hopping while the map follows the bus");
  await page.locator(".rstop.next").waitFor();
  await page.getByText("Neste stopp: Stopp 4").waitFor();
  await settle(page);
  assert.equal(await fogAt(page, 60.4035, 5.3305), 0, "ridden live (Stopp 3): clear");
  assert.equal(await coinOf(page, "NSR:StopPlace:3"), "coin-common", "Stopp 3 passed on this ride: gold (rarity comes at the end)");
  assert.equal(await coinOf(page, "NSR:StopPlace:4"), "coin-grey");
  await gshot(page, "ride");
  // dragging stops following the bus; «Følg bussen» resumes
  await page.mouse.move(195, 300); await page.mouse.down(); await page.mouse.move(120, 220, { steps: 5 }); await page.mouse.up();
  await page.getByRole("button", { name: "Følg bussen" }).click();
  assert.equal(await page.getByRole("button", { name: "Følg bussen" }).isVisible(), false);
  // the locate button looks at the player instead of the bus (stops following)
  await page.getByRole("button", { name: "Vis min posisjon" }).click();
  await page.getByRole("button", { name: "Følg bussen" }).waitFor();
  await page.getByRole("button", { name: "Følg bussen" }).click();
  // zen: the whole page goes black, the map does no work, holding 2 s brings it back with the recap
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await page.getByText("27 mot Stopp 4 · zen · +25 %").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("zen")), true);
  const draws = await page.evaluate(() => window.__jakt.view().fogStats.draws);
  busLat += 0.0005; await context.setGeolocation({ latitude: busLat, longitude: 5.3301 }); await page.evaluate(() => window.__jakt.poll());
  assert.equal(await page.evaluate(() => window.__jakt.view().fogStats.draws), draws, "no fog drawing behind the zen screen");
  await page.mouse.move(200, 300); await page.mouse.down(); await page.waitForTimeout(2200); await page.mouse.up();
  await page.getByText("Mens du var i zen:").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("zen")), false);
  // after the ride the blue dot is back
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  assert.equal(await page.locator(".medot").count(), 1, "the player's blue dot is back after the ride");
  assert.equal(await page.locator(".rbus").count(), 0);
}, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }, { needsGl: true });

t("game map: a stale GPS dot turns grey, and with location denied there is no dot", async env => {
  const { page } = env;
  await setupPage(env, { busLat: () => 60.45, gl: true });
  // a hand-driven geolocation and clock skew: fixes, errors and «30 s without a fix» on demand
  await page.addInitScript(() => {
    const now = Date.now; window.__skew = 0; Date.now = () => now() + window.__skew;
    let cb = null;
    Object.defineProperty(navigator, "geolocation", { value: { watchPosition: (ok, err) => { cb = { ok, err }; return 1; }, clearWatch() {} } });
    window.__fix = (lat, lon) => cb.ok({ coords: { latitude: lat, longitude: lon, heading: null } });
    window.__fixError = code => cb.err({ code });
  });
  await page.goto(env.url + "jakt.html");
  await glReady(page);
  await page.evaluate(() => window.__fix(60.3905, 5.3301));
  await page.locator(".medot:not(.stale)").waitFor();
  await page.evaluate(() => { window.__skew = 60000; window.__fixError(3); });   // a timeout a minute after the last fix
  await page.locator(".medot.stale").waitFor();
  assert.equal(await page.locator(".medot").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(156, 163, 175)");
  await page.evaluate(() => window.__fix(60.3906, 5.3301));
  await page.locator(".medot:not(.stale)").waitFor();
  await page.evaluate(() => window.__fixError(1));   // permission withdrawn
  await expectSoon(async () => await page.locator(".medot").count() === 0);
}, {}, { needsGl: true });

t("game map: when its style does not load, the plain map takes over and the game goes on", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.45, gl: true });
  await page.unroute("**/tiles.openfreemap.org/styles/liberty");
  await page.route("**/tiles.openfreemap.org/styles/liberty", r => r.fulfill({ status: 503, body: "down" }));
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html");
  await page.locator(".leaflet-container").waitFor();
  assert.equal(await page.evaluate(() => window.__jakt.view().kind), "leaflet");
  assert.equal(await page.locator(".maplibregl-canvas").count(), 0);
  await expectSoon(async () => await page.locator("path.leaflet-interactive[fill='#2563eb']").count() === 1);   // the player's dot
  await page.evaluate(() => window.__jakt.ambience());
  assert.equal(await page.locator("#wxchip").isHidden(), true, "no weather chip on the plain map");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Fant ingen buss innen 80 m").waitFor();
}, {}, { needsGl: true });

// --- The game map's mood: night by the clock, the weather chip, other buses as trails, rain ---
const busFeed = list => r => r.fulfill({ json: { data: { vehicles: list().map(([id, line, lat, lon, dest = "Sentrum"]) => (
  { vehicleId: id, destinationName: dest, bearing: 0, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS", serviceJourney: { id: "SJ" + id },
    line: { lineRef: "SKY:Line:" + line, publicCode: line }, location: { latitude: lat, longitude: lon } })) } } });
const mood = page => page.evaluate(() => { const a = window.__jakt.view().ambience?.(); return a && { night: a.light.night, wet: a.light.wet, raining: a.raining, beam: a.lights.beam }; });
const rafsIn = async (page, ms) => { const a = await page.evaluate(() => window.__rafs); await page.waitForTimeout(ms); return (await page.evaluate(() => window.__rafs)) - a; };

t("game map mood: night when the clock says night, with the weather chip from met.no (one request per cell)", async env => {
  const { page, context } = env;
  const wxq = []; page.on("request", r => { if (r.url().includes("api.met.no")) wxq.push(r.url()); });
  await setupPage(env, { busLat: () => 60.45, gl: true, sun: null, wx: { expires: Date.parse("2026-01-15T22:40:00Z") } });
  await page.clock.setFixedTime(new Date("2026-01-15T22:30:00Z"));   // Bergen, a winter night
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html?poll=600000");
  await glReady(page); await page.locator("#locate.on").waitFor();
  await expectSoon(async () => (await mood(page))?.night === 1);
  assert.equal(await page.locator(".mapbox").getAttribute("data-mood"), "night");
  const bg = await page.evaluate(() => window.__jakt.view().map.getPaintProperty("background", "background-color"));
  const { luminance } = await import("../ambience.js");
  assert.ok(luminance(bg) < 0.05, "a dark map at night: " + bg);
  assert.ok(luminance(await page.evaluate(() => window.__jakt.view().map.getPaintProperty("road_minor", "line-color"))) < 0.15);
  await page.locator("#wxchip", { hasText: "8° · klart" }).waitFor();
  assert.match(await page.locator("#wxchip").getAttribute("aria-label"), /^Vær ved deg: 8° · klart/);
  // the minute's check asks met.no again only when the cached answer has expired
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.__jakt.ambience());
  assert.equal(wxq.length, 1, wxq.join());
  assert.match(wxq[0], /nowcast\/2\.0\/complete\?lat=60\.3875&lon=5\.3325$/);
  // past the answer's Expires (22:40): asked again, once
  await page.clock.setFixedTime(new Date("2026-01-15T22:41:00Z"));
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.__jakt.ambience());
  assert.equal(wxq.length, 2, wxq.join());
  // the UI theme stays as it is: only the map's mood changes
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(243, 245, 244)");
}, { viewport: { width: 390, height: 844 } }, { needsGl: true });

t("game map: buses nearby as trails off a bus too — the cell's box only, none when idle", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.45, gl: true });
  let o1 = 60.3905;
  const bodies = [];
  await page.route("**/realtime/v2/vehicles/graphql", r => { bodies.push(JSON.parse(r.request().postData()).query); return busFeed(() => [["O1", "3", o1, 5.3285]])(r); });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html");
  await glReady(page);
  for (let i = 0; i < 3; i++) { o1 += 0.0004; await page.evaluate(() => window.__jakt.nearby()); }
  assert.equal(bodies.length, 3);
  // only the grid cell's box is asked for: no position finer than ~20 km leaves the phone
  assert.ok(bodies.every(q => /boundingBox: \{ minLat: [\d.]+, minLon: [\d.]+, maxLat: [\d.]+, maxLon: [\d.]+ \}/.test(q)), bodies[0]);
  assert.ok(!bodies.some(q => q.includes("60.3905")), "not the player's position");
  await settle(page);
  assert.deepEqual((await page.evaluate(() => window.__jakt.view().trailHeads())).map(h => h.line), ["3"]);
  // two minutes without a touch: no more requests
  await page.evaluate(() => { const pn = performance.now.bind(performance); performance.now = () => pn() + 130000; });
  await page.evaluate(() => window.__jakt.nearby());
  assert.equal(bodies.length, 3, "idle: no request");
  await page.locator(".maplibregl-canvas").dispatchEvent("pointerdown");
  await expectSoon(async () => bodies.length === 4);
}, { viewport: { width: 390, height: 844 } }, { needsGl: true });

// The alpha (0–255) of the trails' canvas (above the fog) at a CSS pixel of the map
const topAlpha = (page, x, y) => page.evaluate(([x, y]) => { const c = document.querySelector(".jakt-top"), pr = c.width / c.clientWidth; return c.getContext("2d").getImageData(Math.round(x * pr), Math.round(y * pr), 1, 1).data[3]; }, [x, y]);
// Hand the map trails straight from trails.js: [id, line, [lat, lon] tail, [lat, lon] head]
const fakeTrails = (page, list) => page.evaluate(async list => {
  const { trailFeatures } = await import("/jakt/trails.js"), now = Date.now(), m = new Map();
  for (const [id, line, a, b] of list) m.set(id, { line, dest: "Sentrum", bearing: null, pts: [0, 1, 2, 3].map(i => ({ lat: a[0] + (b[0] - a[0]) * i / 3, lon: a[1] + (b[1] - a[1]) * i / 3, t: now - (3 - i) * 20000 })) });
  window.__jakt.view().setTrails(trailFeatures(m, now));
}, list);

t("game map: a trail head is a small bus turned the way it drives; in the fog it is a faint ghost, where the player sees it is drawn in full", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.45, gl: true });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html?poll=600000");
  await glReady(page); await page.locator("#locate.on").waitFor();
  await look(page, 60.3918, 5.3301, 17);
  // N drives north and stops at the player (in the clear circle around them); F, ~350 m further north, in the fog
  await fakeTrails(page, [["N", "3", [60.3897, 5.3301], [60.3905, 5.3301]], ["F", "5", [60.3932, 5.3301], [60.3937, 5.3301]]]);
  await settle(page);
  const heads = Object.fromEntries((await page.evaluate(() => window.__jakt.view().trailHeads())).map(h => [h.line, h]));
  const box = await page.locator("#map").boundingBox();
  for (const h of Object.values(heads)) assert.ok(h.x > 20 && h.y > 20 && h.x < box.width - 20 && h.y < box.height - 20, `in view: ${JSON.stringify(h)}`);
  assert.ok(await fogAt(page, 60.3937, 5.3301) > 100, "F is in the fog");
  const near = await topAlpha(page, heads["3"].x, heads["3"].y), far = await topAlpha(page, heads["5"].x, heads["5"].y);
  assert.ok(near > 230, "the bus where the player sees: in full " + near);
  assert.ok(far < 80 && far > 0, "the bus in the fog: a faint ghost " + far);
  // N drives north, so up the screen: its body runs up and down from its centre, not sideways
  const { x, y } = heads["3"];
  assert.ok(await topAlpha(page, x, y - 11) > 230 && await topAlpha(page, x, y + 11) > 230, "the body along the way it drives");
  assert.ok(await topAlpha(page, x - 11, y) < 160 && await topAlpha(page, x + 11, y) < 160, "narrow across it");
  // tapping it names the bus
  await page.mouse.click(box.x + x, box.y + y);
  await page.locator(".gamepop", { hasText: "Linje 3 mot Sentrum" }).waitFor();
}, { viewport: { width: 390, height: 844 } }, { needsGl: true });

t("game map mood: other buses as trails during a ride (no extra requests), rain over the map, nothing animates in zen or when idle", async env => {
  const { page, context } = env;
  await setupPage(env, { busLat: () => 60.45, gl: true, wx: { details: { precipitation_rate: 3 }, symbol: "rain" } });
  await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
  await page.goto(env.url + "jakt.html?poll=600000");
  await glReady(page);
  await page.locator("#wxchip", { hasText: "8° · regn" }).waitFor();
  await expectSoon(async () => (await mood(page))?.raining === true);
  assert.equal((await mood(page)).wet, true);
  assert.deepEqual(await page.locator(".jakt-rain").evaluate(c => [c.clientWidth, c.clientHeight]), [390, await page.locator("#map").evaluate(e => e.clientHeight)], "the rain covers the map");
  // rain draws at most 30 frames a second (MapLibre itself is idle)
  const wet = await rafsIn(page, 2000);
  assert.ok(wet >= 20 && wet <= 64, "rain frames in 2 s: " + wet);
  assert.deepEqual(await page.evaluate(() => window.__jakt.view().trailHeads()), [], "no trails outside a ride");

  // a ride: the other buses come from the ride's own bus requests
  await playRide(page, 60.3995, 60.4040, { end: false });
  let busLat = 60.4040, o1 = 60.4035, step = 0;
  const others = () => [["B1", "27", busLat, 5.33, "Stopp 4"], ["O1", "3", o1, 5.3285], ["O2", "5", 60.6, 5.33], ...(step < 2 ? [["O3", "6", 60.41, 5.335]] : [])];
  const vq = []; page.on("request", r => { if (r.url().includes("vehicles/graphql")) vq.push(r.url()); });
  await page.unroute("**/realtime/v2/vehicles/graphql");
  await page.route("**/realtime/v2/vehicles/graphql", busFeed(others));
  await context.setGeolocation({ latitude: busLat, longitude: 5.3301 });
  await page.reload(); await glReady(page);
  await page.getByText("På bussen ✓").waitFor();
  const v0 = vq.length;
  for (let i = 0; i < 3; i++) { step++; busLat += 0.0005; o1 += 0.0004; await context.setGeolocation({ latitude: busLat, longitude: 5.3301 }); await page.evaluate(() => window.__jakt.poll()); }
  assert.equal(vq.length - v0, 3, "one bus request per poll, trails included");
  const tr = await page.evaluate(() => Object.fromEntries([...window.__jakt.trails()].map(([id, x]) => [id, x.pts.length])));
  assert.deepEqual(tr, { O1: 3 }, "O1 trails; O2 is 20 km away; O3 left the feed; the ride's own bus is not a trail");
  await settle(page);
  assert.deepEqual((await page.evaluate(() => window.__jakt.view().trailHeads())).map(h => h.line), ["3"]);
  // the ride's bus: from above, with headlights, beam and tail lights; the line badge readable on top
  assert.equal(await page.locator(".rbus.lit .beam").count(), 1);
  assert.equal(await page.locator(".rbus.lit .hl").count(), 2);
  assert.equal(await page.locator(".rbus.lit .tl").count(), 2);
  await page.locator(".rbus .b", { hasText: "27" }).waitFor();
  assert.ok(Number(await page.locator(".rbus .beam").evaluate(e => getComputedStyle(e).opacity)) >= 0.6, "the beam shows in the rain");
  // tapping a trail's head names the bus
  await settle(page);
  const [{ x: hx, y: hy }] = await page.evaluate(() => window.__jakt.view().trailHeads());
  const box = await page.locator("#map").boundingBox();
  // drawn above the fog, in full: O1 is close to the ride's bus, inside what the player sees around it
  const headA = await topAlpha(page, hx, hy);
  assert.ok(headA > 240, "head over the fog: " + headA);
  assert.ok(hx > 5 && hy > 5 && hx < box.width - 5 && hy < box.height - 5, `head in view: ${hx},${hy}`);
  await page.mouse.click(box.x + hx, box.y + hy);
  await page.locator(".gamepop", { hasText: "Linje 3 mot Sentrum" }).waitFor();
  // zen: no rain, no animation frames, nothing running
  await page.getByRole("button", { name: "Zen-modus" }).click();
  await page.getByText("27 mot Stopp 4 · zen · +25 %").waitFor();
  await page.waitForTimeout(200);
  assert.equal(await rafsIn(page, 1500), 0, "animation frames in zen");
  assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").length), 0);
  assert.equal((await mood(page)).raining, false);
  await page.mouse.move(200, 300); await page.mouse.down(); await page.waitForTimeout(2200); await page.mouse.up();
  await page.getByText("Mens du var i zen:").waitFor();
  await expectSoon(async () => (await mood(page)).raining === true);
  // two minutes without a touch: the rain stops (and the map has nothing else to draw); a touch starts it again
  await page.evaluate(() => { const pn = performance.now.bind(performance); performance.now = () => pn() + 130000; });
  await expectSoon(async () => (await mood(page)).raining === false);
  await page.evaluate(() => window.__jakt.view().map.stop());
  await page.waitForTimeout(800);
  assert.equal(await rafsIn(page, 1500), 0, "animation frames when idle");
  await page.locator(".maplibregl-canvas").dispatchEvent("pointerdown");
  await expectSoon(async () => (await mood(page)).raining === true);
  // the ride ends: the trails go with it
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
  await settle(page);
  assert.deepEqual(await page.evaluate(() => window.__jakt.view().trailHeads()), []);
}, { viewport: { width: 390, height: 844 } }, { needsGl: true });

t("game map mood: met.no failing (HTTP 500, or no answer) hides the chip, throws nothing, and backs off", async env => {
  for (const fail of ["500", "abort"]) {
    const context = await env.context.browser().newContext({ viewport: { width: 390, height: 844 } }), page = await context.newPage();
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    const wxq = []; page.on("request", r => { if (r.url().includes("api.met.no")) wxq.push(r.url()); });
    await setupPage({ page, context, url: env.url }, { busLat: () => 60.45, gl: true });
    await page.unroute("**/api.met.no/**");
    await page.route("**/api.met.no/**", r => fail === "500" ? r.fulfill({ status: 500, body: "oops" }) : r.abort());
    await context.setGeolocation({ latitude: 60.3905, longitude: 5.3301 });
    await page.goto(env.url + "jakt.html?poll=600000");
    await glReady(page); await page.locator("#locate.on").waitFor();
    await expectSoon(async () => wxq.length >= 1);
    for (let i = 0; i < 5; i++) await page.evaluate(() => window.__jakt.ambience());
    await page.waitForTimeout(300);
    assert.equal(wxq.length, 1, `${fail}: one request, then the backoff holds: ${wxq.length}`);
    assert.equal(await page.locator("#wxchip").isHidden(), true, fail + ": no chip without weather");
    assert.equal((await mood(page)).wet, false, fail + ": dry without weather");
    assert.deepEqual(errors, [], fail);
    await context.close();
  }
}, {}, { needsGl: true });

const srv = await serve(ROOT), browser = await chromium.launch();
let failed = 0;
const only = process.env.E2E_ONLY;   // run only the tests whose name contains this text
for (const { name, fn, contextOptions, needsGl } of tests.filter(x => !only || x.name.includes(only))) {
  if (needsGl && !MAPLIBRE_DIR) {   // a skip on a laptop, a failure in CI
    console.log(process.env.CI ? "FAIL -" : "SKIP -", name, "\n  maplibre-gl is not installed: run npm install (or set MAPLIBRE_DIR to its dist folder)");
    if (process.env.CI) failed++;
    continue;
  }
  const context = await browser.newContext(contextOptions), page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  try { await fn({ page, context, url: srv.url, errors }); assert.deepEqual(errors, []); console.log("ok -", name); }
  catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message.slice(0, 600), "\n errors:", errors); if (process.env.E2E_STACK) console.log(e.stack); }
  await context.close();
}
await browser.close(); srv.close();
if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("all passed");
