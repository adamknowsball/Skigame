import { groundHeight, runAt, RUNS, runTheta } from './world.js';
import { mulberry32 } from './noise.js';

// Where the man-made things on the mountain stand: lift lines (stations, towers,
// cable heights) and the villages of wooden houses. Plain math, no three.js:
// terrain.js uses it to keep trees and rocks away and for collisions,
// lifts.js and village.js build the meshes from it.

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---- lifts ----
// Each lift runs in a straight line beside one run, from the foot of the
// mountain (close to where the run ends) up to just below the summit.
// The end points were found by scripts/lift-lines.mjs: lines that keep 45 m
// clear of every run all the way up.
const KINDS = {
  // hang: cable to seat (chair) or cabin floor (gondola). side: cable offset from the line.
  chair: { hang: 2.65, side: 2.4, spacing: 34, speed: 5, towerH: 11, clear: 3.2 },
  gondola: { hang: 3.4, side: 3.0, spacing: 58, speed: 6, towerH: 14, clear: 3.6 },
};

const LIFT_DEFS = [
  { id: 'gondola', name: 'Summit Gondola', kind: 'gondola', run: 'bowl', bottom: [-224.6, -3332.4], top: [-182.8, -212.1] },
  { id: 'park', name: 'Park Express', kind: 'chair', run: 'park', bottom: [3126.8, -848.9], top: [150.4, -174] },
  { id: 'canyon', name: 'Canyon Chair', kind: 'chair', run: 'canyon', bottom: [-3191, -561.4], top: [-145.3, 106.2] },
  { id: 'woods', name: 'Woods Chair', kind: 'chair', run: 'forest', bottom: [-662.4, 3273.7], top: [80.8, 215.3] },
];

function buildLift(def) {
  const k = KINDS[def.kind];
  const [x0, z0] = def.bottom;
  const [x1, z1] = def.top;
  const L = Math.hypot(x1 - x0, z1 - z0);
  const tx = (x1 - x0) / L, tz = (z1 - z0) / L;
  const lift = {
    ...def, ...k, L, x0, z0, tx, tz, nx: -tz, nz: tx,
    // stations: the bull wheel sits at s = 0 (bottom) and s = L (top)
    pad0: groundHeight(x0, z0), pad1: groundHeight(x1, z1),
    stationLen: def.kind === 'gondola' ? 22 : 16,
    stationW: (k.side + 2.6) * 2,
  };
  const at = (s) => [x0 + tx * s, z0 + tz * s];
  const ground = (s) => {
    // highest snow across the width of the line (both cables)
    const [x, z] = at(s);
    let g = -1e9;
    for (const o of [-k.side - 1, 0, k.side + 1]) g = Math.max(g, groundHeight(x + lift.nx * o, z + lift.nz * o));
    return g;
  };
  const stationCable = k.hang + 0.55;
  // supports: [s, cable height]; stations first, towers added where needed
  const sup = [
    { s: 0, y: lift.pad0 + stationCable, station: true },
    { s: L, y: lift.pad1 + stationCable, station: true },
  ];
  const n0 = Math.max(1, Math.ceil((L - 60) / 190));
  for (let i = 0; i <= n0; i++) {
    const s = 30 + ((L - 60) * i) / n0;
    sup.push({ s, y: ground(s) + k.towerH });
  }
  sup.sort((a, b) => a.s - b.s);
  const sag = (span) => span * 0.012;
  // grow towers until the chairs clear the snow everywhere between them
  for (let iter = 0; iter < 80; iter++) {
    let worst = null;
    for (let i = 0; i < sup.length - 1; i++) {
      const A = sup[i], B = sup[i + 1];
      const span = B.s - A.s;
      for (let s = A.s + 4; s < B.s - 3; s += 4) {
        if (s < 25 || s > L - 25) continue; // chairs come down to the stations
        const t = (s - A.s) / span;
        const y = A.y + (B.y - A.y) * t - sag(span) * 4 * t * (1 - t);
        const lack = ground(s) + k.clear + k.hang + (def.kind === 'gondola' ? 0 : 0.8) - y;
        if (lack > 0 && (!worst || lack > worst.lack)) worst = { lack, s, i };
      }
    }
    if (!worst) break;
    const A = sup[worst.i], B = sup[worst.i + 1];
    // raise the lower end tower first; split long spans with a new tower
    const canRaise = (T) => !T.station && T.y - ground(T.s) < k.towerH + 9;
    if (B.s - A.s > 70) {
      sup.splice(worst.i + 1, 0, { s: worst.s, y: ground(worst.s) + k.towerH + worst.lack * 0.3 });
    } else if (canRaise(A) || canRaise(B)) {
      for (const T of [A, B]) if (canRaise(T)) T.y += worst.lack + 0.5;
    } else {
      sup.splice(worst.i + 1, 0, { s: worst.s, y: ground(worst.s) + k.towerH + 4 });
    }
  }
  lift.towers = sup.filter((p) => !p.station).map((p) => {
    const [x, z] = at(p.s);
    return { s: p.s, x, z, ground: Math.min(...[-k.side - 1, 0, k.side + 1].map((o) => groundHeight(x + lift.nx * o, z + lift.nz * o))), top: p.y };
  });
  // cable height sampled every metre
  const N = Math.ceil(L) + 2;
  const cy = new Float32Array(N);
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = Math.min(i, L);
    while (j < sup.length - 2 && sup[j + 1].s < s) j++;
    const A = sup[j], B = sup[j + 1];
    const span = B.s - A.s;
    const t = Math.min(1, Math.max(0, (s - A.s) / span));
    cy[i] = A.y + (B.y - A.y) * t - sag(span) * 4 * t * (1 - t);
  }
  lift.cableAt = (s) => {
    s = Math.min(Math.max(s, 0), L);
    const i = Math.floor(s);
    const f = s - i;
    return cy[i] + (cy[Math.min(i + 1, N - 1)] - cy[i]) * f;
  };
  // up the right-hand cable, down the other; u runs round the loop (0..2L)
  lift.loopPoint = (u, out = {}) => {
    u = ((u % (2 * L)) + 2 * L) % (2 * L);
    const up = u < L;
    const s = up ? u : 2 * L - u;
    const o = up ? k.side : -k.side;
    out.x = x0 + tx * s + lift.nx * o;
    out.z = z0 + tz * s + lift.nz * o;
    out.y = lift.cableAt(s);
    out.s = s;
    out.up = up;
    // slope of the cable (for the camera / chair pitch)
    out.dy = (lift.cableAt(s + 1) - lift.cableAt(s - 1)) / 2;
    return out;
  };
  return lift;
}

export const LIFTS = LIFT_DEFS.map(buildLift);

// metres along / across the lift line for a point
function liftLocal(l, x, z) {
  const rx = x - l.x0, rz = z - l.z0;
  return [rx * l.tx + rz * l.tz, rx * l.nx + rz * l.nz];
}

// ---- villages ----
// Clusters of wooden houses: a main village at the foot of the gondola, small
// ones by the other bottom stations, hamlets in the woods half way down and a
// mountain hut by the top of the gondola. Gables face downhill.
export const HOUSES = [];
// One entry per village: { id, name, x, z (centre of its houses), houses: [] }
export const VILLAGES = [];

const _ra = {};
function onRun(x, z, margin) {
  for (const o of [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]]) {
    runAt(x + o[0], z + o[1], _ra);
    if (_ra.mask > 0) return true;
  }
  return false;
}
function nearLift(x, z, margin) {
  for (const l of LIFTS) {
    const [s, d] = liftLocal(l, x, z);
    if (s > -l.stationLen - margin && s < l.L + l.stationLen + margin && Math.abs(d) < l.stationW / 2 + margin) return true;
  }
  return false;
}

const TYPES = {
  chalet: () => ({ w: 8.5, d: 10, floors: 2 }),
  cabin: () => ({ w: 6.2, d: 7.4, floors: 1 }),
  barn: () => ({ w: 6.8, d: 8.6, floors: 1, barn: true }),
  hut: () => ({ w: 12, d: 16, floors: 2 }),
  chapel: () => ({ w: 6.5, d: 12, floors: 1, chapel: true }),
};

function placeVillage(cx, cz, radius, list, seed, name, id) {
  const rand = mulberry32(seed);
  const village = { id, name, x: cx, z: cz, houses: [] };
  for (const type of list) {
    for (let tries = 0; tries < 60; tries++) {
      const a = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * radius;
      const x = cx + Math.cos(a) * rr;
      const z = cz + Math.sin(a) * rr;
      const T = TYPES[type]();
      const scale = type === 'hut' || type === 'chapel' ? 1 : 0.88 + rand() * 0.28;
      const w = T.w * scale, d = T.d * scale;
      const R = Math.hypot(w, d) / 2 + 2;
      if (onRun(x, z, R + 10)) continue;
      if (nearLift(x, z, R + 6)) continue;
      if (HOUSES.some((h) => Math.hypot(h.x - x, h.z - z) < h.R + R + 4)) continue;
      // gable faces downhill (away from the summit), roughly
      const r = Math.hypot(x, z) || 1;
      const rot = Math.atan2(x / r, z / r) + (rand() - 0.5) * 0.5 + (rand() < 0.2 ? Math.PI / 2 : 0);
      const c = Math.cos(rot), s = Math.sin(rot);
      let hi = -1e9, lo = 1e9;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]]) {
        const lx = (u * w) / 2, lz = (v * d) / 2;
        const g = groundHeight(x + lx * c + lz * s, z - lx * s + lz * c);
        hi = Math.max(hi, g); lo = Math.min(lo, g);
      }
      if (hi - lo > 4.2) continue; // too steep to build
      const house = { type, x, z, rot, w, d, floors: T.floors, barn: !!T.barn, chapel: !!T.chapel, floorY: hi + 0.25, baseY: lo - 0.8, R, seed: Math.floor(rand() * 1e9) };
      HOUSES.push(house);
      village.houses.push(house);
      break;
    }
  }
  if (village.houses.length) {
    village.x = village.houses.reduce((a, h) => a + h.x, 0) / village.houses.length;
    village.z = village.houses.reduce((a, h) => a + h.z, 0) / village.houses.length;
    VILLAGES.push(village);
  }
}

const BASE_NAMES = { park: 'Park Base', canyon: 'Canyon Base', woods: 'Woods Base' };
const HAMLET_NAMES = ['Larch Hollow', 'Fir Hamlet', 'Stonefield', 'Cedar Hamlet'];

(function layoutVillages() {
  const g = LIFTS[0];
  // main village: beside the gondola's bottom station, away from the run
  const side = (l, d) => [l.x0 + l.nx * d - l.tx * 30, l.z0 + l.nz * d - l.tz * 30];
  LIFTS.forEach((l, i) => {
    // on the side of the bottom station away from the run this lift serves
    const run = RUNS.find((r) => r.id === l.run);
    const rr = Math.hypot(l.x0, l.z0);
    const th = runTheta(run, rr);
    const rx = Math.cos(th) * rr - l.x0, rz = Math.sin(th) * rr - l.z0;
    const away = rx * l.nx + rz * l.nz > 0 ? -1 : 1;
    if (i === 0) {
      // the main village at the foot of the gondola, with a chapel and a big hotel
      const [vx, vz] = side(l, away * 110);
      placeVillage(vx, vz, 120, ['chapel', 'hut', 'chalet', 'chalet', 'chalet', 'chalet', 'chalet', 'cabin', 'chalet', 'cabin', 'barn', 'chalet', 'cabin', 'barn', 'chalet', 'cabin'], 11, 'Valley Village', 'valley');
    } else {
      const [vx, vz] = side(l, away * 75);
      placeVillage(vx, vz, 75, ['chalet', 'chalet', 'cabin', 'chalet', 'barn', 'cabin', 'chalet'], 100 + i, BASE_NAMES[l.id] || `${l.name} base`, `base-${l.id}`);
    }
  });
  // hamlets half way down, between the runs
  const ths = RUNS.map((r) => r.theta).sort((a, b) => a - b);
  for (let i = 0; i < ths.length; i++) {
    const a = ths[i], b = i + 1 < ths.length ? ths[i + 1] : ths[0] + Math.PI * 2;
    const mid = (a + b) / 2 + (i % 2 ? 0.08 : -0.08);
    const r = 2050 + i * 160;
    placeVillage(Math.cos(mid) * r, Math.sin(mid) * r, 55, ['chalet', 'cabin', 'barn', 'cabin', 'chalet'], 200 + i, HAMLET_NAMES[i % HAMLET_NAMES.length], `hamlet-${i}`);
  }
  // mountain hut beside the top of the gondola
  const [hx, hz] = [g.x0 + g.tx * (g.L + 34) + g.nx * 26, g.z0 + g.tz * (g.L + 34) + g.nz * 26];
  placeVillage(hx, hz, 25, ['hut'], 300, 'Summit Hut', 'hut');
  // secret spots (freeride.js): a lone cabin off-piste between the Big Bowl
  // and the Rock Canyon, and a hunting lodge low down between the Jump Line and Pine Woods. Not on the
  // travel list; you have to find them.
  const secret = (th, r, list, seed, name, id) => {
    const n = VILLAGES.length;
    placeVillage(Math.cos(th) * r, Math.sin(th) * r, 30, list, seed, name, id);
    if (VILLAGES.length > n) VILLAGES[n].secret = true;
  };
  secret(-Math.PI / 2 - 0.62, 1480, ['cabin'], 401, "Hermit's Cabin", 'hermit');
  secret(0.55, 2900, ['cabin', 'barn'], 402, 'Hunting Lodge', 'lodge');
})();

// ---- clearings and collisions ----
// Trees and rocks keep out of house plots, station pads and the lift corridor.
export function structureClear(x, z, margin = 0) {
  for (const l of LIFTS) {
    const [s, d] = liftLocal(l, x, z);
    if (s > -l.stationLen - 14 && s < l.L + l.stationLen + 14 && Math.abs(d) < 13 + margin) return false;
    if ((s > -l.stationLen - 20 && s < l.stationLen + 20) || (s > l.L - l.stationLen - 20 && s < l.L + l.stationLen + 20)) {
      if (Math.abs(d) < l.stationW / 2 + 14 + margin) return false;
    }
  }
  for (const h of HOUSES) if (Math.hypot(h.x - x, h.z - z) < h.R + 5 + margin) return false;
  return true;
}

// [s0, s1, pad height] of the closed drive house at each end (outside the bull wheels)
export function stationHousings(l) {
  const back = l.stationLen * 0.6;
  return [[-back, -4, l.pad0], [l.L + 4, l.L + back, l.pad1]];
}

// Obstacles the skier can hit: lift towers, stations and houses.
const OBST = [];
for (const l of LIFTS) {
  for (const t of l.towers) OBST.push({ kind: 'tower', label: 'Lift tower!', x: t.x, z: t.z, rad: 0.7, top: t.top + 1 });
  for (const [s0, s1, pad] of stationHousings(l)) {
    // the drive house behind the bull wheel; the loading area under the canopy stays open
    const s = (s0 + s1) / 2;
    const x = l.x0 + l.tx * s, z = l.z0 + l.tz * s;
    OBST.push({ kind: 'station', label: 'Lift station!', x, z, box: true, hw: l.stationW / 2, hd: (s1 - s0) / 2, top: pad + l.hang + 5, yaw: Math.atan2(l.tx, l.tz) });
  }
}
for (const h of HOUSES) {
  OBST.push({ kind: 'house', label: 'House!', x: h.x, z: h.z, box: true, yaw: h.rot, hw: h.w / 2 + 0.2, hd: h.d / 2 + 0.2, top: h.floorY + (h.chapel ? 22 : 9) });
}
const OCELL = 64;
const ogrid = new Map();
for (const o of OBST) {
  const R = o.box ? Math.hypot(o.hw, o.hd) + 1 : o.rad + 1;
  for (let cx = Math.floor((o.x - R) / OCELL); cx <= Math.floor((o.x + R) / OCELL); cx++) {
    for (let cz = Math.floor((o.z - R) / OCELL); cz <= Math.floor((o.z + R) / OCELL); cz++) {
      const key = cx * 100003 + cz;
      let a = ogrid.get(key);
      if (!a) ogrid.set(key, (a = []));
      a.push(o);
    }
  }
}

export function structureHit(x, y, z, r = 0.4) {
  const a = ogrid.get(Math.floor(x / OCELL) * 100003 + Math.floor(z / OCELL));
  if (!a) return null;
  for (const o of a) {
    if (y > o.top) continue;
    if (o.box) {
      const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
      const rx = x - o.x, rz = z - o.z;
      // local: +z along yaw direction
      const lz = rx * s + rz * c;
      const lx = rx * c - rz * s;
      if (Math.abs(lx) < o.hw + r && Math.abs(lz) < o.hd + r) return o;
    } else if (Math.hypot(x - o.x, z - o.z) < o.rad + r) return o;
  }
  return null;
}

// The bottom station whose loading spot is within `range` m of (x, z), or null.
export function liftNear(x, z, range = 30) {
  for (const l of LIFTS) {
    const p = loadingSpot(l);
    if (Math.hypot(x - p.x, z - p.z) < range) return l;
  }
  return null;
}

// where riders wait for a chair at the bottom (on the snow under the up cable)
export function loadingSpot(l) {
  return { x: l.x0 + l.tx * 3 + l.nx * l.side, z: l.z0 + l.tz * 3 + l.nz * l.side };
}
