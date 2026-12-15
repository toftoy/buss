// The game map: MapLibre with the OpenFreeMap style the bus app's 3D view uses, repainted in a game
// palette (gamestyle.js), tilted, with low 3D houses. Unexplored land lies under a grey haze; what the
// player has ridden is cleared (fog of war, drawn on a canvas over the map, only when the map draws).
// Stops are coins, today's treasures bouncing chests. Same interface as map-leaflet.js.
import { restyleOps, COIN_MINZOOM, LIGHT } from "./gamestyle.js";
import { fogStrokes } from "./explore.js";
import { moodPalette, parseColour, luminance } from "./ambience.js";
import { createPrecip } from "./precip.js";
import { streak } from "./trails.js";

export const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const PITCH = 35, STYLE_TIMEOUT_MS = 15000, CONTEXT_LOST_MS = 5000;
const FOG_MIN_ZOOM = 10;   // Leaflet scale: further out the corridors are a few pixels wide, so no fog
// The fog canvas has one pixel per two CSS pixels: the haze is soft anyway, the browser's upscaling
// blurs its edge for free, and a phone fills 1/16 of the pixels of a 2x canvas
const FOG_SCALE = 0.5;
const LANDMARK_MINZOOM = 12;   // MapLibre zoom (one less than Leaflet's for the same scale)
const COIN_NEAR_ZOOM = 15.5;  // further out the coins are drawn smaller
const COIN_MAX = 150;          // coin markers at most (the nearest to the centre of the view)
const BOUNCE_EVERY_MS = 60000; // the chests hop at most once a minute
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const empty = () => ({ type: "FeatureCollection", features: [] });
const darkMq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export function glAvailable() {
  if (!window.maplibregl?.Map) return false;
  try {
    const c = document.createElement("canvas"), gl = c.getContext("webgl2") || c.getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();   // the probe's context is not kept (phones allow only a few)
    return !!gl;
  } catch { return false; }
}

// ---------- Sprites (drawn once on a canvas, at 2x) ----------
function sprite(size, draw) {
  const s = size * 2, c = document.createElement("canvas"); c.width = c.height = s;
  const x = c.getContext("2d"); x.scale(2, 2); draw(x, size);
  return { width: s, height: s, data: new Uint8Array(x.getImageData(0, 0, s, s).data.buffer) };
}
const landmarkSprite = () => sprite(24, (x, s) => {
  x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 2, 0, 2 * Math.PI); x.fillStyle = "#fff"; x.fill(); x.lineWidth = 2.5; x.strokeStyle = "#e0523f"; x.stroke();
  x.fillStyle = "#e0523f"; x.fillRect(8, 6, 1.6, 12); x.beginPath(); x.moveTo(9.6, 6); x.lineTo(17, 8.8); x.lineTo(9.6, 11.6); x.closePath(); x.fill();
});
const CHEST = `<svg viewBox="0 0 28 26" aria-hidden="true"><path class="lid" d="M3 11a11 7 0 0 1 22 0z" fill="#c8733a" stroke="#5b2e12" stroke-width="1.5"/>
  <path d="M3 11h22v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="#a4552a" stroke="#5b2e12" stroke-width="1.5"/><path d="M3 15h22" stroke="#5b2e12" stroke-width="1"/>
  <rect x="11.5" y="9.5" width="5" height="7" rx="1.2" fill="#ffd166" stroke="#7a5200"/></svg>`;
const CHEST_OPEN = `<svg viewBox="0 0 28 26" aria-hidden="true"><path d="M4 4l20-2 1 6H4z" fill="#c8733a" stroke="#5b2e12" stroke-width="1.5"/>
  <path d="M3 11h22v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="#a4552a" stroke="#5b2e12" stroke-width="1.5"/><ellipse cx="14" cy="11.5" rx="10" ry="2.2" fill="#3a1c0a"/></svg>`;

// Tileable value noise (3 octaves), 0..1, made once per map: the fog's cloud texture
function cloudNoise(n) {
  const out = new Float32Array(n * n);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [cells, w] of [[4, 0.45], [8, 0.27], [16, 0.16], [32, 0.12]]) {
    const g = Array.from({ length: cells * cells }, rnd), at = (i, j) => g[((j + cells) % cells) * cells + ((i + cells) % cells)];
    const sm = t => t * t * (3 - 2 * t);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const fx = x / n * cells, fy = y / n * cells, i = Math.floor(fx), j = Math.floor(fy), u = sm(fx - i), v = sm(fy - j);
      const a = at(i, j) + (at(i + 1, j) - at(i, j)) * u, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u;
      out[y * n + x] += w * (a + (b - a) * v);
    }
  }
  let lo = Infinity, hi = -Infinity; for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo || 1);
  return out;
}
// The ride's bus, seen from above: a body in the line colour with headlights, a soft beam ahead and
// red tail lights, turned to its bearing; the round line badge stays upright on top. The beam's
// strength is the map's --beam (time of day, weather): CSS only, nothing per frame.
export const litBusHtml = (b, o) => `<div class="rbus lit${o.rail ? " rail" : ""}" style="--c:${o.colour};--ct:${o.text};--r:${b.bearing ?? 0}deg">`
  + (b.bearing != null ? `<div class="arrow"><i class="beam"></i><i class="body"><i class="hl"></i><i class="hl r"></i><i class="tl"></i><i class="tl r"></i></i></div>` : "")
  + `<div class="b">${esc(o.line)}</div>${o.withMe ? `<span class="you" title="Du"></span>` : ""}</div>`;

// The other buses' trails: a ribbon along the smoothed curve (trails.js streak) that tapers from `w` px
// at the head to nothing at the tail, filled in one go (no dots where the steps join)
const TRAIL_PILL_ZOOM = 15;   // MapLibre zoom where a trail's head shows its line number
export function ribbon(pts, w) {
  let len = 0; const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const left = [], right = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const h = w / 2 * (0.12 + 0.88 * (len ? at[i] / len : 1)) ** 0.8, nx = -dy / L * h, ny = dx / L * h;
    left.push([pts[i][0] + nx, pts[i][1] + ny]); right.push([pts[i][0] - nx, pts[i][1] - ny]);
  }
  const path = new Path2D(), e = pts.at(-1), [hx, hy] = [left.at(-1)[0] - e[0], left.at(-1)[1] - e[1]];
  path.moveTo(left[0][0], left[0][1]);
  for (const q of left) path.lineTo(q[0], q[1]);
  path.arc(e[0], e[1], Math.hypot(hx, hy), Math.atan2(hy, hx), Math.atan2(hy, hx) - Math.PI, true);   // a round head
  for (let i = right.length - 1; i >= 0; i--) path.lineTo(right[i][0], right[i][1]);
  path.closePath();
  return path;
}

export function createGlMap(el, { centre, zoom, controls, onFail, canBounce = () => true }) {
  const ml = window.maplibregl;
  const map = new ml.Map({
    container: el, style: STYLE_URL, center: [centre[1], centre[0]], zoom: zoom - 1, pitch: PITCH, maxPitch: 60,
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),   // a 3x phone screen costs a lot to fill; 2x looks the same
    attributionControl: { compact: true }, fadeDuration: 0,
    locale: { "Marker.Title": "Kartmerke", "AttributionControl.ToggleAttribution": "Vis eller skjul kilder", "Map.Title": "Kart" }
  });
  const listeners = [];
  const emit = (...a) => listeners.forEach(f => f(...a));
  // Give up on the game map (the page then uses the plain one) only when the style itself cannot be
  // fetched or parsed, or WebGL is lost for good. A missing tile, glyph or sprite is not a reason.
  let loaded = false, failed = false, dark = !!darkMq?.matches;
  const fail = why => { if (failed) return; failed = true; clearTimeout(timer); clearTimeout(lostTimer); console.warn("Spillkart:", why); onFail?.(); };
  const timer = setTimeout(() => { if (!loaded) fail("the style did not load"); }, STYLE_TIMEOUT_MS);
  map.on("error", e => { if (!loaded && !e?.tile && !e?.sourceId && !e?.source) fail(e?.error?.message || "style error"); });
  let lostTimer = null;
  map.getCanvas().addEventListener("webglcontextlost", () => { clearTimeout(lostTimer); lostTimer = setTimeout(() => fail("WebGL context lost"), CONTEXT_LOST_MS); });
  map.getCanvas().addEventListener("webglcontextrestored", () => { clearTimeout(lostTimer); fogSig = null; drawFog(); });
  map.on("dragstart", () => emit("drag"));
  map.on("zoomstart", e => { if (e.originalEvent) emit("zoom"); });   // only the player's own zoom (pinch, wheel, double tap)

  // ---------- Sources and layers (kept until the style has loaded) ----------
  const data = { stretches: empty(), ride: empty(), landmarks: empty() };
  const setData = (name, fc) => { data[name] = fc; if (loaded) map.getSource(name)?.setData(fc); };
  let rideColour = "#1f7a4d", rideCasing = "#fff";
  const accent = () => dark ? "#4cc28a" : "#1f7a4d";
  // The mood (ambience.js): the light step and weather now; the palette follows it and the UI theme
  let light = { night: 0, dusk: 0, overcast: 0, wet: false, fog: false, snow: false, key: "day" }, lights = { beam: 0.2, glow: 0.55, precip: 0, snow: 0 };
  let pal = moodPalette(light, dark);
  function restyle() {
    pal = moodPalette(light, dark);
    for (const o of restyleOps(map.getStyle().layers, dark, pal)) {
      try { if (o.kind === "layout") map.setLayoutProperty(o.id, o.prop, o.value); else if (o.kind === "zoom") { const l = map.getLayer(o.id); map.setLayerZoomRange(o.id, o.min ?? l?.minzoom ?? 0, o.max ?? l?.maxzoom ?? 24); } else map.setPaintProperty(o.id, o.prop, o.value); } catch {}
    }
    if (map.getLayer("stretches")) map.setPaintProperty("stretches", "line-color", accent());
    try { map.setLight(LIGHT); } catch {}
  }
  // At style load, before any tile is drawn: the unpainted liberty style never shows
  map.on("style.load", () => {
    if (loaded) return;
    loaded = true; clearTimeout(timer);
    restyle();
    map.addImage("landmark", landmarkSprite(), { pixelRatio: 2 });
    for (const k of Object.keys(data)) map.addSource(k, { type: "geojson", data: data[k] });
    map.addLayer({ id: "stretches", type: "line", source: "stretches", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": accent(), "line-opacity": ["case", [">", ["get", "n"], 0], 0.8, 0.3],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.5, 16, ["+", 2, ["min", 6, ["get", "n"]]]] } });
    map.addLayer({ id: "ride-casing", type: "line", source: "ride", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": rideCasing, "line-width": 12, "line-opacity": 0.9 } });
    map.addLayer({ id: "ride-ridden", type: "line", source: "ride", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": rideColour, "line-width": 8 } });
    map.addLayer({ id: "landmarks", type: "symbol", source: "landmarks", minzoom: LANDMARK_MINZOOM,
      layout: { "icon-image": "landmark", "icon-allow-overlap": true, "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 16, 1] },
      paint: { "icon-opacity": ["case", ["get", "got"], 1, 0.55] } });
    for (const id of ["landmarks"]) {
      map.on("click", id, e => {
        const f = e.features?.[0]; if (!f) return;
        popup([...f.geometry.coordinates], `<b>${esc(f.properties.name)}</b><br><span class="muted">${f.properties.got ? "Landemerke · i samlingen" : "Landemerke · sett"}</span>`);
      });
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
    }
    emit("view", view());
    placeCoins(); drawFog();
  });
  let pop = null;
  const popup = (lngLat, html) => { pop?.remove(); pop = new ml.Popup({ closeButton: false, offset: 14, className: "gamepop" }).setLngLat(lngLat).setHTML(html).addTo(map); };
  const onTheme = () => { dark = !!darkMq?.matches; if (loaded) restyle(); else pal = moodPalette(light, dark); fogSig = null; drawFog(); };
  darkMq?.addEventListener?.("change", onTheme);

  // ---------- Fog of war ----------
  // A canvas over the map canvas (under the markers): grey haze, with the explored corridors cut out
  // (destination-out), soft at the edge. Redrawn on MapLibre's render event when the camera or the
  // explored area changed, and when the area changes; never on a timer of its own.
  // The haze is a cloud texture (value noise, made once; tinted again only when the mood changes),
  // fixed to the ground as the map pans, its alpha between pal.hazeLow and 1 of the haze's
  const NOISE = 256, noise = cloudNoise(NOISE);
  let hazeTile = null, hazeTileKey = null;
  function hazePattern() {
    const key = pal.haze + "|" + pal.hazeLow + "|" + pal.hazeLift;
    if (key !== hazeTileKey) {
      hazeTileKey = key;
      const [r, g, b] = parseColour(pal.haze), t = document.createElement("canvas"); t.width = t.height = NOISE;
      const x = t.getContext("2d"), img = x.createImageData(NOISE, NOISE), lo = pal.hazeLow;
      // a pale mist is whiter where it is densest (cloud tops), a dark one stays its colour
      const lift = pal.hazeLift || 0;
      for (let i = 0; i < noise.length; i++) {
        const k = i * 4, n = noise[i], w = lift * n;
        img.data[k] = r + (255 - r) * w; img.data[k + 1] = g + (255 - g) * w; img.data[k + 2] = b + (255 - b) * w; img.data[k + 3] = Math.round(255 * (lo + (1 - lo) * n));
      }
      x.putImageData(img, 0, 0);
      hazeTile = fx.createPattern(t, "repeat");
    }
    return hazeTile;
  }
  const fog = document.createElement("canvas");
  fog.className = "jakt-fog"; fog.setAttribute("aria-hidden", "true");
  // Above the fog: the route ahead of the ride (it leads into unexplored land, so it must not be hazed).
  // Coins, chests and the ride's markers are HTML markers, above both.
  const top = document.createElement("canvas");
  top.className = "jakt-fog jakt-top"; top.setAttribute("aria-hidden", "true");
  // Rain and snow (precip.js), over the fog and under the markers
  const rain = document.createElement("canvas");
  rain.className = "jakt-fog jakt-rain"; rain.setAttribute("aria-hidden", "true");
  map.getCanvas().after(fog, top, rain);
  const precip = createPrecip(rain, el);
  const fx = fog.getContext("2d"), tx = top.getContext("2d");
  let ahead = null;   // [[lat, lon], …] or null
  // The player sees the land around them: a soft clearing in the fog at the blue dot and at the ride's
  // bus (only drawn, never stored as explored)
  const vision = { me: null, bus: null };
  const VISION_M = 140;
  let explore = { lines: [], dots: [] }, extra = { lines: [], dots: [] }, fogVersion = 0, fogSig = null;
  const stats = { draws: 0, ms: 0, lastMs: 0, points: 0 };
  // The other buses' trails (trails.js trailFeatures) on the top canvas, above the fog: the life the ride
  // passes shows in unexplored land too. Brighter at night; a dark edge by day so the pale colours read.
  let trails = null, trailHeads = [];
  function drawTrails(project, tpr) {
    trailHeads = [];
    if (!trails?.heads.features.length) return;
    const g = lights.glow, day = Math.max(0, 1 - light.night), z = map.getZoom();
    tx.setTransform(tpr, 0, 0, tpr, 0, 0); tx.lineJoin = "round";
    // on screen, or not far off it: a point behind the camera (a tilted map) or far away would draw nonsense
    const W = tx.canvas.width / tpr, H = tx.canvas.height / tpr, M = 2 * Math.max(W, H);
    const runs = [];
    for (const f of trails.lines.features) {
      let run = [];
      for (const [lo, la] of f.geometry.coordinates) {
        const p = project(la, lo);
        if (p[2] > 0 && p[0] > -M && p[0] < W + M && p[1] > -M && p[1] < H + M) run.push(p);
        else { if (run.length >= 2) runs.push([f, run]); run = []; }
      }
      if (run.length >= 2) runs.push([f, run]);
    }
    for (const [f, run] of runs) {
      const pts = streak(run);
      const { c, a0, a1 } = f.properties, [r, gg, b] = parseColour(c);
      const tail = pts[0], head = pts.at(-1);
      const grad = (k, col = [r, gg, b]) => {   // fades towards the tail
        const q = tx.createLinearGradient(tail[0], tail[1], head[0], head[1]);
        q.addColorStop(0, `rgba(${col},${a0 * k})`); q.addColorStop(1, `rgba(${col},${a1 * k})`);
        return q;
      };
      // a soft glow (wider at night), the line-coloured body with a light shadow by day, a white core
      tx.fillStyle = grad(0.16 + 0.22 * g); tx.fill(ribbon(pts, 6 + 6 * g));
      if (day > 0) { tx.shadowColor = `rgba(20,28,40,${0.3 * day})`; tx.shadowBlur = 3 * tpr; tx.shadowOffsetY = 1 * tpr; }
      tx.fillStyle = grad(1); tx.fill(ribbon(pts, 5));
      tx.shadowColor = "transparent"; tx.shadowBlur = 0; tx.shadowOffsetY = 0;
      tx.fillStyle = grad(0.95, day > 0.5 ? [255, 255, 255] : [Math.round(r + (255 - r) * 0.6), Math.round(gg + (255 - gg) * 0.6), Math.round(b + (255 - b) * 0.6)]);
      tx.fill(ribbon(pts, 2));
    }
    // the heads: a glow, and zoomed in a small bus pill with the line number (a glowing dot further out)
    tx.font = "700 11px system-ui, -apple-system, 'Segoe UI', sans-serif"; tx.textAlign = "center"; tx.textBaseline = "middle";
    for (const f of trails.heads.features) {
      const [lo, la] = f.geometry.coordinates, [x, y, w] = project(la, lo), { c, line } = f.properties;
      if (!(w > 0)) continue;
      trailHeads.push({ x, y, f });
      const R = 12 + 6 * g, halo = tx.createRadialGradient(x, y, 0, x, y, R);
      const [hr, hg, hb] = parseColour(c);
      halo.addColorStop(0, c); halo.addColorStop(1, `rgba(${hr},${hg},${hb},0)`);   // no grey fringe
      tx.globalAlpha = 0.35 + 0.4 * g; tx.fillStyle = halo; tx.beginPath(); tx.arc(x, y, R, 0, 2 * Math.PI); tx.fill(); tx.globalAlpha = 1;
      if (z >= TRAIL_PILL_ZOOM) {
        const text = String(line ?? ""), w = Math.max(18, tx.measureText(text).width + 10), h = 16;
        if (day > 0) { tx.shadowColor = `rgba(20,28,40,${0.35 * day})`; tx.shadowBlur = 3 * tpr; tx.shadowOffsetY = 1 * tpr; }
        tx.beginPath(); tx.roundRect(x - w / 2, y - h / 2, w, h, h / 2); tx.fillStyle = c; tx.fill();
        tx.shadowColor = "transparent"; tx.shadowBlur = 0; tx.shadowOffsetY = 0;
        tx.lineWidth = 1.5; tx.strokeStyle = "#fff"; tx.stroke();
        tx.fillStyle = luminance(c) > 0.45 ? "#1d2430" : "#fff"; tx.fillText(text, x, y + 0.5);
      } else {
        tx.beginPath(); tx.arc(x, y, 4, 0, 2 * Math.PI); tx.fillStyle = c; tx.fill();
        tx.lineWidth = 1.5; tx.strokeStyle = "#fff"; tx.stroke();
      }
    }
    tx.globalAlpha = 1;
  }
  // Tapping a trail's head (the canvas lets taps through to the map): «Linje 3 mot Sentrum»
  const headAt = pt => trailHeads.find(h => (h.x - pt.x) ** 2 + (h.y - pt.y) ** 2 <= 16 * 16);
  map.on("click", e => {
    const h = headAt(e.point); if (!h) return;
    popup([...h.f.geometry.coordinates], `<b>Linje ${esc(h.f.properties.line)}</b>${h.f.properties.dest ? ` mot ${esc(h.f.properties.dest)}` : ""}`);
  });
  function radiusRows(W, H) {
    // metres per CSS px down the screen (a pitched map shows more metres per px towards the top):
    // geometric mean of the across and the along direction at each of 9 heights
    const rows = [];
    for (let k = 0; k <= 8; k++) {
      const y = H * k / 8, a = map.unproject([W / 2, y]), b = map.unproject([W / 2 + 40, y]), c = map.unproject([W / 2, Math.max(0, y - 40)]);
      const across = a.distanceTo(b) / 40, along = y >= 40 ? a.distanceTo(c) / 40 : across;
      rows.push({ y, mpp: Math.sqrt(Math.max(1e-6, across) * Math.max(1e-6, along)) });
    }
    return rows;
  }
  function drawFog() {
    if (!loaded) return;
    const cv = map.getCanvas(), W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    const c = map.getCenter(), sig = [c.lng, c.lat, map.getZoom(), map.getBearing(), map.getPitch(), W, H, fogVersion, dark, light.key].join();
    if (sig === fogSig) return;
    fogSig = sig;
    // Mercator → screen with the camera's pixel matrix (what map.project does, minus its object
    // churn; MapLibre is pinned at 4.7.1); map.project if that internal is ever missing
    const tr = map.transform, m = tr?.pixelMatrix, ws = tr?.worldSize, D = Math.PI / 180;
    const project = m?.length === 16 && ws > 0 ? (lat, lon) => {
      const x = (lon + 180) / 360 * ws, y = (0.5 - Math.log(Math.tan(Math.PI / 4 + lat * D / 2)) / (2 * Math.PI)) * ws;
      const w = m[3] * x + m[7] * y + m[15];
      return [(m[0] * x + m[4] * y + m[12]) / w, (m[1] * x + m[5] * y + m[13]) / w, w];   // w <= 0: behind the camera
    } : (lat, lon) => { const p = map.project([lon, lat]); return [p.x, p.y, 1]; };
    const t0 = performance.now();
    // the route ahead, crisp (full resolution), dotted in the line colour
    const tw = cv.width, th = cv.height, tpr = tw / W;
    if (top.width !== tw || top.height !== th) { top.width = tw; top.height = th; top.style.width = W + "px"; top.style.height = H + "px"; }
    tx.setTransform(1, 0, 0, 1, 0, 0); tx.clearRect(0, 0, tw, th);
    drawTrails(project, tpr);
    if (ahead?.length >= 2) {
      tx.setTransform(tpr, 0, 0, tpr, 0, 0);
      tx.beginPath(); for (const [la, lo] of ahead) { const p = project(la, lo); tx.lineTo(p[0], p[1]); }
      tx.lineCap = "round"; tx.lineJoin = "round"; tx.setLineDash([0.1, 10]);
      tx.lineWidth = 7; tx.strokeStyle = dark ? "rgba(0,0,0,.55)" : "rgba(255,255,255,.9)"; tx.stroke();   // a halo so the dots read on any colour
      tx.lineWidth = 4.5; tx.strokeStyle = rideColour; tx.stroke(); tx.setLineDash([]);
    }
    const pr = FOG_SCALE, fw = Math.ceil(W * pr), fh = Math.ceil(H * pr);
    if (fog.width !== fw || fog.height !== fh) { fog.width = fw; fog.height = fh; fog.style.width = fw / pr + "px"; fog.style.height = fh / pr + "px"; }
    fx.setTransform(1, 0, 0, 1, 0, 0);
    fx.globalCompositeOperation = "source-over"; fx.globalAlpha = 1;
    fx.clearRect(0, 0, fog.width, fog.height);
    if (map.getZoom() + 1 < FOG_MIN_ZOOM) { stats.draws++; return; }   // zoomed far out: no fog
    const pat = hazePattern(), ws0 = tr?.worldSize || 512, S = 2 * NOISE;   // one tile = 512 fog px = 1024 CSS px
    const ox = -((c.lng + 180) / 360 * ws0) * pr + fw / 2, oy = -((0.5 - Math.log(Math.tan(Math.PI / 4 + c.lat * D / 2)) / (2 * Math.PI)) * ws0) * pr + fh / 2;
    try { pat.setTransform(new DOMMatrix([2, 0, 0, 2, ((ox % S) + S) % S, ((oy % S) + S) % S])); } catch {}
    fx.globalAlpha = parseColour(pal.haze)[3]; fx.fillStyle = pat; fx.fillRect(0, 0, fog.width, fog.height); fx.globalAlpha = 1;
    fx.setTransform(pr, 0, 0, pr, 0, 0);
    fx.globalCompositeOperation = "destination-out";
    const rows = radiusRows(W, H);
    const radiusAt = (y, m) => {
      if (y <= 0) return m / rows[0].mpp;
      if (y >= H) return m / rows[8].mpp;
      const k = Math.min(7, Math.floor(y / H * 8)), f = (y - rows[k].y) / (rows[k + 1].y - rows[k].y);
      return m / (rows[k].mpp + (rows[k + 1].mpp - rows[k].mpp) * f);
    };
    const b = map.getBounds(), vb = { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() };
    const { buckets, points } = fogStrokes([...explore.lines, ...extra.lines], [...explore.dots, ...extra.dots], project, radiusAt, vb);
    fx.lineCap = "round"; fx.lineJoin = "round";
    const paths = buckets.map(bk => {
      const p = new Path2D();
      for (let i = 0; i < bk.segs.length; i += 4) { p.moveTo(bk.segs[i], bk.segs[i + 1]); p.lineTo(bk.segs[i + 2], bk.segs[i + 3]); }
      for (let i = 0; i < bk.dots.length; i += 2) { p.moveTo(bk.dots[i], bk.dots[i + 1]); p.lineTo(bk.dots[i] + 0.01, bk.dots[i + 1]); }   // a round cap = a disc
      return { r: bk.r, p };
    });
    for (const [k, a] of [[1.7, 0.12], [1.4, 0.25], [1.18, 0.45], [1, 1]]) {   // a feathered edge: wider, fainter passes first (and the upscaling)
      fx.globalAlpha = a;
      for (const { r, p } of paths) { fx.lineWidth = 2 * r * k; fx.stroke(p); }
    }
    for (const v of [vision.me, vision.bus]) {
      if (!v) continue;
      const [x, y, w] = project(v.lat, v.lon), r = radiusAt(y, VISION_M);
      if (!(w > 0) || x < -r || y < -r || x > W + r || y > H + r) continue;
      const g = fx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(0,0,0,1)"); g.addColorStop(0.45, "rgba(0,0,0,0.95)"); g.addColorStop(1, "rgba(0,0,0,0)");
      fx.globalAlpha = 1; fx.fillStyle = g; fx.beginPath(); fx.arc(x, y, r, 0, 2 * Math.PI); fx.fill();
    }
    const ms = performance.now() - t0;
    stats.draws++; stats.ms += ms; stats.lastMs = ms; stats.points = points;
  }
  map.on("render", drawFog);

  // ---------- Markers (HTML, a handful: the player, the bus, the ride's stops, today's chests) ----------
  const marker = (html, cls = "", opts = { anchor: "center" }) => { const e = document.createElement("div"); e.className = cls; e.innerHTML = html; return new ml.Marker({ element: e, ...opts }); };
  const meMarker = marker("", "medot");
  let meShown = false, meHeading = null, mePulseAt = -Infinity;
  const meTurn = () => { const e = meMarker.getElement(); e.classList.toggle("hd", meHeading != null); if (meHeading != null) e.style.setProperty("--hd", `${meHeading - map.getBearing()}deg`); };
  map.on("rotate", meTurn);
  let busMarker = null, busKey = null, busBearing = null;
  const busTurn = () => { const r = busMarker?.getElement().querySelector(".rbus"); if (r && busBearing != null) r.style.setProperty("--r", `${busBearing - map.getBearing()}deg`); };
  map.on("rotate", busTurn);
  const stopMarkers = new Map();
  const chests = new Map();   // id → { m, opened }
  // The chests hop three times (3 × 1.1 s) when the player has moved the map, at most once a minute
  // and never while the map follows the bus; otherwise they stand still
  let bounce = false, lastBounce = -Infinity, bounceTimer = null;
  map.on("moveend", e => {
    emit("view", view()); placeCoins();
    if (!e.originalEvent || !canBounce() || performance.now() - lastBounce < BOUNCE_EVERY_MS) return;
    lastBounce = performance.now(); bounce = !bounce;
    el.classList.toggle("bounce-a", bounce); el.classList.toggle("bounce-b", !bounce);
    clearTimeout(bounceTimer); bounceTimer = setTimeout(() => el.classList.remove("bounce-a", "bounce-b"), 3500);
  });
  // A marker the keyboard can reach: Enter or Space does what a tap does
  const pressable = (e, label, fn) => {
    e.setAttribute("role", "button"); e.tabIndex = 0; e.setAttribute("aria-label", label);
    e.addEventListener("click", ev => { ev.stopPropagation(); fn(); });
    e.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); fn(); } });
  };

  // ---------- Coins: HTML markers above the fog, for the stops in view when zoomed in ----------
  let coinData = [];
  const coins = new Map();   // id → { m, coin }
  const COIN_TEXT = { "coin-grey": "ikke samlet ennå", "coin-common": "kortet er ditt", "coin-uncommon": "kortet er ditt (uvanlig)", "coin-rare": "kortet er ditt (sjelden)" };
  function placeCoins() {
    const want = new Map();
    el.classList.toggle("coins-far", loaded && map.getZoom() < COIN_NEAR_ZOOM);
    if (loaded && map.getZoom() >= COIN_MINZOOM) {
      const b = map.getBounds(), padLat = (b.getNorth() - b.getSouth()) * 0.15, padLon = (b.getEast() - b.getWest()) * 0.15, c = map.getCenter();
      const inside = coinData.filter(f => { const [lo, la] = f.geometry.coordinates; return la >= b.getSouth() - padLat && la <= b.getNorth() + padLat && lo >= b.getWest() - padLon && lo <= b.getEast() + padLon; });
      const d = f => (f.geometry.coordinates[0] - c.lng) ** 2 * 0.25 + (f.geometry.coordinates[1] - c.lat) ** 2;
      for (const f of inside.sort((x, y) => d(x) - d(y)).slice(0, COIN_MAX)) want.set(f.properties.id, f);
    }
    for (const [id, c] of coins) if (want.get(id)?.properties.coin !== c.coin) { c.m.remove(); coins.delete(id); }
    for (const [id, f] of want) if (!coins.has(id)) {
      const { name, coin } = f.properties, m = marker(`<span class="more" aria-hidden="true"></span>`, `coin ${coin}`, { anchor: "bottom" }).setLngLat(f.geometry.coordinates).addTo(map), e = m.getElement();
      e.style.zIndex = String(f.properties.rank); e.dataset.id = id;   // gold over grey
      pressable(e, `${name}: ${COIN_TEXT[coin]}`, () => e.dataset.more ? map.easeTo({ center: f.geometry.coordinates, zoom: Math.min(map.getZoom() + 1.5, 19), duration: 500 }) : popup(f.geometry.coordinates, `<b>${esc(name)}</b><br><span class="muted">${coin === "coin-grey" ? "Ta bussen forbi for å få kortet" : "Kortet er ditt"}</span>`));   // after addTo, which sets its own label
      coins.set(id, { m, coin });
    }
    declutterCoins();
  }
  // Signs that would overlap on screen (a station's many quays) fold into one: the gold, then the
  // lowest id, stays and shows «+N»; pressing it zooms in until they part. Stable while panning.
  function declutterCoins() {
    const far = el.classList.contains("coins-far"), gap = far ? 14 : 22;
    const list = [...coins.entries()].map(([id, c]) => { const q = map.project(c.m.getLngLat()); return { id, c, x: q.x, y: q.y, rank: +c.m.getElement().style.zIndex || 0, more: 0 }; })
      .sort((a, b) => b.rank - a.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const kept = [];
    for (const s of list) {
      const host = kept.find(k => Math.abs(k.x - s.x) < gap && Math.abs(k.y - s.y) < gap);
      if (host) { host.more++; s.c.m.getElement().classList.add("tucked"); }
      else { kept.push(s); s.c.m.getElement().classList.remove("tucked"); }
    }
    for (const k of kept) {
      const e = k.c.m.getElement();
      if (k.more) e.dataset.more = e.firstElementChild.textContent = `+${k.more}`; else delete e.dataset.more;
    }
  }
  const setAhead = pts => { const next = pts?.length >= 2 ? pts : null; if (next || ahead) { ahead = next; fogVersion++; drawFog(); } };

  // ---------- Controls: north up (shown when the map is turned) ----------
  let north = null;
  if (controls) {
    north = document.createElement("button");
    north.type = "button"; north.className = "mapbtn north"; north.hidden = true; north.title = "Nord opp"; north.setAttribute("aria-label", "Nord opp");
    north.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l5 9h-10z" fill="#e0523f"/><path d="M12 21l-5-9h10z" fill="currentColor" opacity=".45"/></svg>`;
    north.onclick = () => map.easeTo({ bearing: 0, duration: 400 });
    controls.append(north);
    const turn = () => { north.hidden = Math.abs(map.getBearing()) < 1; north.firstElementChild.style.transform = `rotate(${-map.getBearing()}deg)`; };
    map.on("rotate", turn);
  }
  const W = () => map.getCanvas().clientWidth, H = () => map.getCanvas().clientHeight;
  const inView = (p, pad) => { const q = map.project([p.lon, p.lat]); return q.x >= pad * W() && q.x <= (1 - pad) * W() && q.y >= pad * H() && q.y <= (1 - pad) * H(); };
  const view = () => { const b = map.getBounds(); return { zoom: map.getZoom() + 1, bounds: { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() } }; };

  return {
    kind: "gl", map, fogStats: stats,
    on(_, fn) { listeners.push(fn); },
    project: p => { const q = map.project([p.lon, p.lat]); return [q.x, q.y]; },
    getZoom: () => map.getZoom() + 1,
    setView: (p, z) => map.jumpTo({ center: [p.lon, p.lat], zoom: z - 1 }),
    setMe(p) {
      const v = p ? { lat: p.lat, lon: p.lon } : null;
      if (v?.lat !== vision.me?.lat || v?.lon !== vision.me?.lon) { vision.me = v; fogVersion++; drawFog(); }
      if (p) {
        meMarker.setLngLat([p.lon, p.lat]); if (!meShown) { meMarker.addTo(map); meShown = true; }
        meHeading = Number.isFinite(p.heading) ? p.heading : null; meTurn();
        // the halo pulses a few times (CSS, finite) after a fix, at most every 10 s
        const e = meMarker.getElement();
        if (performance.now() - mePulseAt > 10000) { mePulseAt = performance.now(); e.classList.remove("pulse"); void e.offsetWidth; e.classList.add("pulse"); }
      }
      else if (meShown) { meMarker.remove(); meShown = false; }
    },
    setMeStale(stale) { meMarker.getElement().classList.toggle("stale", !!stale); },   // no fresh fix: grey
    setBus(b, o) {
      const v = b ? { lat: b.lat, lon: b.lon } : null;
      if (v?.lat !== vision.bus?.lat || v?.lon !== vision.bus?.lon) { vision.bus = v; fogVersion++; drawFog(); }
      if (!b) { busMarker?.remove(); busMarker = null; busKey = null; return; }
      if (!busMarker) busMarker = marker("").setLngLat([b.lon, b.lat]).addTo(map);
      const key = [o.line, o.colour, b.bearing, o.withMe].join("|");
      if (key !== busKey) { busMarker.getElement().innerHTML = litBusHtml(b, o); busKey = key; busBearing = b.bearing; busTurn(); }
      busMarker.setLngLat([b.lon, b.lat]);
    },
    setRideLines({ ahead: aheadPts, ridden, colour, casing }) {
      if (colour !== rideColour || casing !== rideCasing) {
        rideColour = colour; rideCasing = casing;
        if (loaded) { map.setPaintProperty("ride-ridden", "line-color", colour); map.setPaintProperty("ride-casing", "line-color", casing); }
      }
      const f = (kind, pts) => pts?.length >= 2 ? [{ type: "Feature", properties: { kind }, geometry: { type: "LineString", coordinates: pts.map(([la, lo]) => [lo, la]) } }] : [];
      setData("ride", { type: "FeatureCollection", features: f("ridden", ridden) });
      setAhead(aheadPts);
    },
    setRideStops(list) {
      const want = new Map(list.map(s => [s.key, s]));
      for (const [k, m] of stopMarkers) if (!want.has(k)) { m.remove(); stopMarkers.delete(k); }
      for (const [k, s] of want) if (!stopMarkers.has(k)) {
        const m = marker(`<span class="rstop ${s.cls}"${s.title ? ` title="${esc(s.title)}"` : ""}>${s.text || ""}</span>${s.tip ? `<span class="nexttip gltip">${esc(s.tip)}</span>` : ""}`, "glstop");
        stopMarkers.set(k, m.setLngLat([s.lon, s.lat]).addTo(map));
      }
    },
    clearRide() { setData("ride", empty()); setAhead(null); if (vision.bus) { vision.bus = null; fogVersion++; drawFog(); } for (const m of stopMarkers.values()) m.remove(); stopMarkers.clear(); busMarker?.remove(); busMarker = null; busKey = null; },
    // Keep the bus centred and the next stop in view: zoom out only as far as needed, never in
    follow(at, nx) {
      if (nx && !inView(nx, 0.15)) {
        map.jumpTo({ center: [at.lon, at.lat] });
        for (let z = map.getZoom(); !inView(nx, 0.15) && z > 8; ) { z -= 0.25; map.jumpTo({ zoom: z }); }
      } else map.easeTo({ center: [at.lon, at.lat], duration: 600 });
    },
    // Chests: closed until found today, then open and faded
    setTreasures(list) {
      const want = new Map(list.map(t => [t.id, t]));
      for (const [id, c] of chests) if (!want.has(id) || want.get(id).opened !== c.opened) { c.m.remove(); chests.delete(id); }
      for (const [id, t] of want) if (!chests.has(id)) {
        const m = marker(`<span class="ch-b">${t.opened ? CHEST_OPEN : CHEST}</span>`, `chest${t.opened ? " open" : ""}`, { anchor: "bottom", offset: [17, 1] });   // stands beside its stop's sign
        m.setLngLat([t.lon, t.lat]).addTo(map);
        const e = m.getElement(), label = `${t.opened ? "Funnet i dag" : "Skatt"}: ${t.item} ved ${t.name}`;
        e.title = label;
        pressable(e, label, () => popup([t.lon, t.lat], `<b>${esc(t.opened ? "Funnet i dag" : "Skatt")}</b><br>${esc(t.item)} ved ${esc(t.name)}`));
        chests.set(id, { m, opened: t.opened });
      }
    },
    setStretches(lines) {
      setData("stretches", { type: "FeatureCollection", features: lines.map(l => ({ type: "Feature", properties: { n: l.n }, geometry: { type: "LineString", coordinates: l.coords.map(([la, lo]) => [lo, la]) } })) });
    },
    // base: the stored rides' explored area; live: what the current ride adds (until it is stored)
    setExplore(base, live) {
      if (base) explore = base;
      if (live) extra = live;
      fogVersion++; drawFog();
    },
    setCoins(features) { coinData = features; placeCoins(); },
    setLandmarks(features) { setData("landmarks", { type: "FeatureCollection", features }); },
    // The other buses' trails (trails.js trailFeatures), or null to clear them
    setTrails(t) { if (!t && !trails) return; trails = t?.heads.features.length ? t : null; fogVersion++; drawFog(); },
    // The mood: light (ambience.js lightOf) and lights (lightsOf). Repaints only when the light step
    // changes; the bus's beam and the trails' glow follow through CSS variables and paint.
    setAmbience(l, ls) {
      if (ls.precip !== lights.precip || ls.snow !== lights.snow || l.night !== light.night) precip.set(ls.precip, ls.snow, l.night); else precip.check();
      const changed = l.key !== light.key || ls.beam !== lights.beam || ls.glow !== lights.glow;
      light = l; lights = ls;
      if (!changed) return;
      el.style.setProperty("--beam", ls.beam); el.style.setProperty("--night", l.night);
      el.dataset.mood = l.night >= 0.7 ? "night" : l.dusk >= 0.4 || l.night > 0 ? "dusk" : "day";
      if (loaded) restyle(); else pal = moodPalette(light, dark);
      fogSig = null; drawFog(); map.triggerRepaint();
    },
    ambience: () => ({ light, lights, palette: pal, precip: precip.stats, raining: precip.running }),   // for tests
    trailHeads: () => trailHeads.map(h => ({ x: h.x, y: h.y, line: h.f.properties.line })),               // for tests
    destroy() { precip.destroy(); clearTimeout(timer); clearTimeout(lostTimer); clearTimeout(bounceTimer); failed = true; darkMq?.removeEventListener?.("change", onTheme); north?.remove(); el.classList.remove("bounce-a", "bounce-b"); try { map.remove(); } catch {} }
  };
}
