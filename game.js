// Spillvisning: Bergen som en isometrisk leketøysby. Busslinjene er veiene, bygningene blir høyere
// mot sentrum, tunneler blir fjell, og bussene kjører rundt som små klosser i linjefargen.
// Bruker de samme dataene som resten av siden (vehicles, routes, liveVehicles, tripInfo …).
(() => {
  const host = document.getElementById("game");
  host.innerHTML = `
    <canvas class="gcv"></canvas>
    <div class="ghud" aria-live="off">
      <div class="gtitle">BERGEN <span class="gclock"></span></div>
      <div class="gstats"></div>
      <div class="gbar"><div class="gbar-l">PUNKTLIGHET</div><div class="gbar-t"><div class="gbar-f"></div></div><div class="gbar-v"></div></div>
    </div>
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
    #game .gbar { display: flex; align-items: center; gap: 8px; background: rgba(27,35,51,.82); border: 2px solid #3d4b66; border-radius: 3px; padding: 4px 8px; width: min(320px, 100%); font-size: 10px; }
    #game .gbar-t { flex: 1; height: 10px; background: #2a3448; border: 1px solid #55627e; }
    #game .gbar-f { height: 100%; width: 0; background: #6ad36a; transition: width .6s; }
    #game .gbar-v { font-size: 12px; min-width: 38px; text-align: right; }
    #game .gctl { position: absolute; right: max(10px, env(safe-area-inset-right, 0px)); top: 10px; display: flex; flex-direction: column; gap: 6px; }
    #game .gctl button { width: 40px; height: 36px; font: 700 14px Silkscreen, ui-monospace, monospace; color: #fff; background: #2a3448; border: 2px solid #55627e; border-radius: 3px; cursor: pointer; }
    #game .gctl button:active { background: #3d4b66; }
    #game .gnote { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); font: 12px Silkscreen, ui-monospace, monospace; color: #fff; background: rgba(27,35,51,.9); padding: 10px 14px; border-radius: 3px; text-align: center; max-width: 80%; }
    @media (max-width: 720px) { #game .gstat { min-width: 0; padding: 2px 6px; } #game .gstat b { font-size: 13px; } #game .gtitle { font-size: 15px; } }
  `;
  document.head.appendChild(style);

  const cv = host.querySelector(".gcv"), ctx = cv.getContext("2d");
  const staticCv = document.createElement("canvas"), sctx = staticCv.getContext("2d");
  const TW = 32, TH = 16, LEVEL = 7;           // tile size and building storey height (px at zoom 1)
  const CENTRE = [60.3950, 5.3245];            // Torget
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const GRASS = 0, ROAD = 1, STOP = 2, BUILDING = 3, TREE = 4, ROCK = 5, TUNNEL = 6;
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
    const rs = codes.map(c => routes.get(c)).filter(r => r?.pxy?.length > 1);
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
      const tun = r.tunnels || [];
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
    return { W, H, grid, hgt, tint, cell, x0, y1, toCell };
  }
  const iso = (gx, gy) => [(gx - gy) * TW / 2, (gx + gy) * TH / 2];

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
    const { W, H, grid, hgt, tint } = world, z = cam.z, hw = TW / 2 * z, hh = TH / 2 * z;
    const lit = [];
    for (let s = 0; s <= W + H - 2; s++) {
      for (let x = Math.max(0, s - H + 1); x <= Math.min(W - 1, s); x++) {
        const y = s - x, k = y * W + x, type = grid[k];
        const [cx, cy] = toScreen(...iso(x + 0.5, y + 0.5));
        const up = (type === BUILDING || type === ROCK || type === TUNNEL ? hgt[k] : 0) * LEVEL * z;
        if (cx < -hw * 2 || cx > w + hw * 2 || cy < -hh * 2 || cy - up > h + hh * 2) continue;
        // ground
        let top;
        if (type === ROAD || type === STOP) top = (x + y) % 2 ? "#5c6068" : "#585c64";
        else if (type === ROCK || type === TUNNEL) top = "#8f9a7c";
        else top = (x + y) % 2 ? "#86bb58" : "#80b553";
        diamond(g, cx, cy, hw, hh, top);
        if (type === STOP) {   // bus stop: a small sign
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
          if (!rock && night > .3) {          // lit windows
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
    const z = cam.z, L = 0.9, Wd = 0.38, up = 7 * z;
    const b = (s.b || 0) * Math.PI / 180, dx = Math.sin(b), dy = -Math.cos(b), px = -dy, py = dx;
    const corners = [[L / 2, Wd / 2], [L / 2, -Wd / 2], [-L / 2, -Wd / 2], [-L / 2, Wd / 2]]
      .map(([a, c]) => toScreen(...iso(s.gx + dx * a + px * c, s.gy + dy * a + py * c)));
    const topC = corners.map(([x, y]) => [x, y - up]);
    const col = t.color;
    g.save();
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
    const fs = Math.max(9, Math.min(14, 6 + z * 4));
    g.font = `700 ${fs}px Silkscreen, ui-monospace, monospace`; g.textAlign = "center"; g.textBaseline = "bottom";
    g.lineWidth = 3; g.strokeStyle = "#1b2333"; g.strokeText(t.code, cx, cy); g.fillStyle = "#fff"; g.fillText(t.code, cx, cy);
    if (t.queue) {        // speech bubble "!"
      const bx = cx + fs, by = cy - fs * 1.2;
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
      if (world && cv.clientWidth) fit();
    }
    const note = host.querySelector(".gnote");
    note.hidden = !!world;
    if (!world) note.textContent = active.size ? "BYGGER BYEN … (HENTER STOPP)" : "VELG EN LINJE I PANELET FOR Å BYGGE BYEN";
    targets = [];
    let delays = [], queue = 0, tun = 0, onTime = 0;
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
      if (isQ) queue++; if (isTun) tun++;
    }
    for (const k of [...shown.keys()]) if (!targets.some(t => t.key === k)) shown.delete(k);
    // HUD
    const avg = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length / 60 : 0;
    const pct = delays.length ? Math.round(onTime / delays.length * 100) : null;
    host.querySelector(".gclock").textContent = new Date().toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" });
    const stat = (label, val, cls = "") => `<div class="gstat ${cls}"><b>${esc(val)}</b><span>${esc(label)}</span></div>`;
    host.querySelector(".gstats").innerHTML =
      stat("BUSSER", String(targets.length)) +
      stat("SNITT FORSINKELSE", `${avg >= 0 ? "+" : ""}${avg.toFixed(1).replace(".", ",")} MIN`, avg >= 3 ? "warn" : "") +
      stat("I KØ", String(queue), queue ? "warn" : "") +
      stat("I TUNNEL", String(tun), tun ? "tun" : "");
    host.querySelector(".gbar-f").style.width = (pct ?? 0) + "%";
    host.querySelector(".gbar-f").style.background = pct == null ? "#55627e" : pct >= 80 ? "#6ad36a" : pct >= 60 ? "#ffd04d" : "#ff6b5a";
    host.querySelector(".gbar-v").textContent = pct == null ? "–" : pct + "%";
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
