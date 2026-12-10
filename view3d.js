// 3D-kart: MapLibre med 3D-bygninger fra OpenFreeMap. Bussene er en ekte lavpolygon-bussmodell
// (Quaternius, CC0 – se models/CREDITS.md) tegnet med three.js som et eget MapLibre-lag, lakkert i
// linjefargen og vendt i kjøreretningen, med et skilt «linje → mål» over taket.
// Hvis three.js eller modellen ikke lar seg laste, tegnes bussene som enkle klosser (fill-extrusion).
(() => {
  const STYLE = "https://tiles.openfreemap.org/styles/liberty";
  const THREE_URL = "https://unpkg.com/three@0.160.1/build/three.module.min.js";
  const MODEL_URL = "models/bus.glb";
  const host = document.getElementById("map3d");
  host.innerHTML = `<div class="ml"></div><div class="v3labels" aria-hidden="true"></div><div class="v3note" hidden></div>
    <div class="v3wx"><button type="button" class="v3wx-btn" aria-pressed="true" title="Vis været (regn, snø, skyer og tåke)">Vær</button>
    <div class="v3wx-chip" role="status" hidden><span></span> <a href="https://api.met.no/doc/License" target="_blank" rel="noopener">Vær: MET Norway</a></div></div>`;
  const style = document.createElement("style");
  style.textContent = `
    #map3d .v3note { position: absolute; left: 50%; top: 16px; transform: translateX(-50%); background: var(--panel); color: var(--fg);
      border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; font-size: 13px; z-index: 2; max-width: 90%; }
    #map3d .maplibregl-ctrl-group button { width: 34px; height: 34px; }
    #map3d .v3labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: 1; }
    #map3d .v3l { position: absolute; left: 0; top: 0; display: none; pointer-events: auto; cursor: pointer; white-space: nowrap;
      font: 700 12px/1 var(--body); color: #fff; background: var(--c); padding: 4px 8px 4px 4px; border-radius: 999px;
      box-shadow: 0 1px 3px rgba(0,0,0,.35); will-change: transform; }
    #map3d .v3l b { display: inline-block; background: rgba(255,255,255,.95); color: var(--c); border-radius: 999px; padding: 2px 6px; margin-right: 5px; font-weight: 800; }
    #map3d .v3l.short { padding: 3px; } #map3d .v3l.short b { margin: 0; }
    #map3d .v3l::after { content: ""; position: absolute; left: 50%; bottom: -5px; margin-left: -5px; border: 5px solid transparent; border-bottom: 0; border-top-color: var(--c); }
    #map3d .v3l.tun { opacity: .6; }
    #map3d .v3l.queue { box-shadow: 0 0 0 2px #f59e0b, 0 1px 3px rgba(0,0,0,.35); }
    #map3d .v3drops { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 1; }
    #map3d .v3wx { position: absolute; left: 10px; top: 10px; z-index: 2; display: flex; align-items: flex-start; gap: 6px; max-width: calc(100% - 70px); pointer-events: none; }
    #map3d .v3wx > * { pointer-events: auto; }
    #map3d .v3wx-btn { flex: none; font: 600 13px var(--body); height: 34px; padding: 0 12px; border-radius: 6px; cursor: pointer;
      border: 1px solid var(--line); background: var(--panel); color: var(--muted); box-shadow: 0 1px 4px rgba(0,0,0,.15); }
    #map3d .v3wx-btn[aria-pressed="true"] { background: var(--fg); color: var(--panel); border-color: var(--fg); }
    #map3d .v3wx-chip { background: color-mix(in srgb, var(--panel) 92%, transparent); color: var(--fg); border: 1px solid var(--line); border-radius: 8px;
      padding: 6px 10px; font: 500 13px/1.35 var(--body); box-shadow: 0 1px 4px rgba(0,0,0,.15); }
    #map3d .v3wx-chip a { color: var(--muted); font-size: 11px; white-space: nowrap; }
  `;
  document.head.appendChild(style);
  const note = host.querySelector(".v3note");
  const labelHost = host.querySelector(".v3labels");
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // Real size of a city bus. Close up the buses are true to scale; further out they grow so they stay visible.
  const REAL = { len: 12, wid: 2.55, h: 3.05 };
  // Bus size: never shorter than MIN_PX on screen (so it reads when zoomed out), true size only
  // when that is already bigger (zoomed well in). The model is 12 m long.
  const MIN_PX = 80;
  const busScale = z => {
    const lat = map3.getCenter().lat * Math.PI / 180;
    const metresPerPx = 40075016.686 * Math.cos(lat) / (512 * Math.pow(2, z));
    return Math.min(16, Math.max(1, MIN_PX * metresPerPx / 12));
  };

  const map3 = new maplibregl.Map({
    container: host.querySelector(".ml"), style: STYLE,
    center: IS_SKY ? [5.3245, 60.3950] : [REGION.centre[1], REGION.centre[0]], zoom: 14.3, pitch: 60, bearing: -25, maxPitch: 78,
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),     // a 3x phone screen costs a lot to fill; 2x looks the same
    attributionControl: { compact: true }
  });
  map3.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  // My location: blue dot, follows you while active (tap again to stop following)
  const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true, timeout: 20000 }, trackUserLocation: true, showAccuracyCircle: true });
  map3.addControl(geo, "top-right");
  geo.on("error", e => toast(e?.code === 1
    ? "Du har ikke gitt siden lov til å se posisjonen din. Tillat posisjon for siden i nettleseren og prøv igjen."
    : "Fant ikke posisjonen din akkurat nå. Prøv igjen om litt."));
  let ready = false, running = false, raf = 0, lastPush = 0, lastTs = 0, lastPaint = 0, pointsDirty = false;
  let targets = [];
  const shown = new Map();          // key -> { lon, lat, b, mv, phase, spin, roll, door (0 shut .. 1 open) }
  const DOOR_MS = 400;
  const DOORS_ZOOM = 15;            // around this (± 0.5) the doors fade in; below, the buses are drawn enlarged, as markers
  let fleet = null;                 // three.js buses, once three and the model have loaded; null = block buses
  let useBlocks = false;            // true when three.js or the model failed: draw block buses instead

  map3.on("error", e => {
    if (!ready) { note.hidden = false; note.textContent = "Fikk ikke lastet 3D-kartet fra OpenFreeMap. Prøv igjen senere."; }
    console.warn("3D-kart:", e?.error?.message || e);
  });

  // ---------- Loading three.js and the bus model ----------
  // The model is a small binary glTF we made ourselves (models/bus.glb): plain triangles with
  // position + normal, one material per part. Reading it directly avoids needing three's GLTFLoader.
  async function loadGlb(url) {
    if (location.protocol === "file:") throw new Error("the model can't be fetched from a file:// page");
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const buf = await res.arrayBuffer(), dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546C67) throw new Error(`${url}: not a GLB file`);
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
    const bin = 20 + jsonLen + 8;
    const read = i => {
      const a = json.accessors[i], bv = json.bufferViews[a.bufferView], n = a.count * 3;
      const stride = (bv.byteStride || 12) / 4, off = bin + (bv.byteOffset || 0) + (a.byteOffset || 0);
      const src = new Float32Array(buf, off, ((a.count - 1) * stride + 3)), out = new Float32Array(n);
      for (let k = 0; k < a.count; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = src[k * stride + c];
      return out;
    };
    const parts = [];
    for (const node of json.nodes) {
      const mesh = json.meshes[node.mesh];
      if (!mesh) continue;
      for (const p of mesh.primitives) {
        const m = json.materials[p.material];
        parts.push({ name: m.name, at: node.translation || [0, 0, 0], color: m.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1, 1],
          pos: read(p.attributes.POSITION), nor: read(p.attributes.NORMAL) });
      }
    }
    return parts;
  }

  // ---------- Weather in three.js ----------
  //  - In the bus layer (the top map layer, so the whole map is already drawn), in screen space: a
  //    multiply pass that darkens map, buildings and sky at dusk/night (before the buses, so their
  //    lamps and light pools stay bright), and a fog pass, thicker towards the horizon. Both are
  //    static: they cost nothing while the map stands still.
  //  - Rain/snow on a canvas of its own over the map (makeDrops), so falling particles never make
  //    MapLibre redraw the map: up to WX_MAX points whose positions are computed on the GPU from
  //    the time and a fixed random seed (no per-frame CPU work), drawn at most ~30 times a second.
  //    Each sample point of the weather is passed in with its screen position; the density and the
  //    snow share at a particle are interpolated from them by inverse distance (as Weather.idw),
  //    so rain in one part of the view and dry elsewhere shows.
  //  - Cloud shadows and showers, in the same canvas and context as the particles (makeDrops): a
  //    full-screen pass at half CSS resolution (it is all soft) into a render target. Each pixel's
  //    ray is intersected with the ground and with the slab between the ground and the cloud base,
  //    in metres around a fixed origin (wx.origin), so it stays anchored to the map while it is
  //    panned, rotated or tilted: on the ground dark blobs of value noise cut by the cloud cover;
  //    in the slab (ray marched) grey rain shafts where it precipitates, slanted with the wind, and
  //    a darker cloud underside on top. Cover and shower strength come from the sample points
  //    (inverse distance, power 3); the noise drifts with the wind. Ray marched only when the view
  //    moved (at most CLOUD_MOVE_FPS) or on the slow drift timer, which stops when idle.
  const CLOUD_BASE = 1300;          // m
  const WX_MAX = 3000;
  const WX_PERIOD = 100;         // s: the particle animation repeats exactly after this
  function makeWeatherGl(THREE, scene) {
    const quad = new THREE.PlaneGeometry(2, 2);
    const quadVS = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";
    const keepAlpha = { blending: THREE.CustomBlending, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, depthTest: false, depthWrite: false };
    const shade = new THREE.Mesh(quad, new THREE.ShaderMaterial({ ...keepAlpha, uniforms: { uMul: { value: new THREE.Vector3(1, 1, 1) } }, vertexShader: quadVS,
      fragmentShader: "uniform vec3 uMul; void main() { gl_FragColor = vec4(uMul, 1.0); }", blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor }));
    const fog = new THREE.Mesh(quad, new THREE.ShaderMaterial({ ...keepAlpha, uniforms: { uFog: { value: new THREE.Vector4() }, uH: { value: 1 } }, vertexShader: quadVS,
      fragmentShader: `uniform vec4 uFog; uniform float uH;
        void main() { float y = gl_FragCoord.y / uH; gl_FragColor = vec4(uFog.rgb, uFog.a * mix(0.4, 1.0, smoothstep(0.1, 0.75, y))); }`,
      blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
    shade.renderOrder = -20; fog.renderOrder = -19;
    for (const m of [shade, fog]) { m.frustumCulled = false; m.visible = false; scene.add(m); }
    return {
      update(w, gl) {
        shade.visible = w.mul[0] < 0.995 || w.mul[1] < 0.995 || w.mul[2] < 0.995;
        shade.material.uniforms.uMul.value.set(w.mul[0], w.mul[1], w.mul[2]);
        fog.visible = w.fog[3] > 0.01;
        fog.material.uniforms.uFog.value.set(w.fog[0], w.fog[1], w.fog[2], w.fog[3]);
        fog.material.uniforms.uH.value = gl.drawingBufferHeight;
      }
    };
  }
  function makeDrops(THREE, onRestore) {
    const canvas = document.createElement("canvas");
    canvas.className = "v3drops"; canvas.setAttribute("aria-hidden", "true");
    host.insertBefore(canvas, labelHost);
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
    renderer.setClearColor(0x000000, 0); renderer.autoClear = false;
    const scene = new THREE.Scene(), camera = new THREE.Camera();
    // A lost context (GPU reset, too many contexts): draw nothing until it is restored, then let the
    // owner redraw (three.js re-creates its GL state; the cloud target is made again on first use)
    let lost = false;
    canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); lost = true; dirty = false; }, false);
    canvas.addEventListener("webglcontextrestored", () => { lost = false; cw = ch = pr = 0; drawn = -1; rt = null; hasClouds = false; onRestore?.(); }, false);   // (the target's GL objects went with the old context)
    // particles: position = (x, y seed, depth 0.35..1), aSeed = (visibility threshold, rain/snow choice)
    const pos = new Float32Array(WX_MAX * 3), seed = new Float32Array(WX_MAX * 2);
    for (let i = 0; i < WX_MAX; i++) {
      pos[i * 3] = Math.random(); pos[i * 3 + 1] = Math.random(); pos[i * 3 + 2] = 0.35 + 0.65 * Math.random();
      seed[i * 2] = Math.random(); seed[i * 2 + 1] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 2));
    const pU = { uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uPR: { value: 1 }, uN: { value: 0 }, uSlant: { value: new THREE.Vector2() },
      uAlpha: { value: 1 }, uRain: { value: new THREE.Vector3(0.45, 0.52, 0.62) }, uP: { value: Array.from({ length: 5 }, () => new THREE.Vector4()) } };
    const drops = new THREE.Points(geo, new THREE.ShaderMaterial({ uniforms: pU, transparent: true, depthTest: false, depthWrite: false,
      vertexShader: `attribute vec2 aSeed;
        uniform float uTime, uPR, uAlpha; uniform vec2 uRes, uSlant; uniform vec4 uP[5]; uniform int uN;
        varying float vSnow, vA, vSize; varying vec2 vDir;
        vec2 field(vec2 p) {          // (density, snow share) at a screen point (0..1): inverse-distance weighted (CSS px)
          float sw = 0.0; vec2 sv = vec2(0.0);
          for (int i = 0; i < 5; i++) {
            if (i >= uN) break;
            vec2 d = (p - uP[i].xy) * uRes;
            float d2 = dot(d, d), w = 1.0 / (d2 * sqrt(d2) + 1.0);     // power 3, as Weather.idw
            sw += w; sv += w * uP[i].zw;
          }
          return sw > 0.0 ? sv / sw : vec2(0.0);
        }
        void main() {
          float depth = position.z;
          bool snow = aSeed.y < field(vec2(position.x, 0.5)).y;
          float sl = snow ? uSlant.y : uSlant.x;
          // a whole number of falls per ${WX_PERIOD} s, so the time can wrap there without a jump
          float p = position.y + uTime * floor(snow ? mix(5.0, 13.0, depth) : mix(80.0, 151.0, depth)) / ${WX_PERIOD}.0;
          vec2 q = vec2(position.x + sl * fract(p) * uRes.y / uRes.x, fract(p));
          if (snow) q.x += 0.012 * sin(uTime * ${(2 * Math.PI * 13 / WX_PERIOD).toFixed(6)} + position.x * 40.0);   // 13 sways per period
          q.x = fract(q.x);
          // hidden unless its threshold is under the density here (the weighting's far tails cut off)
          if (aSeed.x >= (field(q).x - 0.05) / 0.95) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
          vSnow = snow ? 1.0 : 0.0;
          vSize = (snow ? mix(3.0, 7.0, depth) : mix(8.0, 18.0, depth)) * uPR;
          vA = uAlpha * (snow ? mix(0.6, 0.95, depth) : mix(0.3, 0.7, depth));
          vDir = normalize(vec2(sl, 1.0));
          gl_PointSize = vSize;
          gl_Position = vec4(q.x * 2.0 - 1.0, 1.0 - 2.0 * q.y, 0.0, 1.0);
        }`,
      fragmentShader: `uniform float uPR; uniform vec3 uRain;
        varying float vSnow, vA, vSize; varying vec2 vDir;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float a; vec3 col;
          if (vSnow > 0.5) {
            float r = length(c);
            a = 1.0 - smoothstep(0.25, 0.5, r); col = mix(vec3(1.0), vec3(0.7, 0.75, 0.8), smoothstep(0.1, 0.4, r));
          } else {
            float across = abs(c.x * vDir.y - c.y * vDir.x) * vSize / uPR;     // CSS px from the streak's axis
            a = (1.0 - smoothstep(0.25, 0.8, across)) * (1.0 - smoothstep(0.25, 0.5, abs(dot(c, vDir)))); col = uRain;
          }
          if (a < 0.02) discard;
          gl_FragColor = vec4(col, a * vA);
        }` }));
    drops.frustumCulled = false; scene.add(drops);
    let drawn = -1, cw = 0, ch = 0, pr = 0, dirty = false;

    // Cloud shadows and showers (see CLOUD_BASE): ray marched into a half-resolution target only when
    // the view or the weather changed (clouds()), and composited under the particles with every
    // draw() - a single textured quad. Made on first use.
    let rt = null, cloudScene = null, compScene = null, U = null, hasClouds = false;
    const P = new THREE.Matrix4(), Tm = new THREE.Matrix4(), va = new THREE.Vector4(), vb = new THREE.Vector4();
    function cloudSetup() {
      U = { uInv: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2(1, 1) }, uS: { value: Array.from({ length: 5 }, () => new THREE.Vector4()) },
        uN: { value: 0 }, uDrift: { value: new THREE.Vector2() }, uSlant: { value: new THREE.Vector2() }, uH: { value: CLOUD_BASE },
        uShadeA: { value: 0.3 }, uShaftA: { value: 1 }, uNear: { value: 1000 }, uShaft: { value: new THREE.Vector3() }, uCloud: { value: new THREE.Vector3() } };
      const quad = new THREE.PlaneGeometry(2, 2);
      cloudScene = new THREE.Scene(); compScene = new THREE.Scene();
      const march = new THREE.Mesh(quad, new THREE.ShaderMaterial({ uniforms: U, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: `precision highp float;
        uniform mat4 uInv; uniform vec2 uRes, uDrift, uSlant; uniform vec4 uS[5]; uniform int uN;
        uniform float uH, uShadeA, uShaftA, uNear; uniform vec3 uShaft, uCloud;
        float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        vec2 field(vec2 p) {          // (shower strength, cloud cover) at a point (metres): inverse distance, power 3
          p *= 0.001; float sw = 0.0; vec2 sv = vec2(0.0);
          for (int i = 0; i < 5; i++) {
            if (i >= uN) break;
            vec2 d = p - uS[i].xy; float d2 = dot(d, d), w = 1.0 / (d2 * sqrt(d2) + 1e-4);
            sw += w; sv += w * uS[i].zw;
          }
          return sw > 0.0 ? sv / sw : vec2(0.0);
        }
        void main() {
          vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
          vec4 a4 = uInv * vec4(ndc, -1.0, 1.0), b4 = uInv * vec4(ndc, 1.0, 1.0);
          vec3 a = a4.xyz / a4.w, b = b4.xyz / b4.w;
          // ground: cloud shadow
          float shade = 0.0;
          if (a.z > 0.0 && b.z < 0.0) {
            vec2 g = mix(a, b, a.z / (a.z - b.z)).xy;
            float cov = field(g).y;
            vec2 q = (g - uDrift) / 2200.0;
            float n = 0.62 * vnoise(q) + 0.28 * vnoise(q * 2.03 + 17.1) + 0.1 * vnoise(q * 4.1 - 3.7);
            float s = smoothstep(1.0 - cov - 0.1, 1.0 - cov + 0.1, n);
            s *= 0.55 + 0.45 * smoothstep(0.3, 0.7, vnoise(q * 2.3 + 5.2));     // thicker and thinner parts
            shade = s * uShadeA;
          }
          // the slab under the cloud base: rain shafts and the cloud's underside
          vec3 col = vec3(0.0); float T = 1.0;
          float dz = b.z - a.z, len = length(b - a);
          float t0 = 0.0, t1 = 1.0;
          if (abs(dz) > 1e-4) { float u0 = -a.z / dz, u1 = (uH - a.z) / dz; t0 = max(0.0, min(u0, u1)); t1 = min(1.0, max(u0, u1)); }
          else if (a.z < 0.0 || a.z > uH) t1 = -1.0;
          t1 = min(t1, t0 + 40000.0 / max(len, 1.0));
          if (uShaftA > 0.0 && t1 > t0) {
            vec3 p0 = a + (b - a) * t0, p1 = a + (b - a) * t1;
            float ds = (t1 - t0) * len / 12.0, j = hash(gl_FragCoord.xy);
            for (int i = 0; i < 12; i++) {
              vec3 p = mix(p0, p1, (float(i) + j) / 12.0);
              float wet = field(p.xy).x;
              if (wet < 0.01) continue;
              vec2 q = (p.xy - uDrift - uSlant * p.z) / 1400.0;
              float n = 0.75 * vnoise(q) + 0.25 * vnoise(q * 3.1 + 3.1), h = p.z / uH;
              // shafts: separate columns (a high cut of the noise), a little fainter near the ground
              float shaft = smoothstep(0.66 - 0.12 * wet, 0.74 - 0.12 * wet, n) * (0.6 + 0.4 * h) * min(1.0, wet * 2.5);
              // the cloud above: a wider, darker layer in the top of the slab
              float cloud = smoothstep(0.54 - 0.1 * wet, 0.68 - 0.1 * wet, n) * smoothstep(0.8, 0.88, h) * min(1.0, wet * 2.5);
              // faded out near the camera (around the map centre and in front of it), so it does not
              // veil what you are looking at; seen from further away
              float near = smoothstep(0.45 * uNear, 1.1 * uNear, length(p - a));
              float dS = shaft * 1.6e-3 * uShaftA * near, dC = cloud * 2.2e-3 * uShaftA * near, d = dS + dC;
              if (d <= 0.0) continue;
              float al = 1.0 - exp(-d * ds);
              col += T * al * (dS * uShaft + dC * uCloud) / d; T *= 1.0 - al;
            }
          }
          // premultiplied: the volume in front, the shadow (black) behind it
          gl_FragColor = vec4(col, 1.0 - T * (1.0 - shade));
        }` }));
      const comp = new THREE.Mesh(quad, new THREE.ShaderMaterial({ uniforms: { uTex: { value: null } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: "uniform sampler2D uTex; varying vec2 vUv; void main() { gl_FragColor = texture2D(uTex, vUv); }" }));
      march.frustumCulled = comp.frustumCulled = false;
      cloudScene.add(march); compScene.add(comp);
      compScene.userData.mat = comp.material;
    }
    return {
      // c = cloudFrame; m = the map's mercator → clip matrix. Ray marches the clouds into the target.
      clouds(c, m) {
        if (lost) return;
        if (!cloudScene) cloudSetup();
        const w = Math.max(1, Math.floor(c.cw * c.scale)), h = Math.max(1, Math.floor(c.ch * c.scale));
        if (!rt) {
          rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
          compScene.userData.mat.uniforms.uTex.value = rt.texture;
        } else if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
        // local metres (x east, y north, z up) around the origin → mercator → clip; inverted in doubles
        Tm.set(c.ms, 0, 0, c.ox, 0, -c.ms, 0, c.oy, 0, 0, c.ms, 0, 0, 0, 0, 1);
        U.uInv.value.copy(P.fromArray(m).multiply(Tm).invert());
        // distance from the camera to the ground at the screen centre (or to the far plane)
        va.set(0, 0, -1, 1).applyMatrix4(P); va.divideScalar(va.w); vb.set(0, 0, 1, 1).applyMatrix4(P); vb.divideScalar(vb.w);
        const t = va.z > 0 && vb.z < 0 ? va.z / (va.z - vb.z) : 1;
        U.uNear.value = Math.max(200, Math.hypot(vb.x - va.x, vb.y - va.y, vb.z - va.z) * t);
        U.uRes.value.set(w, h);                      // exactly the target's size (gl_FragCoord → NDC)
        U.uN.value = c.n;
        for (let i = 0; i < c.n; i++) U.uS.value[i].set(c.pts[i * 4], c.pts[i * 4 + 1], c.pts[i * 4 + 2], c.pts[i * 4 + 3]);
        U.uDrift.value.set(c.drift[0], c.drift[1]); U.uSlant.value.set(c.slant[0], c.slant[1]);
        U.uShadeA.value = c.shadeA; U.uShaftA.value = c.shaftA;
        U.uShaft.value.set(c.shaft[0], c.shaft[1], c.shaft[2]); U.uCloud.value.set(c.cloud[0], c.cloud[1], c.cloud[2]);
        renderer.setRenderTarget(rt); renderer.clear(); renderer.render(cloudScene, camera); renderer.setRenderTarget(null);
        hasClouds = true;
      },
      noClouds() { hasClouds = false; },
      get lost() { return lost; },
      // w = wxFrame. Composites the clouds and draws the particles, or clears the canvas once when
      // there is nothing to show.
      draw(w) {
        if (lost) return;
        const parts = w.count > 0 && w.n > 0;
        if (!parts && !hasClouds) { if (dirty) { renderer.clear(); dirty = false; } return; }
        if (w.cw !== cw || w.ch !== ch || w.pr !== pr) { cw = w.cw; ch = w.ch; pr = w.pr; renderer.setPixelRatio(pr); renderer.setSize(cw, ch, false); }
        renderer.clear();
        if (hasClouds) renderer.render(compScene, camera);
        dirty = true;
        if (!parts) return;
        if (w.count !== drawn) { geo.setDrawRange(0, w.count); drawn = w.count; }
        pU.uTime.value = w.time; pU.uRes.value.set(w.cw, w.ch); pU.uPR.value = w.pr; pU.uN.value = w.n;
        pU.uSlant.value.set(w.slant[0], w.slant[1]); pU.uAlpha.value = w.alpha;
        pU.uRain.value.set(w.rain[0], w.rain[1], w.rain[2]);
        for (let i = 0; i < w.n; i++) pU.uP.value[i].set(w.pts[i * 4], w.pts[i * 4 + 1], w.pts[i * 4 + 2], w.pts[i * 4 + 3]);
        renderer.render(scene, camera);
      },
      clear() { if (dirty && !lost) { renderer.clear(); dirty = false; } }
    };
  }

  // Part ids (shader): 0 fixed colour, 1 paint (line colour), 2 lower paint (darker line colour),
  // 3 headlights (blink amber in a queue, brighter at night), 4 tail lights, 5 destination sign, 6 roof (pale paint)
  const PART = { paint: 1, paint_low: 2, headlights: 3, taillights: 4, sign: 5, roof: 6 };
  function makeFleet(THREE, parts) {
    // ----- geometry: the body merged into one mesh, one wheel (four instances per bus)
    const bodyParts = parts.filter(p => p.name !== "tyre" && p.name !== "rim");
    const wheelParts = parts.filter(p => p.name === "tyre" || p.name === "rim");
    const axles = parts.filter(p => p.name === "tyre").map(p => p.at);
    const merge = (list, withPart) => {
      const n = list.reduce((s, p) => s + p.pos.length, 0);
      const pos = new Float32Array(n), nor = new Float32Array(n), col = new Float32Array(n), part = withPart ? new Float32Array(n / 3) : null;
      let o = 0;
      for (const p of list) {
        for (let i = 0; i < p.pos.length; i += 3) {
          for (let c = 0; c < 3; c++) { pos[o + i + c] = p.pos[i + c] + (withPart ? p.at[c] : 0); nor[o + i + c] = p.nor[i + c]; col[o + i + c] = p.color[c]; }
          if (part) part[(o + i) / 3] = PART[p.name] || 0;
        }
        o += p.pos.length;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      if (part) g.setAttribute("part", new THREE.BufferAttribute(part, 1));
      g.computeBoundingBox();
      return g;
    };
    const bodyGeo = merge(bodyParts, true), wheelGeo = merge(wheelParts, false);
    const bb = bodyGeo.boundingBox;
    const dims = { len: bb.max.x - bb.min.x, wid: bb.max.z - bb.min.z, h: bb.max.y };
    const wheelR = wheelGeo.boundingBox.max.y;

    // ----- materials: Lambert with per-bus paint / lamp / sign colours
    // flat = the whole bus in its line colour, unlit (used for the "x-ray" view through buildings)
    const bodyMaterial = (opacity, flat = false) => {
      const m = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
      m.customProgramCacheKey = () => flat ? "bus-flat" : "bus";
      m.onBeforeCompile = sh => {
        sh.vertexShader = sh.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float part;\nattribute vec3 aPaint;\nattribute vec3 aLamp;\nattribute vec3 aSign;\nvarying float vGlow;")
          .replace("#include <color_vertex>", `vColor = color; vGlow = 0.0;
            if (part > 0.5 && part < 1.5) vColor = aPaint;
            else if (part > 1.5 && part < 2.5) vColor = aPaint * 0.62;
            else if (part > 2.5 && part < 3.5) { vColor = aLamp; vGlow = 1.0; }
            else if (part > 3.5 && part < 4.5) { vGlow = 0.6; }
            else if (part > 4.5 && part < 5.5) { vColor = aSign; vGlow = 1.0; }
            else if (part > 5.5) vColor = aPaint * 0.92 + 0.05;
            ${flat ? "vColor = aPaint; vGlow = 1.0;" : ""}`);
        sh.fragmentShader = sh.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying float vGlow;")
          .replace("#include <opaque_fragment>", "outgoingLight = mix(outgoingLight, diffuseColor.rgb, vGlow);\n#include <opaque_fragment>");
      };
      return m;
    };
    // Drawn before the buses, only where something (a building) is in front: blended by hand so it
    // can go in the opaque pass, which three.js draws first
    const xrayMat = bodyMaterial(0.4, true);
    Object.assign(xrayMat, { transparent: false, depthWrite: false, depthFunc: THREE.GreaterDepth, blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    const wheelMaterial = opacity => new THREE.MeshLambertMaterial({ vertexColors: true, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
    // A soft shadow under each bus, and a pool of light in front of it at night
    const blob = (inner, outer) => {
      const c = document.createElement("canvas"); c.width = c.height = 64;
      const x = c.getContext("2d"), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, inner); g.addColorStop(0.55, inner.replace(/[\d.]+\)$/, m => (parseFloat(m) * 0.6) + ")")); g.addColorStop(1, outer);
      x.fillStyle = g; x.fillRect(0, 0, 64, 64);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    };
    const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({ map: blob("rgba(0,0,0,0.5)", "rgba(0,0,0,0)"), transparent: true, depthWrite: false });
    const beamTex = (() => {   // a fan of light: bright and narrow at the bumper, wide and faint further out
      const c = document.createElement("canvas"); c.width = 128; c.height = 64;
      const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 128, 0);
      g.addColorStop(0, "rgba(255,212,90,0.75)"); g.addColorStop(1, "rgba(255,212,90,0)");
      x.filter = "blur(3px)"; x.fillStyle = g;
      x.beginPath(); x.moveTo(4, 24); x.lineTo(124, 6); x.lineTo(124, 58); x.lineTo(4, 40); x.closePath(); x.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    const beamMat = new THREE.MeshBasicMaterial({ map: beamTex, transparent: true, depthWrite: false });

    const scene = new THREE.Scene();
    const hemi = new THREE.HemisphereLight(0xffffff, 0xb4b8c0, 2.1); scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.3); sun.position.set(-0.45, 1, -0.3); scene.add(sun);
    const wxGl = makeWeatherGl(THREE, scene);

    // Two sets: normal buses, and see-through ones (probably in a tunnel)
    let cap = 0;
    const sets = [{ opacity: 1 }, { opacity: 0.35 }];
    function build(n) {
      cap = n;
      for (const s of sets) {
        for (const m of [s.body, s.wheels, s.shadow, s.beam, s.xray]) if (m) { scene.remove(m); m.dispose(); }
        const g = new THREE.BufferGeometry();
        for (const a of ["position", "normal", "color", "part"]) g.setAttribute(a, bodyGeo.getAttribute(a));
        s.paint = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
        s.lamp = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
        s.sign = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
        g.setAttribute("aPaint", s.paint); g.setAttribute("aLamp", s.lamp); g.setAttribute("aSign", s.sign);
        s.body = new THREE.InstancedMesh(g, s.bodyMat || (s.bodyMat = bodyMaterial(s.opacity)), n);
        s.wheels = new THREE.InstancedMesh(wheelGeo, s.wheelMat || (s.wheelMat = wheelMaterial(s.opacity)), n * axles.length);
        s.shadow = new THREE.InstancedMesh(flat, shadowMat, n);
        s.beam = new THREE.InstancedMesh(flat, beamMat, n);
        for (const m of [s.body, s.wheels, s.shadow, s.beam]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.count = 0; }
        s.shadow.renderOrder = 1; s.beam.renderOrder = 2; s.body.renderOrder = 3; s.wheels.renderOrder = 3;
        if (s.opacity < 1) { s.body.renderOrder = s.wheels.renderOrder = 5; scene.add(s.body, s.wheels); }
        else {
          // Where a building hides a bus, show it faintly through the building ("x-ray"), so it never disappears
          s.xray = new THREE.InstancedMesh(g, xrayMat, n);
          s.xray.instanceMatrix = s.body.instanceMatrix; s.xray.frustumCulled = false; s.xray.count = 0; s.xray.renderOrder = -1;
          scene.add(s.shadow, s.beam, s.body, s.wheels, s.xray);
        }
      }
    }
    build(64);

    // ----- doors (the model has none): on the curb side (+z = right in the direction of travel,
    // Norway drives on the right), a front door ahead of the front axle and a middle door. When a
    // bus is at a stop, a dark opening is shown and two white leaves per door swing outward.
    const DOORS = [[4.35, 5.55], [-0.05, 1.25]];        // [rear, front] edge along the bus, model metres
    const DOOR_Y = [0.32, 2.78], DOOR_Z = dims.wid / 2 + 0.03, LEAF_W = 0.6;
    const coloured = (geos) => {               // merge non-indexed geometries, each with one colour
      let n = 0; const list = geos.map(([g, c]) => { g = g.toNonIndexed(); n += g.attributes.position.count; return [g, c]; });
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), cl = new Float32Array(n * 3);
      let o = 0;
      for (const [g, c] of list) {
        pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
        for (let i = 0; i < g.attributes.position.count; i++) cl.set(c, (o + i) * 3);
        o += g.attributes.position.count; g.dispose();
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      g.setAttribute("color", new THREE.BufferAttribute(cl, 3));
      return g;
    };
    const lin = hex => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
    // openings: thin dark plates just outside the side, one per door
    const openingGeo = coloured(DOORS.map(([x0, x1]) => [new THREE.BoxGeometry(x1 - x0, DOOR_Y[1] - DOOR_Y[0], 0.02)
      .translate((x0 + x1) / 2, (DOOR_Y[0] + DOOR_Y[1]) / 2, DOOR_Z - 0.02), lin("#141a20")]));
    // a leaf: hinge at x = 0, reaching +x; white frame with a glass pane on both faces
    const lh = DOOR_Y[1] - DOOR_Y[0];
    const leafGeo = coloured([
      [new THREE.BoxGeometry(LEAF_W, lh, 0.05).translate(LEAF_W / 2, lh / 2, 0), lin("#f4f5f6")],
      [new THREE.BoxGeometry(LEAF_W * 0.7, lh * 0.55, 0.07).translate(LEAF_W / 2, lh * 0.62, 0), lin("#3a4856")]]);
    const doorMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    let doorCap = 0, openings = null, leaves = null;
    function buildDoors(n) {
      doorCap = n;
      for (const m of [openings, leaves]) if (m) { scene.remove(m); m.dispose(); }
      openings = new THREE.InstancedMesh(openingGeo, doorMat, n);
      leaves = new THREE.InstancedMesh(leafGeo, doorMat, n * DOORS.length * 2);
      for (const m of [openings, leaves]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.count = 0; m.renderOrder = 3; scene.add(m); }
    }
    buildDoors(16);

    const camera = new THREE.Camera();
    let renderer = null;
    const M = new THREE.Matrix4(), W = new THREE.Matrix4(), B = new THREE.Matrix4(), X = new THREE.Matrix4(), V = new THREE.Vector3();
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3(), eul = new THREE.Euler(0, 0, 0, "YXZ");
    const col = new THREE.Color();
    const rgbCache = new Map();    // css colour -> linear [r, g, b]; parsed once
    const setRGB = (attr, i, css) => {
      let c = rgbCache.get(css);
      if (!c) { col.set(css); c = [col.r, col.g, col.b]; rgbCache.set(css, c); }
      attr.array[i * 3] = c[0]; attr.array[i * 3 + 1] = c[1]; attr.array[i * 3 + 2] = c[2];
    };

    return {
      dims, wheelR,
      // buses: [{ x, z (metres east/south of ref), heading φ, k, bob, roll, spin, paint, lamp, sign, tun, night }]
      // ref.light: { hemi, sun, dir: [x, y, z] } (the sun); ref.wx: the weather (see wxFrame)
      render(gl, matrix, ref, buses) {
        if (!renderer) {
          renderer = new THREE.WebGLRenderer({ canvas: map3.getCanvas(), context: gl, antialias: true });
          renderer.autoClear = false;
        }
        if (buses.length > cap) build(Math.ceil(buses.length * 1.5));
        const n = [0, 0], nw = [0, 0];
        let nd = 0, nl = 0;
        if (buses.length > doorCap) buildDoors(Math.ceil(buses.length * 1.5));
        for (const b of buses) {
          const s = sets[b.tun ? 1 : 0], i = n[b.tun ? 1 : 0]++;
          eul.set(b.roll, b.heading, 0); quat.setFromEuler(eul);
          pos.set(b.x, b.bob, b.z); scl.set(b.k, b.k, b.k);
          B.compose(pos, quat, scl);
          s.body.setMatrixAt(i, B);
          setRGB(s.paint, i, b.paint); setRGB(s.lamp, i, b.lamp); setRGB(s.sign, i, b.sign);
          if (ref.wheels) for (const a of axles) {
            X.makeRotationZ(-b.spin).setPosition(a[0], a[1], a[2]);
            s.wheels.setMatrixAt(nw[b.tun ? 1 : 0]++, M.multiplyMatrices(B, X));
          }
          if (!b.tun && ref.doors && b.door > 0.01) {
            // ease in/out; leaves swing out to 80°: the left leaf (hinged at the rear edge) by −a,
            // the right one (hinged at the front edge, reaching back) by π + a
            const e = b.door * b.door * (3 - 2 * b.door), a = e * 1.4;
            openings.setMatrixAt(nd, B);
            for (const [x0, x1] of DOORS) {
              X.makeRotationY(-a).setPosition(x0, DOOR_Y[0], DOOR_Z + 0.02);
              leaves.setMatrixAt(nl++, M.multiplyMatrices(B, X));
              X.makeRotationY(Math.PI + a).setPosition(x1, DOOR_Y[0], DOOR_Z + 0.02);
              leaves.setMatrixAt(nl++, M.multiplyMatrices(B, X));
            }
            nd++;
          }
          if (!b.tun) {
            pos.set(b.x, 0.04 * b.k, b.z); eul.set(0, b.heading, 0); quat.setFromEuler(eul);
            scl.set(dims.len * 1.12 * b.k, 1, dims.wid * 1.9 * b.k);
            s.shadow.setMatrixAt(i, M.compose(pos, quat, scl));
            if (b.night) {
              const f = (dims.len / 2 + 4) * b.k;
              pos.set(b.x + Math.cos(b.heading) * f, 0.06 * b.k, b.z - Math.sin(b.heading) * f);
              scl.set(8.4 * b.k, 1, 6 * b.k);
            } else scl.set(0, 0, 0);
            s.beam.setMatrixAt(i, M.compose(pos, quat, scl));
          }
        }
        for (const [j, s] of sets.entries()) {
          s.body.count = s.shadow.count = s.beam.count = n[j]; s.wheels.count = nw[j];
          if (s.xray) s.xray.count = ref.xray ? ref.nXray : 0;
          for (const m of [s.body, s.wheels, s.shadow, s.beam]) m.instanceMatrix.needsUpdate = true;
          s.paint.needsUpdate = s.lamp.needsUpdate = s.sign.needsUpdate = true;
        }
        openings.count = nd; leaves.count = nl;
        if (nd) openings.instanceMatrix.needsUpdate = leaves.instanceMatrix.needsUpdate = true;
        hemi.intensity = ref.light.hemi; sun.intensity = ref.light.sun;
        sun.position.set(ref.light.dir[0], ref.light.dir[1], ref.light.dir[2]);
        wxGl.update(ref.wx, gl);
        // Local metres (x east, y up, z south) around ref, into MapLibre's mercator clip space
        W.makeTranslation(ref.x, ref.y, 0).scale(V.set(ref.s, -ref.s, ref.s)).multiply(X.makeRotationX(Math.PI / 2));
        camera.projectionMatrix.fromArray(matrix).multiply(W);
        renderer.resetState();
        // MapLibre owns the canvas and its size (in device pixels): match it every frame (pixel ratio stays 1)
        renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        renderer.render(scene, camera);
      }
    };
  }
  const threeReady = import(THREE_URL);
  let drops = null;                 // rain/snow and cloud canvas, once three.js has loaded (also with block buses)
  threeReady.then(THREE => { drops = makeDrops(THREE, () => { cloudStale(); cloudPaint(); }); kick(); }).catch(() => {});
  const fleetReady = Promise.all([threeReady, loadGlb(MODEL_URL)])
    .then(([THREE, parts]) => makeFleet(THREE, parts))
    .catch(e => { console.warn("3D-kart: bruker enkle klosser for bussene, fikk ikke lastet 3D-modellen:", e?.message || e); return null; });

  map3.on("load", () => {
    // Hide shops, cafés and other points of interest so the buses stand out; keep street
    // names and public transport stops (bus, light rail, train, ferry)
    for (const l of map3.getStyle().layers) {
      if (l["source-layer"] === "poi" && !/transit|station|ferry|airport/i.test(l.id)) map3.setLayoutProperty(l.id, "visibility", "none");
    }
    map3.addSource("routes3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map3.addSource("buses3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map3.addSource("labels3d", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const firstSymbol = map3.getStyle().layers.find(l => l.type === "symbol")?.id;
    map3.addLayer({ id: "routes3d", type: "line", source: "routes3d", layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 6], "line-opacity": 0.75 } }, firstSymbol);
    map3.addLayer({ id: "queue3d", type: "circle", source: "labels3d", filter: ["==", ["get", "queue"], true],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 8, 17, 26], "circle-color": "#f59e0b", "circle-opacity": 0.35, "circle-pitch-alignment": "map" } });
    // Fallback: each bus as a little model made of blocks (only used if three.js or the model failed)
    const busPaint = op => ({ "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": ["get", "base"], "fill-extrusion-opacity": op, "fill-extrusion-vertical-gradient": true });
    map3.addLayer({ id: "buses3d", type: "fill-extrusion", source: "buses3d", filter: ["!=", ["get", "tun"], true], paint: busPaint(1) });
    map3.addLayer({ id: "buses3d-tun", type: "fill-extrusion", source: "buses3d", filter: ["==", ["get", "tun"], true], paint: busPaint(0.35) });
    // The three.js buses; also tracks the camera matrix for the labels and for tapping a bus
    map3.addLayer({ id: "buses3d-gl", type: "custom", renderingMode: "3d", render: (gl, matrix) => renderGl(gl, matrix) });
    map3.on("click", e => { const k = pick(e.point); if (k) openBus(k); });
    let hoverT = 0;
    map3.on("mousemove", e => { if (e.originalEvent.timeStamp - hoverT < 80) return; hoverT = e.originalEvent.timeStamp; map3.getCanvas().style.cursor = pick(e.point) ? "pointer" : ""; });
    map3.on("zoomend", () => push());
    ready = true;
    fleetReady.then(f => { fleet = f; useBlocks = !f; push(); applyLight(); map3.triggerRepaint(); kick(); });
    updateSun(); applyWeather(); wxSchedule(300);
    update(Date.now());
  });

  const cssColor = code => {
    const i = colorIdx(code);
    return (i == null ? "" : getComputedStyle(document.documentElement).getPropertyValue(`--c${i}`).trim()) || "#7d8a84";
  };
  // Headlights: when the sun is low enough at the map centre (View3D.night forces them on/off)
  // Without weather.js (failed to load): the old rough check for Bergen, at most once a minute
  let nightAt = 0, nightWas = false;
  const isNight = () => {
    if (window.View3D?.night != null) return !!window.View3D.night;
    if (wx.W) return wx.day < 0.35;
    if (Date.now() - nightAt < 60000) return nightWas;
    nightAt = Date.now();
    return (nightWas = sunDown());
  };
  const sunDown = () => {
    // Sun below the horizon in Bergen (rough solar elevation, good to a degree or two)
    const d = new Date(), day = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
    const decl = -23.44 * Math.cos(2 * Math.PI / 365 * (day + 10)) * Math.PI / 180;
    const hourAngle = ((d.getUTCHours() + d.getUTCMinutes() / 60 + 5.32 / 15) - 12) * 15 * Math.PI / 180, lat = 60.39 * Math.PI / 180;
    return Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle) < Math.sin(-3 * Math.PI / 180);
  };

  // ---------- Weather and light (MET Norway; helpers in weather.js) ----------
  // The weather follows the map view: after the map has been still for a second, the centre (and,
  // zoomed out, four more points) are looked up per ~2.5 km grid cell, cached until met.no's
  // Expires. Light follows the sun at the map centre. «Vær» turns rain/snow, sky and the chip off;
  // the light by time of day stays.
  const wxUi = { box: host.querySelector(".v3wx"), btn: host.querySelector(".v3wx-btn"), chip: host.querySelector(".v3wx-chip"), text: host.querySelector(".v3wx-chip span") };
  const wx = {
    on: store.get("bb.wx3d", true), W: null, fetcher: null, samples: [], centre: null, place: "", seq: 0, timer: 0, tick: 0, lastFetch: 0,
    sun: { elevation: 30, azimuth: 180 }, day: 1, maxDensity: 0, fogA: 0, draws: 0, windTo: null, windSpeed: 0, skyKey: "", lightKey: "",
    origin: null, cloudy: false, cloudDraws: 0, activeAt: performance.now(),
    drift: [0, 0], driftAt: 0, vx: 0, vy: 0
  };
  // Filled in place every frame and handed to the bus layer (no allocations per frame)
  const wxFrame = { mul: [1, 1, 1], fog: [0, 0, 0, 0], pts: new Float32Array(20), n: 0, count: 0, time: 0, cw: 1, ch: 1, pr: 1,
    slant: [0, 0], alpha: 1, rain: [0.45, 0.52, 0.62] };
  const cloudFrame = { ox: 0, oy: 0, ms: 1, pts: new Float32Array(20), n: 0, drift: [0, 0], slant: [0, 0], shadeA: 0, shaftA: 0,
    shaft: [0.5, 0.55, 0.6], cloud: [0.3, 0.33, 0.38], cw: 1, ch: 1, scale: 0.5 };
  const lightFrame = { hemi: 2.1, sun: 1.3, dir: [-0.45, 1, -0.3] };
  const wxReady = (window.Weather ? Promise.resolve() : loadFile("weather.js")).then(() => {
    wx.W = window.Weather;
    let storage = null; try { storage = window.localStorage; } catch {}
    wx.fetcher = wx.W.createFetcher({ storage });
    updateSun(); applyWeather();
  }).catch(e => console.warn("3D-kart: fikk ikke lastet været:", e?.message || e));
  const setWxButton = () => { wxUi.btn.setAttribute("aria-pressed", String(wx.on)); wxUi.chip.hidden = !wx.on || !wxUi.text.textContent; };
  setWxButton();
  wxUi.btn.addEventListener("click", () => {
    wx.on = !wx.on; store.set("bb.wx3d", wx.on); setWxButton();
    applyWeather();
    if (wx.on) wxFetch();
    map3.triggerRepaint(); kick();
  });

  function updateSun() {
    if (!wx.W) return;
    const c = map3.getCenter();
    wx.sun = wx.W.solarPosition(new Date(), c.lat, c.lng);
    wx.day = wx.W.daylight(wx.sun.elevation);
    applyLight();
  }
  const cloudNow = () => wx.on && wx.centre ? (wx.centre.fog ? 1 : wx.centre.cloud ?? 0.5) : 0.3;
  function applyLight() {
    let day = wx.day, el = wx.sun.elevation;
    const cloud = cloudNow(), az = wx.sun.azimuth * Math.PI / 180;
    // the buses (three.js): dimmer at night but always readable; the sun from where it is (not below 8°)
    const e = Math.max(8, el) * Math.PI / 180;
    lightFrame.hemi = 2.1 * (0.45 + 0.55 * day) * (1 - 0.15 * cloud);
    lightFrame.sun = 1.3 * day * (1 - 0.6 * cloud);
    lightFrame.dir[0] = Math.sin(az) * Math.cos(e); lightFrame.dir[1] = Math.sin(e); lightFrame.dir[2] = -Math.cos(az) * Math.cos(e);
    // map, buildings and sky: darkened (bluish) at dusk and night, a little under thick cloud
    const k = 1 - 0.12 * cloud;
    wxFrame.mul[0] = (0.40 + 0.60 * day) * k; wxFrame.mul[1] = (0.44 + 0.56 * day) * k; wxFrame.mul[2] = (0.58 + 0.42 * day) * k;
    wxFrame.rain[0] = 0.45 + 0.35 * (1 - day); wxFrame.rain[1] = 0.52 + 0.32 * (1 - day); wxFrame.rain[2] = 0.62 + 0.28 * (1 - day);
    // shadows only with the sun up; shafts and cloud lit like the (darkened) scene, snow paler
    const lum = (wxFrame.mul[0] + wxFrame.mul[1] + wxFrame.mul[2]) / 3, snowy = wx.centre?.kind ?? 0;
    cloudFrame.shadeA = 0.34 * day;
    cloudFrame.shaftA = 1;
    for (let i = 0; i < 3; i++) {
      cloudFrame.shaft[i] = lum * (0.5 + 0.06 * i + 0.3 * snowy);
      cloudFrame.cloud[i] = lum * (0.28 + 0.04 * i + 0.1 * snowy);
    }
    wxFrame.fog[0] = 0.25 + 0.57 * day; wxFrame.fog[1] = 0.28 + 0.56 * day; wxFrame.fog[2] = 0.34 + 0.52 * day; wxFrame.fog[3] = wx.fogA;
    if (!ready || !wx.W) return;
    // With block buses (three.js failed) there is no darkening/fog pass: keep the map's light and
    // sky in daylight so the scene stays consistent (headlights still follow the sun)
    if (useBlocks) { day = 1; el = Math.max(el, 20); }
    // MapLibre's light (shades the 3D buildings): from the sun's direction by day, a dim blue at night
    const light = day < 0.2
      ? { anchor: "map", position: [1.5, 210, 40], color: "#8193b8", intensity: 0.35 }
      : { anchor: "map", position: [1.5, Math.round(wx.sun.azimuth), Math.round(90 - Math.min(75, Math.max(12, el)))],
          color: mixColor("#8193b8", "#ffffff", day), intensity: 0.3 + 0.2 * day * (1 - 0.5 * cloud) };
    const lk = JSON.stringify(light);
    if (lk !== wx.lightKey) { wx.lightKey = lk; try { map3.setLight(light); } catch (err) { console.warn("3D-kart: lys", err); } }
    // Sky: blue to grey with the cloud cover, a warm horizon around sunrise/sunset, fog
    const dusk = Math.max(0, 1 - Math.abs(el) / 6);
    const sky = wx.W.skyFor(cloud, !!(wx.on && wx.centre?.fog), dusk);
    const sk = JSON.stringify(sky);
    if (sk !== wx.skyKey && map3.setSky) { wx.skyKey = sk; try { map3.setSky(sky); } catch (err) { console.warn("3D-kart: himmel", err); } }
  }
  const mixColor = (a, b, t) => {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = s => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
  };

  // Nearest stop (of the lines already loaded) to the map centre, within 1.5 km
  function placeName(lat, lon) {
    let best = null, bd = 1500;
    try {
      for (const r of routes.values()) for (const p of allPatterns(r)) for (const q of p.quays || []) {
        if (!q.pos) continue;
        const d = dist([lat, lon], q.pos);
        if (d < bd) { bd = d; best = q.spName || q.name; }
      }
    } catch {}
    return best;
  }
  function refreshChip() {
    const text = wx.on && wx.centre && wx.W ? wx.W.chipText(wx.place, wx.centre, Date.now()) : "";
    if (wxUi.text.textContent !== text) wxUi.text.textContent = text;
    setWxButton();
  }
  // What the samples mean for this frame's particles etc. (recomputed when the weather changes)
  function applyWeather() {
    if (!wx.W) return;
    const s0 = wx.on ? wx.samples : [];
    wx.centre = s0[0]?.s || null;
    wx.maxDensity = 0;
    // particles only where it is actually wet (the chip's threshold)
    for (const p of s0) { p.d = p.s.rate >= wx.W.WET ? wx.W.rateToDensity(p.s.rate) : 0; wx.maxDensity = Math.max(wx.maxDensity, p.d); }
    // Slant from the wind (at the centre, or the first sample that has it), relative to the camera
    const ws = s0.find(p => p.s.windSpeed != null)?.s;
    wx.windTo = ws ? ws.windFrom : null; wx.windSpeed = ws ? ws.windSpeed : 0;
    // haze in heavy rain/snow, fog from the symbol code
    wx.fogA = !wx.on ? 0 : wx.centre?.fog ? 0.5 : Math.min(0.16, wx.maxDensity * 0.16);
    // Clouds and showers: sample points in km around a fixed origin (set once; again only if the
    // map has moved very far, which makes the noise jump once)
    const c = map3.getCenter(), cf = cloudFrame;
    if (!wx.origin || Math.abs(mercX(c.lng) - wx.origin.ox) / wx.origin.ms > 3e5 || Math.abs(mercY(c.lat) - wx.origin.oy) / wx.origin.ms > 3e5)
      wx.origin = { ox: mercX(c.lng), oy: mercY(c.lat), ms: meterScale(c.lat) };
    cf.ox = wx.origin.ox; cf.oy = wx.origin.oy; cf.ms = wx.origin.ms; cf.n = 0;
    let anyShade = 0, anyShower = 0;
    for (const p of s0) {
      if (cf.n >= 5) break;
      const i = cf.n++ * 4, sh = wx.W.showerOf(p.s), cv = wx.W.shadeCover(p.s);
      cf.pts[i] = (mercX(p.lon) - cf.ox) / cf.ms / 1000; cf.pts[i + 1] = -(mercY(p.lat) - cf.oy) / cf.ms / 1000;
      cf.pts[i + 2] = sh; cf.pts[i + 3] = cv;
      anyShade = Math.max(anyShade, cv); anyShower = Math.max(anyShower, sh);
    }
    wx.shower = anyShower;
    wx.cloudy = wx.on && cf.n > 0 && (anyShade > 0.1 || anyShower > 0);
    // drift velocity (clouds a little faster than the ground wind) and the rain's slant: rain at
    // height z fell from upwind, ~7 m/s fall speed, capped. Integrated in cloudUpdate, so a new
    // wind changes the speed, not the position.
    const v = wx.W.driftOf(wx.windTo, wx.windSpeed * 1.5, 1), u = wx.W.driftOf(wx.windTo, 1, 1), k = Math.min(0.8, wx.windSpeed / 7);
    wx.vx = v.x; wx.vy = v.y; cf.slant[0] = -u.x * k; cf.slant[1] = -u.y * k;
    applyLight(); refreshChip();
    map3.triggerRepaint(); kick(); cloudStale(); cloudPaint(); wake();
  }
  async function wxFetch() {
    if (!wx.on || !running || document.hidden || !wx.fetcher || !ready) return;
    const c = map3.getCenter(), cv = map3.getCanvas(), w = cv.clientWidth, h = cv.clientHeight;
    // tilted, the top corners are at (or beyond) the horizon: use points a third of the way down
    const top = map3.getPitch() > 50 ? h * 0.35 : 0;
    const corners = [[0, top], [w, top], [w, h], [0, h]].map(([x, y]) => { const p = map3.unproject([x, y]); return { lat: p.lat, lon: p.lng }; });
    const pts = wx.W.samplePoints({ lat: c.lat, lon: c.lng }, corners);
    const seq = ++wx.seq;
    wx.lastFetch = Date.now();
    const out = await wx.fetcher.update(pts);
    if (seq !== wx.seq) return;          // the view moved on meanwhile
    wx.samples = out.filter(p => p.s);
    wx.place = placeName(c.lat, c.lng) || "";
    applyWeather();
  }
  // Only once the map has been still for a second; never while dragging
  const wxSchedule = (ms = 1000) => { clearTimeout(wx.timer); wx.timer = setTimeout(wxFetch, ms); };
  map3.on("movestart", () => clearTimeout(wx.timer));
  map3.on("moveend", () => { updateSun(); wxSchedule(); });
  // Every minute: sun, chip text («opphold ca.» counts down); every 5 minutes: expired cells again
  function wxTick() {
    if (!running || document.hidden) return;
    updateSun(); refreshChip();
    if (Date.now() - wx.lastFetch > 5 * 60000) wxFetch();
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && running) { wxTick(); kick(); cloudStale(); cloudPaint(); wake(); } });
  // Particles need a new frame all the time (not with reduced motion: then they stand still)
  const wxAnimating = () => running && wx.on && !reduceMotion && !document.hidden && wx.maxDensity > 0 && !!drops;
  // Draw the rain/snow canvas for the map as it is now (positions from the last map frame)
  function wxDraw(ts) {
    if (!drops) return;
    if (!running || !mat) { drops.clear(); return; }
    const c = map3.getCanvas();
    wxUpdateFrame(c.clientWidth, c.clientHeight, ts);
    drops.draw(wxFrame);
    if (wxFrame.count) wx.draws++;   // (for tests)
  }
  // The weather canvas follows the map only when the camera moved (the map also renders for buses
  // easing, which changes nothing here): the clouds are ray marched at most CLOUD_MOVE_FPS times a
  // second while moving, with a last one once it stops; the composite and still particles (no
  // precipitation, reduced motion) are redrawn with the frame.
  const CLOUD_MS = 200;             // drift timer (5 fps)
  const CLOUD_IDLE_MS = 120000;     // the drift stops after this long without interaction or new weather
  const CLOUD_MOVE_MS = 1000 / 15;  // CLOUD_MOVE_FPS = 15
  const lastRenderM = new Float64Array(16), lastCloudM = new Float64Array(16);
  const sameM = (a, b) => { for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false; return true; };
  const cloudStale = () => { lastCloudM[0] = NaN; };
  let cloudAt = -1e9, cloudTrail = 0, cloudTimer = 0, cloudsShown = false;
  map3.on("render", () => {
    if (!mat || sameM(mat, lastRenderM)) return;
    lastRenderM.set(mat);
    const now = performance.now();
    cloudFollow(false);
    if (!wxAnimating()) wxDraw(now);
  });
  map3.on("moveend", () => cloudFollow(true));
  // Ray march for a new camera now, or - within CLOUD_MOVE_MS of the last one - once that has passed
  function cloudFollow(paint) {
    if (!wx.cloudy || !mat || sameM(mat, lastCloudM)) return;
    const now = performance.now();
    if (now - cloudAt >= CLOUD_MOVE_MS) { if (paint) cloudPaint(); else cloudUpdate(); }
    else if (!cloudTrail) cloudTrail = setTimeout(() => { cloudTrail = 0; if (mat && !sameM(mat, lastCloudM)) cloudPaint(); }, CLOUD_MOVE_MS - (now - cloudAt) + 5);
  }
  // Ray march the clouds for the map as it is now (into the target; shown by the next wxDraw)
  function cloudUpdate() {
    if (!drops) return;
    if (!running || !mat || !wx.cloudy || document.hidden || drops.lost) { if (cloudsShown) { drops.noClouds(); cloudsShown = false; } return; }
    const cv = map3.getCanvas(), f = cloudFrame, now = performance.now();
    f.cw = cv.clientWidth; f.ch = cv.clientHeight;
    if (!reduceMotion) {
      // integrate the drift; a long pause (idle, hidden) resumes where it stopped
      const dt = wx.driftAt ? Math.min(1, (now - wx.driftAt) / 1000) : 0;
      wx.drift[0] += wx.vx * dt; wx.drift[1] += wx.vy * dt;
    }
    wx.driftAt = now;
    f.drift[0] = wx.drift[0]; f.drift[1] = wx.drift[1];
    drops.clouds(f, mat);
    lastCloudM.set(mat); cloudAt = now; cloudsShown = true;
    wx.cloudDraws++;
  }
  // …and show it now
  function cloudPaint() { cloudUpdate(); if (!wxAnimating()) wxDraw(performance.now()); }   // (else the particle loop shows it)
  const cloudsDrifting = () => running && wx.on && wx.cloudy && !reduceMotion && !document.hidden && !!drops && wx.windSpeed > 0
    && performance.now() - wx.activeAt < CLOUD_IDLE_MS;
  function cloudLoop() {
    cloudTimer = 0;
    if (!cloudsDrifting()) { wx.driftAt = 0; return; }        // idle: static until woken
    if (performance.now() - cloudAt >= CLOUD_MS - 20) {         // (not again if the view just moved)
      cloudUpdate();
      if (!wxAnimating()) wxDraw(performance.now());           // (with particles their loop shows it)
    }
    cloudTimer = setTimeout(cloudLoop, CLOUD_MS);
  }
  const cloudKick = () => { if (!cloudTimer && cloudsDrifting()) cloudTimer = setTimeout(cloudLoop, CLOUD_MS); };
  // interaction, new weather or the page shown again: drift again for CLOUD_IDLE_MS
  const wake = () => { wx.activeAt = performance.now(); cloudKick(); };
  map3.on("movestart", wake);
  host.addEventListener("pointerdown", wake, { passive: true });
  // Per frame: project the samples to the screen for the particles
  function wxUpdateFrame(cw, ch, ts) {
    const f = wxFrame;
    f.cw = cw; f.ch = ch; f.pr = Math.min(2, map3.getPixelRatio?.() || 1);
    f.n = 0; f.count = 0;
    if (!wx.on || wx.maxDensity <= 0) return;
    for (const p of wx.samples) {
      if (f.n >= 5) break;
      let x = 0.5, y = -0.3;                    // behind the camera: somewhere beyond the top edge
      if (project(mercX(p.lon), mercY(p.lat), 0)) { x = proj[0] / cw; y = proj[1] / ch; }
      const i = f.n * 4;
      f.pts[i] = x; f.pts[i + 1] = y; f.pts[i + 2] = p.d; f.pts[i + 3] = p.s.kind;
      f.n++;
    }
    // up to WX_MAX particles, fewer on a small screen, and fewer again on a 3x (phone) screen
    f.count = Math.round(Math.min(WX_MAX, Math.max(600, cw * ch / 150)) * (window.devicePixelRatio > 2 ? 0.6 : 1));
    f.time = reduceMotion ? 7.3 : (ts / 1000) % WX_PERIOD;
    f.alpha = reduceMotion ? 0.6 : 1;
    // Wind: blowing towards windFrom + 180°; its sideways part on screen is sin(bearing − windFrom).
    // Slant = sideways wind speed / fall speed (rain ~7 m/s, snow ~1 m/s), capped.
    if (wx.windTo != null) {
      const side = Math.sin((map3.getBearing() - wx.windTo) * Math.PI / 180) * wx.windSpeed;
      f.slant[0] = Math.max(-1.2, Math.min(1.2, side / 7)); f.slant[1] = Math.max(-2, Math.min(2, side / 1.5));
    } else { f.slant[0] = f.slant[1] = 0; }
  }

  // ---------- Fallback block buses ----------
  // A bus model as blocks around (lon, lat), rotated to its bearing. Each block is
  // [from, to] along the bus (+ is the front), [from, to] across it, and its base and top height.
  const GLASS = "#1f2b3a", TYRE = "#1a1a1a", ROOFBOX = "#d9dde2";
  function busModel(t, s, ts) {
    const k = busScale(map3.getZoom());
    const len = REAL.len * k, wid = REAL.wid * k, H = REAL.h * k, L = len / 2, Wd = wid / 2;
    const { lon, lat } = s, b = s.b * Math.PI / 180;
    const dLat = 1 / 110540, dLon = 1 / (111320 * Math.cos(lat * Math.PI / 180));
    const fx = Math.sin(b), fy = Math.cos(b), px = Math.cos(b), py = -Math.sin(b);
    const pt = (a, c) => [lon + (fx * a + px * c) * dLon, lat + (fy * a + py * c) * dLat];
    const box = ([a0, a1], [c0, c1]) => [[pt(a0, c0), pt(a1, c0), pt(a1, c1), pt(a0, c1), pt(a0, c0)]];
    const bob = s.mv && !reduceMotion ? Math.sin(ts / 140 + s.phase) * 0.025 * H : 0;
    const blinkOn = t.queue && (reduceMotion || Math.floor(ts / 450) % 2 === 0);
    const light = t.queue ? (blinkOn ? "#ffb020" : "#5a4a20") : "#fff4c2";
    const sign = t.queue ? (blinkOn ? "#ff4d3d" : "#7a2a22") : "#ffb347";
    const parts = [
      [[L * 0.42, L * 0.7], [Wd * 0.72, Wd * 1.04], 0, 0.27 * H, TYRE],
      [[L * 0.42, L * 0.7], [-Wd * 1.04, -Wd * 0.72], 0, 0.27 * H, TYRE],
      [[-L * 0.78, -L * 0.5], [Wd * 0.72, Wd * 1.04], 0, 0.27 * H, TYRE],
      [[-L * 0.78, -L * 0.5], [-Wd * 1.04, -Wd * 0.72], 0, 0.27 * H, TYRE],
      [[-L, L], [-Wd, Wd], 0.12 * H + bob, 0.55 * H + bob, t.color],
      [[-L * 0.97, L], [-Wd * 0.95, Wd * 0.95], 0.55 * H + bob, 0.84 * H + bob, GLASS],
      [[-L, L * 0.96], [-Wd, Wd], 0.84 * H + bob, H + bob, lighten(t.color, 0.12)],
      [[L * 0.93, L * 1.01], [-Wd * 0.9, Wd * 0.9], 0.5 * H + bob, 0.85 * H + bob, "#7fb2d9"],
      [[L * 0.86, L * 1.07], [-Wd * 0.85, Wd * 0.85], 0.84 * H + bob, 1.04 * H + bob, sign],
      [[L * 0.99, L * 1.04], [Wd * 0.5, Wd * 0.85], 0.2 * H + bob, 0.33 * H + bob, light],
      [[L * 0.99, L * 1.04], [-Wd * 0.85, -Wd * 0.5], 0.2 * H + bob, 0.33 * H + bob, light],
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

  // ---------- Data ----------
  function update(now) {
    if (!ready) return;
    // Routes of the chosen lines
    const routeFeatures = [];
    for (const code of lineCodes().filter(c => active.has(c))) {
      const r = routes.get(code);
      for (const p of regularPatterns(r)) if (p.poly?.length > 1) routeFeatures.push({ type: "Feature", properties: { color: cssColor(code) }, geometry: { type: "LineString", coordinates: p.poly.map(([la, lo]) => [lo, la]) } });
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
      targets.push({ key: keyOf(v), code, mine, dest: v.destinationName, lat, lon, b, color: cssColor(code), tun: !!(g && !g.overdue), queue: mo?.state === "queue", wait: !!trip.waiting,
        door: mo?.state === "stop" && !trip.waiting });   // at a stop (as on the 2D map): doors open
    }
    for (const k of [...shown.keys()]) if (!targets.some(t => t.key === k)) shown.delete(k);
    kick();
  }

  // ---------- Labels (HTML pills above the roofs) ----------
  const labels = new Map();         // key -> { el, text, w, h, x, y, on }
  function labelFor(t) {
    let L = labels.get(t.key);
    if (!L) {
      const el = document.createElement("div");
      el.className = "v3l";
      el.addEventListener("click", ev => { ev.stopPropagation(); openBus(t.key); });
      labelHost.appendChild(el);
      L = { el, text: "", w: 0, h: 0, x: -1, y: -1, on: false };
      labels.set(t.key, L);
    }
    const short = map3.getZoom() < 13.6;
    const text = short || !t.dest ? t.code : `${t.code} → ${shortDest(t.dest)}`;
    const cls = `v3l${short || !t.dest ? " short" : ""}${t.tun ? " tun" : ""}${t.queue ? " queue" : ""}`;
    if (L.text !== text || L.cls !== cls || L.color !== t.color) {
      L.el.className = cls; L.el.style.setProperty("--c", t.color);
      L.el.innerHTML = "";
      const b = document.createElement("b"); b.textContent = t.code; L.el.appendChild(b);
      if (!(short || !t.dest)) L.el.appendChild(document.createTextNode(`→ ${shortDest(t.dest)}`));
      L.text = text; L.cls = cls; L.color = t.color; L.w = 0;
    }
    return L;
  }

  // ---------- Projection helpers ----------
  let mat = null;                  // MapLibre's custom-layer matrix: mercator (0..1) → clip space
  const mercX = lon => (180 + lon) / 360;
  const mercY = lat => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;
  const meterScale = lat => 1 / (40075016.686 * Math.cos(lat * Math.PI / 180));   // mercator units per metre
  const proj = [0, 0, 0, 0];
  function project(x, y, z) {      // mercator → CSS pixels; returns false if behind the camera
    const m = mat;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12], cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-6) return false;
    const c = map3.getCanvas();
    proj[0] = (cx / cw + 1) / 2 * c.clientWidth; proj[1] = (1 - cy / cw) / 2 * c.clientHeight; proj[2] = cw;
    return true;
  }
  // Footprint of a bus in screen space: the box around its 8 corners
  function screenBox(t, s, k) {
    const dims = fleet?.dims || REAL, ms = meterScale(s.lat), b = s.b * Math.PI / 180;
    const fx = Math.sin(b), fy = -Math.cos(b), px = Math.cos(b), py = Math.sin(b);   // mercator y points south
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, w = 0;
    for (const a of [-1, 1]) for (const c of [-1, 1]) for (const h of [0, 1]) {
      const al = a * dims.len / 2 * k, cr = c * dims.wid / 2 * k;
      if (!project(mercX(s.lon) + (fx * al + px * cr) * ms, mercY(s.lat) + (fy * al + py * cr) * ms, h * dims.h * k * ms)) return null;
      x0 = Math.min(x0, proj[0]); x1 = Math.max(x1, proj[0]); y0 = Math.min(y0, proj[1]); y1 = Math.max(y1, proj[1]); w = Math.max(w, proj[2]);
    }
    return { x0, y0, x1, y1, w };
  }
  function pick(pt) {
    if (!mat) return null;
    const k = busScale(map3.getZoom());
    let best = null;
    for (const t of targets) {
      const s = shown.get(t.key);
      if (!s) continue;
      const r = screenBox(t, s, k);
      if (!r) continue;
      // at least a finger-sized target around small (far away) buses
      const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2, hw = Math.max(16, (r.x1 - r.x0) / 2 + 4), hh = Math.max(16, (r.y1 - r.y0) / 2 + 4);
      if (Math.abs(pt.x - cx) > hw || Math.abs(pt.y - cy) > hh) continue;
      if (!best || r.w < best.w) best = { key: t.key, w: r.w };
    }
    return best?.key || null;
  }

  // ---------- Drawing ----------
  const glBuses = [];              // reused per frame
  function renderGl(gl, matrix) {
    mat = matrix;
    if (!running) return;
    const z = map3.getZoom(), k = busScale(z), ts = performance.now();
    const c = map3.getCenter(), ref = { x: mercX(c.lng), y: mercY(c.lat), s: meterScale(c.lat), xray: z < 16.6 };
    const night = isNight();
    const dims = fleet?.dims || REAL;
    const doorZoom = Math.max(0, Math.min(1, z - DOORS_ZOOM + 0.5));    // 0 at zoom 14.5 .. 1 at 15.5
    // Labels: project a point above each roof, place pills greedily (queueing / chosen lines first, then nearest)
    const cand = [], cw = map3.getCanvas().clientWidth, ch = map3.getCanvas().clientHeight;
    for (const t of targets) {
      const s = shown.get(t.key);
      if (!s) continue;
      const ms = meterScale(s.lat);
      if (!t.mine && z < 14.5) continue;          // other lines ("vis alle"): labels only when zoomed in
      if (!project(mercX(s.lon), mercY(s.lat), (dims.h + 1.2) * k * ms)) continue;
      if (proj[0] < -150 || proj[0] > cw + 150 || proj[1] < -40 || proj[1] > ch + 40) continue;
      cand.push({ t, x: proj[0], y: proj[1], d: proj[2] });
    }
    cand.sort((a, b) => (b.t.queue - a.t.queue) || (b.t.mine - a.t.mine) || (a.d - b.d));
    const placed = [], seen = new Set();
    for (const c of cand) {
      if (placed.length >= 80) break;
      const L = labelFor(c.t);
      if (!L.w) { L.el.style.display = "block"; L.w = L.el.offsetWidth; L.h = L.el.offsetHeight; if (!L.on) L.el.style.display = "none"; }
      const r = { x0: c.x - L.w / 2, x1: c.x + L.w / 2, y0: c.y - L.h - 6, y1: c.y };
      if (placed.some(p => r.x0 < p.x1 && r.x1 > p.x0 && r.y0 < p.y1 && r.y1 > p.y0)) continue;
      placed.push(r); seen.add(c.t.key);
      const x = Math.round(r.x0), y = Math.round(r.y0);
      if (x !== L.x || y !== L.y) { L.el.style.transform = `translate(${x}px,${y}px)`; L.x = x; L.y = y; }
      if (!L.on) { L.el.style.display = "block"; L.on = true; }
      const zi = String(1000 - placed.length);
      if (L.el.style.zIndex !== zi) L.el.style.zIndex = zi;
    }
    for (const [key, L] of labels) {
      if (!seen.has(key) && L.on) { L.el.style.display = "none"; L.on = false; }
      if (!shown.has(key)) { L.el.remove(); labels.delete(key); }
    }
    if (!fleet) return;
    // Buses
    let nb = 0;
    const blink = !reduceMotion && Math.floor(ts / 450) % 2 === 0;
    // chosen lines first (only they get the x-ray silhouette); skip buses well outside the screen
    let nMine = 0;
    for (const pass of [true, false]) for (const t of targets) {
      if (t.mine !== pass) continue;
      const s = shown.get(t.key);
      if (!s) continue;
      const ms = meterScale(s.lat);
      if (!project(mercX(s.lon), mercY(s.lat), 0) || proj[0] < -250 || proj[0] > cw + 250 || proj[1] < -250 || proj[1] > ch + 250) continue;
      if (pass && !t.tun) nMine++;
      const moving = s.mv && !reduceMotion;
      const lampOn = t.queue ? (reduceMotion || blink) : true;
      const g = glBuses[nb] || (glBuses[nb] = {});
      nb++;
      g.x = (mercX(s.lon) - ref.x) / ref.s; g.z = (mercY(s.lat) - ref.y) / ref.s;
      g.heading = Math.PI / 2 - s.b * Math.PI / 180; g.k = k * ms / ref.s;
      g.bob = moving ? (1 + Math.sin(ts / 160 + s.phase)) * 0.03 * k : 0;
      g.roll = reduceMotion ? 0 : s.roll; g.spin = s.spin;
      g.paint = t.color; g.tun = t.tun; g.night = night;
      g.door = s.door * doorZoom;       // zooming out past DOORS_ZOOM swings them shut instead of popping
      g.lamp = t.queue ? (lampOn ? "#ffae1a" : "#4a3a1c") : night ? "#fff6d0" : "#f3ecd2";
      g.sign = t.queue ? (lampOn ? "#ff4a36" : "#6a231c") : "#ffb12e";
    }
    glBuses.length = nb;
    ref.nXray = nMine; ref.wheels = z >= 14.5;    // wheels are a few pixels when zoomed far out: skip them
    ref.doors = doorZoom > 0;                     // doors only where the model itself reads as a bus
    ref.light = lightFrame; ref.wx = wxFrame;
    fleet.render(gl, matrix, ref, glBuses);
  }

  function push(ts = performance.now()) {
    const buses = [], pts = [];
    for (const t of targets) {
      const s = shown.get(t.key);
      if (!s) continue;
      if (useBlocks) for (const part of busModel(t, s, ts))
        buses.push({ type: "Feature", properties: { key: t.key, tun: t.tun, color: part.color, base: part.base, h: part.h }, geometry: { type: "Polygon", coordinates: part.geom } });
      pts.push({ type: "Feature", properties: { key: t.key, queue: t.queue }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } });
    }
    map3.getSource("buses3d")?.setData({ type: "FeatureCollection", features: buses });
    map3.getSource("labels3d")?.setData({ type: "FeatureCollection", features: pts });
  }
  function frame(ts) {
    raf = 0;
    if (!running || !ready) return;
    const fresh = !lastTs;           // first frame after a kick: something changed, redraw the map
    const dt = Math.min(100, lastTs ? ts - lastTs : 16); lastTs = ts;
    let moving = false, pointsMoved = false, doorsMoving = false;
    // Glide towards each new position (about a second), and turn a little faster than that
    const f = reduceMotion ? 1 : 1 - Math.exp(-dt / 320), fb = reduceMotion ? 1 : 1 - Math.exp(-dt / 180);
    const wheelR = (fleet?.wheelR || 0.5) * busScale(map3.getZoom());
    for (const t of targets) {
      let s = shown.get(t.key);
      if (!s) { s = { lon: t.lon, lat: t.lat, b: t.b, mv: false, phase: Math.random() * 6, spin: 0, roll: 0, door: t.door ? 1 : 0 }; shown.set(t.key, s); pointsMoved = true; continue; }
      // doors: open/close over DOOR_MS
      const dt0 = (t.door ? 1 : 0) - s.door;
      if (dt0) { s.door = reduceMotion ? s.door + dt0 : s.door + Math.sign(dt0) * Math.min(Math.abs(dt0), dt / DOOR_MS); doorsMoving = true; }
      const dLon = (t.lon - s.lon) * f, dLat = (t.lat - s.lat) * f;
      s.lon += dLon; s.lat += dLat;
      const db = (((t.b - s.b + 540) % 360) - 180) * fb;
      s.b += db;
      s.mv = Math.abs(t.lon - s.lon) + Math.abs(t.lat - s.lat) > 2e-7;
      const metres = Math.hypot(dLon * 111320 * Math.cos(s.lat * Math.PI / 180), dLat * 110540);
      if (!reduceMotion) {
        s.spin = (s.spin + metres / wheelR) % (Math.PI * 2);
        // lean out of the turn a little while turning
        s.roll += (Math.max(-0.06, Math.min(0.06, -db * 0.02 * Math.min(1, metres * 4))) - s.roll) * 0.15;
      }
      if (s.mv || Math.abs(db) > 0.01 || Math.abs(s.roll) > 0.002) { moving = true; pointsMoved = true; }
    }
    const blinking = !reduceMotion && targets.some(t => t.queue);
    // GeoJSON (queue rings; block buses in the fallback) is cheaper to refresh less often
    if (pointsMoved) pointsDirty = true;
    if ((pointsDirty && (!pointsMoved || ts - lastPush > (useBlocks ? 45 : 120))) || (useBlocks && blinking && ts - lastPush > 150)) {
      push(ts); lastPush = ts; pointsDirty = pointsMoved;
    }
    const busy = moving || blinking || pointsMoved || doorsMoving;
    if (busy || fresh) map3.triggerRepaint();
    // Rain/snow: its own canvas at about 30 fps; the map is not redrawn for it
    const wxOn = wxAnimating();
    if (wxOn && ts - lastPaint >= 30) { wxDraw(ts); lastPaint = ts; }
    if (busy || wxOn) raf = requestAnimationFrame(frame); else lastTs = 0;
  }
  const kick = () => { if (running && ready && !raf) raf = requestAnimationFrame(frame); cloudKick(); };

  window.View3D = {
    show() {
      running = true; labelHost.hidden = false; requestAnimationFrame(() => map3.resize()); update(Date.now());
      clearInterval(wx.tick); wx.tick = setInterval(wxTick, 60000); updateSun(); wxSchedule(300); wake();
    },
    hide() {
      running = false; labelHost.hidden = true; if (raf) cancelAnimationFrame(raf); raf = 0; lastTs = 0;
      clearInterval(wx.tick); clearTimeout(wx.timer); drops?.clear();
      clearTimeout(cloudTimer); clearTimeout(cloudTrail); cloudTimer = cloudTrail = 0;
      drops?.noClouds(); cloudsShown = false; cloudStale(); lastRenderM[0] = NaN; drops?.clear();
    },
    update(now) { if (running) update(now); },
    map: map3,
    night: null,     // null = follow the sun; true/false to force headlights on/off
    weather: wx      // for testing
  };
})();
