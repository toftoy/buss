// Spillvisning: Bergen som en isometrisk leketøysby. Busslinjene er veiene, bygningene blir høyere
// mot sentrum, tunneler blir fjell, og bussene kjører rundt som små klosser i linjefargen.
// Bruker de samme dataene som resten av siden (vehicles, routes, liveVehicles, tripInfo …).
(() => {
  const host = document.getElementById("game");
  host.innerHTML = `
    <canvas class="gcv"></canvas>
    <div class="ghud" aria-live="off">
      <div class="gtitle">${(IS_SKY ? "Bergen" : REGION.city).toUpperCase()} <span class="gclock"></span></div>
      <div class="gstats"></div>
    </div>
    <div class="gcompass" aria-label="Nord er opp mot høyre"><span>N</span></div>
    <div class="gctl"><button type="button" data-z="in" aria-label="Zoom inn">+</button><button type="button" data-z="out" aria-label="Zoom ut">−</button><button type="button" data-z="fit" aria-label="Vis hele byen">ALT</button></div>
    <div class="gnote" hidden></div>`;
  const style = document.createElement("style");
  style.textContent = `
    #game .gcv { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; }
    #game .gcv:active { cursor: grabbing; }
    #game .ghud { position: absolute; top: 10px; left: 10px; right: 64px; display: flex; flex-direction: column; gap: 6px; pointer-events: none;
      font-family: Silkscreen, ui-monospace, "SFMono-Regular", Menlo, monospace; color: #fff; text-shadow: 1px 1px 0 #1b2333; }
    #game .gtitle { font-size: 18px; font-weight: 700; letter-spacing: .06em; }
    #game .gclock { font-weight: 400; font-size: 14px; margin-left: 8px; color: #ffe28a; }
    #game .gstats { display: flex; flex-wrap: wrap; gap: 6px; }
    #game .gstat { background: rgba(27,35,51,.82); border: 2px solid #3d4b66; border-radius: 3px; padding: 3px 8px 4px; min-width: 64px; }
    #game .gstat b { display: block; font-size: 15px; line-height: 1.1; }
    #game .gstat span { font-size: 9px; letter-spacing: .08em; color: #b8c4d9; }
    #game .gstat.warn b { color: #ffb347; } #game .gstat.tun b { color: #d9c08a; }
    #game .gbar-t { height: 5px; margin-top: 3px; background: #2a3448; }
    #game .gbar-f { height: 100%; width: 0; background: #6ad36a; transition: width .6s; }
    #game .gcompass { position: absolute; left: max(10px, env(safe-area-inset-left, 0px)); bottom: 12px; width: 44px; height: 44px; border-radius: 50%;
      background: rgba(27,35,51,.82); border: 2px solid #55627e; pointer-events: none; }
    #game .gcompass::before { content: ""; position: absolute; left: 50%; top: 50%; width: 3px; height: 17px; background: #ff6b5a; transform-origin: 50% 100%;
      transform: translate(-50%, -100%) rotate(63.4deg); }
    #game .gcompass span { position: absolute; font: 700 12px Silkscreen, ui-monospace, monospace; color: #fff; right: 2px; top: 1px; }
    #game .gctl { position: absolute; right: max(10px, env(safe-area-inset-right, 0px)); top: 10px; display: flex; flex-direction: column; gap: 6px; }
    #game .gctl button { width: 40px; height: 36px; font: 700 14px Silkscreen, ui-monospace, monospace; color: #fff; background: #2a3448; border: 2px solid #55627e; border-radius: 3px; cursor: pointer; }
    #game .gctl button:active { background: #3d4b66; }
    #game .gnote { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); font: 12px Silkscreen, ui-monospace, monospace; color: #fff; background: rgba(27,35,51,.9); padding: 10px 14px; border-radius: 3px; text-align: center; max-width: 80%; }
    @media (max-width: 720px) {
      #game .ghud { gap: 4px; right: 56px; }
      #game .gstats { gap: 4px; flex-wrap: nowrap; overflow: hidden; }
      #game .gstat { min-width: 0; padding: 2px 5px 3px; border-width: 1px; }
      #game .gstat b { font-size: 11px; } #game .gstat span { font-size: 7px; }
      #game .gtitle { font-size: 13px; } #game .gclock { font-size: 11px; }
      #game .gctl button { width: 36px; height: 32px; font-size: 12px; }
    }
  `;
  document.head.appendChild(style);

  const cv = host.querySelector(".gcv"), ctx = cv.getContext("2d");
  const staticCv = document.createElement("canvas"), sctx = staticCv.getContext("2d");
  const TW = 32, TH = 16, LEVEL = 7;           // tile size and building storey height (px at zoom 1)
  const CENTRE = IS_SKY ? [60.3950, 5.3245] : REGION.centre;   // Torget, or the area's main town
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const GRASS = 0, ROAD = 1, STOP = 2, BUILDING = 3, TREE = 4, ROCK = 5, TUNNEL = 6;
  const LAND = 0, WATER = 1, BEACH = 2;
  let world = null, worldKey = "", running = false, raf = 0, staticDirty = true;
  const cam = { x: 0, y: 0, z: 1, fitted: false };
  const shown = new Map();                     // vehicle key -> { gx, gy, b } as drawn (smoothed)
  let targets = [], hits = [], lastNight = -1;

  const rnd = (x, y, s = 0) => {
    let h = (x * 374761393 + y * 668265263 + s * 982451653) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const cssColor = code => {
    const i = colorIdx(code);
    return i == null ? "#8a948f" : getComputedStyle(document.documentElement).getPropertyValue(`--c${i}`).trim() || "#8a948f";
  };
  const shade = (hex, f) => {
    const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
    const c = k => Math.max(0, Math.min(255, Math.round(((n >> k) & 255) * f)));
    return `rgb(${c(16)},${c(8)},${c(0)})`;
  };
  // 0 by day, 1 at night, from the clock
  function nightFactor(d = new Date()) {
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 9 && h <= 15.5) return 0;
    if (h >= 21 || h <= 5.5) return 1;
    return h > 12 ? (h - 15.5) / 5.5 : (9 - h) / 3.5;
  }

  // ---------- World ----------
  function buildWorld() {
    const codes = lineCodes().filter(c => active.has(c));
    const rs = codes.flatMap(c => regularPatterns(routes.get(c))).filter(r => r?.pxy?.length > 1);
    if (!rs.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rs) for (const [x, y] of r.pxy) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 -= 700; y0 -= 700; x1 += 700; y1 += 700;
    const cell = Math.max(55, Math.max(x1 - x0, y1 - y0) / 140);
    const W = Math.ceil((x1 - x0) / cell), H = Math.ceil((y1 - y0) / cell);
    const grid = new Uint8Array(W * H), hgt = new Uint8Array(W * H), tint = new Uint8Array(W * H);
    const toCell = ([mx, my]) => [(mx - x0) / cell, (y1 - my) / cell];
    const at = (x, y) => x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1;
    // Roads along each route; tunnel stretches become rock
    for (const r of rs) {
      const tun = (r.tunnels || []).filter(t => t.major);
      for (let i = 1; i < r.pxy.length; i++) {
        const a = r.pxy[i - 1], b = r.pxy[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let m = 0; m <= L; m += cell / 3) {
          const f = L ? m / L : 0, d = r.cum[i - 1] + m;
          const [cx, cy] = toCell([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
          const k = at(Math.floor(cx), Math.floor(cy)); if (k < 0) continue;
          const inTun = tun.some(t => d > t.d0 + cell && d < t.d1 - cell);
          if (inTun) { if (grid[k] !== ROAD && grid[k] !== STOP) grid[k] = TUNNEL; }
          else if (grid[k] !== STOP) grid[k] = ROAD;
        }
      }
      for (const q of r.quays) {
        const [cx, cy] = toCell(xy(q.pos)); const k = at(Math.floor(cx), Math.floor(cy));
        if (k >= 0 && grid[k] === ROAD) grid[k] = STOP;
      }
    }
    // Mountain over tunnels
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (grid[y * W + x] !== TUNNEL) continue;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const k = at(x + dx, y + dy); if (k < 0) continue;
        const dd = Math.max(Math.abs(dx), Math.abs(dy));
        if (grid[k] === GRASS || grid[k] === ROCK || grid[k] === TUNNEL) {
          if (grid[k] === GRASS) grid[k] = ROCK;
          hgt[k] = Math.max(hgt[k], 5 - dd + Math.floor(rnd(x + dx, y + dy, 7) * 2));
        }
      }
    }
    // Buildings along roads: denser and taller toward the centre; trees in between
    const [cx0, cy0] = toCell(xy(CENTRE));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = y * W + x; if (grid[k] !== GRASS) continue;
      let near = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const n = at(x + dx, y + dy); if (n >= 0 && (grid[n] === ROAD || grid[n] === STOP)) near = Math.max(near, Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? 2 : 1);
      }
      const km = Math.hypot(x - cx0, y - cy0) * cell / 1000;
      const dens = Math.max(0.12, Math.min(1, 1.15 - km / 5));
      if (near && rnd(x, y, 1) < (near === 2 ? 0.8 : 0.45) * dens + 0.08) {
        grid[k] = BUILDING;
        const tall = Math.pow(dens, 2.2) * 9;
        hgt[k] = 1 + Math.floor(rnd(x, y, 2) * (1 + tall));
        tint[k] = Math.floor(rnd(x, y, 3) * 6);
      } else if (rnd(x, y, 4) < 0.12) grid[k] = TREE;
    }
    // Route lines in their colours (drawn on the roads) and place names for termini and interchanges
    const lines = [], places = new Map();
    for (const code of codes) {
      const main = routes.get(code); if (!main?.pxy) continue;
      for (const r of regularPatterns(main)) {
      const pts = [];
      for (let i = 0; i < r.pxy.length; i++) {
        const tun = (r.tunnels || []).some(t => t.major && r.cum[i] > t.d0 && r.cum[i] < t.d1);
        pts.push([...toCell(r.pxy[i]), tun]);
      }
      lines.push({ code, color: cssColor(code), pts });
      r.quays.forEach((q, i) => {
        const name = q.spName || q.name, key = norm(name);
        if (!places.has(key)) places.set(key, { name, pos: toCell(xy(q.pos)), lines: new Set(), end: false });
        const pl = places.get(key); pl.lines.add(code);
        if (i === 0 || i === r.quays.length - 1) pl.end = true;
      });
      }
    }
    const labels = [...places.values()].filter(p => p.end || p.lines.size > 1)
      .sort((a, b) => (b.end - a.end) || (b.lines.size - a.lines.size));
    const geomKey = `${Math.round(x0)},${Math.round(y1)},${Math.round(cell)},${W},${H}`;
    return { W, H, grid, hgt, tint, cell, x0, y1, toCell, lines, labels, geomKey, wet: null };
  }
  const iso = (gx, gy) => [(gx - gy) * TW / 2, (gx + gy) * TH / 2];

  // ---------- Sea and lakes from OpenStreetMap ----------
  // Coastline ways have land on the left; cells just right of them seed a flood fill of the sea.
  // Lakes are closed natural=water ways. The result is a cell mask, cached per world for a week.
  const WATER_CACHE = "bb.water.v1:", WATER_MS = 7 * 24 * 3600 * 1000;
  const toLatLon = ([mx, my]) => [my / KY + LAT0, mx / KX + LON0];
  function rle(mask) { let out = [], v = mask[0], n = 0; for (const m of mask) { if (m === v) n++; else { out.push(v + ":" + n); v = m; n = 1; } } out.push(v + ":" + n); return out.join(","); }
  function unrle(str, len) { const m = new Uint8Array(len); let i = 0; for (const part of str.split(",")) { const [v, n] = part.split(":").map(Number); m.fill(v, i, i + n); i += n; } return m; }
  async function loadWater(wd) {
    const key = WATER_CACHE + (IS_SKY ? "" : CODESPACE + ":") + wd.geomKey;   // map coordinates are relative to the area
    const cached = store.get(key, null);
    if (cached && Date.now() - cached.t < WATER_MS) { applyWater(wd, unrle(cached.m, wd.W * wd.H)); return; }
    const [s, w] = toLatLon([wd.x0, wd.y1 - wd.H * wd.cell]), [n, e] = toLatLon([wd.x0 + wd.W * wd.cell, wd.y1]);
    const bb = `${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)}`;
    const q = `[out:json][timeout:40];(way["natural"="coastline"](${bb});way["natural"="water"](${bb}););out geom;`;
    try {
      const res = await fetch(OVERPASS_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const mask = rasterWater(wd, await res.json());
      store.set(key, { t: Date.now(), m: rle(mask) });
      applyWater(wd, mask);
    } catch (err) { console.warn("Vann:", err.message); }
  }
  function rasterWater(wd, json) {
    const { W, H, cell, x0, y1 } = wd, N = W * H, mask = new Uint8Array(N), coast = new Uint8Array(N), landSeed = new Uint8Array(N);
    const cellOf = ([lat, lon]) => { const [mx, my] = xy([lat, lon]); return [(mx - x0) / cell, (y1 - my) / cell]; };
    const idx = (x, y) => x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1;
    const seeds = [];
    const ways = (json.elements || []).filter(e => e.type === "way" && e.geometry?.length > 1);
    for (const wy of ways.filter(e => e.tags?.natural === "coastline")) {
      const pts = wy.geometry.map(g => cellOf([g.lat, g.lon]));
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], L = Math.hypot(bx - ax, by - ay);
        let px = Math.floor(ax), py = Math.floor(ay);
        for (let t = 0; t <= L; t += 0.25) {
          const f = L ? t / L : 0, cx = Math.floor(ax + (bx - ax) * f), cy = Math.floor(ay + (by - ay) * f);
          if (cx !== px && cy !== py) { const k2 = idx(px, cy); if (k2 >= 0) coast[k2] = 1; }   // no diagonal leaks
          const k = idx(cx, cy); if (k >= 0) coast[k] = 1;
          px = cx; py = cy;
        }
        if (L > 0) {   // grid y points south, so "right of the way" (the sea) is (-dy, dx) here
          const mx = (ax + bx) / 2, my = (ay + by) / 2, nx = -(by - ay) / L, ny = (bx - ax) / L;
          const wk = idx(Math.floor(mx + nx * 0.9), Math.floor(my + ny * 0.9)), lk = idx(Math.floor(mx - nx * 0.9), Math.floor(my - ny * 0.9));
          if (wk >= 0) seeds.push(wk);
          if (lk >= 0) landSeed[lk] = 1;
        }
      }
    }
    // Grow sea and land at the same time from both sides of the coastline, so a gap in the
    // coastline only gives a local error instead of flooding everything.
    const label = new Uint8Array(N);            // 0 unknown, 1 sea, 2 land
    let queue = [];
    for (const k of seeds) if (!coast[k] && !label[k] && !landSeed[k]) { label[k] = 1; queue.push(k); }
    for (let k = 0; k < N; k++) if (landSeed[k] && !coast[k] && !label[k]) { label[k] = 2; queue.push(k); }
    while (queue.length) {
      const next = [];
      for (const k of queue) {
        const x = k % W, y = (k - x) / W;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const n = idx(x + dx, y + dy);
          if (n >= 0 && !label[n] && !coast[n]) { label[n] = label[k]; next.push(n); }
        }
      }
      queue = next;
    }
    for (let k = 0; k < N; k++) if (label[k] === 1) mask[k] = WATER;
    let wet = 0; for (let k = 0; k < N; k++) wet += mask[k] === WATER;
    if (wet > N * 0.9) mask.fill(LAND);           // something went badly wrong: better no sea than all sea
    for (let k = 0; k < N; k++) if (coast[k]) mask[k] = BEACH;
    // Lakes: closed water ways
    for (const wy of ways.filter(e => e.tags?.natural === "water" && e.geometry.length > 3)) {
      const poly = wy.geometry.map(g => cellOf([g.lat, g.lon]));
      const f0 = poly[0], fl = poly.at(-1); if (Math.hypot(f0[0] - fl[0], f0[1] - fl[1]) > 0.01) continue;
      const xs = poly.map(p => p[0]), ys = poly.map(p => p[1]);
      for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(H - 1, Math.ceil(Math.max(...ys))); y++)
        for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= Math.min(W - 1, Math.ceil(Math.max(...xs))); x++) {
          const px = x + 0.5, py = y + 0.5; let inside = false;
          for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i], [xj, yj] = poly[j];
            if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
          }
          if (inside) mask[y * W + x] = WATER;
        }
    }
    return mask;
  }
  function applyWater(wd, mask) {
    if (wd !== world) return;               // the world was rebuilt meanwhile
    wd.wet = mask;
    for (let k = 0; k < mask.length; k++) {
      if (mask[k] === LAND) continue;
      const t = wd.grid[k];
      if (t === BUILDING || t === TREE || t === ROCK) { wd.grid[k] = GRASS; wd.hgt[k] = 0; }
    }
    staticDirty = true; kick();
  }

  // Default: the city centre, about 40 tiles across. fit(true): the whole city.
  function fit(all = false) {
    if (!world || !cv.clientWidth) return;
    if (!all) {
      const [gx, gy] = world.toCell(xy(CENTRE));
      [cam.x, cam.y] = iso(gx, gy);
      cam.z = Math.max(0.3, Math.min(3, cv.clientWidth / (40 * TW)));
      cam.y -= 30 / cam.z;
      cam.fitted = true; staticDirty = true; return;
    }
    const { W, H } = world;
    const xs = [iso(0, 0), iso(W, 0), iso(0, H), iso(W, H)];
    const minX = Math.min(...xs.map(p => p[0])), maxX = Math.max(...xs.map(p => p[0]));
    const minY = Math.min(...xs.map(p => p[1])) - 60, maxY = Math.max(...xs.map(p => p[1]));
    const hudH = 90;
    cam.z = Math.min(cv.clientWidth / (maxX - minX), (cv.clientHeight - hudH) / (maxY - minY)) * 0.96;
    cam.x = (minX + maxX) / 2; cam.y = (minY + maxY) / 2 - hudH / 2 / cam.z;
    cam.fitted = true; staticDirty = true;
  }
  const toScreen = (ix, iy) => [(ix - cam.x) * cam.z + cv.clientWidth / 2, (iy - cam.y) * cam.z + cv.clientHeight / 2];

  // ---------- Drawing ----------
  const FACADES = ["#e9d9b4", "#d8a77c", "#cfc8bd", "#b9cfe0", "#e6bba3", "#c9d6a8"];
  function drawStatic() {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    staticCv.width = Math.round(w * dpr); staticCv.height = Math.round(h * dpr);
    const g = sctx; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const night = nightFactor(); lastNight = Math.round(night * 20);
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, night > .5 ? "#0c1630" : "#9fd3e6"); sky.addColorStop(1, night > .5 ? "#17284a" : "#d7eef2");
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    if (!world) return;
    const { W, H, grid, hgt, tint, wet } = world, z = cam.z, hw = TW / 2 * z, hh = TH / 2 * z;
    const lit = [];
    const visible = (cx, cy, up) => !(cx < -hw * 2 || cx > w + hw * 2 || cy < -hh * 2 - up || cy - up > h + hh * 2);
    // Pass 1: ground (grass, sea, beach, roads, bridges)
    for (let s = 0; s <= W + H - 2; s++) {
      for (let x = Math.max(0, s - H + 1); x <= Math.min(W - 1, s); x++) {
        const y = s - x, k = y * W + x, type = grid[k], water = wet ? wet[k] : LAND;
        const [cx, cy] = toScreen(...iso(x + 0.5, y + 0.5));
        if (!visible(cx, cy, 0)) continue;
        const road = type === ROAD || type === STOP;
        let top;
        if (water === WATER) top = (x * 3 + y * 5) % 7 === 0 ? "#5aa7d0" : "#4b9ac6";
        else if (water === BEACH && !road) top = "#e6d7a3";
        else if (road) top = (x + y) % 2 ? "#5c6068" : "#585c64";
        else if (type === ROCK || type === TUNNEL) top = "#8f9a7c";
        else top = (x + y) % 2 ? "#86bb58" : "#80b553";
        if (road && water !== LAND) {           // bridge: water below, deck above
          diamond(g, cx, cy, hw, hh, "#4b9ac6");
          prism(g, cx, cy, hw * 0.98, hh * 0.98, 3 * z, top, "#8b8f96", "#6f737a");
        } else diamond(g, cx, cy, hw, hh, top);
      }
    }
    // Route lines in their colours on top of the roads (not inside tunnels)
    g.lineCap = "round"; g.lineJoin = "round";
    world.lines.forEach((ln, li) => {
      g.strokeStyle = ln.color; g.lineWidth = Math.max(1.5, 2.2 * z);
      const off = (li - (world.lines.length - 1) / 2) * Math.max(1, 1.6 * z);
      g.beginPath(); let pen = false;
      for (const [gx, gy, tun] of ln.pts) {
        if (tun) { pen = false; continue; }
        const [sx, sy] = toScreen(...iso(gx, gy));
        if (pen) g.lineTo(sx, sy + off); else g.moveTo(sx, sy + off);
        pen = true;
      }
      g.stroke();
    });
    // Pass 2: things that stand up (stop signs, trees, buildings, mountains), back to front
    for (let s = 0; s <= W + H - 2; s++) {
      for (let x = Math.max(0, s - H + 1); x <= Math.min(W - 1, s); x++) {
        const y = s - x, k = y * W + x, type = grid[k];
        if (type === GRASS || type === ROAD) continue;
        const [cx, cy] = toScreen(...iso(x + 0.5, y + 0.5));
        const up = (type === BUILDING || type === ROCK || type === TUNNEL ? hgt[k] : 0) * LEVEL * z;
        if (!visible(cx, cy, up)) continue;
        if (type === STOP) {
          g.fillStyle = "#e9edf2"; g.fillRect(cx - 0.6 * z, cy - 9 * z, 1.2 * z, 9 * z);
          g.fillStyle = "#1f7a4d"; g.fillRect(cx - 2.5 * z, cy - 12 * z, 5 * z, 4 * z);
          if (night > .3) lit.push([cx, cy - 10 * z, 10 * z]);
        } else if (type === TREE) {
          g.fillStyle = "#6b4f2a"; g.fillRect(cx - 0.8 * z, cy - 6 * z, 1.6 * z, 6 * z);
          g.fillStyle = shade("#3f8a3a", 0.9 + rnd(x, y, 5) * 0.25);
          g.beginPath(); g.arc(cx, cy - 8 * z, 4.5 * z, 0, Math.PI * 2); g.fill();
        } else if (up > 0) {
          const rock = type !== BUILDING;
          const base = rock ? "#8a967a" : (hgt[k] >= 6 ? ["#8fb1c8", "#7f9db6", "#a3bfd1"][tint[k] % 3] : FACADES[tint[k]]);
          prism(g, cx, cy, hw, hh, up, rock ? "#97a585" : shade(base, 1.12), shade(base, 0.82), shade(base, 0.66));
          if (!rock && night > .3) {
            for (let l = 0; l < hgt[k]; l++) for (const side of [-1, 1]) {
              if (rnd(x * 7 + l, y * 3 + side, 9) < 0.45) lit.push([cx + side * hw * 0.5, cy + hh * 0.5 - (l + 0.5) * LEVEL * z, 2.2 * z]);
            }
          }
        }
      }
    }
    if (night > 0) { g.fillStyle = `rgba(8,14,40,${0.5 * night})`; g.fillRect(0, 0, w, h); }
    if (night > .3) {
      g.fillStyle = `rgba(255,214,120,${0.85 * night})`;
      for (const [lx, ly, r] of lit) g.fillRect(lx - r / 2, ly - r / 2, r, r);
    }
    drawPlaces(g, w, h);
  }
  // Place names on signs: termini and interchanges first, never overlapping
  function drawPlaces(g, w, h) {
    const fs = Math.max(8, Math.min(12, 5 + cam.z * 4));
    g.font = `700 ${fs}px Silkscreen, ui-monospace, monospace`; g.textAlign = "center"; g.textBaseline = "middle";
    const boxes = [];
    for (const pl of world.labels) {
      const [sx, sy] = toScreen(...iso(pl.pos[0] + 0.5, pl.pos[1] + 0.5));
      const text = pl.name.toUpperCase(), tw = g.measureText(text).width + 10, th = fs + 7;
      const bx = sx - tw / 2, by = sy - 18 * Math.max(0.7, cam.z) - th;
      if (bx < 0 || by < 0 || bx + tw > w || by + th > h) continue;
      if (boxes.some(b => bx < b[2] + 4 && bx + tw + 4 > b[0] && by < b[3] + 3 && by + th + 3 > b[1])) continue;
      boxes.push([bx, by, bx + tw, by + th]);
      g.fillStyle = "rgba(255,255,255,.9)"; g.fillRect(sx - 1, by + th, 2, 18 * Math.max(0.7, cam.z) - 4);   // post
      g.fillStyle = pl.end ? "#1b2333" : "rgba(27,35,51,.86)"; g.fillRect(bx, by, tw, th);
      g.fillStyle = pl.end ? "#ffe28a" : "#ffffff"; g.fillText(text, sx, by + th / 2 + 1);
    }
  }
  function diamond(g, cx, cy, hw, hh, fill) {
    g.beginPath(); g.moveTo(cx, cy - hh); g.lineTo(cx + hw, cy); g.lineTo(cx, cy + hh); g.lineTo(cx - hw, cy); g.closePath();
    g.fillStyle = fill; g.fill();
  }
  function prism(g, cx, cy, hw, hh, up, topC, leftC, rightC) {
    g.beginPath(); g.moveTo(cx - hw, cy); g.lineTo(cx, cy + hh); g.lineTo(cx, cy + hh - up); g.lineTo(cx - hw, cy - up); g.closePath(); g.fillStyle = leftC; g.fill();
    g.beginPath(); g.moveTo(cx + hw, cy); g.lineTo(cx, cy + hh); g.lineTo(cx, cy + hh - up); g.lineTo(cx + hw, cy - up); g.closePath(); g.fillStyle = rightC; g.fill();
    diamond(g, cx, cy - up, hw, hh, topC);
  }

  // A bus as a small box, oriented by its bearing
  function drawBus(g, t, s, night) {
    const z = cam.z, L = 1.25, Wd = 0.5, up = 8 * z;
    const b = (s.b || 0) * Math.PI / 180, dx = Math.sin(b), dy = -Math.cos(b), px = -dy, py = dx;
    const corners = [[L / 2, Wd / 2], [L / 2, -Wd / 2], [-L / 2, -Wd / 2], [-L / 2, Wd / 2]]
      .map(([a, c]) => toScreen(...iso(s.gx + dx * a + px * c, s.gy + dy * a + py * c)));
    const topC = corners.map(([x, y]) => [x, y - up]);
    const col = t.color;
    g.save();
    // shadow so the bus stands out from the street
    g.fillStyle = "rgba(0,0,0,.28)"; g.beginPath(); corners.forEach((p, i) => i ? g.lineTo(p[0] + 2, p[1] + 2) : g.moveTo(p[0] + 2, p[1] + 2)); g.closePath(); g.fill();
    if (t.tun) g.globalAlpha = 0.5;
    else if (t.wait) g.globalAlpha = 0.7;
    // sides, back to front
    const sides = [0, 1, 2, 3].map(i => [i, (i + 1) % 4]).sort((p, q) => (corners[p[0]][1] + corners[p[1]][1]) - (corners[q[0]][1] + corners[q[1]][1]));
    for (const [i, j] of sides) {
      g.beginPath(); g.moveTo(...corners[i]); g.lineTo(...corners[j]); g.lineTo(...topC[j]); g.lineTo(...topC[i]); g.closePath();
      g.fillStyle = shade(col, i % 2 ? 0.62 : 0.78); g.fill();
    }
    g.beginPath(); topC.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.closePath();
    g.fillStyle = col; g.fill();
    g.lineWidth = Math.max(1, z * 0.8); g.strokeStyle = "rgba(255,255,255,.85)";
    if (t.tun) g.setLineDash([3, 3]);
    g.stroke(); g.setLineDash([]);
    // headlights at night
    const front = [(corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2 - up * 0.3];
    if (night > .3 && !t.tun) {
      const gl = g.createRadialGradient(...front, 0, ...front, 14 * z);
      gl.addColorStop(0, `rgba(255,240,180,${0.7 * night})`); gl.addColorStop(1, "rgba(255,240,180,0)");
      g.fillStyle = gl; g.beginPath(); g.arc(...front, 14 * z, 0, Math.PI * 2); g.fill();
    }
    g.restore();
    // label
    const cx = topC.reduce((a, p) => a + p[0], 0) / 4, cy = Math.min(...topC.map(p => p[1])) - 4;
    const fs = Math.max(10, Math.min(15, 7 + z * 4));
    g.font = `700 ${fs}px Silkscreen, ui-monospace, monospace`; g.textAlign = "center"; g.textBaseline = "middle";
    const pw = g.measureText(t.code).width + 8, ph = fs + 4, py0 = cy - ph;
    g.fillStyle = "#1b2333"; g.fillRect(cx - pw / 2 - 1, py0 - 1, pw + 2, ph + 2);
    g.fillStyle = col; g.fillRect(cx - pw / 2, py0, pw, ph);
    g.fillStyle = "#fff"; g.fillText(t.code, cx, py0 + ph / 2 + 1);
    g.textBaseline = "bottom";
    if (t.queue) {        // speech bubble "!"
      const bx = cx + pw / 2 + fs * 0.6, by = py0 - 2;
      g.fillStyle = "#ffb347"; g.strokeStyle = "#1b2333"; g.lineWidth = 2;
      g.beginPath(); g.arc(bx, by, fs * 0.7, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = "#1b2333"; g.textBaseline = "middle"; g.fillText("!", bx, by + 1);
    }
    hits.push({ x: cx, y: cy + up / 2, r: Math.max(14, 12 * z), key: t.key });
  }

  function frame() {
    raf = 0;
    if (!running) return;
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); staticDirty = true; if (!cam.fitted) fit(); }
    if (Math.round(nightFactor() * 20) !== lastNight) staticDirty = true;
    if (staticDirty) { drawStatic(); staticDirty = false; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(staticCv, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hits = [];
    const night = nightFactor();
    let moving = false;
    const order = targets.map(t => {
      let s = shown.get(t.key);
      if (!s) { s = { gx: t.gx, gy: t.gy, b: t.b }; shown.set(t.key, s); }
      const f = reduceMotion ? 1 : 0.06;
      s.gx += (t.gx - s.gx) * f; s.gy += (t.gy - s.gy) * f;
      s.b += (((t.b - s.b + 540) % 360) - 180) * (reduceMotion ? 1 : 0.15);
      if (Math.abs(t.gx - s.gx) + Math.abs(t.gy - s.gy) > 0.002) moving = true;
      return [t, s];
    }).sort((a, b) => (a[1].gx + a[1].gy) - (b[1].gx + b[1].gy));
    for (const [t, s] of order) drawBus(ctx, t, s, night);
    if (moving || dragging) raf = requestAnimationFrame(frame);
    else setTimeout(() => { if (running && !raf) raf = requestAnimationFrame(frame); }, 1000);
  }
  const kick = () => { if (running && !raf) raf = requestAnimationFrame(frame); };

  // ---------- Data ----------
  function update(now) {
    const key = lineCodes().filter(c => active.has(c)).map(c => c + ":" + (routes.get(c)?.pxy ? colorIdx(c) : "-")).join() + "|" + TUNNELS.length;
    if (key !== worldKey) {
      world = buildWorld(); worldKey = key; staticDirty = true; cam.fitted = false; shown.clear();
      if (world) loadWater(world);
      if (world && cv.clientWidth) fit();
    }
    const note = host.querySelector(".gnote");
    note.hidden = !!world;
    if (!world) note.textContent = active.size ? "BYGGER BYEN … (HENTER STOPP)" : "VELG EN LINJE I PANELET FOR Å BYGGE BYEN";
    targets = [];
    let delays = [], queue = 0, tun = 0, onTime = 0, detours = 0;
    for (const v of liveVehicles(now)) {
      const code = v.line?.publicCode;
      if (!isMine(code) || !active.has(code) || !v.location || !world) continue;
      const g = tunnelGuess(v, now), trip = tripInfo(v, now), mo = motionOf(v, now, g);
      const [gx, gy] = world.toCell(xy(displayPos(v, g)));
      if (gx < 0 || gy < 0 || gx > world.W || gy > world.H) continue;
      const b = g && !g.overdue ? g.heading : (typeof v.bearing === "number" ? v.bearing : 0);
      const isTun = !!(g && !g.overdue), isQ = mo?.state === "queue";
      targets.push({ key: keyOf(v), code, gx, gy, b, color: cssColor(code), tun: isTun, queue: isQ, wait: !!trip.waiting });
      if (typeof v.delay === "number" && !trip.waiting) { delays.push(v.delay); if (v.delay < 120) onTime++; }
      if (isQ) queue++; if (isTun) tun++; if (detourOf(v)) detours++;
    }
    for (const k of [...shown.keys()]) if (!targets.some(t => t.key === k)) shown.delete(k);
    // HUD
    const avg = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length / 60 : 0;
    const pct = delays.length ? Math.round(onTime / delays.length * 100) : null;
    host.querySelector(".gclock").textContent = new Date().toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" });
    const stat = (label, val, cls = "") => `<div class="gstat ${cls}"><b>${esc(val)}</b><span>${esc(label)}</span></div>`;
    host.querySelector(".gstats").innerHTML =
      stat("BUSSER", String(targets.length)) +
      stat("SNITT FORSINK.", `${avg >= 0 ? "+" : ""}${avg.toFixed(1).replace(".", ",")} MIN`, avg >= 3 ? "warn" : "") +
      stat("I KØ", String(queue), queue ? "warn" : "") +
      stat("I TUNNEL", String(tun), tun ? "tun" : "") +
      (detours ? stat("OMKJØRING", String(detours), "warn") : "") +
      `<div class="gstat"><b>${pct == null ? "–" : pct + "%"}</b><span>I RUTE</span><div class="gbar-t"><div class="gbar-f" style="width:${pct ?? 0}%;background:${pct == null ? "#55627e" : pct >= 80 ? "#6ad36a" : pct >= 60 ? "#ffd04d" : "#ff6b5a"}"></div></div></div>`;
    kick();
  }

  // ---------- Input ----------
  const ptrs = new Map(); let moved = 0, pinch = null, dragging = false;
  function zoomAt(sx, sy, f) {
    const r = cv.getBoundingClientRect();
    const nz = Math.max(0.15, Math.min(8, cam.z * f)); f = nz / cam.z;
    const ix = cam.x + (sx - r.left - r.width / 2) / cam.z, iy = cam.y + (sy - r.top - r.height / 2) / cam.z;
    cam.x = ix - (ix - cam.x) / f; cam.y = iy - (iy - cam.y) / f; cam.z = nz;
    staticDirty = true; kick();
  }
  cv.addEventListener("wheel", e => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; pinch = null; dragging = true; kick(); });
  cv.addEventListener("pointermove", e => {
    if (!ptrs.has(e.pointerId)) return;
    const prev = ptrs.get(e.pointerId), cur = [e.clientX, e.clientY];
    ptrs.set(e.pointerId, cur);
    if (ptrs.size === 2) {
      const [p, q] = [...ptrs.values()], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (pinch) zoomAt((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, d / pinch);
      pinch = d; moved += 10; return;
    }
    const dx = cur[0] - prev[0], dy = cur[1] - prev[1]; moved += Math.abs(dx) + Math.abs(dy);
    cam.x -= dx / cam.z; cam.y -= dy / cam.z; staticDirty = true; kick();
  });
  const end = e => {
    ptrs.delete(e.pointerId); pinch = null; dragging = ptrs.size > 0;
    if (e.type === "pointerup" && moved < 6) {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const hit = hits.filter(h => Math.hypot(h.x - x, h.y - y) < h.r).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
      if (hit) openBus(hit.key);
    }
  };
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  host.querySelector(".gctl").addEventListener("click", e => {
    const z = e.target.closest("button")?.dataset.z; if (!z) return;
    const r = cv.getBoundingClientRect();
    if (z === "fit") { fit(true); kick(); } else zoomAt(r.left + r.width / 2, r.top + r.height / 2, z === "in" ? 1.4 : 1 / 1.4);
  });
  window.addEventListener("resize", () => { if (running) { staticDirty = true; kick(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });

  window.GameView = {
    show() { running = true; staticDirty = true; update(Date.now()); requestAnimationFrame(() => { if (!cam.fitted) fit(); kick(); }); },
    hide() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    update(now) { if (running) update(now); }
  };
})();
