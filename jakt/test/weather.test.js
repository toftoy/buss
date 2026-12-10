import { test } from "node:test";
import assert from "node:assert/strict";
import "../../weather.js";

const W = globalThis.Weather;
const hhmm = ms => new Date(ms).toISOString().slice(11, 16);   // UTC, so the tests don't depend on the zone

test("cellOf: snaps to a 0.025° × 0.045° grid, centre with at most 4 decimals", () => {
  const a = W.cellOf(60.3920, 5.3240), b = W.cellOf(60.3999, 5.3374), c = W.cellOf(60.4001, 5.3240);
  assert.equal(a.key, "60.3875,5.3325");
  assert.equal(a.key, b.key);                     // same cell
  assert.notEqual(a.key, c.key);                  // across the 60.40 edge
  for (const x of [a.lat, a.lon, c.lat, c.lon]) assert.ok(Math.abs(x * 1e4 - Math.round(x * 1e4)) < 1e-6, `${x}`);
  assert.equal(W.cellOf(-33.86, 151.2).key, "-33.8625,151.2225");
});

test("samplePoints: one point zoomed in, up to five (deduplicated by cell) zoomed out", () => {
  const centre = { lat: 60.392, lon: 5.324 };
  const box = (dLat, dLon) => [
    { lat: centre.lat + dLat, lon: centre.lon - dLon }, { lat: centre.lat + dLat, lon: centre.lon + dLon },
    { lat: centre.lat - dLat, lon: centre.lon + dLon }, { lat: centre.lat - dLat, lon: centre.lon - dLon }];
  const near = W.samplePoints(centre, box(0.01, 0.02));            // ~2.2 km wide
  assert.equal(near.length, 1);
  assert.deepEqual([near[0].lat, near[0].lon], [centre.lat, centre.lon]);
  const far = W.samplePoints(centre, box(0.1, 0.2));               // ~22 km wide
  assert.equal(far.length, 5);
  assert.ok(Math.abs(far[1].lat - (centre.lat + 0.05)) < 1e-9 && Math.abs(far[1].lon - (centre.lon - 0.1)) < 1e-9);
  assert.equal(new Set(far.map(p => p.cell.key)).size, 5);
  // just over 6 km wide: five points, but the halfway points can share the centre's cell
  const mid = W.samplePoints(centre, box(0.004, 0.06));
  assert.ok(mid.length >= 2 && mid.length <= 5);
  assert.equal(new Set(mid.map(p => p.cell.key)).size, mid.length);
});

test("solarPosition: Bergen at the winter solstice peaks at about 6° due south", () => {
  let best = { elevation: -90 };
  for (let m = 0; m < 24 * 60; m += 2) {
    const p = W.solarPosition(new Date(Date.UTC(2026, 11, 21, 0, m)), 60.39, 5.32);
    if (p.elevation > best.elevation) best = { ...p, m };
  }
  assert.ok(Math.abs(best.elevation - 6.2) < 0.4, `elevation ${best.elevation}`);
  assert.ok(Math.abs(best.azimuth - 180) < 2, `azimuth ${best.azimuth}`);
  assert.ok(Math.abs(best.m - (12 * 60 - 23)) < 6, `solar noon at ${best.m} min UTC`);   // 5.32° E: ~21 min early, equation of time ~2 min
  const morning = W.solarPosition(new Date(Date.UTC(2026, 11, 21, 9, 0)), 60.39, 5.32);
  assert.ok(morning.azimuth > 120 && morning.azimuth < 160, `morning azimuth ${morning.azimuth}`);
  assert.ok(W.solarPosition(new Date(Date.UTC(2026, 11, 21, 22, 0)), 60.39, 5.32).elevation < -40);
  // midnight sun in Tromsø at midsummer
  assert.ok(W.solarPosition(new Date(Date.UTC(2026, 5, 21, 22, 30)), 69.65, 18.96).elevation > 0);
});

test("daylight: 1 by day, 0 at night, in between at dusk", () => {
  assert.equal(W.daylight(20), 1);
  assert.equal(W.daylight(-20), 0);
  const d = W.daylight(-2);
  assert.ok(d > 0.3 && d < 0.7, `${d}`);
});

test("idw: exact at a sample, weighted towards the nearest, uniform for one point", () => {
  const pts = [{ x: 0, y: 0, v: 10 }, { x: 100, y: 0, v: 0 }];
  assert.equal(W.idw(0, 0, pts), 10);
  assert.equal(W.idw(50, 0, pts), 5);
  assert.ok(W.idw(10, 0, pts) > 9);
  assert.ok(W.idw(90, 0, pts) < 1);
  assert.ok(Math.abs(W.idw(500, 300, [{ x: 0, y: 0, v: 3 }]) - 3) < 1e-9);
  assert.equal(W.idw(1, 1, []), 0);
});

test("rateToDensity and precipKind", () => {
  assert.equal(W.rateToDensity(0), 0);
  assert.equal(W.rateToDensity(0.03), 0);
  assert.ok(W.rateToDensity(0.1) > 0.1 && W.rateToDensity(0.1) < 0.2);
  assert.equal(W.rateToDensity(8), 1);
  assert.equal(W.precipKind(5, "rain"), 0);
  assert.equal(W.precipKind(0.5, "rain"), 1);
  assert.equal(W.precipKind(5, "lightsnowshowers_day"), 1);
  assert.equal(W.precipKind(1.4, "lightsleetshowers_night"), 0.5);
});

const T0 = Date.UTC(2026, 11, 9, 22, 0);
const nowcast = rates => ({ properties: { timeseries: rates.map((r, i) => ({
  time: new Date(T0 + i * 300000).toISOString(),
  data: { instant: { details: i === 0 ? { air_temperature: 4.6, precipitation_rate: r, wind_from_direction: 270, wind_speed: 6 } : { precipitation_rate: r } },
    ...(i === 0 ? { next_1_hours: { summary: { symbol_code: "rain" }, details: { precipitation_amount: 1 } } } : {}) } })) } });

test("changeText: «opphold ca.» when wet now, «regn fra ca.» when dry now, nothing beyond 90 min", () => {
  const wet = W.parseNowcast(nowcast([1.2, 0.8, 0.5, 0.2, 0.05, 0, 0]), T0 + 60000);
  assert.equal(W.changeText(wet.series, T0 + 60000, 0, hhmm), "opphold ca. 22:20");
  const dry = W.parseNowcast(nowcast([0, 0, 0, 0, 0, 0, 0.3, 1]), T0);
  assert.equal(W.changeText(dry.series, T0, 0, hhmm), "regn fra ca. 22:30");
  assert.equal(W.changeText(dry.series, T0, 1, hhmm), "snø fra ca. 22:30");
  const steady = W.parseNowcast(nowcast(Array(19).fill(2)), T0);
  assert.equal(W.changeText(steady.series, T0, 0, hhmm), "");
  const late = W.parseNowcast(nowcast([...Array(19).fill(0), 1, 1]), T0);    // starts after 95 min
  assert.equal(W.changeText(late.series, T0, 0, hhmm), "");
});

test("parseNowcast: uses the step for now; no radar value → null", () => {
  const s = W.parseNowcast(nowcast([0, 2, 2, 0]), T0 + 6 * 60000);
  assert.equal(s.rate, 2);
  assert.equal(s.t, 4.6);
  assert.equal(s.windFrom, 270);
  assert.equal(s.series[0].r, 2);
  assert.equal(W.parseNowcast({ properties: { timeseries: [{ time: new Date(T0).toISOString(), data: { instant: { details: { air_temperature: 1 } } } }] } }, T0), null);
});

test("parseForecast: cloud cover, symbol, hourly amount", () => {
  const json = { properties: { timeseries: [
    { time: new Date(T0).toISOString(), data: { instant: { details: { air_temperature: -2.4, cloud_area_fraction: 85.9, wind_from_direction: 10, wind_speed: 2 } },
      next_1_hours: { summary: { symbol_code: "fog" }, details: { precipitation_amount: 0 } } } }] } };
  const s = W.parseForecast(json, T0 + 60000);
  assert.ok(Math.abs(s.cloud - 0.859) < 1e-9);
  assert.equal(s.fog, true);
  assert.equal(s.kind, 1);
  assert.equal(s.rate, 0);
});

test("chipText: «Vær ved <sted>: 5° · regn · opphold ca. 22:40»", () => {
  const s = W.parseNowcast(nowcast([1.2, 1, 1, 1, 1, 1, 1, 1, 0, 0]), T0);
  assert.equal(W.chipText("Torget", s, T0, hhmm), "Vær ved Torget: 5° · regn · opphold ca. 22:40");
  assert.equal(W.chipText(null, { t: -3.4, symbol: "lightsnowshowers_day", rate: 0.2, kind: 1, series: [] }, T0, hhmm), "Vær ved kartsenteret: −3° · lette snøbyger");
  assert.equal(W.conditionText("clearsky_night", 0, 0), "klart");
  assert.equal(W.conditionText("cloudy", 0.6, 0.5), "sludd");
});

// A nowcast starting at T0 with the given rates every 5 min, temperature and symbol
const nowcastWith = (rates, temp, symbol) => { const j = nowcast(rates); const d = j.properties.timeseries[0].data;
  d.instant.details.air_temperature = temp; d.next_1_hours.summary.symbol_code = symbol; return j; };

test("chipText: dry now, the word is only the sky (no «byger»), then «… fra ca.» (live case)", () => {
  // live 2026-12-09: rate 0 now, symbol lightsleetshowers_night, sleet from 00:20
  const rates = [0, 0, 0, 0, 0.3, 0.4];
  const s = W.parseNowcast(nowcastWith(rates, 1.4, "lightsleetshowers_night"), T0);
  const text = W.chipText("Torget", s, T0, hhmm);
  assert.equal(text, "Vær ved Torget: 1° · delvis skyet · sludd fra ca. 22:20");
  assert.doesNotMatch(text, /byger|lett/);
  assert.equal(W.chipText("Torget", W.parseNowcast(nowcastWith(rates, 5, "rain"), T0), T0, hhmm), "Vær ved Torget: 5° · skyet · regn fra ca. 22:20");
  assert.equal(W.chipText("Torget", W.parseNowcast(nowcastWith([0, 0], 5, "fair_day"), T0), T0, hhmm), "Vær ved Torget: 5° · lettskyet");
  assert.equal(W.chipText("Torget", W.parseNowcast(nowcastWith([0, 0], -2, "clearsky_night"), T0), T0, hhmm), "Vær ved Torget: −2° · klart");
  assert.equal(W.chipText("Torget", W.parseNowcast(nowcastWith([0, 0], 3, "fog"), T0), T0, hhmm), "Vær ved Torget: 3° · tåke");
  assert.equal(W.conditionText("heavysnow", 0.05, 1), "skyet");
});

test("chipText: wet now, the word names the current kind, then «opphold ca.» or nothing", () => {
  const s = W.parseNowcast(nowcastWith([0.6, 0.5, 0.05, 0], 1.4, "lightsleetshowers_night"), T0);
  assert.equal(W.chipText("Torget", s, T0, hhmm), "Vær ved Torget: 1° · lette sluddbyger · opphold ca. 22:10");
  const steady = W.parseNowcast(nowcastWith(Array(19).fill(5), 7, "heavyrain"), T0);
  assert.equal(W.chipText("Torget", steady, T0, hhmm), "Vær ved Torget: 7° · kraftig regn");
  // symbol says cloudy, radar says rain: the kind from the temperature, intensity from the rate
  assert.equal(W.conditionText("cloudy", 0.2, 0), "lett regn");
  assert.equal(W.conditionText("partlycloudy_day", 6, 1), "kraftig snø");
  // without a rate (no nowcast series), the symbol decides
  assert.equal(W.conditionText("lightrainshowers_day", null, 0), "lette regnbyger");
  assert.equal(W.conditionText("cloudy", null, 0), "skyet");
});

test("osloTime: Norwegian local time", () => {
  assert.equal(W.osloTime(Date.UTC(2026, 11, 9, 21, 40)), "22:40");
  assert.equal(W.osloTime(Date.UTC(2026, 6, 9, 21, 40)), "23:40");
});

// A fake met.no: counts requests, 422 outside the nowcast area
function fakeMet({ expiresIn = 300000, clock }) {
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    const u = new URL(url), lat = +u.searchParams.get("lat");
    const headers = { get: k => k === "Expires" ? new Date(clock.t + expiresIn).toUTCString() : null };
    if (url.includes("nowcast") && lat < 55) return { status: 422, ok: false, headers, json: async () => ({}) };
    if (url.includes("nowcast")) return { status: 200, ok: true, headers, json: async () => nowcast([1, 1]) };
    return { status: 200, ok: true, headers, json: async () => ({ properties: { timeseries: [{ time: new Date(T0).toISOString(),
      data: { instant: { details: { air_temperature: 12, cloud_area_fraction: 40 } }, next_1_hours: { summary: { symbol_code: "partlycloudy_day" }, details: { precipitation_amount: 0 } } } }] } }) };
  };
  return { fetch, calls };
}
const memStorage = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i] ?? null, get length() { return m.size; }, m }; };

test("fetcher: at most 5 requests per view, cached cells are not fetched again until Expires", async () => {
  const clock = { t: T0 }, met = fakeMet({ clock }), storage = memStorage();
  const f = W.createFetcher({ fetch: met.fetch, storage, now: () => clock.t });
  const centre = { lat: 60.392, lon: 5.324 };
  const corners = [[0.1, -0.2], [0.1, 0.2], [-0.1, 0.2], [-0.1, -0.2]].map(([a, b]) => ({ lat: centre.lat + a, lon: centre.lon + b }));
  const pts = W.samplePoints(centre, corners);
  const out = await f.update(pts);
  assert.equal(met.calls.length, 5);
  assert.ok(out.every(p => p.s?.src === "nowcast"));
  assert.ok(met.calls.every(u => /lat=-?\d+\.\d{4}&lon=-?\d+\.\d{4}$/.test(u)), met.calls.join("\n"));
  await f.update(pts);                                   // same view again: all cached
  assert.equal(met.calls.length, 5);
  await f.update(W.samplePoints(centre, null));          // zoomed in on the centre: cached
  assert.equal(met.calls.length, 5);
  // a new fetcher (page reload) finds them in storage
  const g = W.createFetcher({ fetch: met.fetch, storage, now: () => clock.t });
  await g.update(pts);
  assert.equal(met.calls.length, 5);
  // after Expires: fetched again
  clock.t += 301000;
  await f.update(W.samplePoints(centre, null));
  assert.equal(met.calls.length, 6);
});

test("fetcher: outside the nowcast area falls back to the forecast and remembers it", async () => {
  const clock = { t: T0 }, met = fakeMet({ clock });
  const f = W.createFetcher({ fetch: met.fetch, now: () => clock.t });
  const [p] = await f.update(W.samplePoints({ lat: 52.5, lon: 13.4 }, null));
  assert.equal(p.s.src, "forecast");
  assert.equal(p.s.cloud, 0.4);
  assert.equal(met.calls.length, 2);
  clock.t += 30 * 60000;                                  // forecast expired, nowcast "none" still remembered
  await f.update(W.samplePoints({ lat: 52.5, lon: 13.4 }, null));
  assert.equal(met.calls.length, 3);
  assert.ok(met.calls[2].includes("locationforecast"));
});

test("fetcher: a failing request backs off instead of retrying on every view", async () => {
  const clock = { t: T0 }; let n = 0;
  const f = W.createFetcher({ fetch: async () => { n++; throw new Error("offline"); }, now: () => clock.t });
  const pts = W.samplePoints({ lat: 60.39, lon: 5.32 }, null);
  assert.equal((await f.update(pts))[0].s, null);
  await f.update(pts);
  assert.equal(n, 1);
  clock.t += 121000;
  await f.update(pts);
  assert.equal(n, 2);
});

test("fetcher: one backoff for all requests, doubling from 2 to 30 min on errors, reset on success", async () => {
  const clock = { t: T0 }; let n = 0, status = 503;
  const ok = fakeMet({ clock });
  const f = W.createFetcher({ now: () => clock.t, fetch: async u => { n++; return status === 200 ? ok.fetch(u) : { status, ok: false, headers: { get: () => null }, json: async () => ({}) }; } });
  const here = W.samplePoints({ lat: 60.39, lon: 5.32 }, null), there = W.samplePoints({ lat: 63.43, lon: 10.39 }, null);
  await f.update(here); assert.equal(n, 1);
  await f.update(there); assert.equal(n, 1, "another cell waits too");
  const waits = [];
  for (let i = 0; i < 6; i++) {          // find each wait: step a minute at a time until the next request
    const before = n, start = clock.t;
    while (n === before) { clock.t += 60000; await f.update(here); }
    waits.push((clock.t - start) / 60000);
  }
  assert.deepEqual(waits, [2, 4, 8, 16, 30, 30]);
  status = 200; clock.t += 30 * 60000;
  await f.update(here); assert.ok(n === 8);
  status = 429; await f.update(there); assert.equal(n, 9);
  clock.t += 2 * 60000; await f.update(there); assert.equal(n, 10, "back to 2 min after a success");
});

test("fetcher: expired entries are removed from memory and storage when looked up", async () => {
  const clock = { t: T0 }, met = fakeMet({ clock, expiresIn: 180000 }), storage = memStorage();
  const f = W.createFetcher({ fetch: met.fetch, storage, now: () => clock.t });
  const pts = W.samplePoints({ lat: 60.39, lon: 5.32 }, null);
  await f.update(pts);
  assert.equal([...storage.m.keys()].filter(k => k.startsWith("wx1.")).length, 1);
  clock.t += 181000;
  assert.equal(f.peek(pts[0]), null);
  assert.equal([...storage.m.keys()].filter(k => k.startsWith("wx1.")).length, 0);
});

test("driftOf: carried downwind (towards windFrom + 180°), metres east/north", () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
  let d = W.driftOf(270, 10, 60);                 // westerly: blows east
  near(d.x, 600); near(d.y, 0);
  d = W.driftOf(180, 5, 10);                      // southerly: blows north
  near(d.x, 0); near(d.y, 50);
  d = W.driftOf(45, 2, 100);                      // from NE: towards SW
  near(d.x, -200 / Math.SQRT2); near(d.y, -200 / Math.SQRT2);
  assert.deepEqual(W.driftOf(null, 5, 10), { x: 0, y: 0 });
  assert.deepEqual(W.driftOf(90, 0, 10), { x: 0, y: 0 });
});

test("shadeCover: cloud fraction, none in fog, at least 0.8 while precipitating", () => {
  assert.equal(W.shadeCover(null), 0);
  assert.equal(W.shadeCover({ cloud: 0.3, rate: 0 }), 0.3);
  assert.equal(W.shadeCover({ cloud: 0.3, rate: 0.5 }), 0.8);
  assert.equal(W.shadeCover({ cloud: 0.95, rate: 2 }), 0.95);
  assert.equal(W.shadeCover({ cloud: 1, fog: true, rate: 0 }), 0);
  assert.equal(W.shadeCover({ rate: 0 }), 0.5);
  assert.equal(W.shadeCover({ cloud: 1.4, rate: 0 }), 1);
});

test("showerOf: rain shafts only from 0.1 mm/h, stronger with the rate, capped at 1", () => {
  assert.equal(W.showerOf(null), 0);
  assert.equal(W.showerOf({ rate: 0.09 }), 0);
  assert.equal(W.showerOf({ rate: null }), 0);
  assert.ok(Math.abs(W.showerOf({ rate: 0.1 }) - 0.35) < 1e-9);
  assert.ok(W.showerOf({ rate: 1 }) > W.showerOf({ rate: 0.3 }));
  assert.equal(W.showerOf({ rate: 4 }), 1);
  assert.equal(W.showerOf({ rate: 20 }), 1);
});
