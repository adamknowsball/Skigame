// Headless calibration for the free ride challenges (src/spots.js): a bot
// rides each one and prints its time / speed / jump length, plus how long the
// race rivals take. Run: node scripts/sim-challenges.mjs [vmax]
import * as THREE from 'three';
import { Terrain } from '../src/terrain.js';
import { Skier } from '../src/skier.js';
import { buildCourse, gateLocal } from '../src/courses.js';
import { CHALLENGES } from '../src/spots.js';
import { autopilot } from '../src/npcs.js';

const quality = { chunksSide: 1, chunksAhead: 2, chunkSegments: 8 };
const VMAX = +(process.argv[2] || 24);
const dt = 1 / 60;

function setup(spawn) {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene, quality);
  const skier = new Skier(scene);
  const crashes = {};
  skier.on('crash', (e) => { crashes[e.reason] = (crashes[e.reason] || 0) + 1; });
  skier.home = spawn;
  skier.reset();
  return { terrain, skier, crashes };
}

const ctl = { steer: 0, tuck: false, brake: false, jumpHeld: false, consumeJump: () => false, consumeRestart: () => false };

function gateBot(def) {
  const course = buildCourse({ run: def.run, r0: def.r0, length: def.length, spacing: def.spacing, width: def.width, sway: def.sway || 0, airGates: false, seed: def.id.length * 31 + def.r0 });
  const { terrain, skier, crashes } = setup(def.spawn);
  const targets = [def.start, ...course.gates, def.finish];
  let gi = 0, t = 0, t0 = null, missed = 0;
  while (gi < targets.length && t < 400) {
    terrain.update(skier.position.x, skier.position.z, 99, skier.velocity.x, skier.velocity.z);
    const g = targets[gi];
    if (def.kind === 'trial') {
      // checkpoints are on the run line: just follow it
      autopilot(skier, ctl, def.runRef, 0, VMAX, { gain: 4 });
    } else {
      const tx = g.x + g.tx * 4, tz = g.z + g.tz * 4;
      const dx = tx - skier.position.x, dz = tz - skier.position.z;
      let err = Math.atan2(-dx, -dz) - skier.yaw;
      err = Math.atan2(Math.sin(err), Math.cos(err));
      ctl.steer = Math.max(-1, Math.min(1, -err * 4));
      const dist = Math.hypot(dx, dz);
      ctl.tuck = Math.abs(err) < 0.06 && skier.speed < VMAX;
      ctl.brake = skier.speed > VMAX || (Math.abs(err) > 0.25 && dist < 30 && skier.speed > VMAX * 0.7);
      if (skier.airborne) ctl.tuck = ctl.brake = false;
    }
    skier.update(dt, ctl, terrain);
    t += dt;
    const l = gateLocal(g, skier.position.x, skier.position.z);
    if (l.along >= 0) {
      if (gi === 0) t0 = t;
      else if (gi < targets.length - 1 && Math.abs(l.lateral) > g.half) missed++;
      gi++;
    }
  }
  const pen = def.kind === 'slalom' ? 2 : 3;
  return `time ${(t - t0).toFixed(1)} missed ${missed} (+${missed * pen}) gates ${course.gates.length} crashes ${JSON.stringify(crashes)}`;
}

function lineBot(def, vmax, stopAt) {
  const { terrain, skier, crashes } = setup(def.spawn);
  let t = 0;
  let out = null;
  let prev = null;
  let ground = null, from = null;
  skier.on('land', ({ position }) => { if (from && !out) out = Math.hypot(position.x - from.x, position.z - from.z); });
  while (t < 200 && out == null) {
    terrain.update(skier.position.x, skier.position.z, 99, skier.velocity.x, skier.velocity.z);
    autopilot(skier, ctl, def.runRef, 0, vmax, { noTuck: false, gain: 4 });
    skier.update(dt, ctl, terrain);
    t += dt;
    const p = skier.position;
    if (skier.onSnow) ground = { x: p.x, z: p.z };
    out = stopAt(skier, prev, ground, (f) => { from = f; }) ?? out;
    prev = { x: p.x, z: p.z, air: skier.airborne };
  }
  return `${out == null ? '-' : out.toFixed(1)} crashes ${JSON.stringify(crashes)}`;
}

for (const def of CHALLENGES) {
  let res;
  if (def.kind === 'trial' || def.kind === 'slalom') res = gateBot(def);
  else if (def.kind === 'speed') {
    res = 'km/h ' + lineBot(def, 60, (s) => {
      const l = gateLocal(def.gate, s.position.x, s.position.z);
      return l.along >= 0 ? s.speed * 3.6 : null;
    });
  } else if (def.kind === 'air') {
    const k = def.kicker;
    res = 'jump m ' + lineBot(def, 60, (s, prev, ground, setFrom) => {
      const along = (s.position.x - k.x) * -k.ux + (s.position.z - k.z) * -k.uz;
      if (s.airborne && prev && !prev.air && along > -5 && along < 10) setFrom(ground);
      return along > 120 ? 0 : null;
    });
  } else if (def.kind === 'race') {
    // the rival's line and speed
    const spawn = { ...def.spawn };
    const { terrain, skier, crashes } = setup(spawn);
    let t = 0;
    const lane = () => 3;
    while (t < 600 && gateLocal(def.finish, skier.position.x, skier.position.z).along < 0) {
      terrain.update(skier.position.x, skier.position.z, 99, skier.velocity.x, skier.velocity.z);
      autopilot(skier, ctl, def.runRef, lane, def.rival.vmax, { gain: 4 });
      skier.update(dt, ctl, terrain);
      t += dt;
    }
    res = `rival time ${t.toFixed(1)} crashes ${JSON.stringify(crashes)} | player bot: ${gateBot({ ...def, kind: 'trial', spacing: 150, width: 40 })}`;
  } else res = '(points, set by hand)';
  console.log(def.name.padEnd(24), def.kind.padEnd(7), res, 'medals', JSON.stringify(def.medals));
}
