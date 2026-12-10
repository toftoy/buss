// The game map: MapLibre with the OpenFreeMap style the bus app's 3D view uses, repainted in a game
// palette (gamestyle.js), tilted, with low 3D houses. Unexplored land lies under a grey haze; what the
// player has ridden is cleared (fog of war, drawn on a canvas over the map, only when the map draws).
// Stops are coins, today's treasures bouncing chests. Same interface as map-leaflet.js.
import { restyleOps, PALETTE } from "./gamestyle.js";
import { fogStrokes } from "./explore.js";
import { busHtml } from "./map-leaflet.js";

export const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const PITCH = 35, LOAD_TIMEOUT_MS = 20000;
// The fog canvas has one pixel per two CSS pixels: the haze is soft anyway, the browser's upscaling
// blurs its edge for free, and a phone fills 1/16 of the pixels of a 2x canvas
const FOG_SCALE = 0.5;
const COIN_MINZOOM = 14, LANDMARK_MINZOOM = 12;   // MapLibre zoom (one less than Leaflet's for the same scale)
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const empty = () => ({ type: "FeatureCollection", features: [] });
const darkMq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export function glAvailable() {
  if (!window.maplibregl?.Map) return false;
  try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; }
}

// ---------- Sprites (drawn once on a canvas, at 2x) ----------
function sprite(size, draw) {
  const s = size * 2, c = document.createElement("canvas"); c.width = c.height = s;
  const x = c.getContext("2d"); x.scale(2, 2); draw(x, size);
  return { width: s, height: s, data: new Uint8Array(x.getImageData(0, 0, s, s).data.buffer) };
}
const COINS = {
  "coin-grey": ["#f1f3f1", "#a5ada9", "#7c8580"], "coin-common": ["#fff3b0", "#e9ad12", "#a9740a"],
  "coin-uncommon": ["#fff3b0", "#e9ad12", "#1f9d55"], "coin-rare": ["#fff3b0", "#e9ad12", "#8b3fe0"]
};
function coinSprite([hi, lo, rim], rare) {
  return sprite(24, (x, s) => {
    const g = x.createRadialGradient(s * 0.38, s * 0.34, 1, s / 2, s / 2, s / 2);
    g.addColorStop(0, hi); g.addColorStop(1, lo);
    x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 2, 0, 2 * Math.PI); x.fillStyle = g; x.fill();
    x.lineWidth = rare ? 3 : 2; x.strokeStyle = rim; x.stroke();
    x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 6, 0, 2 * Math.PI); x.lineWidth = 1.2; x.strokeStyle = "rgba(255,255,255,.6)"; x.stroke();
    if (rare) {   // a star for a rare card
      x.beginPath();
      for (let i = 0; i < 10; i++) { const r = i % 2 ? 2.2 : 5, a = -Math.PI / 2 + i * Math.PI / 5; x.lineTo(s / 2 + r * Math.cos(a), s / 2 + r * Math.sin(a)); }
      x.closePath(); x.fillStyle = rim; x.fill();
    }
  });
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

export function createGlMap(el, { centre, zoom, controls, onFail }) {
  const ml = window.maplibregl;
  const map = new ml.Map({
    container: el, style: STYLE_URL, center: [centre[1], centre[0]], zoom: zoom - 1, pitch: PITCH, maxPitch: 60,
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),   // a 3x phone screen costs a lot to fill; 2x looks the same
    attributionControl: { compact: true }, fadeDuration: 0
  });
  const listeners = [];
  const emit = (...a) => listeners.forEach(f => f(...a));
  let loaded = false, failed = false, dark = !!darkMq?.matches;
  const fail = why => { if (loaded || failed) return; failed = true; console.warn("Spillkart:", why); onFail?.(); };
  const timer = setTimeout(() => fail("timeout"), LOAD_TIMEOUT_MS);
  map.on("error", e => { if (!loaded) fail(e?.error?.message || "error"); });
  map.on("dragstart", () => emit("drag"));
  map.on("zoomstart", e => { if (e.originalEvent) emit("zoom"); });   // only the player's own zoom (pinch, wheel, double tap)

  // ---------- Sources and layers (kept until the style has loaded) ----------
  const data = { stretches: empty(), ride: empty(), coins: empty(), landmarks: empty() };
  const setData = (name, fc) => { data[name] = fc; if (loaded) map.getSource(name)?.setData(fc); };
  let rideColour = "#1f7a4d", rideCasing = "#fff";
  const accent = () => dark ? "#4cc28a" : "#1f7a4d";
  function restyle() {
    for (const o of restyleOps(map.getStyle().layers, dark)) {
      try { if (o.kind === "layout") map.setLayoutProperty(o.id, o.prop, o.value); else map.setPaintProperty(o.id, o.prop, o.value); } catch {}
    }
    if (map.getLayer("stretches")) map.setPaintProperty("stretches", "line-color", accent());
  }
  map.on("load", () => {
    loaded = true; clearTimeout(timer);
    restyle();
    for (const [k, v] of Object.entries(COINS)) map.addImage(k, coinSprite(v, k === "coin-rare"), { pixelRatio: 2 });
    map.addImage("landmark", landmarkSprite(), { pixelRatio: 2 });
    for (const k of Object.keys(data)) map.addSource(k, { type: "geojson", data: data[k] });
    map.addLayer({ id: "stretches", type: "line", source: "stretches", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": accent(), "line-opacity": ["case", [">", ["get", "n"], 0], 0.8, 0.3],
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.5, 16, ["+", 2, ["min", 6, ["get", "n"]]]] } });
    map.addLayer({ id: "ride-ahead", type: "line", source: "ride", filter: ["==", ["get", "kind"], "ahead"], layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": rideColour, "line-width": 4, "line-opacity": 0.6, "line-dasharray": [0.1, 2.4] } });
    map.addLayer({ id: "ride-casing", type: "line", source: "ride", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": rideCasing, "line-width": 12, "line-opacity": 0.9 } });
    map.addLayer({ id: "ride-ridden", type: "line", source: "ride", filter: ["==", ["get", "kind"], "ridden"], layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": rideColour, "line-width": 8 } });
    map.addLayer({ id: "landmarks", type: "symbol", source: "landmarks", minzoom: LANDMARK_MINZOOM,
      layout: { "icon-image": "landmark", "icon-allow-overlap": true, "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 16, 1] },
      paint: { "icon-opacity": ["case", ["get", "got"], 1, 0.55] } });
    map.addLayer({ id: "coins", type: "symbol", source: "coins", minzoom: COIN_MINZOOM,
      layout: { "icon-image": ["get", "coin"], "icon-allow-overlap": true, "symbol-sort-key": ["get", "rank"],
        "icon-size": ["interpolate", ["linear"], ["zoom"], COIN_MINZOOM, 0.7, 17, 1.15] } });
    for (const id of ["coins", "landmarks"]) {
      map.on("click", id, e => {
        const f = e.features?.[0]; if (!f) return;
        const what = id === "coins" ? (f.properties.got ? "Kortet er ditt" : "Ta bussen forbi for å få kortet") : f.properties.got ? "Landemerke · i samlingen" : "Landemerke · sett";
        popup([...f.geometry.coordinates], `<b>${esc(f.properties.name)}</b><br><span class="muted">${what}</span>`);
      });
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
    }
    emit("view", view());
    drawFog();
  });
  let pop = null;
  const popup = (lngLat, html) => { pop?.remove(); pop = new ml.Popup({ closeButton: false, offset: 14, className: "gamepop" }).setLngLat(lngLat).setHTML(html).addTo(map); };
  const onTheme = () => { dark = !!darkMq?.matches; if (loaded) restyle(); fogSig = null; drawFog(); };
  darkMq?.addEventListener?.("change", onTheme);

  // ---------- Fog of war ----------
  // A canvas over the map canvas (under the markers): grey haze, with the explored corridors cut out
  // (destination-out), soft at the edge. Redrawn on MapLibre's render event when the camera or the
  // explored area changed, and when the area changes; never on a timer of its own.
  const fog = document.createElement("canvas");
  fog.className = "jakt-fog"; fog.setAttribute("aria-hidden", "true");
  map.getCanvas().after(fog);
  const fx = fog.getContext("2d");
  let explore = { lines: [], dots: [] }, extra = { lines: [], dots: [] }, fogVersion = 0, fogSig = null;
  const stats = { draws: 0, ms: 0, lastMs: 0, points: 0 };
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
    const c = map.getCenter(), sig = [c.lng, c.lat, map.getZoom(), map.getBearing(), map.getPitch(), W, H, fogVersion, dark].join();
    if (sig === fogSig) return;
    fogSig = sig;
    const t0 = performance.now(), pr = FOG_SCALE, fw = Math.ceil(W * pr), fh = Math.ceil(H * pr);
    if (fog.width !== fw || fog.height !== fh) { fog.width = fw; fog.height = fh; fog.style.width = fw / pr + "px"; fog.style.height = fh / pr + "px"; }
    fx.setTransform(1, 0, 0, 1, 0, 0);
    fx.globalCompositeOperation = "source-over"; fx.globalAlpha = 1;
    fx.clearRect(0, 0, fog.width, fog.height);
    fx.fillStyle = (dark ? PALETTE.dark : PALETTE.light).haze; fx.fillRect(0, 0, fog.width, fog.height);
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
    // Mercator → screen with the camera's pixel matrix (what map.project does, minus its object
    // churn; MapLibre is pinned at 4.7.1); map.project if that internal is ever missing
    const tr = map.transform, m = tr?.pixelMatrix, ws = tr?.worldSize, D = Math.PI / 180;
    const project = m?.length === 16 && ws > 0 ? (lat, lon) => {
      const x = (lon + 180) / 360 * ws, y = (0.5 - Math.log(Math.tan(Math.PI / 4 + lat * D / 2)) / (2 * Math.PI)) * ws;
      const w = m[3] * x + m[7] * y + m[15];
      return [(m[0] * x + m[4] * y + m[12]) / w, (m[1] * x + m[5] * y + m[13]) / w];
    } : (lat, lon) => { const p = map.project([lon, lat]); return [p.x, p.y]; };
    const { buckets, points } = fogStrokes([...explore.lines, ...extra.lines], [...explore.dots, ...extra.dots], project, radiusAt, vb);
    fx.lineCap = "round"; fx.lineJoin = "round";
    const paths = buckets.map(bk => {
      const p = new Path2D();
      for (let i = 0; i < bk.segs.length; i += 4) { p.moveTo(bk.segs[i], bk.segs[i + 1]); p.lineTo(bk.segs[i + 2], bk.segs[i + 3]); }
      for (let i = 0; i < bk.dots.length; i += 2) { p.moveTo(bk.dots[i], bk.dots[i + 1]); p.lineTo(bk.dots[i] + 0.01, bk.dots[i + 1]); }   // a round cap = a disc
      return { r: bk.r, p };
    });
    for (const [k, a] of [[1.35, 0.3], [1.15, 0.5], [1, 1]]) {   // soft edge: wider, fainter passes first (and the upscaling)
      fx.globalAlpha = a;
      for (const { r, p } of paths) { fx.lineWidth = 2 * r * k; fx.stroke(p); }
    }
    const ms = performance.now() - t0;
    stats.draws++; stats.ms += ms; stats.lastMs = ms; stats.points = points;
  }
  map.on("render", drawFog);

  // ---------- Markers (HTML, a handful: the player, the bus, the ride's stops, today's chests) ----------
  const marker = (html, cls = "", opts = { anchor: "center" }) => { const e = document.createElement("div"); e.className = cls; e.innerHTML = html; return new ml.Marker({ element: e, ...opts }); };
  const meMarker = marker("", "medot");
  let meShown = false;
  let busMarker = null, busKey = null, busBearing = null;
  const busTurn = () => { const r = busMarker?.getElement().querySelector(".rbus"); if (r && busBearing != null) r.style.setProperty("--r", `${busBearing - map.getBearing()}deg`); };
  map.on("rotate", busTurn);
  const stopMarkers = new Map();
  const chests = new Map();   // id → { m, opened }
  // The chests bounce a few times after the map settles (3 × 1.1 s), then stand still: no endless animation
  let bounce = false;
  map.on("moveend", () => { bounce = !bounce; el.classList.toggle("bounce-a", bounce); el.classList.toggle("bounce-b", !bounce); emit("view", view()); });
  el.classList.add("bounce-b");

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
      if (p) { meMarker.setLngLat([p.lon, p.lat]); if (!meShown) { meMarker.addTo(map); meShown = true; } }
      else if (meShown) { meMarker.remove(); meShown = false; }
    },
    setBus(b, o) {
      if (!b) { busMarker?.remove(); busMarker = null; busKey = null; return; }
      if (!busMarker) busMarker = marker("").setLngLat([b.lon, b.lat]).addTo(map);
      const key = [o.line, o.colour, b.bearing, o.withMe].join("|");
      if (key !== busKey) { busMarker.getElement().innerHTML = busHtml(b, o); busKey = key; busBearing = b.bearing; busTurn(); }
      busMarker.setLngLat([b.lon, b.lat]);
    },
    setRideLines({ ahead, ridden, colour, casing }) {
      if (colour !== rideColour || casing !== rideCasing) {
        rideColour = colour; rideCasing = casing;
        if (loaded) { map.setPaintProperty("ride-ahead", "line-color", colour); map.setPaintProperty("ride-ridden", "line-color", colour); map.setPaintProperty("ride-casing", "line-color", casing); }
      }
      const f = (kind, pts) => pts?.length >= 2 ? [{ type: "Feature", properties: { kind }, geometry: { type: "LineString", coordinates: pts.map(([la, lo]) => [lo, la]) } }] : [];
      setData("ride", { type: "FeatureCollection", features: [...f("ahead", ahead), ...f("ridden", ridden)] });
    },
    setRideStops(list) {
      const want = new Map(list.map(s => [s.key, s]));
      for (const [k, m] of stopMarkers) if (!want.has(k)) { m.remove(); stopMarkers.delete(k); }
      for (const [k, s] of want) if (!stopMarkers.has(k)) {
        const m = marker(`<span class="rstop ${s.cls}"${s.title ? ` title="${esc(s.title)}"` : ""}>${s.text || ""}</span>${s.tip ? `<span class="nexttip gltip">${esc(s.tip)}</span>` : ""}`, "glstop");
        stopMarkers.set(k, m.setLngLat([s.lon, s.lat]).addTo(map));
      }
    },
    clearRide() { setData("ride", empty()); for (const m of stopMarkers.values()) m.remove(); stopMarkers.clear(); busMarker?.remove(); busMarker = null; busKey = null; },
    // Keep the bus centred and the next stop in view: zoom out only as far as needed, never in
    follow(at, nx) {
      if (nx && !inView(nx, 0.15)) {
        map.jumpTo({ center: [at.lon, at.lat] });
        for (let z = map.getZoom(); !inView(nx, 0.15) && z > 8; ) { z -= 0.25; map.jumpTo({ zoom: z }); }
      } else map.easeTo({ center: [at.lon, at.lat], duration: 600 });
    },
    // Chests: closed and bouncing until found today, then open and faded
    setTreasures(list) {
      const want = new Map(list.map(t => [t.id, t]));
      for (const [id, c] of chests) if (!want.has(id) || want.get(id).opened !== c.opened) { c.m.remove(); chests.delete(id); }
      for (const [id, t] of want) if (!chests.has(id)) {
        const m = marker(`<span class="ch-b">${t.opened ? CHEST_OPEN : CHEST}</span>`, `chest${t.opened ? " open" : ""}`, { anchor: "bottom", offset: [0, -6] });   // stands on its stop's coin
        const e = m.getElement(); e.title = `${t.opened ? "Funnet: " : "Skatt: "}${t.item} ved ${t.name}`;
        e.addEventListener("click", ev => { ev.stopPropagation(); popup([t.lon, t.lat], `<b>${esc(t.opened ? "Funnet i dag" : "Skatt")}</b><br>${esc(t.item)} ved ${esc(t.name)}`); });
        chests.set(id, { m: m.setLngLat([t.lon, t.lat]).addTo(map), opened: t.opened });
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
    setCoins(features) { setData("coins", { type: "FeatureCollection", features }); },
    setLandmarks(features) { setData("landmarks", { type: "FeatureCollection", features }); },
    destroy() { clearTimeout(timer); darkMq?.removeEventListener?.("change", onTheme); north?.remove(); el.classList.remove("bounce-a", "bounce-b"); try { map.remove(); } catch {} el.innerHTML = ""; }
  };
}
