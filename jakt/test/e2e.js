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
const t = (name, fn) => tests.push({ name, fn });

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
async function setupPage({ page, context, url }, { busLat, failPatterns = 0 }) {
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
  for (let i = 0; i < 24; i++) { lat += 0.0005; await context.setGeolocation({ latitude: lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  // a short tap does nothing, a 2 s hold leaves zen mode
  await page.mouse.click(200, 300);
  assert.ok(await page.getByText("· zen ·").isVisible());
  await page.mouse.move(200, 300); await page.mouse.down(); await page.clock.runFor(2100); await page.mouse.up();
  await page.getByText("Mens du var i zen:").waitFor();
  // spec: «Mens du var i zen: 6 strekninger, 2 nye kort, 1 skatt, +25 %»
  await page.getByText(/^Mens du var i zen: \d+ strekning(er)?, \d+ nye kort, \d+ skatt(er)?, \+25 %$/).waitFor();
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
  await page.getByText("Fant ingen buss innen 80 m.").waitFor();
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
  await page.getByText("Fant ingen buss innen 80 m.").waitFor();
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
  await page.getByText("Fant ingen buss innen 80 m.").waitFor();
  assert.match(vq.at(-1), /codespaceId: "SKY"/);
  assert.equal(await page.inputValue("#region"), "SKY");
});
async function expectSoon(ok, ms = 5000) { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 50)); } }

t("page: no storage shows a message instead of a blank page", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 60.39 });
  await page.addInitScript(() => { indexedDB.open = () => { throw new Error("blocked"); }; });
  await page.goto(url + "jakt.html");
  await page.getByText("Spillet får ikke lagret").waitFor();
});

const srv = await serve(ROOT), browser = await chromium.launch();
let failed = 0;
for (const { name, fn } of tests) {
  const context = await browser.newContext(), page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  try { await fn({ page, context, url: srv.url, errors }); assert.deepEqual(errors, []); console.log("ok -", name); }
  catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message); }
  await context.close();
}
await browser.close(); srv.close();
if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("all passed");
