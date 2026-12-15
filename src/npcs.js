import * as THREE from 'three';
import { Skier } from './skier.js';
import { RUNS, runFrame } from './world.js';
import { mulberry32 } from './noise.js';

// Other riders on the mountain. Each one is a real Skier (same physics, same
// body and animation as the player) driven by a small autopilot that follows
// its run, carving S-turns across it. Riders far from the player are not
// simulated: they slide along their run line on paper and come back to life
// when the player gets close. At the bottom a rider waits a bit, then "takes
// the lift" (reappears at the top of some run).
//
// Race rivals (freeride.js) are riders too, with race: true: they stand still
// until the race starts and ride the fastest line.

const LIVE_IN = 420; // become a real skier inside this distance (m)
const LIVE_OUT = 560; // go back to paper outside this
const NAMES = ['Sofia', 'Jonas', 'Mia', 'Theo', 'Ava', 'Felix', 'Noor', 'Luca'];
const LOOK_POOL = ['red', 'ice', 'olive', 'sunset', 'retro', 'camo', 'neon'];

const _f = {};

// One step of autopilot: fills ctl (steer/tuck/brake/jumpHeld) to follow
// `run` at lateral offset lane(r), keeping under vmax. Shared with the
// calibration script.
export function autopilot(skier, ctl, run, lane, vmax, opts = {}) {
  const p = skier.position;
  const r = Math.hypot(p.x, p.z);
  const look = 9 + skier.speed * 0.55;
  const rr = r + look;
  runFrame(run, rr, _f);
  const off = typeof lane === 'function' ? lane(rr) : lane;
  const tx = _f.x + _f.nx * off, tz = _f.z + _f.nz * off;
  const dx = tx - p.x, dz = tz - p.z;
  const want = Math.atan2(-dx, -dz);
  // riding switch the skis point the other way
  let err = want - skier.yaw;
  err = Math.atan2(Math.sin(err), Math.cos(err));
  ctl.steer = Math.max(-1, Math.min(1, -err * (opts.gain || 3.5)));
  ctl.tuck = !opts.noTuck && Math.abs(err) < 0.08 && skier.speed < vmax * 0.92;
  ctl.brake = skier.speed > vmax || (opts.stop && skier.speed > 0.5);
  ctl.jumpHeld = false;
  if (skier.airborne) {
    // no flips; a grab now and then
    ctl.tuck = ctl.brake = false;
    ctl.steer = 0;
    ctl.jumpHeld = !!opts.grab && skier.airTime > 0.25;
  }
  return r;
}

export function nameTag(name, bg = 'rgba(10,25,45,0.6)') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.font = '800 34px system-ui, sans-serif';
  const w = Math.min(250, g.measureText(name).width + 32);
  g.fillStyle = bg;
  g.beginPath();
  g.roundRect((256 - w) / 2, 8, w, 48, 24);
  g.fill();
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(name, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true }));
  s.scale.set(2.4, 0.6, 1);
  s.renderOrder = 5;
  return s;
}

class Rider {
  constructor(scene, terrain, opts) {
    this.terrain = terrain;
    this.name = opts.name;
    this.skier = new Skier(scene, { look: opts.look });
    this.skier.root.visible = false;
    this.ctl = { steer: 0, tuck: false, brake: false, jumpHeld: false, consumeJump: () => false, consumeRestart: () => false };
    this.idle = { steer: 0, tuck: false, brake: false, jumpHeld: false, consumeJump: () => false, consumeRestart: () => false };
    this.tag = nameTag(opts.name);
    this.tag.visible = false;
    scene.add(this.tag);
    this.rand = opts.rand || Math.random;
    this.race = !!opts.race;
    this.live = false;
    this.wait = 0;
    this.stuck = 0;
    this.setRun(opts.run, opts.r ?? 80, opts);
  }

  setRun(run, r, opts = {}) {
    const rand = this.rand;
    this.run = run;
    this.r = r;
    this.vmax = opts.vmax ?? 13 + rand() * 9;
    // S-turns: amplitude and wavelength per rider; racers hold a tight line
    this.weave = opts.weave ?? (this.race ? 0 : Math.min(run.W * 0.7, 4 + rand() * 9));
    this.wave = 45 + rand() * 50;
    this.phase = rand() * 6.28;
    this.lane0 = opts.lane ?? (this.race ? 0 : (rand() - 0.5) * run.W * 0.5);
    this.grab = rand() < 0.5;
    this.lane = (rr) => {
      // narrow sections (canyon slot): squeeze the turns
      const narrow = run.canyon && rr > run.canyon.r0 - 150 && rr < run.canyon.r1 + 150 ? 0.25 : 1;
      return (this.lane0 + this.weave * Math.sin(rr / this.wave * 6.283 + this.phase)) * narrow;
    };
    if (this.live) this.spawnLive();
  }

  get position() { return this.live ? this.skier.position : this.paperPos(); }

  paperPos() {
    runFrame(this.run, this.r, _f);
    const o = this.lane(this.r);
    return { x: _f.x + _f.nx * o, z: _f.z + _f.nz * o };
  }

  spawnLive(speed = Math.min(this.vmax * 0.7, 14)) {
    const p = this.paperPos();
    runFrame(this.run, this.r, _f);
    this.skier.home = { x: p.x, z: p.z, yaw: Math.atan2(-_f.tx, -_f.tz) };
    this.skier.reset();
    this.skier.velocity.multiplyScalar(speed / Math.max(0.1, this.skier.velocity.length()));
    this.live = true;
    this.skier.root.visible = true;
  }

  toPaper() {
    const p = this.skier.position;
    this.r = Math.hypot(p.x, p.z);
    this.live = false;
    this.skier.root.visible = false;
    this.tag.visible = false;
  }

  // racers: hold still at the start until go()
  hold(on) { this.holding = on; }

  update(dt, player, camPos, simulate) {
    const run = this.run;
    const end = run.rEnd - 150;
    const p = this.position;
    const d = Math.hypot(p.x - player.x, p.z - player.z);
    if (!this.live && simulate && d < LIVE_IN) this.spawnLive(this.holding ? 0 : undefined);
    else if (this.live && (!simulate || d > LIVE_OUT)) this.toPaper();

    if (!this.live) {
      if (this.holding) return;
      // on paper: slide along the run at a typical speed
      if (this.r < end) this.r += this.vmax * 0.8 * dt;
      else if ((this.wait += dt) > 20 && !this.race) this.recycle();
      return;
    }

    const s = this.skier;
    if (this.holding) {
      s.velocity.set(0, 0, 0);
      s.animate(dt, this.idle);
    } else {
      const atEnd = Math.hypot(s.position.x, s.position.z) > end;
      this.r = autopilot(s, this.ctl, run, this.lane, this.vmax, { grab: this.grab && !this.race, stop: atEnd && !this.race, gain: this.race ? 4 : 3.2 });
      s.update(dt, this.ctl, this.terrain);
      if (atEnd && !this.race) {
        // wait at the bottom, then take the lift when nobody's watching closely
        if ((this.wait += dt) > 12 && d > 90) this.recycle();
      } else this.wait = 0;
      // stuck (in a hole, against a tree): try again a bit further down
      if (!s.crashed && s.speed < 0.8 && !atEnd) {
        if ((this.stuck += dt) > 4) { this.stuck = 0; this.r += 20; this.spawnLive(6); }
      } else this.stuck = 0;
    }
    // name tag over the head when close
    const near = d < 70 && !s.crashed;
    this.tag.visible = near;
    if (near) this.tag.position.set(s.position.x, s.position.y + 2.35, s.position.z);
  }

  recycle() {
    const rand = this.rand;
    const run = RUNS[Math.floor(rand() * RUNS.length)];
    this.wait = 0;
    this.live = false;
    this.skier.root.visible = false;
    this.tag.visible = false;
    this.setRun(run, 60 + rand() * 300);
  }

  dispose(scene) {
    scene.remove(this.skier.root);
    scene.remove(this.tag);
    this.tag.material.map.dispose();
    this.tag.material.dispose();
  }
}

export class Riders {
  // count: how many riders roam the mountain (fewer on slow phones)
  constructor(scene, terrain, { count = 5, trails = null } = {}) {
    this.scene = scene;
    this.terrain = terrain;
    this.trails = trails;
    this.list = [];
    this.enabled = true;
    const rand = mulberry32(77);
    for (let i = 0; i < count; i++) {
      const run = RUNS[i % RUNS.length];
      const r = new Rider(scene, terrain, {
        name: NAMES[i % NAMES.length],
        look: LOOK_POOL[i % LOOK_POOL.length],
        run, r: 200 + rand() * 2600, rand,
      });
      this.add(r);
    }
  }

  add(r) {
    this.list.push(r);
    this.trails?.addRider(r.skier);
    return r;
  }

  remove(r) {
    this.list = this.list.filter((x) => x !== r);
    this.trails?.removeRider(r.skier);
    r.dispose(this.scene);
  }

  // a race rival waiting at the start of a challenge
  rival(def) {
    const r = new Rider(this.scene, this.terrain, {
      name: def.rival.name, look: def.rival.look, run: def.runRef, r: def.r0 + 1,
      vmax: def.rival.vmax, race: true, lane: 3, weave: 0,
    });
    r.hold(true);
    return this.add(r);
  }

  update(dt, player, camPos, active = true) {
    for (const r of this.list) r.update(dt, player, camPos, active && (this.enabled || r.race));
  }
}
