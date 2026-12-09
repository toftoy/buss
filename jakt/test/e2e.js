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
async function setupPage({ page, context, url }, { busLat }) {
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
  await page.getByRole("button", { name: "Gå av" }).click();
  await page.getByText("Turen er ferdig").waitFor();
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
