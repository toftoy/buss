// 3D-kart: MapLibre med 3D-bygninger fra OpenFreeMap. Bussene er små klosser i linjefargen,
// vendt i kjøreretningen, med linjenummer over. Bruker de samme dataene som resten av siden.
(() => {
  const STYLE = "https://tiles.openfreemap.org/styles/liberty";
  const host = document.getElementById("map3d");
  host.innerHTML = `<div class="ml"></div><div class="v3note" hidden></div>`;
  const style = document.createElement("style");
  style.textContent = `
    #map3d .v3note { position: absolute; left: 50%; top: 16px; transform: translateX(-50%); background: var(--panel); color: var(--fg);
      border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; font-size: 13px; z-index: 2; max-width: 90%; }
    #map3d .maplibregl-ctrl-group button { width: 34px; height: 34px; }
  `;
  document.head.appendChild(style);
  const note = host.querySelector(".v3note");
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const BASE_LEN = 38, BASE_WID = 12, BASE_H = 13;  // metres; exaggerated so buses read at city zoom, and grown when zoomed out

  const map3 = new maplibregl.Map({
    container: host.querySelector(".ml"), style: STYLE,
    center: [5.3245, 60.3950], zoom: 14.3, pitch: 60, bearing: -25, maxPitch: 78,
    attributionControl: { compact: true }
  });
  map3.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  // My location: blue dot, follows you while active (tap again to stop following)
  const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true, timeout: 20000 }, trackUserLocation: true, showAccuracyCircle: true });
  map3.addControl(geo, "top-right");
  geo.on("error", e => toast(e?.code === 1
    ? "Du har ikke gitt siden lov til å se posisjonen din. Tillat posisjon for siden i nettleseren og prøv igjen."
    : "Fant ikke posisjonen din akkurat nå. Prøv igjen om litt."));
  let ready = false, running = false, raf = 0, lastPush = 0;
  let targets = [];
  const shown = new Map();          // key -> { lon, lat, b }

  map3.on("error", e => {
    if (!ready) { note.hidden = false; note.textContent = "Fikk ikke lastet 3D-kartet fra OpenFreeMap. Prøv igjen senere."; }
    console.warn("3D-kart:", e?.error?.message || e);
  });
  map3.on("load", () => {
    map3.addSource("routes3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map3.addSource("buses3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map3.addSource("labels3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const firstSymbol = map3.getStyle().layers.find(l => l.type === "symbol")?.id;
    map3.addLayer({ id: "routes3d", type: "line", source: "routes3d", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 6], "line-opacity": 0.75 } }, firstSymbol);
    map3.addLayer({ id: "queue3d", type: "circle", source: "labels3d", filter: ["==", ["get", "queue"], true],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 8, 17, 26], "circle-color": "#f59e0b", "circle-opacity": 0.35, "circle-pitch-alignment": "map" } });
    // Each bus is a little model made of blocks (wheels, body, windows, roof, sign, lights)
    const busPaint = op => ({ "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": ["get", "base"], "fill-extrusion-opacity": op, "fill-extrusion-vertical-gradient": true });
    map3.addLayer({ id: "buses3d", type: "fill-extrusion", source: "buses3d", filter: ["!=", ["get", "tun"], true], paint: busPaint(1) });
    map3.addLayer({ id: "buses3d-tun", type: "fill-extrusion", source: "buses3d", filter: ["==", ["get", "tun"], true], paint: busPaint(0.35) });
    map3.addLayer({ id: "labels3d", type: "symbol", source: "labels3d",
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-offset": [0, -1.6], "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": "#ffffff", "text-halo-color": ["get", "color"], "text-halo-width": 2.5 } });
    for (const id of ["buses3d", "buses3d-tun", "labels3d"]) {
      map3.on("click", id, e => { const k = e.features?.[0]?.properties?.key; if (k) openBus(k); });
      map3.on("mouseenter", id, () => { map3.getCanvas().style.cursor = "pointer"; });
      map3.on("mouseleave", id, () => { map3.getCanvas().style.cursor = ""; });
    }
    map3.on("zoomend", () => push());
    ready = true;
    update(Date.now());
  });

  const cssColor = code => {
    const i = colorIdx(code);
    return (i == null ? "" : getComputedStyle(document.documentElement).getPropertyValue(`--c${i}`).trim()) || "#7d8a84";
  };
  // A bus model as blocks around (lon, lat), rotated to its bearing. Each block is
  // [from, to] along the bus (+ is the front), [from, to] across it, and its base and top height.
  const GLASS = "#1f2b3a", TYRE = "#1a1a1a", ROOFBOX = "#d9dde2";
  function busModel(t, s, ts) {
    const k = Math.min(6, Math.max(1, Math.pow(2, 15 - map3.getZoom())));
    const len = BASE_LEN * k, wid = BASE_WID * k, H = BASE_H * k, L = len / 2, Wd = wid / 2;
    const { lon, lat } = s, b = s.b * Math.PI / 180;
    const dLat = 1 / 110540, dLon = 1 / (111320 * Math.cos(lat * Math.PI / 180));
    const fx = Math.sin(b), fy = Math.cos(b), px = Math.cos(b), py = -Math.sin(b);
    const pt = (a, c) => [lon + (fx * a + px * c) * dLon, lat + (fy * a + py * c) * dLat];
    const box = ([a0, a1], [c0, c1]) => [[pt(a0, c0), pt(a1, c0), pt(a1, c1), pt(a0, c1), pt(a0, c0)]];
    // a gentle bob while driving, hazard blink while queueing
    const bob = s.mv && !reduceMotion ? Math.sin(ts / 140 + s.phase) * 0.025 * H : 0;
    const blinkOn = t.queue && Math.floor(ts / 450) % 2 === 0;
    const light = t.queue ? (blinkOn ? "#ffb020" : "#5a4a20") : "#fff4c2";
    const sign = t.queue ? (blinkOn ? "#ff4d3d" : "#7a2a22") : "#ffb347";
    const parts = [
      // wheels
      [[L * 0.42, L * 0.7], [Wd * 0.72, Wd * 1.04], 0, 0.27 * H, TYRE],
      [[L * 0.42, L * 0.7], [-Wd * 1.04, -Wd * 0.72], 0, 0.27 * H, TYRE],
      [[-L * 0.78, -L * 0.5], [Wd * 0.72, Wd * 1.04], 0, 0.27 * H, TYRE],
      [[-L * 0.78, -L * 0.5], [-Wd * 1.04, -Wd * 0.72], 0, 0.27 * H, TYRE],
      // lower body in the line colour
      [[-L, L], [-Wd, Wd], 0.12 * H + bob, 0.55 * H + bob, t.color],
      // window band all round, with the windscreen flush at the front
      [[-L * 0.97, L], [-Wd * 0.95, Wd * 0.95], 0.55 * H + bob, 0.84 * H + bob, GLASS],
      // roof
      [[-L, L * 0.96], [-Wd, Wd], 0.84 * H + bob, H + bob, lighten(t.color, 0.12)],
      // windscreen: lighter glass than the side windows, so the front is easy to spot
      [[L * 0.93, L * 1.01], [-Wd * 0.9, Wd * 0.9], 0.5 * H + bob, 0.85 * H + bob, "#7fb2d9"],
      // destination sign above the windscreen, sticking out at the front
      [[L * 0.86, L * 1.07], [-Wd * 0.85, Wd * 0.85], 0.84 * H + bob, 1.04 * H + bob, sign],
      // headlights
      [[L * 0.99, L * 1.04], [Wd * 0.5, Wd * 0.85], 0.2 * H + bob, 0.33 * H + bob, light],
      [[L * 0.99, L * 1.04], [-Wd * 0.85, -Wd * 0.5], 0.2 * H + bob, 0.33 * H + bob, light],
      // air-conditioning box on the roof
      [[-L * 0.35, L * 0.15], [-Wd * 0.5, Wd * 0.5], H + bob, 1.13 * H + bob, ROOFBOX]
    ];
    return parts.map(([a, c, base, h, color]) => ({ geom: box(a, c), base, h, color }));
  }
  const lighten = (hex, f) => {
    const n = parseInt(String(hex).replace("#", "").slice(0, 6), 16);
    if (isNaN(n)) return "#ffffff";
    const c = sh => Math.round(((n >> sh) & 255) + (255 - ((n >> sh) & 255)) * f);
    return `rgb(${c(16)},${c(8)},${c(0)})`;
  };
  const shortDest = d => { d = String(d || "").replace(/\s+terminal$/i, ""); return d.length > 16 ? d.slice(0, 15) + "…" : d; };

  function update(now) {
    if (!ready) return;
    // Routes of the chosen lines
    const routeFeatures = [];
    for (const code of lineCodes().filter(c => active.has(c))) {
      const r = routes.get(code);
      if (r?.poly?.length > 1) routeFeatures.push({ type: "Feature", properties: { color: cssColor(code) }, geometry: { type: "LineString", coordinates: r.poly.map(([la, lo]) => [lo, la]) } });
    }
    map3.getSource("routes3d")?.setData({ type: "FeatureCollection", features: routeFeatures });
    targets = [];
    for (const v of liveVehicles(now)) {
      const code = v.line?.publicCode;
      const mine = isMine(code);
      if (!(mine ? active.has(code) : showAll) || !v.location) continue;
      const g = tunnelGuess(v, now), mo = motionOf(v, now, g), trip = tripInfo(v, now);
      const [lat, lon] = displayPos(v, g);
      const b = g && !g.overdue ? g.heading : (typeof v.bearing === "number" ? v.bearing : 0);
      targets.push({ key: keyOf(v), code, dest: v.destinationName, lat, lon, b, color: cssColor(code), tun: !!(g && !g.overdue), queue: mo?.state === "queue", wait: !!trip.waiting });
    }
    for (const k of [...shown.keys()]) if (!targets.some(t => t.key === k)) shown.delete(k);
    kick();
  }
  function push(ts = performance.now()) {
    const buses = [], labels = [];
    for (const t of targets) {
      const s = shown.get(t.key);
      if (!s) continue;
      const props = { key: t.key, color: t.color, tun: t.tun, queue: t.queue, label: t.dest ? `${t.code} → ${shortDest(t.dest)}` : t.code };
      for (const part of busModel(t, s, ts))
        buses.push({ type: "Feature", properties: { ...props, color: part.color, base: part.base, h: part.h }, geometry: { type: "Polygon", coordinates: part.geom } });
      labels.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [s.lon, s.lat] } });
    }
    map3.getSource("buses3d")?.setData({ type: "FeatureCollection", features: buses });
    map3.getSource("labels3d")?.setData({ type: "FeatureCollection", features: labels });
  }
  function frame(ts) {
    raf = 0;
    if (!running || !ready) return;
    let moving = false;
    for (const t of targets) {
      let s = shown.get(t.key);
      if (!s) { s = { lon: t.lon, lat: t.lat, b: t.b, mv: false, phase: Math.random() * 6 }; shown.set(t.key, s); moving = true; continue; }
      const f = reduceMotion ? 1 : 0.06;
      s.lon += (t.lon - s.lon) * f; s.lat += (t.lat - s.lat) * f;
      s.b += (((t.b - s.b + 540) % 360) - 180) * (reduceMotion ? 1 : 0.15);
      s.mv = Math.abs(t.lon - s.lon) + Math.abs(t.lat - s.lat) > 1e-7;
      if (s.mv) moving = true;
    }
    // Keep animating while buses move (bob) or queue (blinking lights); otherwise rest
    const blinking = !reduceMotion && targets.some(t => t.queue);
    if (ts - lastPush > (moving ? 45 : 150) || !(moving || blinking)) { push(ts); lastPush = ts; }
    if (moving || blinking) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (running && ready && !raf) raf = requestAnimationFrame(frame); };

  window.View3D = {
    show() { running = true; requestAnimationFrame(() => map3.resize()); update(Date.now()); },
    hide() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    update(now) { if (running) update(now); },
    map: map3
  };
})();
