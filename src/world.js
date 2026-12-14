import { createNoise2D, fbm } from './noise.js';

// The mountain: one big peak with the summit at the origin, and runs going down
// its faces in different directions. Everything here is plain math (no three.js),
// so physics, terrain meshes, courses and the calibration script share it.
//
//   - Height falls with the distance r from the summit (profile in DROP below),
//     with ridges, spurs and rolling noise off-piste.
//   - Each run is a winding line that leaves the summit at its own angle. Near the
//     line the noise is smoothed out and the snow is carved into a gully, so runs
//     read as groomed valleys between tree-covered ridges.
//   - The canyon run narrows into a deep slot with steep rock walls halfway down.
//   - Jump features (kickers, table tops) sit on the runs; the jump line has
//     whole sets of them.
//   - Past the foot of the mountain (r > ~3.6 km) the ground rises again, so the
//     world has a natural edge.
//
// Downhill on every run is "away from the summit". Runs are parametrised by r.

const noiseRidge = createNoise2D(901);
const noiseRoll = createNoise2D(1337);
const noiseBump = createNoise2D(4242);
const noiseFace = createNoise2D(77);
const noiseWall = createNoise2D(515);

export const SUMMIT = { x: 0, z: 0, y: 0 };
export const SUMMIT_PAD = 30; // flat area at the top (m)
export const TREELINE = 700; // no trees closer to the summit than this
export const WORLD_EDGE = 4300;

// ---- radial profile: slope (rise/run) at distance r, integrated to a drop table ----
const SLOPE_KNOTS = [
  [0, 0], [SUMMIT_PAD, 0], [70, 0.2], [150, 0.3], [400, 0.42], [1200, 0.36],
  [2400, 0.3], [3200, 0.2], [3500, 0.06], [3800, 0], [4300, -0.25], [5000, -0.6],
];
function slopeAt(r) {
  for (let i = 1; i < SLOPE_KNOTS.length; i++) {
    const [r1, g1] = SLOPE_KNOTS[i];
    if (r <= r1) {
      const [r0, g0] = SLOPE_KNOTS[i - 1];
      const t = (r - r0) / (r1 - r0);
      const s = t * t * (3 - 2 * t);
      return g0 + (g1 - g0) * s;
    }
  }
  return -0.6;
}
const DROP_MAX = 5000;
const DROP = new Float32Array(DROP_MAX + 1);
for (let r = 1; r <= DROP_MAX; r++) DROP[r] = DROP[r - 1] + 0.5 * (slopeAt(r - 1) + slopeAt(r));
function drop(r) {
  if (r >= DROP_MAX) return DROP[DROP_MAX] - 0.6 * (r - DROP_MAX);
  const i = Math.floor(r);
  const f = r - i;
  return DROP[i] + (DROP[i + 1] - DROP[i]) * f;
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

// ---- runs ----
// theta: direction from the summit (atan2(z, x)); -PI/2 is -Z.
// W: half width of the groomed floor, F: width of the gully sides, depth: gully depth.
// wig: lateral winding [amp m, freq 1/m, phase] pairs.
export const RUNS = [
  {
    id: 'bowl', name: 'Big Bowl', blurb: 'Wide open groomer down the north face.',
    theta: -Math.PI / 2, W: 30, F: 55, depth: 5, rEnd: 3500,
    wig: [62, 0.0035, 0, 24, 0.0091, 1.3],
  },
  {
    id: 'park', name: 'Jump Line', blurb: 'Kicker sets and table tops, one after another.',
    theta: -Math.PI / 2 + 1.35, W: 13, F: 30, depth: 4, rEnd: 3300,
    wig: [38, 0.0042, 2.1, 14, 0.011, 0.4],
  },
  {
    id: 'canyon', name: 'Rock Canyon', blurb: 'Drops into a narrow slot between rock walls.',
    theta: -Math.PI / 2 - 1.35, W: 15, F: 35, depth: 4, rEnd: 3300,
    wig: [45, 0.0039, 4.0, 18, 0.0105, 2.2],
    canyon: { r0: 620, r1: 1900, W: 7.5, F: 9, depth: 30, bend: 22, bendFreq: 0.021 },
  },
  {
    id: 'forest', name: 'Pine Woods', blurb: 'Narrow trail through the trees on the sunny side.',
    theta: Math.PI / 2 + 0.25, W: 11, F: 22, depth: 3, rEnd: 3400, forest: true,
    wig: [55, 0.0047, 1.1, 20, 0.013, 5.0],
  },
];
export const RUN_BY_ID = Object.fromEntries(RUNS.map((r) => [r.id, r]));
RUNS.forEach((run, i) => { run.index = i; });

// 0 outside the canyon section, 1 inside it
function canyonness(run, r) {
  const c = run.canyon;
  if (!c) return 0;
  return smooth(c.r0 - 160, c.r0, r) * (1 - smooth(c.r1, c.r1 + 160, r));
}

// lateral offset of the run line at distance r (metres, + = counter-clockwise)
function wiggle(run, r) {
  const w = run.wig;
  let o = w[0] * Math.sin(r * w[1] + w[2]) + w[3] * Math.sin(r * w[4] + w[5]);
  const c = canyonness(run, r);
  if (c > 0) o += c * run.canyon.bend * Math.sin(r * run.canyon.bendFreq);
  return o * smooth(40, 420, r);
}

export function runTheta(run, r) {
  return run.theta + wiggle(run, Math.max(r, 1)) / Math.max(r, 60);
}

// Point on the run line at distance r, with its downhill tangent (tx, tz) and
// right-hand normal (nx, nz) for someone facing downhill.
export function runFrame(run, r, out = {}) {
  const th = runTheta(run, r);
  const x = r * Math.cos(th);
  const z = r * Math.sin(th);
  const th2 = runTheta(run, r + 1);
  let tx = (r + 1) * Math.cos(th2) - x;
  let tz = (r + 1) * Math.sin(th2) - z;
  const l = Math.hypot(tx, tz) || 1;
  tx /= l; tz /= l;
  out.x = x; out.z = z; out.tx = tx; out.tz = tz; out.nx = -tz; out.nz = tx; out.r = r;
  return out;
}

const _shape = { W: 0, F: 0, depth: 0, c: 0 };
function runShape(run, r, o = _shape) {
  const c = canyonness(run, r);
  const k = run.canyon;
  o.c = c;
  o.W = c > 0 ? lerp(run.W, k.W, c) : run.W;
  o.F = c > 0 ? lerp(run.F, k.F, c) : run.F;
  o.depth = c > 0 ? lerp(run.depth, k.depth, c) : run.depth;
  return o;
}

// How much (x, z) is on each run. Fills `out` with the strongest run.
//   run, mask (1 = on the groomed floor, 0 = off it), d (signed lateral metres),
//   r, theta, canyon (0..1)
export function runAt(x, z, out = {}) {
  const r = Math.hypot(x, z);
  const th = Math.atan2(z, x);
  out.run = null; out.mask = 0; out.d = 1e9; out.r = r; out.theta = th; out.canyon = 0;
  for (const run of RUNS) {
    if (r > run.rEnd + 200) continue;
    const d = r * wrap(th - runTheta(run, r));
    const s = runShape(run, r);
    const ad = Math.abs(d);
    if (ad > s.W + s.F) continue;
    const m = 1 - smooth(s.W, s.W + s.F, ad);
    if (m > out.mask) { out.run = run; out.mask = m; out.d = d; out.canyon = s.c; }
  }
  return out;
}

// ---- height ----
// 1 near the summit (smooth, no noise), 0 further down
function summitCalm(r) { return 1 - smooth(SUMMIT_PAD, 380, r); }

// broad rolls shared by runs and off-piste (steeper and flatter sections)
function rolls(r, th) {
  const a = smooth(150, 500, r) * (1 - smooth(3300, 3700, r));
  return a * (11 * Math.sin(r * 0.0045 + 1.7 * Math.sin(th) + 0.6 * Math.cos(2 * th)) +
    3 * Math.sin(r * 0.013 + 2.3 * Math.cos(th)));
}

// The mountain without runs: ridges, spurs and lumps off-piste.
function mountainHeight(x, z, r, th) {
  const calm = 1 - summitCalm(r);
  const amp = calm * (1 - smooth(3800, 4400, r) * 0.5);
  // ridged noise: sharp crests and gullies running down the faces
  const rr = 1 - Math.abs(fbm(noiseRidge, x * 0.0022, z * 0.0022, 3));
  const ridges = (rr * rr - 0.45) * 42 * smooth(200, 900, r);
  // spurs: big angular variation so every face looks different
  const faces = fbm(noiseFace, Math.cos(th) * 1.6 + r * 0.0004, Math.sin(th) * 1.6, 3) * 38 * smooth(300, 1400, r);
  const rolling = 9 * fbm(noiseRoll, x * 0.006, z * 0.006, 3);
  return amp * (ridges + faces + rolling);
}

// summit: a small rounded crown with a flat pad to start from
function summitCrown(r) {
  return 3 * (1 - smooth(0, SUMMIT_PAD + 12, r));
}

// per-run scratch for groundHeight
const NR = RUNS.length;
const _d = new Float64Array(NR);
const _W = new Float64Array(NR);
const _F = new Float64Array(NR);
const _D = new Float64Array(NR);
const _C = new Float64Array(NR);

// Snow surface without jump features (terrain meshes are built from this).
export function groundHeight(x, z) {
  const r = Math.hypot(x, z);
  const th = Math.atan2(z, x);
  const base = SUMMIT.y - drop(r) + rolls(r, th) + summitCrown(r);
  const bumps = 0.8 * fbm(noiseBump, x * 0.035, z * 0.035, 3) * (1 - summitCalm(r) * 0.8);
  // off-piste lumps fade out towards the runs, so a run is never lined by a sudden drop
  let near = 1;
  for (let i = 0; i < NR; i++) {
    const run = RUNS[i];
    _d[i] = 1e9;
    if (r > run.rEnd + 200) continue;
    const d = Math.abs(r * wrap(th - runTheta(run, r)));
    const sh = runShape(run, r);
    _d[i] = d; _W[i] = sh.W; _F[i] = sh.F; _D[i] = sh.depth; _C[i] = sh.c;
    near = Math.min(near, smooth(sh.W + sh.F * 0.5, sh.W + sh.F + 110, d));
  }
  let h = base + (near > 0 ? mountainHeight(x, z, r, th) * (0.3 + 0.7 * near) : 0.3 * mountainHeight(x, z, r, th));
  // carve every run that reaches here (blended, so overlaps near the summit stay smooth)
  for (let i = 0; i < NR; i++) {
    const d = _d[i], W = _W[i], F = _F[i], depth = _D[i], c = _C[i];
    if (d > W + F) continue;
    const m = 1 - smooth(W, W + F, d);
    const floor = base - depth * smooth(SUMMIT_PAD, SUMMIT_PAD + 80, r);
    // the rim is at least `depth` above the floor, so the gully always has sides
    const rim = lerp(h, Math.max(h, floor + depth * 1.05), smooth(0, 0.25, m));
    h = lerp(rim, floor, m);
    // canyon walls: jagged rock steps on the sides, the floor stays smooth
    if (c > 0 && m < 0.98) {
      const wallness = Math.min(1, (1 - m) * 3) * smooth(0, 0.2, m);
      h += c * wallness * (5 * fbm(noiseWall, x * 0.07, z * 0.07, 3) + 2.5 * fbm(noiseWall, x * 0.25 + 9, z * 0.25, 2));
    }
  }
  return h + bumps;
}

// ---- jump features ----
// kind 'kicker': quadratic ramp up to a lip, short drop behind it.
// kind 'table': ramp, flat top, landing slope (land anywhere on the knuckle/landing).
// Local coords: s = metres uphill of the anchor, u = metres to the side.
// For a kicker the anchor is the lip; for a table it is the foot of the landing.
export const FEATURES = [];

function addFeature(run, r, kind, size, extra = {}) {
  const f = runFrame(run, r);
  const k = { run: run.id, r, kind, size, x: f.x, z: f.z, ux: -f.tx, uz: -f.tz, nx: f.nx, nz: f.nz, ...extra };
  if (kind === 'kicker') {
    k.len = 12 * size; k.h = 2.4 * size; k.halfW = 3.5 * Math.max(1, size * 0.85); k.fade = 1.2;
    k.sMin = -1.0 * size; k.sMax = k.len;
    k.gateS = -9 * Math.max(1, size); // air gate position (downhill of the lip)
  } else {
    k.land = 9.5 * size; k.top = 7 * size; k.ramp = 10 * size; k.h = 2.2 * size;
    k.halfW = 4 * Math.max(1, size * 0.85); k.fade = 1.4;
    k.sMin = 0; k.sMax = k.land + k.top + k.ramp;
    k.gateS = -3;
  }
  k.radius = Math.hypot(Math.max(k.sMax, -k.sMin), k.halfW + k.fade);
  FEATURES.push(k);
  return k;
}

export function featureProfile(k, s, u) {
  const au = Math.abs(u);
  if (au > k.halfW + k.fade || s < k.sMin || s > k.sMax) return 0;
  let h;
  if (k.kind === 'kicker') {
    if (s >= 0) { const t = (k.len - s) / k.len; h = k.h * t * t; } else h = k.h * (1 + s / -k.sMin);
  } else {
    if (s <= k.land) { const t = s / k.land; h = k.h * t * t * (3 - 2 * t); } else if (s <= k.land + k.top) h = k.h;
    else { const t = (k.sMax - s) / k.ramp; h = k.h * t * t; }
  }
  if (au > k.halfW) {
    const f = 1 - (au - k.halfW) / k.fade;
    h *= f * f * (3 - 2 * f);
  }
  return h;
}

// Layout. Big Bowl keeps the classic single kickers; the jump line gets sets.
(function layout() {
  const bowl = RUN_BY_ID.bowl;
  for (let r = 330; r < 3200; r += 240) addFeature(bowl, r, 'kicker', 1);
  const park = RUN_BY_ID.park;
  let set = 0;
  for (let r = 170; r < 2900; r += 250, set++) {
    // a set: small kicker, table top, bigger kicker; every third set ends with a big hit
    const big = set % 3 === 2;
    addFeature(park, r, 'kicker', 0.8);
    addFeature(park, r + 52, 'table', 1.0);
    addFeature(park, r + 115, 'kicker', big ? 1.6 : 1.2);
    if (set % 2 === 1) addFeature(park, r + 175, 'table', 1.3);
  }
  const canyon = RUN_BY_ID.canyon;
  addFeature(canyon, 420, 'kicker', 1);
  addFeature(canyon, 2010, 'kicker', 1.4); // launch out of the slot
  addFeature(canyon, 2600, 'table', 1.2);
  const forest = RUN_BY_ID.forest;
  for (let r = 900; r < 3200; r += 330) addFeature(forest, r, 'kicker', 0.7);
})();

// spatial hash so heightAt only checks nearby features
const CELL = 64;
const featureGrid = new Map();
for (const k of FEATURES) {
  const R = k.radius + 1;
  for (let cx = Math.floor((k.x - R) / CELL); cx <= Math.floor((k.x + R) / CELL); cx++) {
    for (let cz = Math.floor((k.z - R) / CELL); cz <= Math.floor((k.z + R) / CELL); cz++) {
      const key = cx * 100003 + cz;
      let a = featureGrid.get(key);
      if (!a) featureGrid.set(key, (a = []));
      a.push(k);
    }
  }
}

export function featureHeight(x, z) {
  const a = featureGrid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
  if (!a) return 0;
  let h = 0;
  for (const k of a) {
    const rx = x - k.x, rz = z - k.z;
    const s = rx * k.ux + rz * k.uz;
    if (s < k.sMin || s > k.sMax) continue;
    const u = rx * k.nx + rz * k.nz;
    const v = featureProfile(k, s, u);
    if (v > h) h = v;
  }
  return h;
}

// features whose anchor is inside the given box
export function featuresIn(x0, z0, x1, z1) {
  return FEATURES.filter((k) => k.x >= x0 && k.x < x1 && k.z >= z0 && k.z < z1);
}

export function featuresOnRun(runId, r0, r1) {
  return FEATURES.filter((k) => k.run === runId && k.r >= r0 && k.r <= r1);
}

// Where to stand at the top of a run (a few metres down from the summit pad).
export function runStart(run, r = SUMMIT_PAD + 6) {
  const f = runFrame(run, r);
  return { x: f.x, z: f.z, yaw: Math.atan2(-f.tx, -f.tz) };
}

// Free ride starts on top of the summit, looking down the Big Bowl.
export function summitSpawn() {
  return { x: 0, z: 0, yaw: runStart(RUN_BY_ID.bowl).yaw };
}
