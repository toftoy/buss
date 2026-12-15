// The game map's mood: time of day (the sun, from weather.js) and the weather at the player's cell
// blended into the game palette, the fog of war's tint and thickness, how strongly the bus's lights
// show. Pure: no screen, no network. weather.js (a classic script) must have set globalThis.Weather.
import { PALETTE, labelContrastUnderHaze } from "./gamestyle.js";

// The night look, the same for light and dark UI (light UI keeps a little more light): deep blue land,
// warm lit 3D buildings, dark slate streets with a faint warm glow along their edges, light labels
export const NIGHT = {
  background: "#141b26", forest: "#16301f", park: "#1d3d29", water: "#0c2442", ice: "#7d8fa1", sand: "#3d3626", residential: "#19202c",
  building: "#262732", building3d: "#5c4a3a", motorway: "#565662", primary: "#4f505c", secondary: "#474956", minor: "#3d3f4a", casing: "#54402c",
  path: "#2c3140", plaza: "#171e2b", rail: "#59607a", transit: "#a24a6a",
  text: "#e9edf3", minorText: "#b9c0cc", halo: "#0a0e15", haze: "rgba(72,86,116,0.75)"
};
const DUSK_WARM = "#f0a05a";          // golden hour / dusk light over the land
const MIST = [206, 221, 243];         // the fog by day: a bright, airy white-blue cloud
const DUSK_HAZE = [232, 200, 214];    // the fog at dusk: a rose-mauve mist
const SHEEN = "#8ea7bd";              // wet streets: a cool sheen on the roads
const LAND = ["background", "forest", "park", "water", "ice", "sand", "residential", "building", "building3d", "path", "plaza", "rail", "transit"];
const ROADS = ["motorway", "primary", "secondary", "minor", "casing"];

// ---------- Colours ----------
export function parseColour(c) {
  const s = String(c || "").trim();
  let m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) { const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]; }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] == null ? 1 : Number(m[4])];
  return [0, 0, 0, 1];
}
const hex = ([r, g, b]) => "#" + [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
const rgba = ([r, g, b, a]) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.round(a * 1000) / 1000})`;
export const mix = (a, b, t) => { const p = parseColour(a), q = parseColour(b); return hex(p.map((v, i) => v + (q[i] - v) * t)); };
const shade = (c, t) => mix(c, "#000000", t);   // darker by t
const desaturate = (c, t) => { const [r, g, b] = parseColour(c), y = 0.299 * r + 0.587 * g + 0.114 * b; return hex([r, g, b].map(v => v + (y - v) * t)); };
const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export const luminance = c => { const [r, g, b] = parseColour(c); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };
export const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const clamp01 = x => Math.max(0, Math.min(1, x));
const q = (x, step) => Math.round(clamp01(x) / step) * step;

// ---------- The light now ----------
// From the sun's elevation (degrees) and the weather summary of the player's cell (weather.js's
// parse*, or null): night 0..1, dusk (golden hour and twilight) 0..1, overcast 0..1, wet, fog, snow.
// Quantised, so `key` changes only in steps: the map is repainted only when it does (a step of the
// night share takes ~5 min or more at Norwegian latitudes).
export function lightOf(elevation, s = null) {
  const W = globalThis.Weather;
  const night = 1 - W.daylight(elevation);
  const dusk = elevation < -8 || elevation > 10 ? 0 : clamp01(1 - ((elevation - 1) / 9) ** 2);   // peaks with the sun just up
  const wet = !!s && s.rate >= W.WET, fog = !!s?.fog;
  const l = {
    night: Math.round(q(night, 0.1) * 10) / 10,
    dusk: Math.round(q(dusk * (1 - 0.6 * night), 0.2) * 10) / 10,
    overcast: s ? Math.round(q(fog ? 1 : s.cloud ?? 0.5, 0.25) * 100) / 100 : 0,
    wet, fog, snow: wet && (s.kind ?? 0) >= 0.5
  };
  l.key = [l.night, l.dusk, l.overcast, +wet, +fog, +l.snow].join("|");
  return l;
}

// The palette for this light: base (PALETTE.light or .dark) → overcast (greyer, a little darker) → wet
// streets (a sheen on the roads) → dusk (warm) → night (NIGHT). Labels take the text colour that reads
// best on the land; the haze is a cool mist by day, mauve at dusk, blue-black at night, thicker in fog
// and rain but never so thick that a street label under it falls below LABEL_FLOOR (2.2:1).
export function moodPalette(light, dark = false) {
  const base = dark ? PALETTE.dark : PALETTE.light, c = { ...base };
  // light UI: the land stays light through early twilight, then crosses the middle (where neither dark
  // nor light labels read well) in one step to a dark land with light labels
  const day = 1 - light.night, n = light.night, nightMix = dark ? n : n <= 0.4 ? 0.5 * n : 0.92 * Math.min(1, 0.55 + 0.75 * (n - 0.5));
  for (const k of [...LAND, ...ROADS]) {
    let v = base[k];
    if (light.overcast) v = shade(desaturate(v, 0.3 * light.overcast * day), 0.07 * light.overcast * day);
    if (light.wet && ROADS.includes(k) && k !== "casing") v = mix(v, SHEEN, 0.22);
    if (light.wet && k === "background") v = shade(v, 0.05);
    // dusk: a warm light over the land; the roads only take half of it (they stay neutral under the trails)
    if (light.dusk) v = shade(mix(v, DUSK_WARM, (ROADS.includes(k) ? 0.1 : 0.2) * light.dusk), 0.12 * light.dusk);
    if (nightMix) v = mix(v, NIGHT[k], nightMix);
    c[k] = v;
  }
  // labels: the day's or the night's text and halo, whichever reads better on the land
  const pair = [[base.text, base.halo], [NIGHT.text, NIGHT.halo]].sort((x, y) => contrast(y[0], c.background) - contrast(x[0], c.background))[0];
  [c.text, c.halo] = pair;
  c.minorText = pair[0] === base.text ? base.minorText : NIGHT.minorText;
  c.haze = rgba(hazeOf(light, base, c, dark));
  c.hazeLow = hazeLowOf(light);
  c.hazeLift = hazeLiftOf(light, c, dark);
  return c;
}
// How much whiter the mist is at its densest (map-gl.js lifts its cloud tops towards white by this):
// a pale day mist a lot; the night mist a little (moonlit cloud tops), none for the dark UI by day
const hazeLiftOf = (light, c, dark) => luminance(c.text) < luminance(c.background) ? HAZE_LIFT : NIGHT_LIFT * (dark ? light.night : 1);
function hazeOf(light, base, c, dark) {
  // The fog of war reads as mist, not a grey film: over a light land with dark labels a bright, airy
  // white-blue cloud (rose-mauve at dusk) that pales and softens what lies under it; over a dark land
  // with light labels a moonlit blue-grey night mist, lighter than the land and dense, so unexplored
  // streets lie flat and veiled (a dark tint over a dark land would hardly show). Thicker in fog and
  // rain/snow. Labels under its densest
  // part may read harder (that is the fog), but never below LABEL_FLOOR; the haze keeps alpha 0.4 or more.
  const n = parseColour(NIGHT.haze), lightLand = luminance(c.text) < luminance(c.background);
  let col, a;
  if (lightLand) {
    col = MIST.slice(); a = 0.66;
    if (light.dusk) col = col.map((v, i) => v + (DUSK_HAZE[i] - v) * 0.7 * light.dusk);
    if (light.night) { const k = Math.min(1, light.night); col = col.map((v, i) => v + (DUSK_HAZE[i] - v) * 0.4 * k); }
    if (light.overcast) col = col.map((v, i) => v + ([214, 222, 230][i] - v) * 0.35 * light.overcast);
  } else {
    const b = parseColour(base.haze), k = dark ? light.night : 1;
    col = b.slice(0, 3).map((v, i) => v + (n[i] - v) * k); a = b[3] + (n[3] - b[3]) * light.night;
    if (light.overcast) col = col.map(v => v * (1 - 0.06 * light.overcast));
  }
  let thick = Math.min(0.85, Math.max(a, 0.6) * (1 + (light.fog ? 0.25 : 0) + (light.wet ? 0.1 : 0)));
  // the densest part of a pale mist is whiter still (map-gl.js lifts it by hazeLift there): the labels' floor counts that
  const lift = hazeLiftOf(light, c, dark), top = col.map(v => v + (255 - v) * lift);
  const ratio = alpha => labelContrastUnderHaze({ text: c.text, background: c.background, haze: rgba([...top, alpha]) });
  while (thick > 0.4 && ratio(thick) < LABEL_FLOOR) thick -= 0.01;
  return [...col, Math.round(Math.max(0.4, thick) * 1000) / 1000];
}
// The lowest contrast of a street label under the haze (its peak, where the cloud texture is densest):
// about 2:1, a label in the mist is meant to read harder than one in explored land
export const LABEL_FLOOR = 2;
// How much whiter a pale mist is where it is densest (its cloud tops), 0..1; the night mist's
export const HAZE_LIFT = 0.45, NIGHT_LIFT = 0.16;
// The fog's cloud texture varies the haze's alpha between hazeLow and 1 of its value: visible clouds
// by day; the gaps close up in fog and rain (thicker fog without a denser peak over the labels)
export const hazeLowOf = light => light.fog ? 0.8 : light.wet ? 0.66 : 0.5;

// How strongly the bus's lights and beam show (0.2 by day, 1 at night; also up in rain and fog),
// how bright the other buses' trails glow, and how dense rain or snow is drawn (0: dry)
export function lightsOf(light, s = null) {
  const W = globalThis.Weather;
  return {
    beam: Math.round(Math.max(0.2, light.night, 0.8 * light.dusk, light.wet ? 0.65 : 0, light.fog ? 0.85 : 0) * 20) / 20,
    glow: Math.round((0.55 + 0.45 * Math.max(light.night, 0.6 * light.dusk)) * 20) / 20,
    precip: light.wet ? W.rateToDensity(s?.rate) : 0,
    snow: light.wet ? s?.kind ?? 0 : 0
  };
}

// The chip's short text («8° · lett regn») and its long form for the screen reader
export function chipOf(s, now = Date.now()) {
  const W = globalThis.Weather;
  if (!s) return null;
  const short = [W.tempText(s.t), W.conditionText(s.symbol, s.rate, s.kind)].filter(Boolean).join(" · ");
  return short ? { short, long: W.chipText("deg", s, now) } : null;
}
