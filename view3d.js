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
  const BASE_LEN = 38, BASE_WID = 12, BUS_H = 13;  // metres; exaggerated so buses read at city zoom, and grown when zoomed out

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
    map3.addSource("arrows3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const firstSymbol = map3.getStyle().layers.find(l => l.type === "symbol")?.id;
    map3.addLayer({ id: "routes3d", type: "line", source: "routes3d", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 6], "line-opacity": 0.75 } }, firstSymbol);
    map3.addLayer({ id: "queue3d", type: "circle", source: "labels3d", filter: ["==", ["get", "queue"], true],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 8, 17, 26], "circle-color": "#f59e0b", "circle-opacity": 0.35, "circle-pitch-alignment": "map" } });
    // Arrow on the ground ahead of each bus, showing which way it is going
    map3.addLayer({ id: "arrows3d", type: "fill", source: "arrows3d",
      paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "tun"], 0.3, 0.9], "fill-outline-color": "#ffffff" } });
    map3.addLayer({ id: "buses3d", type: "fill-extrusion", source: "buses3d", filter: ["!=", ["get", "tun"], true],
      paint: { "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": BUS_H, "fill-extrusion-base": 0, "fill-extrusion-opacity": 0.95 } });
    map3.addLayer({ id: "buses3d-tun", type: "fill-extrusion", source: "buses3d", filter: ["==", ["get", "tun"], true],
      paint: { "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": BUS_H, "fill-extrusion-base": 0, "fill-extrusion-opacity": 0.35 } });
    map3.addLayer({ id: "labels3d", type: "symbol", source: "labels3d",
      layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-offset": [0, -1.6], "text-allow-overlap": true, "text-ignore-placement": true },
      paint: { "text-color": "#ffffff", "text-halo-color": ["get", "color"], "text-halo-width": 2.5 } });
    for (const id of ["buses3d", "buses3d-tun", "labels3d", "arrows3d"]) {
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
  // Footprint of a bus: a rectangle around (lon, lat), rotated to its bearing
  function footprint(lon, lat, bearing) {
    const k = Math.min(6, Math.max(1, Math.pow(2, 15 - map3.getZoom())));
    const BUS_LEN = BASE_LEN * k, BUS_WID = BASE_WID * k;
    const b = bearing * Math.PI / 180, dLat = 1 / 110540, dLon = 1 / (111320 * Math.cos(lat * Math.PI / 180));
    const fx = Math.sin(b), fy = Math.cos(b), px = Math.cos(b), py = -Math.sin(b);
    const pt = (a, c) => [lon + (fx * a + px * c) * dLon, lat + (fy * a + py * c) * dLat];
    const L = BUS_LEN / 2, Wd = BUS_WID / 2, cabFrom = L - BUS_LEN * 0.22;
    return {
      body: [[pt(cabFrom, Wd), pt(-L, Wd), pt(-L, -Wd), pt(cabFrom, -Wd), pt(cabFrom, Wd)]],
      // the front (cab) in a lighter shade, slightly pointed
      cab: [[pt(L, 0), pt(L - 3 * k, Wd), pt(cabFrom, Wd), pt(cabFrom, -Wd), pt(L - 3 * k, -Wd), pt(L, 0)]],
      // chevron on the ground ahead of the bus
      arrow: [[pt(L + 6 * k, Wd * 1.5), pt(L + BUS_LEN * 1.1, 0), pt(L + 6 * k, -Wd * 1.5), pt(L + 14 * k, 0), pt(L + 6 * k, Wd * 1.5)]]
    };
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
  function push() {
    const buses = [], labels = [], arrows = [];
    for (const t of targets) {
      const s = shown.get(t.key);
      if (!s) continue;
      const props = { key: t.key, color: t.color, tun: t.tun, queue: t.queue, label: t.dest ? `${t.code} → ${shortDest(t.dest)}` : t.code };
      const fp = footprint(s.lon, s.lat, s.b);
      buses.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: fp.body } });
      buses.push({ type: "Feature", properties: { ...props, color: lighten(t.color, 0.6) }, geometry: { type: "Polygon", coordinates: fp.cab } });
      if (!t.wait) arrows.push({ type: "Feature", properties: props, geometry: { type: "Polygon", coordinates: fp.arrow } });
      labels.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [s.lon, s.lat] } });
    }
    map3.getSource("buses3d")?.setData({ type: "FeatureCollection", features: buses });
    map3.getSource("labels3d")?.setData({ type: "FeatureCollection", features: labels });
    map3.getSource("arrows3d")?.setData({ type: "FeatureCollection", features: arrows });
  }
  function frame(ts) {
    raf = 0;
    if (!running || !ready) return;
    let moving = false;
    for (const t of targets) {
      let s = shown.get(t.key);
      if (!s) { s = { lon: t.lon, lat: t.lat, b: t.b }; shown.set(t.key, s); moving = true; continue; }
      const f = reduceMotion ? 1 : 0.06;
      s.lon += (t.lon - s.lon) * f; s.lat += (t.lat - s.lat) * f;
      s.b += (((t.b - s.b + 540) % 360) - 180) * (reduceMotion ? 1 : 0.15);
      if (Math.abs(t.lon - s.lon) + Math.abs(t.lat - s.lat) > 1e-7) moving = true;
    }
    if (ts - lastPush > 45 || !moving) { push(); lastPush = ts; }
    if (moving) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (running && ready && !raf) raf = requestAnimationFrame(frame); };

  window.View3D = {
    show() { running = true; requestAnimationFrame(() => map3.resize()); update(Date.now()); },
    hide() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    update(now) { if (running) update(now); },
    map: map3
  };
})();
