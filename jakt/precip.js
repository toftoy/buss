// Rain and snow over the game map: a 2D canvas of its own, drawn at most 30 times a second (20 on a
// slow device), and only while it is wet, the page is visible, not in zen, and the player has touched
// the page within the last 2 minutes (as the bus map's 3D view does); a touch starts it again.
const IDLE_MS = 120000;
const slowDevice = () => (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 2;

// wakeOn: the map's element: touches there wake the rain, and its size is the canvas's
export function createPrecip(canvas, wakeOn) {
  const ctx = canvas.getContext("2d");
  const fps = slowDevice() ? 20 : 30, frameMs = 1000 / fps;
  let density = 0, snow = 0, night = 0, parts = [], timer = null, raf = null, lastAt = 0, activeAt = performance.now();
  const stats = { frames: 0, fps };
  const html = document.documentElement;
  const canRun = () => density > 0 && !document.hidden && !html.classList.contains("zen") && !html.classList.contains("away")
    && performance.now() - activeAt < IDLE_MS && canvas.isConnected;
  function size() {
    const W = wakeOn.clientWidth || 0, H = wakeOn.clientHeight || 0, pr = Math.min(1.5, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(W * pr) || canvas.height !== Math.round(H * pr)) {
      canvas.width = Math.round(W * pr); canvas.height = Math.round(H * pr); canvas.style.width = W + "px"; canvas.style.height = H + "px";
    }
    return { W, H, pr };
  }
  function seed() {
    const { W, H } = size(), want = Math.min(snow >= 0.5 ? 160 : 220, Math.round(density * W * H / (snow >= 0.5 ? 2600 : 1800)));
    while (parts.length < want) parts.push({ x: Math.random() * W, y: Math.random() * H, z: 0.5 + Math.random() * 0.5, p: Math.random() * 6.28 });
    parts.length = want;
  }
  function draw(dt) {
    const { W, H, pr } = size();
    ctx.setTransform(pr, 0, 0, pr, 0, 0); ctx.clearRect(0, 0, W, H);
    const isSnow = snow >= 0.5;
    ctx.strokeStyle = night > 0.5 ? "rgba(190,205,230,.5)" : "rgba(120,140,170,.5)"; ctx.lineWidth = 1.1; ctx.lineCap = "round";
    ctx.fillStyle = night > 0.5 ? "rgba(235,240,250,.85)" : "rgba(255,255,255,.9)";
    ctx.beginPath();
    for (const q of parts) {
      if (isSnow) {
        q.p += dt * 1.5; q.y += dt * 55 * q.z; q.x += Math.sin(q.p) * dt * 14;
        if (q.y > H) { q.y -= H + 4; q.x = Math.random() * W; }
        ctx.moveTo(q.x + 1.6 * q.z, q.y); ctx.arc(q.x, q.y, 1.6 * q.z, 0, 6.283);
      } else {
        q.y += dt * 750 * q.z; q.x += dt * 90 * q.z;
        if (q.y > H) { q.y -= H + 20; q.x = Math.random() * (W + 40) - 40; }
        ctx.moveTo(q.x, q.y); ctx.lineTo(q.x - 2.2 * q.z, q.y - 16 * q.z);
      }
    }
    if (isSnow) ctx.fill(); else ctx.stroke();
    stats.frames++;
  }
  function frame(t) {
    raf = null;
    if (!canRun()) { stop(); return; }
    draw(Math.min(0.1, lastAt ? (t - lastAt) / 1000 : 0)); lastAt = t;
    timer = setTimeout(() => { timer = null; raf = requestAnimationFrame(frame); }, Math.max(0, frameMs - (performance.now() - t)));
  }
  function start() { if (timer || raf || !canRun()) return; lastAt = 0; seed(); raf = requestAnimationFrame(frame); }
  function stop() {
    clearTimeout(timer); timer = null; if (raf) cancelAnimationFrame(raf); raf = null;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  const wake = () => { activeAt = performance.now(); start(); };
  for (const ev of ["pointerdown", "wheel", "keydown"]) wakeOn.addEventListener(ev, wake, { passive: true });
  const onVis = () => setTimeout(start, 0);   // after the page has dropped html.away
  document.addEventListener("visibilitychange", onVis);
  return {
    stats,
    get running() { return !!(timer || raf); },
    // d: density 0..1 (0: dry); s: 0 rain … 1 snow; n: night share (paler drops at night)
    set(d, s, n) { density = d || 0; snow = s || 0; night = n || 0; if (!density) stop(); else { seed(); start(); } },
    wake, check: start,
    destroy() { stop(); document.removeEventListener("visibilitychange", onVis); for (const ev of ["pointerdown", "wheel", "keydown"]) wakeOn.removeEventListener(ev, wake); }
  };
}
