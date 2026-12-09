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
