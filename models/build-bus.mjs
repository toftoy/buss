// Builds models/bus.glb from Quaternius' "Bus.obj" (LowPoly Public Transport Pack, Feb 2017, CC0 1.0).
// Usage: node models/build-bus.mjs Bus.obj models/bus.glb <dir with node_modules containing @gltf-transform/core@4 and earcut@2>
// The OBJ is not kept in this repo; see models/CREDITS.md for where to get it.
import fs from 'fs'; import { createRequire } from 'module';
const [, , OBJ, OUT, NM] = process.argv;
const require = createRequire(NM + '/x.js');
const { Document, NodeIO } = require('@gltf-transform/core');
const earcut = require('earcut');
const P = JSON.parse(process.env.BUSP || '{}');
const LEN = P.len ?? 12, WID = P.wid ?? 2.55, HGT = P.hgt ?? 3.05, WR = P.wr ?? 0.5;

const lines = fs.readFileSync(OBJ, 'utf8').split('\n');
const V = []; let mat = '', obj = ''; const groups = {};
for (const l of lines) {
  const p = l.trim().split(/\s+/);
  if (p[0] === 'v') V.push(p.slice(1, 4).map(Number));
  else if (p[0] === 'usemtl') mat = p[1];
  else if (p[0] === 'o') obj = p[1].split('_')[0];
  else if (p[0] === 'f') {
    const ids = p.slice(1).map(q => parseInt(q) - 1);
    const g = groups[obj + '/' + mat] || (groups[obj + '/' + mat] = []);
    const vs = ids.map(i => V[i]);
    if (vs.length === 3) { g.push(vs); continue; }
    // n-gons can be concave (side panels with window openings): triangulate properly in the face's plane
    let nn = [0, 0, 0];
    for (let i = 0; i < vs.length; i++) { const a = vs[i], b = vs[(i + 1) % vs.length]; nn[0] += (a[1] - b[1]) * (a[2] + b[2]); nn[1] += (a[2] - b[2]) * (a[0] + b[0]); nn[2] += (a[0] - b[0]) * (a[1] + b[1]); }
    const ax = nn.map(Math.abs).indexOf(Math.max(...nn.map(Math.abs))), [u, v] = [[1, 2], [2, 0], [0, 1]][ax];
    const tri = earcut(vs.flatMap(p => [p[u], p[v]]));
    for (let i = 0; i < tri.length; i += 3) {
      const t = [vs[tri[i]], vs[tri[i + 1]], vs[tri[i + 2]]];
      // keep the original winding (earcut's orientation depends on the projection)
      const cr = (t[1][u] - t[0][u]) * (t[2][v] - t[0][v]) - (t[1][v] - t[0][v]) * (t[2][u] - t[0][u]);
      g.push(cr * nn[ax] >= 0 ? t : [t[0], t[2], t[1]]);
    }
  }
}
// Original: forward = -X, up = +Y, ground at y=-1.12, body x -0.28..3.81, half width 0.87.
const Y0 = -1.1215, X_F = -0.28, X_R = 3.81, ZH = 0.87;
const sz = WID / (2 * ZH), sy = HGT / (0.55 - Y0);
// piecewise stretch along the bus: front section and rear section keep proportion sz, window section takes the rest
const A = 0.16, B = 3.66, front = (A - X_F) * sz, rear = (X_R - B) * sz, mid = LEN - front - rear, sm = mid / (B - A);
const fwd = x => { // returns metres, + = forward, 0 = centre
  let d = x <= A ? (x - X_F) * sz : x <= B ? front + (x - A) * sm : front + mid + (x - B) * sz;
  return LEN / 2 - d;
};
const tf = ([x, y, z]) => [fwd(x), (y - Y0) * sy, z * sz];

const doc = new Document(); const buf = doc.createBuffer(); const scene = doc.createScene('bus');
const mats = {};
const lin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const hex = h => [1, 3, 5].map(i => lin(parseInt(h.slice(i, i + 2), 16) / 255));
const material = (name, rgb) => mats[name] || (mats[name] = doc.createMaterial(name).setBaseColorFactor([...(typeof rgb === 'string' ? hex(rgb) : rgb), 1]).setRoughnessFactor(0.8).setMetallicFactor(0));
function addMesh(name, tris, matName, rgb, nodeT, flip = true) {
  const pos = [], nor = [];
  for (const t of tris) { const [a, c, b] = flip ? t : [t[0], t[2], t[1]]; // the x axis was mirrored (forward = +x), so flip the winding back
    const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]);
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1; n = n.map(v => v / l);
    for (const v of [a, b, c]) { pos.push(...v); nor.push(...n); }
  }
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buf))
    .setMaterial(material(matName, rgb));
  const mesh = doc.createMesh(name).addPrimitive(prim);
  for (const t of (nodeT || [[0, 0, 0]])) scene.addChild(doc.createNode(name).setMesh(mesh).setTranslation(t));
  return tris.length;
}
const body = k => (groups['Bus/' + k] || []).map(t => t.map(tf));
// boxes / thin plates made here, oriented so every triangle faces away from the box centre
function orient(tris) {
  const c = [0, 1, 2].map(i => tris.reduce((s, t) => s + t[0][i] + t[1][i] + t[2][i], 0) / (tris.length * 3));
  return tris.map(([a, b, d]) => {
    const u = b.map((v, i) => v - a[i]), w = d.map((v, i) => v - a[i]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const m = [0, 1, 2].map(i => (a[i] + b[i] + d[i]) / 3 - c[i]);
    return n[0] * m[0] + n[1] * m[1] + n[2] * m[2] >= 0 ? [a, b, d] : [a, d, b];
  });
}
const hexa = P8 => { // 8 corners: [x0y0z0, x1y0z0, x1y1z0, x0y1z0, x0y0z1, x1y0z1, x1y1z1, x0y1z1]
  const f = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7], [0, 3, 7, 4], [1, 2, 6, 5]];
  return orient(f.flatMap(([a, b, c, d]) => [[P8[a], P8[b], P8[c]], [P8[a], P8[c], P8[d]]]));
};
const box = (x0, x1, y0, y1, z0, z1) => hexa([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
const nrm = t => { const [a, b, c] = t, u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]); const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const l = Math.hypot(...n) || 1; return n.map(v => v / l); };
let n = 0;
const top = groups['Bus/Top'], isRoof = t => Math.abs(nrm(t)[1]) > 0.9 && t.every(v => v[1] > 0.45);
const win = groups['Bus/Windows'], isScreen = t => t.every(v => v[0] < 0) && Math.abs(nrm(t)[0]) > 0.5;
const T = list => list.map(t => t.map(tf));
n += addMesh('paint', T(top.filter(t => !isRoof(t))), 'paint', '#3a6fc4');
n += addMesh('roof', T(top.filter(isRoof)), 'roof', '#9db7e0');
n += addMesh('paint_low', body('Bottom'), 'paint_low', '#28508f');
n += addMesh('glass', T(win.filter(t => !isScreen(t))), 'glass', '#26313d');
n += addMesh('windscreen', T(win.filter(isScreen)), 'windscreen', '#5d7c99');
n += addMesh('trim', body('Details'), 'trim', '#151617');
n += addMesh('bumper', body('Bumper'), 'bumper', '#3a3d42');
const lights = body('Lights');
n += addMesh('headlights', lights.filter(t => t[0][0] > 0), 'headlights', '#fff3c8');
n += addMesh('taillights', lights.filter(t => t[0][0] < 0), 'taillights', '#d8261c');
// destination display: a thin glowing plate on the top of the windscreen (windscreen runs from A to B, original coords)
{
  const A = [-0.14, -0.26], B = [-0.01, 0.47], nx = -0.98, ny = 0.18, t0 = 0.8, t1 = 0.96, zw = 0.6;
  const at = (t, z, o) => [A[0] + (B[0] - A[0]) * t + nx * o, A[1] + (B[1] - A[1]) * t + ny * o, z];
  const P8 = [at(t0, -zw, 0.004), at(t1, -zw, 0.004), at(t1, -zw, 0.016), at(t0, -zw, 0.016), at(t0, zw, 0.004), at(t1, zw, 0.004), at(t1, zw, 0.016), at(t0, zw, 0.016)].map(tf);
  // and a sign box on the front edge of the roof, so the front is easy to see from above
  const x0 = fwd(0.12), x1 = fwd(-0.075), yTop = tf([0, 0.55, 0])[1];
  n += addMesh('sign', [...hexa(P8), ...box(x0, x1, yTop - 0.32, yTop + 0.07, -0.6 * sz, 0.6 * sz)], 'sign', '#ffb12e', null, false);
}
// air-conditioning unit on the roof
{
  const R = tf([1.0, 0.55, 0]);
  n += addMesh('roofbox', box(R[0] - 1.6, R[0] + 1.6, R[1], R[1] + 0.28, -0.75, 0.75), 'roofbox', '#d5d9de', null, false);
}
// One wheel, centred on its axle (axis = Z), radius WR; four nodes place it.
const wheelTris = (groups['FrontWheels/Material'] || []).filter(t => t[0][2] > 0); // the +z wheel
let c = [0, 0, 0], cnt = 0; for (const t of wheelTris) for (const v of t) { c = c.map((s, i) => s + v[i]); cnt++; }
c = c.map(s => s / cnt);
const r0 = 0.1645, ws = WR / r0;
let zmin = 1e9, zmax = -1e9; for (const t of wheelTris) for (const v of t) { zmin = Math.min(zmin, v[2]); zmax = Math.max(zmax, v[2]); }
const wt = (zmax - zmin) * sz, zc = (zmin + zmax) / 2;
const w0 = wheelTris.map(t => t.map(([x, y, z]) => [-(x - c[0]) * ws, (y - c[1]) * ws, (z - zc) * sz]));
// make it symmetric: keep the outer face (+z) and the tread, mirror the outer face onto the inner side
const outer = w0.filter(t => t.every(v => v[2] > 1e-4)), band = w0.filter(t => t.some(v => v[2] > 1e-4) && t.some(v => v[2] < -1e-4));
const wheel = [...outer, ...band, ...outer.map(t => [t[0], t[2], t[1]].map(([x, y, z]) => [x, y, -z]))];
const rad = v => Math.hypot(v[0], v[1]);
const isRim = t => t.every(v => rad(v) < WR * 0.9);
const zOut = WID / 2 + (P.wo ?? 0.02) - wt / 2;
const fa = P.fa ?? (LEN / 2 - 2.4), ra = P.ra ?? fwd(3.19);
const at = [[fa, WR, zOut], [fa, WR, -zOut], [ra, WR, zOut], [ra, WR, -zOut]];
for (const ax of [fa, ra]) for (const sd of [-1, 1]) n += addMesh('arch', box(ax - WR * 1.25, ax + WR * 1.25, 0.12, WR * 2.15, sd * (WID / 2 - 0.05), sd * (WID / 2 + 0.008)), 'trim', '#151617', null, false);
n += addMesh('tyre', wheel.filter(t => !isRim(t)), 'tyre', '#1b1c1e', at);
n += addMesh('rim', wheel.filter(isRim), 'rim', '#c9ccd1', at);
console.log('triangles', n, 'wheel centre', c, 'zrange', zmin, zmax);
await new NodeIO().write(OUT, doc);
console.log('wrote', OUT, fs.statSync(OUT).size);
