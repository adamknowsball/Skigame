// Headless calibration: a simple bot rides each course; prints times and gates made.
// Run: node scripts/sim-runs.mjs
import * as THREE from 'three';
import { Terrain } from '../src/terrain.js';
import { Skier } from '../src/skier.js';
import { COURSES, buildCourse, gateLocal } from '../src/courses.js';

const quality = { chunksSide: 1, chunksAhead: 2, chunkSegments: 8 };
const ctl = { steer: 0, tuck: false, brake: false, consumeJump: () => false, consumeRestart: () => false };

const VMAX = +(process.argv[2] || 22);
for (const def of COURSES) {
  const scene = new THREE.Scene();
  const terrain = new Terrain(scene, quality);
  const skier = new Skier(scene);
  let crashes = 0;
  const why = {};
  skier.on('crash', (e) => { crashes++; why[e.reason] = (why[e.reason] || 0) + 1; });
  const c = buildCourse(def);
  skier.home = c.spawn;
  skier.reset();
  const targets = [...c.gates, c.finish];
  let gi = 0, t = 0, made = 0, missed = 0;
  const prev = targets.map(() => -1);
  while (gi < targets.length && t < 600) {
    const dt = 1 / 60;
    terrain.update(skier.position.x, skier.position.z, 99, skier.velocity.x, skier.velocity.z);
    const g = targets[gi];
    // aim a bit past the gate centre along the run
    const tx = g.x + g.tx * 4, tz = g.z + g.tz * 4;
    const dx = tx - skier.position.x, dz = tz - skier.position.z;
    const want = Math.atan2(-dx, -dz);
    let err = want - skier.yaw;
    err = Math.atan2(Math.sin(err), Math.cos(err));
    ctl.steer = Math.max(-1, Math.min(1, -err * 4));
    const dist = Math.hypot(dx, dz);
    ctl.tuck = Math.abs(err) < 0.06 && skier.speed < VMAX;
    ctl.brake = skier.speed > VMAX || (Math.abs(err) > 0.25 && dist < 30 && skier.speed > VMAX * 0.7);
    // no tuck / brake in the air: those are flips now
    if (skier.airborne) ctl.tuck = ctl.brake = false;
    skier.update(dt, ctl, terrain);
    t += dt;
    const l = gateLocal(g, skier.position.x, skier.position.z);
    if (l.along >= 0) {
      if (Math.abs(l.lateral) <= g.half) made++; else missed++;
      gi++;
    }
  }
  console.log(def.name.padEnd(14), 'time', t.toFixed(1), 'made', made, 'missed', missed, 'gates', c.gates.length, 'crashes', JSON.stringify(why), 'kmh', (def.length / t * 3.6).toFixed(0));
}
