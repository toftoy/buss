import { test } from "node:test";
import assert from "node:assert/strict";
import "../../weather.js";
import { lightOf, moodPalette, lightsOf, chipOf, contrast, luminance, mix, parseColour, LABEL_FLOOR } from "../ambience.js";
import { PALETTE, labelContrastUnderHaze } from "../gamestyle.js";

const wx = (o = {}) => ({ src: "nowcast", t: 8, rate: 0, symbol: "cloudy", cloud: 0.9, fog: false, kind: 0, series: [], ...o });
const elevations = []; for (let e = 40; e >= -20; e -= 0.5) elevations.push(e);
const weathers = [null, wx(), wx({ rate: 2, symbol: "rain" }), wx({ rate: 1, symbol: "snow", kind: 1, t: -2 }), wx({ symbol: "fog", fog: true, cloud: 1 }), wx({ cloud: 0, symbol: "clearsky_day" })];

test("lightOf: day, golden hour and night from the sun's elevation; quantised steps", () => {
  const day = lightOf(30), dusk = lightOf(1), night = lightOf(-15);
  assert.equal(day.night, 0); assert.equal(day.dusk, 0);
  assert.ok(dusk.dusk >= 0.8 && dusk.night > 0 && dusk.night < 0.5, JSON.stringify(dusk));
  assert.equal(night.night, 1); assert.equal(night.dusk, 0);
  // only a handful of distinct looks from noon to midnight: the paint changes in steps, not every minute
  const keys = new Set(elevations.map(e => lightOf(e).key));
  assert.ok(keys.size <= 25, String(keys.size));
  for (const e of elevations) { const l = lightOf(e); assert.equal(l.night * 10 % 1, 0); assert.equal(Math.round(l.dusk * 10) % 2, 0); }
});
test("lightOf: the weather's part — overcast, wet (rain or snow), fog", () => {
  assert.equal(lightOf(30, wx({ cloud: 0 })).overcast, 0);
  assert.equal(lightOf(30, wx({ cloud: 0.9 })).overcast, 1);
  const rain = lightOf(30, wx({ rate: 2 })), snow = lightOf(30, wx({ rate: 1, kind: 1 })), dry = lightOf(30, wx({ rate: 0.05 }));
  assert.ok(rain.wet && !rain.snow); assert.ok(snow.wet && snow.snow); assert.ok(!dry.wet);
  assert.ok(lightOf(30, wx({ fog: true })).fog);
  assert.notEqual(lightOf(30, wx({ rate: 2 })).key, lightOf(30, wx()).key);
});

test("moodPalette: the plain game palette by day; darker towards night; warm at dusk", () => {
  for (const dark of [false, true]) {
    const base = dark ? PALETTE.dark : PALETTE.light, day = moodPalette(lightOf(30), dark);
    for (const k of ["background", "water", "forest", "minor", "text", "halo"]) assert.equal(day[k], base[k], k);
    assert.ok(parseColour(day.haze)[3] >= parseColour(base.haze)[3], "a fog of war that shows by day: " + day.haze);
    if (!dark) {   // by day a bright, cool mist (bluer than the warm land), not a grey film; whiter at its densest
      const [r, g, b] = parseColour(day.haze);
      assert.ok(luminance(day.haze) > 0.6 && b > r + 20, "a bright cool mist: " + day.haze);
      assert.ok(day.hazeLift > 0);
    } else assert.equal(day.hazeLift, 0);
    const lum = e => luminance(moodPalette(lightOf(e), dark).background);
    for (const e of [0, -4, -8]) assert.ok(lum(e) >= lum(-15) - 1e-9, `${e}°`);
    assert.ok(lum(-8) < lum(30) && lum(-15) < lum(30));
    assert.ok(lum(-4) <= lum(0) && lum(-8) <= lum(-4), "darker as the sun sinks");
    const night = moodPalette(lightOf(-15), dark);
    assert.ok(luminance(night.background) < 0.05, night.background);
    assert.ok(luminance(night.text) > 0.7, "light labels at night");
    // warm lit buildings and street glow at night: red over blue
    // warm lit buildings and a faint warm glow along the street edges at night; the streets themselves dark slate
    { const [r, , b] = parseColour(night.building3d); assert.ok(r > b + 30, `building3d ${night.building3d}`); }
    { const [r, , b] = parseColour(night.casing); assert.ok(r > b + 15, `casing ${night.casing}`); }
    for (const k of ["primary", "secondary", "minor"]) assert.ok(luminance(night[k]) < 0.15, `${k} ${night[k]}`);
    const dusk = moodPalette(lightOf(4), dark), [r, g, b] = parseColour(dusk.background), [r0, g0, b0] = parseColour(base.background);
    assert.ok(r - b > r0 - b0, "dusk is warmer than day: " + dusk.background);
  }
});
test("moodPalette: overcast greyer, wet roads get a sheen, the haze thickens (cloud gaps close) in fog and rain", () => {
  const day = moodPalette(lightOf(30)), grey = moodPalette(lightOf(30, wx({ cloud: 1 }))), wet = moodPalette(lightOf(30, wx({ rate: 3 }))), fog = moodPalette(lightOf(30, wx({ fog: true })));
  const sat = c => { const [r, g, b] = parseColour(c); return Math.max(r, g, b) - Math.min(r, g, b); };
  assert.ok(sat(grey.forest) < sat(day.forest)); assert.ok(luminance(grey.background) < luminance(day.background));
  assert.notEqual(wet.primary, grey.primary);
  assert.ok(fog.hazeLow > wet.hazeLow && wet.hazeLow > day.hazeLow, "denser cloud texture");
  const mean = c => parseColour(c.haze)[3] * (1 + c.hazeLow) / 2;
  assert.ok(mean(fog) > mean(day) && mean(wet) > mean(day), "thicker on average in fog and rain");
  assert.ok(day.hazeLow <= 0.7, "the cloud texture shows by day");
  const dk = moodPalette(lightOf(30, wx({ fog: true })), true), dd = moodPalette(lightOf(30), true);
  assert.ok(parseColour(dk.haze)[3] > parseColour(dd.haze)[3], "a thicker haze in fog (dark UI)");
});
test("labels stay readable: ~2:1 or more under the haze (where the fog is densest, and whitest) at any time and weather, 3.5:1 on the bare land", () => {
  assert.equal(LABEL_FLOOR, 2);
  for (const dark of [false, true]) for (const s of weathers) for (const e of elevations) {
    const l = lightOf(e, s), c = moodPalette(l, dark), what = `${dark ? "dark" : "light"} ${e}° ${l.key}`;
    assert.ok(contrast(c.text, c.background) >= 3.5, `${what}: text ${contrast(c.text, c.background).toFixed(2)}`);
    // the mist's cloud tops are lifted towards white by hazeLift (map-gl.js): the labels' floor holds there too
    const [r, g, b, a] = parseColour(c.haze), top = [r, g, b].map(v => Math.round(v + (255 - v) * c.hazeLift));
    const under = labelContrastUnderHaze({ ...c, haze: `rgba(${top.join(",")},${a})` });
    assert.ok(under >= LABEL_FLOOR, `${what}: under the haze ${under.toFixed(2)}`);
    assert.ok(parseColour(c.haze)[3] >= 0.45, `${what}: the fog shows (${c.haze})`);
  }
});
test("lightsOf: the bus's beam is subtle by day, full at night, up in rain and fog; trails glow brighter at night", () => {
  assert.equal(lightsOf(lightOf(30)).beam, 0.2);
  assert.equal(lightsOf(lightOf(-15)).beam, 1);
  assert.ok(lightsOf(lightOf(2)).beam >= 0.6);
  assert.ok(lightsOf(lightOf(30, wx({ rate: 2 })), wx({ rate: 2 })).beam >= 0.6);
  assert.ok(lightsOf(lightOf(30, wx({ fog: true }))).beam >= 0.8);
  assert.ok(lightsOf(lightOf(-15)).glow > lightsOf(lightOf(30)).glow);
  assert.equal(lightsOf(lightOf(30, wx()), wx()).precip, 0);
  const s = wx({ rate: 5 }); assert.equal(lightsOf(lightOf(30, s), s).precip, 1);
});
test("chipOf: «8° · lett regn», and the long form for screen readers", () => {
  const c = chipOf(wx({ rate: 0.3, symbol: "lightrain" }), Date.parse("2026-01-01T12:00:00Z"));
  assert.equal(c.short, "8° · lett regn");
  assert.match(c.long, /^Vær ved deg: 8° · lett regn/);
  assert.equal(chipOf(null), null);
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});
test("roads stay calm and neutral (no orange or red under the trails) at every light step, weather and UI theme", () => {
  const chroma = c => { const [r, g, b] = parseColour(c); return Math.max(r, g, b) - Math.min(r, g, b); };
  for (const dark of [false, true]) for (const s of weathers) for (const e of elevations) {
    const c = moodPalette(lightOf(e, s), dark);
    for (const k of ["motorway", "primary", "secondary", "minor"]) assert.ok(chroma(c[k]) <= 45, `${dark ? "dark" : "light"} ${e}°: ${k} ${c[k]}`);
    assert.ok(chroma(c.casing) <= 45, `casing ${c.casing}`);
  }
  // by day a light road: cream or white, the main roads only faintly warmer
  for (const k of ["motorway", "primary", "secondary", "minor"]) assert.ok(luminance(PALETTE.light[k]) > 0.8 && chroma(PALETTE.light[k]) <= 40, k);
});
