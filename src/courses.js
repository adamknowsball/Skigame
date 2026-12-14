import { pathX, pathSlope, kickerZs } from './terrain.js';
import { mulberry32 } from './noise.js';

// Runs: fixed courses down the mountain, each with a start, gates and a finish.
// Downhill is -Z. Every course starts at z = 0 (where the skier spawns).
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
    blurb: 'Short and wide open. Learn to carve through the gates.',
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
    blurb: 'Tighter gates that swing side to side between the trees.',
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
    blurb: 'Every kicker has a gate behind it. Send it, spin for points.',
    length: 1800,
    spacing: 70,
    width: 9,
    sway: 7,
    airGates: true,
    seed: 37,
    medals: null,
  },
  {
    id: 'full-send',
    name: 'Full Send',
    blurb: 'The whole mountain. Narrow gates, big jumps, no mercy.',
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
  'full-send': [160, 178, 205],
};
for (const c of COURSES) c.medals = MEDALS[c.id];

// Unit vectors along the run at depth z: t points downhill, n to the skier's right.
function frame(z) {
  const s = pathSlope(z);
  const len = Math.hypot(s, 1);
  return { tx: -s / len, tz: -1 / len, nx: 1 / len, nz: -s / len };
}

export function buildCourse(def) {
  const rand = mulberry32(def.seed);
  const gates = [];
  const finishZ = -def.length;
  const kicks = def.airGates ? kickerZs(-40, finishZ + 60) : [];
  const nearKicker = (z) => kickerZs(z + 30, z - 30).length > 0;

  let side = rand() < 0.5 ? -1 : 1;
  let z = -60;
  const candidates = [];
  while (z > finishZ + 50) {
    candidates.push(z);
    z -= def.spacing * (0.85 + rand() * 0.3);
  }
  for (const gz of candidates) {
    if (nearKicker(gz)) continue; // keep kickers clear; air gates go there instead
    const off = side * def.sway * (0.55 + 0.45 * rand());
    gates.push(makeGate(gz, off, def.width, 'turn', side));
    side = -side;
  }
  for (const kz of kicks) gates.push(makeGate(kz - 9, 0, Math.max(def.width, 8), 'air', 0));
  gates.sort((a, b) => b.z - a.z);
  gates.forEach((g, i) => { g.index = i; });

  return {
    def,
    gates,
    start: makeGate(-4, 0, 14, 'start', 0),
    finish: makeGate(finishZ, 0, 22, 'finish', 0),
    length: def.length,
  };
}

function makeGate(z, offset, width, kind, side) {
  const f = frame(z);
  const cx = pathX(z) + f.nx * offset;
  const cz = z + f.nz * offset;
  return { x: cx, z: cz, ...f, half: width / 2, kind, side, state: 'open' };
}

// Signed distance past the gate line (positive = downhill of it) and lateral offset.
export function gateLocal(g, x, z) {
  const dx = x - g.x;
  const dz = z - g.z;
  return { along: dx * g.tx + dz * g.tz, lateral: dx * g.nx + dz * g.nz };
}
