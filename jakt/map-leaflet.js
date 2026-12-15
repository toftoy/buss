// The plain map (Leaflet + OpenStreetMap tiles): the fallback when MapLibre or WebGL is missing.
// Same interface as map-gl.js; no fog of war or coins here (stretches, treasures and the ride as before).
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const busHtml = (b, o) => `<div class="rbus${o.rail ? " rail" : ""}" style="--c:${o.colour};--ct:${o.text};--r:${b.bearing ?? 0}deg">${b.bearing != null ? `<div class="arrow"></div>` : ""}<div class="b">${esc(o.line)}</div>${o.withMe ? `<span class="you" title="Du"></span>` : ""}</div>`;

export function createLeafletMap(el, { centre, zoom }) {
  const L = window.L;
  const map = L.map(el, { zoomControl: false }).setView(centre, zoom);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
  const listeners = [];
  const emit = (...a) => listeners.forEach(f => f(...a));
  // The page's own moves run unanimated with this flag set, so their zoomstart is not taken for the player's
  let autoMove = false;
  const auto = fn => { autoMove = true; try { fn(); } finally { autoMove = false; } };
  map.on("dragstart", () => emit("drag"));
  map.on("zoomstart", () => { if (!autoMove) emit("zoom"); });

  const meMarker = L.circleMarker([0, 0], { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 });
  // The ride's bus: a round badge with the line number, the line colour and a direction arrow
  const busMarker = L.marker([0, 0], { keyboard: false, interactive: false, zIndexOffset: 1000 });
  const rideLayer = L.layerGroup().addTo(map);   // ridden route, route ahead, stops passed and next
  const treasureLayer = L.layerGroup().addTo(map);
  const stretchLayer = L.layerGroup().addTo(map);
  const stopIcon = (cls, text = "") => L.divIcon({ className: "", iconSize: [18, 18], iconAnchor: [9, 9], html: `<span class="rstop ${cls}">${text}</span>` });
  // The ride's layers are kept between polls and only changed where something changed
  const rideLines = {
    ahead: L.polyline([], { weight: 4, opacity: 0.5, dashArray: "1 9", lineCap: "round", interactive: false, className: "route-ahead" }),
    casing: L.polyline([], { weight: 12, opacity: 0.9, interactive: false }),
    ridden: L.polyline([], { weight: 8, interactive: false, className: "route-ridden" })
  };
  const stopMarkers = new Map();
  let busKey = null, lineStyleKey = null;

  return {
    kind: "leaflet",
    setTrails() {}, setAmbience() {},   // the plain map stays plain: no trails, no mood
    on(_, fn) { listeners.push(fn); },
    getZoom: () => map.getZoom(),
    setView: (p, z) => auto(() => map.setView([p.lat, p.lon], z, { animate: false })),
    setMe(p) { if (p) meMarker.setLatLng([p.lat, p.lon]).addTo(map); else meMarker.remove(); },
    setMeStale(stale) { meMarker.setStyle({ fillColor: stale ? "#9ca3af" : "#2563eb" }); },   // no fresh fix: grey
    setBus(b, o) {
      if (!b) { busMarker.remove(); busKey = null; return; }
      const key = [o.line, o.colour, b.bearing, o.withMe].join("|");
      if (key !== busKey) { busMarker.setIcon(L.divIcon({ className: "", iconSize: [46, 46], iconAnchor: [23, 23], html: busHtml(b, o) })); busKey = key; }
      busMarker.setLatLng([b.lat, b.lon]);
      if (!map.hasLayer(busMarker)) busMarker.addTo(map);
    },
    setRideLines({ ahead, ridden, colour, casing }) {
      const styleKey = colour + "|" + casing;
      if (styleKey !== lineStyleKey) { lineStyleKey = styleKey; rideLines.ahead.setStyle({ color: colour }); rideLines.ridden.setStyle({ color: colour }); rideLines.casing.setStyle({ color: casing }); }
      let added = false;
      for (const [ln, pts] of [[rideLines.ahead, ahead], [rideLines.casing, ridden], [rideLines.ridden, ridden]]) {
        if (pts?.length) { ln.setLatLngs(pts); if (!rideLayer.hasLayer(ln)) { rideLayer.addLayer(ln); added = true; } }
        else if (rideLayer.hasLayer(ln)) rideLayer.removeLayer(ln);
      }
      if (added) { if (rideLayer.hasLayer(rideLines.casing)) rideLines.casing.bringToFront(); if (rideLayer.hasLayer(rideLines.ridden)) rideLines.ridden.bringToFront(); }
    },
    // [{ key, lat, lon, cls: passed|ahead|next, text, title, tip }]
    setRideStops(list) {
      const want = new Map(list.map(s => [s.key, s]));
      for (const [k, m] of stopMarkers) if (!want.has(k)) { rideLayer.removeLayer(m); stopMarkers.delete(k); }
      for (const [k, s] of want) if (!stopMarkers.has(k)) {
        const m = L.marker([s.lat, s.lon], { icon: stopIcon(s.cls, s.text), interactive: !!s.tip, keyboard: false, ...(s.title ? { title: s.title } : {}) });
        if (s.tip) m.bindTooltip(esc(s.tip), { permanent: true, direction: "top", offset: [0, -10], className: "nexttip" });
        rideLayer.addLayer(m); stopMarkers.set(k, m);
      }
    },
    clearRide() { rideLayer.clearLayers(); stopMarkers.clear(); busMarker.remove(); busKey = null; },
    // Keep the bus centred and the next stop in view: zoom out only as far as needed, never in
    follow(at, nx) {
      const a = L.latLng(at.lat, at.lon), n = nx && L.latLng(nx.lat, nx.lon);
      if (n && !map.getBounds().pad(-0.15).contains(n)) {
        const far = L.latLng(2 * a.lat - n.lat, 2 * a.lng - n.lng);   // mirror point: the bus stays in the middle
        auto(() => map.fitBounds(L.latLngBounds([n, far]), { maxZoom: map.getZoom(), padding: [40, 40], animate: false }));
      } else auto(() => map.panTo(a, { animate: true, duration: 0.6 }));
    },
    // Today's treasures not found yet (found ones disappear)
    setTreasures(list) {
      treasureLayer.clearLayers();
      for (const t of list) if (!t.found)
        L.circleMarker([t.lat, t.lon], { radius: 6, color: "#c08a1a", weight: 2, fillColor: "#ffd166", fillOpacity: 1 }).bindTooltip(esc(`${t.item} ved ${t.name}`)).addTo(treasureLayer);
    },
    setStretches(lines) {
      stretchLayer.clearLayers();
      for (const l of lines) L.polyline(l.coords, { color: "#1f7a4d", weight: 3 + Math.min(6, l.n), opacity: l.n ? 0.85 : 0.25, className: "stretch" }).addTo(stretchLayer);
    },
    setExplore() {}, setCoins() {}, setLandmarks() {}, themeChanged() {},
    destroy() { map.remove(); }
  };
}
