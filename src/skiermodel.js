import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Procedural skier model, built from hand-shaped primitives (no external assets).
// Every body segment is one mesh with baked vertex colours, so the whole skier is
// ~18 draw calls. Segments are posed by skierrig.js.
//
// Conventions (model space and segment space): +x right, +y up, -z forward.
// Limb segments run along +y from the parent joint to the child joint.

export const DIM = {
  ankleH: 0.15, // ankle above the snow, through boot + binding + ski
  shin: 0.44,
  thigh: 0.44,
  hipHalf: 0.095,
  waistUp: 0.1, // pelvis centre -> waist
  chestLen: 0.47, // waist -> neck
  shoulder: new THREE.Vector3(0.185, 0.4, 0.02), // in chest space
  upperArm: 0.29,
  foreArm: 0.27,
  grip: 0.065, // wrist -> pole grip centre
  pole: 1.14,
  skiLen: 1.72,
};

// Colours of the current outfit (see LOOKS). Gear colours are shared by every look.
const C = {
  jacket: 0, jacketDeep: 0, yoke: 0, stripe: 0, zip: 0, pants: 0, pantsPatch: 0, accent: 0,
  gaiter: 0x2b2e33,
  helmet: 0x1c1e22,
  helmetDark: 0x0f1012,
  strap: 0x17181b,
  glove: 0x17191c,
  gloveCuff: 0x24272c,
  boot: 0x24272c,
  bootDark: 0x111316,
  buckle: 0x9aa2ab,
  skiTop: 0x16181c,
  skiAccent: 0xff7a1a,
  skiWhite: 0xf3f3f0,
  skiBase: 0x0d0e10,
  skiSide: 0xb4b9c0,
  binding: 0x2c3138,
  pole: 0x8f98a2,
  grip: 0x141619,
};

// Outfits: baggy jacket + wide pants. 'black' is the default.
export const LOOKS = {
  black: { label: 'Black', jacket: 0x1e2126, jacketDeep: 0x16181c, yoke: 0x2a2e35, stripe: 0x3a3f47, zip: 0xff6a1a, pants: 0x1a1c20, pantsPatch: 0x121417, accent: 0xff6a1a },
  red: { label: 'Red', jacket: 0xd9472b, jacketDeep: 0xa8321f, yoke: 0x2a3039, stripe: 0xf1ede4, zip: 0x15181c, pants: 0x202b3b, pantsPatch: 0x161d29, accent: 0xf1ede4 },
  ice: { label: 'Ice', jacket: 0xe9eef2, jacketDeep: 0xc9d3db, yoke: 0x3fb7c4, stripe: 0x3fb7c4, zip: 0x22262c, pants: 0x2c3a46, pantsPatch: 0x1f2a33, accent: 0x3fb7c4 },
  olive: { label: 'Olive', jacket: 0x59613f, jacketDeep: 0x464d31, yoke: 0x2f3324, stripe: 0xd9c9a3, zip: 0x1b1d16, pants: 0xb9a57e, pantsPatch: 0x9c8a66, accent: 0xff9a3c },
  // unlocked by playing free ride (freeride.js UNLOCKS); the riders on the mountain wear them too
  sunset: { label: 'Sunset', jacket: 0xf08a24, jacketDeep: 0xc96a12, yoke: 0x5a2a6e, stripe: 0xffd35c, zip: 0x2a1530, pants: 0x3b2148, pantsPatch: 0x2c1836, accent: 0xffd35c },
  retro: { label: 'Retro', jacket: 0x22b3a6, jacketDeep: 0x1a8c82, yoke: 0xf2447a, stripe: 0xf7e463, zip: 0x1d1f24, pants: 0x2b2f6b, pantsPatch: 0x212452, accent: 0xf2447a },
  camo: { label: 'Snow Camo', jacket: 0xd8dcd6, jacketDeep: 0xa9b0a8, yoke: 0x6f7a6c, stripe: 0x4c5549, zip: 0x22261f, pants: 0x8e978a, pantsPatch: 0x6c7468, accent: 0xff6a1a },
  neon: { label: 'Neon', jacket: 0xc6f22c, jacketDeep: 0x9dc21c, yoke: 0x15171b, stripe: 0x15171b, zip: 0xff3b6b, pants: 0x15171b, pantsPatch: 0x0e0f12, accent: 0xff3b6b },
  gold: { label: 'Gold', jacket: 0x1b1c1f, jacketDeep: 0x131416, yoke: 0xd9a520, stripe: 0xf2c94c, zip: 0xf2c94c, pants: 0x1a1b1e, pantsPatch: 0x111214, accent: 0xf2c94c },
};

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

// Bake a colour (hex, or fn(x, y, z, color) in the geometry's own space) into the geometry.
function paint(geo, c) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    if (typeof c === 'function') c(pos.getX(i), pos.getY(i), pos.getZ(i), _c);
    else _c.set(c);
    arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

// How loose each vertex is (0 = tight / rigid, 1 = flaps freely in the wind).
function flap(geo, fn) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) arr[i] = typeof fn === 'function' ? Math.max(0, fn(pos.getX(i), pos.getY(i), pos.getZ(i))) : fn;
  geo.setAttribute('flap', new THREE.BufferAttribute(arr, 1));
  return geo;
}

// Move/rotate/scale a geometry: p position, r euler, s scale (number or [x,y,z]).
function T(geo, p = [0, 0, 0], r = [0, 0, 0], s = 1) {
  _e.set(r[0], r[1], r[2]);
  _q.setFromEuler(_e);
  if (typeof s === 'number') _s.setScalar(s); else _s.set(s[0], s[1], s[2]);
  _m.compose(_v.set(p[0], p[1], p[2]), _q, _s);
  geo.applyMatrix4(_m);
  return geo;
}

// Surface of revolution around +y from [radius, y] pairs. Ends are closed.
function lathe(profile, segs = 12, breaks = []) {
  const prof = profile.slice();
  for (const b of breaks) {
    for (let i = 0; i < prof.length - 1; i++) {
      const [r0, y0] = prof[i];
      const [r1, y1] = prof[i + 1];
      if ((b - y0) * (b - y1) < 0) {
        const r = r0 + ((r1 - r0) * (b - y0)) / (y1 - y0);
        const dy = Math.sign(y1 - y0) * 0.0008;
        prof.splice(i + 1, 0, [r, b - dy], [r, b + dy]);
        break;
      }
    }
  }
  const pts = prof.map(([r, y]) => new THREE.Vector2(Math.max(r, 0.0005), y));
  return new THREE.LatheGeometry(pts, segs);
}

// A tapered limb: rounded ends, radius r0 at the joint, r1 at the far end.
function limb(len, r0, r1, segs = 12, bulge = 0, breaks = []) {
  const p = [];
  const n = 8;
  p.push([0.0005, -r0 * 0.75]);
  p.push([r0 * 0.7, -r0 * 0.55]);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const r = r0 + (r1 - r0) * t + bulge * Math.sin(Math.PI * Math.min(1, t * 1.6)) * (1 - t * 0.5);
    p.push([r, t * len]);
  }
  p.push([r1 * 0.7, len + r1 * 0.55]);
  p.push([0.0005, len + r1 * 0.75]);
  return lathe(p, segs, breaks);
}

const rbox = (w, h, d, r = 0.01, seg = 1) => new RoundedBoxGeometry(w, h, d, seg, r);
const ball = (r, ws = 12, hs = 9) => new THREE.SphereGeometry(r, ws, hs);
const cyl = (r0, r1, h, s = 10, open = false) => new THREE.CylinderGeometry(r0, r1, h, s, 1, open);

function merge(parts) {
  const ok = parts.map((g) => {
    const x = g.index ? g : g;
    if (!x.attributes.uv) x.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2));
    if (!x.attributes.flap) x.setAttribute('flap', new THREE.BufferAttribute(new Float32Array(x.attributes.position.count), 1));
    return x;
  });
  const anyIndexed = ok.some((g) => g.index);
  const all = anyIndexed ? ok.map((g) => (g.index ? g : withIndex(g))) : ok;
  const g = mergeGeometries(all);
  g.computeBoundingSphere();
  return g;
}
function withIndex(g) {
  const n = g.attributes.position.count;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

// ---------------- segments ----------------

function pelvisGeo() {
  // baggy pants seat, wide and low
  const hips = paint(T(lathe([[0.0005, -0.15], [0.12, -0.145], [0.175, -0.09], [0.185, 0.0], [0.175, 0.08], [0.15, 0.13], [0.0005, 0.135]], 16), [0, 0, 0.01], [0, 0, 0], [1.15, 1, 0.92]), C.pants);
  flap(hips, (x, y) => 0.12 - y * 0.6);
  const seat = flap(paint(T(ball(0.12, 12, 9), [0, -0.1, 0.025], [0, 0, 0], [1.3, 0.85, 1.05]), C.pants), 0.2);
  return merge([hips, seat]);
}

function chestGeo() {
  // oversized jacket: wide body, long hem that hangs past the hips, dropped shoulders
  const body = lathe([
    [0.0005, -0.02], [0.17, -0.25], [0.205, -0.292], [0.218, -0.275], [0.205, -0.14], [0.2, 0.0], [0.205, 0.12], [0.215, 0.24],
    [0.222, 0.32], [0.205, 0.39], [0.165, 0.445], [0.1, 0.48], [0.0005, 0.49],
  ], 18, [-0.215, 0.19, 0.235, 0.36]);
  T(body, [0, 0, 0.015], [0, 0, 0], [1.16, 1, 0.84]);
  paint(body, (x, y, z, c) => {
    if (y > 0.36) c.set(C.yoke);
    else if (y > 0.19 && y < 0.235) c.set(C.stripe);
    else if (y < -0.27 && Math.hypot(x / 1.16, z / 0.84) > 0.2) c.set(C.accent);
    else if (y < -0.215) c.set(C.jacketDeep);
    else c.set(C.jacket);
  });
  // the hem flaps the most, the chest a little
  flap(body, (x, y) => (y < 0.05 ? 0.25 + (0.05 - y) * 2.6 : 0.12));
  const zip = flap(paint(T(rbox(0.018, 0.62, 0.014, 0.005), [0, 0.13, -0.18], [0.04, 0, 0]), C.zip), (x, y) => (y < 0 ? 0.3 - y * 2 : 0.1));
  const collar = paint(lathe([[0.085, 0.43], [0.1, 0.45], [0.098, 0.54], [0.08, 0.545]], 16), (x, y, z, c) => c.set(y > 0.52 ? C.yoke : C.jacket));
  T(collar, [0, 0, 0.012], [0, 0, 0], [1, 1, 0.95]);
  // hood bunched on the back
  const hood = flap(paint(T(ball(0.13, 12, 9), [0, 0.47, 0.13], [0.4, 0, 0], [1.25, 0.75, 0.8]), (x, y, z, c) => c.set(y > 0.5 ? C.yoke : C.jacketDeep)), 0.45);
  const pocketL = paint(T(rbox(0.13, 0.014, 0.022, 0.005), [-0.12, 0.02, -0.168], [0, 0, -0.35]), C.zip);
  const pocketR = paint(T(rbox(0.13, 0.014, 0.022, 0.005), [0.12, 0.02, -0.168], [0, 0, 0.35]), C.zip);
  const chestPocket = paint(T(rbox(0.09, 0.012, 0.02, 0.005), [0.1, 0.3, -0.17], [0.15, 0, 0.1]), C.zip);
  return merge([body, zip, collar, hood, pocketL, pocketR, chestPocket]);
}

// Head segment: origin at the neck base, +y up through the head, -z = face.
function headGeo() {
  const neck = paint(lathe([[0.0005, -0.03], [0.062, -0.02], [0.065, 0.06], [0.06, 0.1], [0.0005, 0.11]], 12), C.gaiter);
  const gaiter = paint(T(ball(0.1, 14, 10), [0, 0.1, -0.012], [0, 0, 0], [1, 0.95, 1.08]), C.gaiter);
  // helmet shell (upper ~60% of a slightly long sphere) and its rim
  const shell = paint(T(new THREE.SphereGeometry(0.132, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), [0, 0.135, 0.008], [0, 0, 0], [1, 1.02, 1.13]), (x, y, z, c) => {
    // dark centre ridge and side vents
    if (Math.abs(x) < 0.018 && y > 0.2) c.set(C.helmetDark);
    else c.set(C.helmet);
  });
  const rim = paint(T(lathe([[0.128, -0.006], [0.134, 0.0], [0.134, 0.012], [0.126, 0.016]], 18), [0, 0.1, 0.008], [0, 0, 0], [1, 1, 1.13]), C.helmetDark);
  const vents = [];
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      vents.push(paint(T(rbox(0.012, 0.01, 0.06, 0.004), [sx * (0.045 + i * 0.03), 0.255 - i * 0.012, -0.02 + i * 0.01], [0, 0, sx * (0.25 + i * 0.3)]), C.helmetDark));
    }
  }
  const visor = paint(T(new THREE.CylinderGeometry(0.142, 0.142, 0.012, 14, 1, false, Math.PI - 0.75, 1.5), [0, 0.215, 0.0], [0.12, 0, 0], [1, 1, 1.12]), C.helmetDark);
  // goggle frame and strap; the lens is a separate mesh (own material)
  const frame = paint(T(new THREE.CylinderGeometry(0.125, 0.125, 0.07, 18, 1, false, Math.PI - 1.15, 2.3), [0, 0.135, 0.004], [0, 0, 0], [1.02, 1, 1.14]), C.strap);
  const strap = paint(T(new THREE.CylinderGeometry(0.136, 0.136, 0.042, 18, 1, true), [0, 0.14, 0.008], [0, 0, 0], [1, 1, 1.13]), C.strap);
  // ears under the helmet
  const ears = [];
  for (const sx of [-1, 1]) ears.push(paint(T(ball(0.035, 8, 6), [sx * 0.12, 0.1, 0.012], [0, 0, 0], [0.6, 1, 1]), C.helmet));
  return merge([neck, gaiter, shell, rim, ...vents, visor, frame, strap, ...ears]);
}

function lensGeo() {
  const g = new THREE.CylinderGeometry(0.128, 0.128, 0.056, 20, 1, true, Math.PI - 1.0, 2.0);
  T(g, [0, 0.135, 0.004], [0, 0, 0], [1.03, 1, 1.15]);
  return g;
}

function upperArmGeo() {
  const a = paint(limb(DIM.upperArm, 0.082, 0.078, 12, 0.008, [0.06, 0.13, 0.16]), (x, y, z, c) => {
    if (y < 0.06) c.set(C.yoke);
    else if (y > 0.13 && y < 0.16) c.set(C.stripe);
    else c.set(C.jacket);
  });
  flap(a, (x, y) => 0.15 + Math.max(0, y) * 0.9);
  return merge([a]);
}

function foreArmGeo() {
  const len = DIM.foreArm;
  // wide sleeve that bells out over the glove
  const a = paint(lathe([[0.0005, -0.06], [0.06, -0.05], [0.078, -0.01], [0.08, len * 0.4], [0.084, len * 0.75], [0.088, len - 0.05], [0.07, len - 0.035], [0.0005, len - 0.03]], 12, [len - 0.08]), (x, y, z, c) => c.set(y > len - 0.08 ? C.accent : C.jacket));
  flap(a, (x, y) => 0.3 + Math.max(0, y / len) * 0.6);
  const cuff = paint(lathe([[0.046, len - 0.06], [0.05, len - 0.04], [0.052, len - 0.01], [0.04, len + 0.01]], 12), C.gloveCuff);
  return merge([a, cuff]);
}

// Gloved fist, origin at the wrist, +y towards the fingers, -z = thumb side up the pole.
function handGeo() {
  const palm = paint(T(rbox(0.085, 0.09, 0.075, 0.03, 2), [0, 0.055, 0.0]), C.glove);
  const knuckles = paint(T(rbox(0.09, 0.03, 0.08, 0.014), [0, 0.095, -0.004]), C.gloveCuff);
  const thumb = paint(T(new THREE.CapsuleGeometry(0.017, 0.045, 3, 8), [0.0, 0.06, -0.045], [1.2, 0, 0]), C.glove);
  return merge([palm, knuckles, thumb]);
}

// Pole: origin at the grip centre, +y towards the tip.
function poleGeo() {
  const L = DIM.pole;
  const grip = paint(lathe([[0.0005, -0.11], [0.02, -0.105], [0.024, -0.09], [0.019, -0.06], [0.021, 0.02], [0.016, 0.06], [0.0005, 0.065]], 10), C.grip);
  const shaft = paint(T(cyl(0.0095, 0.006, L - 0.06, 8), [0, (L - 0.06) / 2 + 0.05, 0]), C.pole);
  const basket = paint(T(lathe([[0.008, -0.012], [0.05, -0.004], [0.05, 0.004], [0.008, 0.012]], 12), [0, L - 0.11, 0]), C.grip);
  const tip = paint(T(cyl(0.006, 0.0015, 0.05, 6), [0, L - 0.01, 0]), C.buckle);
  const strap = paint(T(new THREE.TorusGeometry(0.03, 0.005, 4, 12, Math.PI * 1.4), [0, -0.1, 0.0], [0, Math.PI / 2, Math.PI * 0.8]), C.grip);
  return merge([grip, shaft, basket, tip, strap]);
}

function thighGeo() {
  const t = paint(T(limb(DIM.thigh, 0.115, 0.095, 12, 0.01, [DIM.thigh - 0.12]), [0, 0, 0], [0, 0, 0], [1, 1, 1.05]), (x, y, z, c) => {
    c.set(y > DIM.thigh - 0.12 && z < -0.03 ? C.pantsPatch : C.pants);
  });
  flap(t, (x, y) => 0.2 + Math.max(0, y) * 0.5);
  // cargo pockets
  const pockets = [];
  for (const sx of [-1, 1]) pockets.push(paint(T(rbox(0.03, 0.12, 0.1, 0.01), [sx * 0.105, 0.22, 0.0]), C.pantsPatch));
  return merge([t, ...pockets]);
}

// Shin: wide straight pants that hang over the boot; the boot cuff underneath is part of this segment.
function shinGeo() {
  const L = DIM.shin;
  const leg = paint(lathe([
    [0.0005, -0.07], [0.07, -0.06], [0.095, -0.02], [0.098, L * 0.4], [0.104, L * 0.75], [0.112, L * 0.9],
    [0.114, L * 0.96], [0.1, L * 0.97], [0.0005, L * 0.975],
  ], 14, [L * 0.88]), (x, y, z, c) => c.set(y > L * 0.88 ? C.pantsPatch : C.pants));
  T(leg, [0, 0, 0.008], [0, 0, 0], [1, 1, 1.12]);
  flap(leg, (x, y) => 0.25 + Math.max(0, y / L) ** 1.5 * 0.85);
  // boot cuff peeking out under the hem
  const cuff = paint(lathe([[0.0005, L * 0.7], [0.07, L * 0.71], [0.075, L * 0.85], [0.078, L + 0.02], [0.0005, L + 0.03]], 12, [L * 0.96]), (x, y, z, c) => c.set(y > L * 0.96 ? C.bootDark : C.boot));
  T(cuff, [0, 0, 0.01], [0, 0, 0], [1, 1, 1.18]);
  return merge([leg, cuff]);
}

// Ski with sidecut, tip and tail rocker, and top-sheet graphics. Built along z (tip at -z).
function skiGeo() {
  const L = DIM.skiLen;
  const th = 0.016;
  const N = 64;
  const halfW = (u) => {
    const s = (u - 0.47) / 0.47;
    let w = 0.047 + (u < 0.47 ? 0.018 : 0.012) * s * s;
    if (u < 0.05) w *= 0.45 + 0.55 * Math.sin((u / 0.05) * Math.PI / 2);
    if (u > 0.985) w *= 0.6 + 0.4 * Math.cos(((u - 0.985) / 0.015) * Math.PI / 2);
    return w;
  };
  const rise = (u) => (u < 0.13 ? 0.075 * ((0.13 - u) / 0.13) ** 2 : u > 0.93 ? 0.03 * ((u - 0.93) / 0.07) ** 2 : 0);
  const topCol = (u, x, c) => {
    if (u < 0.03) return c.set(C.skiAccent);
    if (u > 0.2 && u < 0.3 && Math.abs(x) < 0.03 + (u - 0.2) * 0.2) return c.set(C.skiAccent);
    if (u > 0.32 && u < 0.335) return c.set(C.skiWhite);
    if (u > 0.62 && u < 0.7 && Math.abs(x) < 0.012) return c.set(C.skiWhite);
    if (u > 0.78 && u < 0.86) return c.set(C.skiAccent);
    if (u > 0.97) return c.set(C.skiWhite);
    return c.set(C.skiTop);
  };
  const pos = [];
  const col = [];
  const idx = [];
  const ribbon = (vert, colour) => {
    const base = pos.length / 3;
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      for (let j = 0; j < 2; j++) {
        const [x, y, z] = vert(u, j);
        pos.push(x, y, z);
        colour(u, x, _c);
        col.push(_c.r, _c.g, _c.b);
      }
    }
    for (let i = 0; i < N; i++) {
      const a = base + i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  };
  const Z = (u) => (u - 0.5) * L;
  ribbon((u, j) => [(j ? 1 : -1) * halfW(u), rise(u) + th, Z(u)], topCol);
  ribbon((u, j) => [(j ? -1 : 1) * halfW(u), rise(u), Z(u)], (u, x, c) => c.set(C.skiBase));
  ribbon((u, j) => [halfW(u), rise(u) + (j ? th : 0), Z(u)], (u, x, c) => c.set(C.skiSide));
  ribbon((u, j) => [-halfW(u), rise(u) + (j ? 0 : th), Z(u)], (u, x, c) => c.set(C.skiSide));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Foot segment: origin at the ankle, oriented with the ski (ski base at y = -ankleH).
function footGeo() {
  const A = DIM.ankleH;
  const skiY = -A; // bottom of the ski
  const ski = T(skiGeo(), [0, skiY, 0.03]);
  const plate = paint(T(rbox(0.07, 0.02, 0.42, 0.006), [0, skiY + 0.026, 0.0]), C.binding);
  const toe = paint(T(rbox(0.085, 0.04, 0.08, 0.012), [0, skiY + 0.05, -0.2]), (x, y, z, c) => c.set(y > skiY + 0.06 ? C.skiAccent : C.binding));
  const heel = paint(T(rbox(0.085, 0.055, 0.1, 0.014), [0, skiY + 0.055, 0.16]), C.binding);
  const brake = paint(T(rbox(0.11, 0.008, 0.04, 0.003), [0, skiY + 0.03, 0.1]), C.buckle);
  // boot shell: sole, toe box and heel block
  const sole = paint(T(rbox(0.1, 0.03, 0.31, 0.01), [0, skiY + 0.05, -0.03]), C.bootDark);
  const shell = paint(T(rbox(0.105, 0.1, 0.27, 0.035, 2), [0, skiY + 0.1, -0.035]), (x, y, z, c) => c.set(z < -0.12 && y < skiY + 0.09 ? C.bootDark : C.boot));
  const instep = paint(T(rbox(0.1, 0.08, 0.13, 0.03, 2), [0, skiY + 0.14, -0.06], [0.35, 0, 0]), C.boot);
  const strap = paint(T(rbox(0.11, 0.02, 0.04, 0.008), [0, skiY + 0.17, -0.07], [0.35, 0, 0]), C.bootDark);
  const buckle = paint(T(rbox(0.04, 0.012, 0.03, 0.004), [0.05, skiY + 0.15, -0.09], [0.35, 0, 0.3]), C.buckle);
  const heelCup = paint(T(rbox(0.1, 0.12, 0.08, 0.03, 2), [0, skiY + 0.12, 0.07]), C.boot);
  return merge([ski, plate, toe, heel, brake, sole, shell, instep, strap, buckle, heelCup]);
}

export const SEGMENTS = [
  'pelvis', 'chest', 'head',
  'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR',
  'upperL', 'upperR', 'foreL', 'foreR', 'handL', 'handR', 'poleL', 'poleR',
];

// Material with wind / flap displacement for loose clothing (attribute 'flap').
// uniforms.wind is a world-space vector (relative airflow + body lag), gust 0..1 with speed.
export function createClothMaterial() {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.0 });
  const uniforms = { uTime: { value: 0 }, uWind: { value: new THREE.Vector3() }, uGust: { value: 0 } };
  mat.userData.cloth = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float flap;
uniform float uTime;
uniform vec3 uWind;
uniform float uGust;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
{
  // segments are unscaled, so the transpose turns world wind into segment space
  vec3 wl = transpose(mat3(modelMatrix)) * uWind;
  float ph = uTime * (7.0 + 14.0 * uGust) + position.y * 31.0 + position.x * 19.0 + position.z * 13.0;
  vec3 flutter = vec3(sin(ph), sin(ph * 1.37 + 1.7), cos(ph * 0.83 + 0.4));
  float ripple = sin(ph * 2.1 + position.y * 40.0);
  transformed += flap * (wl * (0.7 + 0.3 * ripple) + flutter * (0.003 + 0.014 * uGust));
}`);
  };
  mat.customProgramCacheKey = () => 'cloth-v1';
  return mat;
}

// Build all segment meshes under `parent`. Returns { meshes: {name: Mesh}, lens, materials }.
export function buildSkierModel(parent, look = 'black', mat = createClothMaterial()) {
  Object.assign(C, LOOKS[look] || LOOKS.black);
  const lensMat = new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0x3a1600, roughness: 0.08, metalness: 0.85 });
  const geos = {
    pelvis: pelvisGeo(), chest: chestGeo(), head: headGeo(),
    thigh: thighGeo(), shin: shinGeo(), foot: footGeo(),
    upper: upperArmGeo(), fore: foreArmGeo(), hand: handGeo(), pole: poleGeo(),
  };
  const meshes = {};
  for (const name of SEGMENTS) {
    const key = name.replace(/[LR]$/, '');
    const m = new THREE.Mesh(geos[key], mat);
    m.castShadow = true;
    m.name = name;
    m.matrixAutoUpdate = true;
    parent.add(m);
    meshes[name] = m;
  }
  const lens = new THREE.Mesh(lensGeo(), lensMat);
  meshes.head.add(lens);
  return { meshes, lens, materials: [mat, lensMat] };
}
