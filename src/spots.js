import { RUN_BY_ID, RUNS, runFrame, runAt, groundHeight, featureHeight, FEATURES, SUMMIT_PAD, WORLD_EDGE } from './world.js';
import { VILLAGES, structureHit } from './places.js';
import { mulberry32 } from './noise.js';

// Things to do in free ride, as plain data (no three.js): challenges you ride
// into, tokens hidden around the mountain and secret spots to find.
// freeride.js runs them, freerideview.js draws them, the map shows them.
//
// Challenges sit on the runs and start when you ride through their start arch:
//   trial   checkpoints down a stretch of run, against the clock
//   slalom  tight flags, against the clock (missed flag +2 s)
//   speed   radar arch: your speed going through it
//   air     a start arch above a kicker, then the length of the jump
//   tricks  trick points between two arches, inside a time limit
//   race    a local rider waits at the start and races you to the finish
// medals: [gold, silver, bronze] (seconds for timed ones, km/h, metres, points).
// Times, speeds and lengths were calibrated with scripts/sim-challenges.mjs.

export const CHALLENGES = [
  { id: 'bowl-sprint', kind: 'trial', name: 'Bowl Sprint', run: 'bowl', r0: 700, length: 1000, spacing: 140, width: 36, medals: [44, 50, 61] },
  { id: 'valley-dash', kind: 'trial', name: 'Valley Dash', run: 'bowl', r0: 2350, length: 1000, spacing: 140, width: 36, medals: [46, 53, 64] },
  { id: 'slot-run', kind: 'trial', name: 'The Slot', run: 'canyon', r0: 680, length: 1150, spacing: 115, width: 13, medals: [53, 59, 72] },
  { id: 'woods-slalom', kind: 'slalom', name: 'Woods Slalom', run: 'forest', r0: 1480, length: 560, spacing: 30, width: 6.5, sway: 4.5, medals: [31, 36, 45] },
  { id: 'bowl-slalom', kind: 'slalom', name: 'Giant Slalom', run: 'bowl', r0: 1830, length: 640, spacing: 36, width: 8, sway: 10, medals: [38, 43, 53] },
  { id: 'trap-north', kind: 'speed', name: 'North Face Speed Trap', run: 'bowl', r: 1430, approach: 520, medals: [107, 96, 80] },
  { id: 'trap-canyon', kind: 'speed', name: 'Slot Exit Speed Trap', run: 'canyon', r: 1880, approach: 420, medals: [122, 108, 90] },
  { id: 'trap-woods', kind: 'speed', name: 'Pine Woods Speed Trap', run: 'forest', r: 2700, approach: 450, medals: [98, 87, 72] },
  { id: 'air-park', kind: 'air', name: 'Big Air: The Hip', run: 'park', near: 785, medals: [56, 46, 34] },
  { id: 'air-canyon', kind: 'air', name: 'Big Air: Canyon Launch', run: 'canyon', near: 2010, medals: [49, 40, 30] },
  { id: 'air-bowl', kind: 'air', name: 'Big Air: Bowl Booter', run: 'bowl', near: 1290, medals: [58, 48, 36] },
  { id: 'trick-park', kind: 'tricks', name: 'Trick Zone', run: 'park', r0: 1150, length: 760, limit: 90, medals: [9000, 4500, 1500] },
  { id: 'race-marco', kind: 'race', name: 'Race Marco', run: 'bowl', r0: 420, length: 2900, rival: { name: 'Marco', look: 'red', vmax: 25 }, to: 'Valley Village' },
  { id: 'race-lena', kind: 'race', name: 'Race Lena', run: 'forest', r0: 900, length: 2250, rival: { name: 'Lena', look: 'ice', vmax: 21 }, to: 'Woods Base' },
];

export const KIND_INFO = {
  trial: { label: 'Time trial', icon: '⏱', color: '#1f5fd6', unit: 's' },
  slalom: { label: 'Slalom', icon: '⛷', color: '#d8282b', unit: 's' },
  speed: { label: 'Speed trap', icon: '⚡', color: '#f2b705', unit: 'km/h' },
  air: { label: 'Big air', icon: '↗', color: '#f08a1c', unit: 'm' },
  tricks: { label: 'Trick zone', icon: '★', color: '#a43be0', unit: 'pts' },
  race: { label: 'Race', icon: '🏁', color: '#1d1f24', unit: '' },
};

// lower is better for timed challenges
export const lowerIsBetter = (def) => def.kind === 'trial' || def.kind === 'slalom';

// gate across the run at distance r (same shape as courses.js gates)
export function runGate(run, r, offset, width, kind = 'turn') {
  const f = runFrame(run, r);
  return { x: f.x + f.nx * offset, z: f.z + f.nz * offset, r, tx: f.tx, tz: f.tz, nx: f.nx, nz: f.nz, half: width / 2, kind, state: 'open' };
}

// where travel (map / journal) puts you: uphill of the start, facing down the run
function spawnOn(run, r) {
  const f = runFrame(run, Math.max(SUMMIT_PAD + 6, r));
  return { x: f.x, z: f.z, yaw: Math.atan2(-f.tx, -f.tz) };
}

for (const c of CHALLENGES) {
  const run = RUN_BY_ID[c.run];
  c.runRef = run;
  c.info = KIND_INFO[c.kind];
  c.stars = 3;
  if (c.kind === 'speed') {
    c.gate = runGate(run, c.r, 0, run.canyon && c.r < run.canyon.r1 + 100 ? 16 : 26, 'speed');
    c.start = c.gate;
    c.spawn = spawnOn(run, c.r - c.approach);
    c.blurb = `Go through the radar as fast as you can. Gold is ${c.medals[0]} km/h.`;
  } else if (c.kind === 'air') {
    // the biggest kicker near `near`
    const k = FEATURES.filter((f) => f.run === c.run && f.kind === 'kicker' && Math.abs(f.r - c.near) < 120).sort((a, b) => b.size - a.size)[0];
    c.kicker = k;
    c.start = runGate(run, k.r - 45, 0, 2 * k.halfW + 10, 'start');
    c.spawn = spawnOn(run, k.r - 160);
    c.blurb = `Hit the kicker and fly. Gold is a ${c.medals[0]} m jump.`;
  } else {
    c.r1 = c.r0 + c.length;
    c.start = runGate(run, c.r0 + 4, 0, c.kind === 'race' ? 16 : Math.max(14, (c.width || 10) + 4), 'start');
    c.finish = runGate(run, c.r1, 0, c.id === 'slot-run' ? 16 : 24, 'finish');
    c.spawn = spawnOn(run, c.r0 - (c.kind === 'race' ? 14 : 30));
    if (c.kind === 'race') {
      c.medals = null;
      c.blurb = `${c.rival.name} races you down the ${run.name} to ${c.to}. Beat them for gold.`;
    } else if (c.kind === 'tricks') {
      c.blurb = `Score trick points down the Jump Line in ${c.limit} s. Gold is ${c.medals[0]}.`;
    } else {
      c.blurb = `${c.length} m down the ${run.name}${c.kind === 'slalom' ? ' through tight flags' : ''}. Gold is ${c.medals[0]} s.`;
    }
  }
  c.x = c.start.x;
  c.z = c.start.z;
}
export const CHALLENGE_BY_ID = Object.fromEntries(CHALLENGES.map((c) => [c.id, c]));
export const MAX_STARS = CHALLENGES.length * 3;

// medal index (0 gold, 1 silver, 2 bronze) or null
export function medalFor(def, value) {
  if (def.kind === 'race') return value; // the race decides directly
  const m = def.medals;
  const better = lowerIsBetter(def) ? (a, b) => a <= b : (a, b) => a >= b;
  for (let i = 0; i < 3; i++) if (better(value, m[i])) return i;
  return null;
}

// ---- secret spots ----
// Ride within `radius` metres to find one. Some have something to see
// (a cabin, a cairn, a shrine), some are just places.
function offPiste(x, z, clear = 70) {
  const o = runAt(x, z);
  if (o.mask > 0) return false;
  for (const run of RUNS) {
    // distance to the run line, roughly
    const f = runFrame(run, Math.hypot(x, z));
    if (Math.hypot(f.x - x, f.z - z) < run.W + run.F + clear) return false;
  }
  return !structureHit(x, groundHeight(x, z) + 1, z, 8);
}

// the most prominent knoll between the runs (highest above its surroundings)
function findPerch() {
  let best = null;
  for (let r = 1100; r < 2600; r += 45) {
    for (let a = -Math.PI; a < Math.PI; a += 30 / r) {
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!offPiste(x, z, 60)) continue;
      const h = groundHeight(x, z);
      let ring = 0;
      for (let i = 0; i < 8; i++) {
        const b = (i / 8) * Math.PI * 2;
        ring += groundHeight(x + Math.cos(b) * 60, z + Math.sin(b) * 60);
      }
      const prom = h - ring / 8;
      if (!best || prom > best.prom) best = { x, z, prom };
    }
  }
  return best;
}

// a gentle, open spot near the treeline (for the shrine)
function findFlat(th0, th1, r0, r1) {
  let best = null;
  for (let r = r0; r < r1; r += 20) {
    for (let a = th0; a < th1; a += 15 / r) {
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!offPiste(x, z, 50)) continue;
      const e = 6;
      const g = Math.hypot(groundHeight(x + e, z) - groundHeight(x - e, z), groundHeight(x, z + e) - groundHeight(x, z - e)) / (2 * e);
      if (!best || g < best.g) best = { x, z, g };
    }
  }
  return best;
}

const perch = findPerch();
const shrine = findFlat(0.35, 1.25, 720, 1050);
const canyon = RUN_BY_ID.canyon;
const slot = runFrame(canyon, 1240);
const village = (id) => VILLAGES.find((v) => v.id === id);

export const SPOTS = [
  { id: 'hermit', name: "Hermit's Cabin", hint: 'A lone cabin off-piste, between the Big Bowl and the Rock Canyon', ...pick(village('hermit')), radius: 45 },
  { id: 'lodge', name: 'Hunting Lodge', hint: 'Low down in the trees between the Jump Line and Pine Woods', ...pick(village('lodge')), radius: 45 },
  { id: 'perch', name: "Eagle's Perch", hint: 'The highest knoll between the runs. Look for the cairn', x: perch.x, z: perch.z, radius: 30, cairn: true },
  { id: 'shrine', name: 'Mountain Shrine', hint: 'Near the treeline, off-piste on the sunny side', x: shrine.x, z: shrine.z, radius: 30, shrine: true },
  { id: 'slot', name: 'Bottom of the Slot', hint: 'The narrowest point of the Rock Canyon', x: slot.x, z: slot.z, radius: 22 },
  { id: 'hut', name: 'Summit Hut', hint: 'Just below the top of the gondola', ...pick(village('hut')), radius: 40 },
  ...['hamlet-0', 'hamlet-1', 'hamlet-2', 'hamlet-3'].map((id) => {
    const v = village(id);
    return { id, name: v.name, hint: 'A hamlet half way down, between two runs', x: v.x, z: v.z, radius: 55 };
  }),
  { id: 'edge', name: 'Edge of the World', hint: 'Ride as far from the summit as the mountain goes', edge: WORLD_EDGE - 160 },
];
function pick(v) { return { x: v.x, z: v.z }; }
export const SPOT_BY_ID = Object.fromEntries(SPOTS.map((s) => [s.id, s]));

// ---- tokens ----
// Gold tokens hidden around the mountain: above kicker landings (you have to
// jump for them), on the lips of the gullies, deep in the canyon, in the
// trees between the runs and next to the secret spots.
// Each is { id, x, y, z, where } with y the height of the token's centre.
export const TOKENS = [];
(function layoutTokens() {
  const rand = mulberry32(2026);
  const add = (where, x, z, up = 1.3) => {
    TOKENS.push({ id: `t${TOKENS.length}`, where, x, z, y: groundHeight(x, z) + featureHeight(x, z) + up });
  };
  // air: in the flight path past a few big kickers
  const kick = FEATURES.filter((k) => k.kind === 'kicker' && k.size >= 1.2);
  for (let i = 0; i < kick.length && TOKENS.length < 7; i += 2) {
    const k = kick[i];
    const s = -11 * k.size;
    add('Above a kicker landing', k.x + k.ux * s, k.z + k.uz * s, 3.2 + 1.4 * k.size);
  }
  // gully lips and run edges, 2-3 per run
  const f = {};
  for (const run of RUNS) {
    for (const r of [900 + rand() * 300, 1900 + rand() * 400, 2800 + rand() * 300]) {
      if (run.canyon && r > run.canyon.r0 - 100 && r < run.canyon.r1 + 100) continue;
      runFrame(run, r, f);
      const side = rand() < 0.5 ? -1 : 1;
      const o = side * (run.W + run.F * 0.85);
      add(`On the edge of ${run.name}`, f.x + f.nx * o, f.z + f.nz * o, 1.2);
    }
  }
  // the canyon slot: on the floor at the bends, and up on a ledge
  for (const r of [820, 1060, 1420, 1720]) {
    runFrame(canyon, r, f);
    add('In the Rock Canyon slot', f.x, f.z, 1.2);
  }
  runFrame(canyon, 1580, f);
  add('On a ledge in the canyon wall', f.x + f.nx * 12, f.z + f.nz * 12, 1.2);
  // the summit and the area round it
  add('On the summit', 6, 6, 1.4);
  // off-piste: between the runs, in the trees
  let tries = 0;
  while (TOKENS.length < 35 && tries++ < 4000) {
    const r = 900 + rand() * 2500;
    const a = rand() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!offPiste(x, z, 40)) continue;
    if (TOKENS.some((t) => Math.hypot(t.x - x, t.z - z) < 280)) continue;
    add('Off-piste, between the runs', x, z, 1.3);
  }
  // next to the secret spots
  for (const s of SPOTS) {
    if (s.edge || s.id.startsWith('hamlet') || s.id === 'slot') continue;
    const a = rand() * Math.PI * 2;
    for (let d = 18; d < 60; d += 6) {
      const x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d;
      if (structureHit(x, groundHeight(x, z) + 1, z, 3)) continue;
      add(`Near ${s.name}`, x, z, 1.3);
      break;
    }
  }
})();
