import { RUN_BY_ID, runFrame, featuresOnRun, SUMMIT_PAD } from './world.js';
import { mulberry32 } from './noise.js';

// Runs: fixed courses down the mountain, each with a start, gates and a finish.
// Each course follows one of the mountain's runs (world.js), from r0 metres
// below the summit for `length` metres. Positions along a run are given by r.
//
// A gate is a pair of poles across the run. Ride between them to make it;
// riding past outside them is a miss and adds a time penalty.
// "Air" gates sit just past a kicker lip: to make them you have to hit the jump.
//
// Medal times are in seconds, including penalties. They were calibrated with a
// simple bot (scripts/sim-runs.mjs) that rides the gates without tricks:
// gold is a bit faster than the bot, bronze is easy.

export const MISS_PENALTY = 3; // seconds per missed gate

export const COURSES = [
  {
    id: 'first-tracks',
    name: 'First Tracks',
    blurb: 'Off the summit down the Big Bowl. Wide open, learn to carve.',
    run: 'bowl',
    r0: SUMMIT_PAD + 6,
    length: 700,
    spacing: 60,
    width: 13,
    sway: 5,
    airGates: false,
    seed: 11,
    medals: null, // filled in below
  },
  {
    id: 'pine-slalom',
    name: 'Pine Slalom',
    blurb: 'Tight gates on the Pine Woods trail, trees on both sides.',
    run: 'forest',
    r0: 760,
    length: 1300,
    spacing: 50,
    width: 10,
    sway: 8,
    airGates: false,
    seed: 23,
    medals: null,
  },
  {
    id: 'kicker-alley',
    name: 'Kicker Alley',
    blurb: 'The Jump Line: kicker sets and table tops, a gate behind each one.',
    run: 'park',
    r0: SUMMIT_PAD + 6,
    length: 1800,
    spacing: 70,
    width: 9,
    sway: 7,
    airGates: true,
    seed: 37,
    medals: null,
  },
  {
    id: 'canyon-run',
    name: 'Canyon Run',
    blurb: 'Down into the Rock Canyon. Narrow, twisty, walls on both sides.',
    run: 'canyon',
    r0: 300,
    length: 1900,
    spacing: 55,
    width: 7,
    sway: 2.5,
    airGates: true,
    seed: 41,
    medals: null,
  },
  {
    id: 'full-send',
    name: 'Full Send',
    blurb: 'Summit to the valley floor down the Big Bowl. Narrow gates, big jumps.',
    run: 'bowl',
    r0: SUMMIT_PAD + 6,
    length: 3000,
    spacing: 48,
    width: 7.5,
    sway: 9,
    airGates: true,
    seed: 53,
    medals: null,
  },
];

// gold, silver, bronze (seconds). From scripts/sim-runs.mjs, see top of file.
const MEDALS = {
  'first-tracks': [37, 42, 52],
  'pine-slalom': [68, 77, 92],
  'kicker-alley': [90, 100, 120],
  'canyon-run': [100, 112, 135],
  'full-send': [160, 178, 205],
};
for (const c of COURSES) c.medals = MEDALS[c.id];

export function buildCourse(def) {
  const rand = mulberry32(def.seed);
  const run = RUN_BY_ID[def.run];
  const r0 = def.r0;
  const rEnd = r0 + def.length;
  const gates = [];
  const feats = featuresOnRun(def.run, r0 + 30, rEnd - 50);
  const nearFeature = (r) => featuresOnRun(def.run, r - 35, r + 35).length > 0;

  let side = rand() < 0.5 ? -1 : 1;
  let r = r0 + 60;
  const candidates = [];
  while (r < rEnd - 50) {
    candidates.push(r);
    r += def.spacing * (0.85 + rand() * 0.3);
  }
  for (const gr of candidates) {
    if (nearFeature(gr)) continue; // keep jumps clear; air gates go there instead
    const off = side * def.sway * (0.55 + 0.45 * rand());
    gates.push(makeGate(run, gr, off, def.width, 'turn', side));
    side = -side;
  }
  if (def.airGates) {
    for (const k of feats) gates.push(makeGate(run, k.r - k.gateS, 0, Math.max(def.width, 2 * k.halfW + 1), 'air', 0));
  }
  gates.sort((a, b) => a.r - b.r);
  gates.forEach((g, i) => { g.index = i; });

  return {
    def,
    run,
    r0,
    gates,
    start: makeGate(run, r0 + 4, 0, 14, 'start', 0),
    finish: makeGate(run, rEnd, 0, 22, 'finish', 0),
    // where the skier stands before the countdown
    spawn: (() => { const f = runFrame(run, r0); return { x: f.x, z: f.z, yaw: Math.atan2(-f.tx, -f.tz) }; })(),
    length: def.length,
  };
}

// Gate across the run at distance r, shifted sideways by `offset` metres.
// (tx, tz) points downhill along the run, (nx, nz) to the skier's right.
function makeGate(run, r, offset, width, kind, side) {
  const f = runFrame(run, r);
  return { x: f.x + f.nx * offset, z: f.z + f.nz * offset, r, tx: f.tx, tz: f.tz, nx: f.nx, nz: f.nz, half: width / 2, kind, side, state: 'open' };
}

// Signed distance past the gate line (positive = downhill of it) and lateral offset.
export function gateLocal(g, x, z) {
  const dx = x - g.x;
  const dz = z - g.z;
  return { along: dx * g.tx + dz * g.tz, lateral: dx * g.nx + dz * g.nz };
}
