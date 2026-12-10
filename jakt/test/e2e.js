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
const t = (name, fn, contextOptions = {}) => tests.push({ name, fn, contextOptions });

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
  // the whole page and the browser bars (theme-color) go black in zen mode
  assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains("zen"), [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content)]), [true, ["#000000", "#000000"]]);
  for (let i = 0; i < 24; i++) { lat += 0.0005; await context.setGeolocation({ latitude: lat, longitude: 5.3301 }); await page.clock.runFor(10000); await page.evaluate(() => window.__jakt.poll()); }
  // a short tap does nothing, a 2 s hold leaves zen mode
  await page.mouse.click(200, 300);
  assert.ok(await page.getByText("· zen ·").isVisible());
  await page.mouse.move(200, 300); await page.mouse.down(); await page.clock.runFor(2100); await page.mouse.up();
  await page.getByText("Mens du var i zen:").waitFor();
  assert.deepEqual(await page.evaluate(() => [document.documentElement.classList.contains("zen"), [...document.querySelectorAll('meta[name="theme-color"]')].map(m => m.content)]), [false, ["#ffffff", "#171e1b"]]);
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
async function expectSoon(ok, ms = 5000) { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 50)); } }

t("page: in Oslo (no Ruter positions) the start screen explains it instead of a check-in; a manual area still works", async ({ page, context, url }) => {
  await setupPage({ page, context, url }, { busLat: () => 59.91 });
  const vq = [];
  await page.route("**/realtime/v2/vehicles/graphql", r => { vq.push(JSON.parse(r.request().postData()).query); r.fulfill({ json: { data: { vehicles: [] } } }); });
  await context.setGeolocation({ latitude: 59.9111, longitude: 10.7528 });   // Oslo S
  await page.goto(url + "jakt.html");
  await page.getByText("Ruter (Oslo) deler ikke bussposisjoner med Entur, så Bussjakt virker ikke her ennå.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Jeg er på bussen" }).count(), 0);
  await page.selectOption("#region", "BRA");
  await page.getByRole("button", { name: "Jeg er på bussen" }).click();
  await page.getByText("Fant ingen buss innen 80 m.").waitFor();
  assert.equal(vq.length, 1); assert.match(vq[0], /codespaceId: "BRA"/);
  await page.selectOption("#region", "auto");
  await page.getByText("Ruter (Oslo) deler ikke").waitFor();
});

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
    r.fulfill({ json: { data: { vehicles: [{ vehicleId: cs + "1", destinationName: "Sentrum", bearing: 0, lastUpdated: new Date().toISOString(), vehicleStatus: "IN_PROGRESS",
      line: { lineRef: cs + ":Line:5", publicCode: "5" }, location: { latitude: 60, longitude: 8 } }] } } });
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
  assert.ok(await page.locator(".rbus .b", { hasText: "27" }).count() === 1, "bus badge with the line number");
  await shot(page, "pending");
  assert.equal(await page.locator(".confirm").getAttribute("aria-live"), "off");
  const meter = page.getByRole("progressbar", { name: "Bekreftet" });
  assert.ok(Number(await meter.getAttribute("aria-valuenow")) > 0 && (await meter.getAttribute("aria-valuemax")) === "100");
  await rideAlong(env, pos, 2);
  await page.getByText("På bussen ✓").waitFor();
  assert.equal(await page.locator(".rbus .you").count(), 1, "the player sits on the bus");
  // from here on, polls ask only for bus positions: no route or stop requests (landmarks are
  // prefetched per grid cell on GPS fixes, as before the live score, so Overpass is not counted here)
  const other = []; page.on("request", r => { if (/journey-planner/.test(r.url())) other.push(r.url()); });
  await page.evaluate(() => new Promise(r => setTimeout(r, 0)));
  const points = async () => Number((await page.textContent("#livePoints")).replace("+", ""));
  const p0 = await points();
  await rideAlong(env, pos, 4);                            // passes Stopp 1
  await page.locator(".toast", { hasText: "Stopp 1" }).waitFor();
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
  await page.locator(".toast", { hasText: "Stopp 1" }).waitFor();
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

const srv = await serve(ROOT), browser = await chromium.launch();
let failed = 0;
const only = process.env.E2E_ONLY;   // run only the tests whose name contains this text
for (const { name, fn, contextOptions } of tests.filter(x => !only || x.name.includes(only))) {
  const context = await browser.newContext(contextOptions), page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  try { await fn({ page, context, url: srv.url, errors }); assert.deepEqual(errors, []); console.log("ok -", name); }
  catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message.slice(0, 600), "\n errors:", errors); }
  await context.close();
}
await browser.close(); srv.close();
if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("all passed");
