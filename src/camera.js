import * as THREE from 'three';
import { heightAt } from './terrain.js';

// Close, dynamic chase camera.
// - sits low and close behind the direction of travel, pulls back a little with speed
// - springy follow (lags on acceleration, catches up), FOV opens with speed
// - leans with the skier in carves, dips when the knees absorb a landing
// - in the air it rises and widens a bit so spins and flips read well
// - after a crash it backs off to watch the tumble
// Reads only position / velocity / heading, so it works whichever way downhill is.
//
// Modes (C key / camera button): close chase, far chase, side, first person (POV), cinematic
// (trackside cameras that pan and zoom as you ski past).
export const CAMERA_MODES = [
  { id: 'chase', label: 'Close chase' },
  { id: 'far', label: 'Far chase' },
  { id: 'side', label: 'Side' },
  { id: 'pov', label: 'First person' },
  { id: 'cine', label: 'Cinematic' },
];
const MODE_KEY = 'powderline.camera';

export class ChaseCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(72, aspect, 0.1, 2000);
    this.dir = new THREE.Vector3(0, 0, -1);
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.lookVel = new THREE.Vector3();
    this.shake = 0;
    this.roll = 0;
    this.air = 0;
    this.crash = 0;
    this._t = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._lookT = new THREE.Vector3();
    this._first = true;
    this._cine = new THREE.Vector3();
    this._cineSide = 1;
    this._cineOn = false;
    this._right = new THREE.Vector3();
    this.mode = 0;
    try { const m = CAMERA_MODES.findIndex((x) => x.id === localStorage.getItem(MODE_KEY)); if (m >= 0) this.mode = m; } catch { /* private mode */ }
  }

  get modeId() { return CAMERA_MODES[this.mode].id; }

  nextMode() {
    this.mode = (this.mode + 1) % CAMERA_MODES.length;
    try { localStorage.setItem(MODE_KEY, this.modeId); } catch { /* private mode */ }
    this._first = true;
    this._cineOn = false;
    return CAMERA_MODES[this.mode].label;
  }

  update(dt, skier) {
    dt = Math.min(dt, 0.05);
    const v = skier.velocity;
    const hs = Math.hypot(v.x, v.z);
    // follow travel direction when moving, else the way the skis point
    if (hs > 1.5) this._t.set(v.x / hs, 0, v.z / hs);
    else this._t.copy(skier.heading).setY(0).normalize();
    // turn with the skier quickly, a bit slower in the air so spins don't whip the view
    this.dir.lerp(this._t, 1 - Math.exp(-(skier.airborne ? 2.2 : 4.5) * dt)).normalize();

    const speedK = Math.min(skier.speed / 30, 1);
    this.air += ((skier.airborne ? 1 : 0) - this.air) * (1 - Math.exp(-3 * dt));
    this.crash += ((skier.crashed ? 1 : 0) - this.crash) * (1 - Math.exp(-2.5 * dt));
    const comp = Math.max(0, skier.rig?.st.comp || 0);

    // on a lift: watch the chair / cabin from behind and above, whatever the mode
    const mode = skier.seated ? 'ride' : this.modeId;
    const head = skier.rig?.m?.head;
    if (head) head.visible = !(mode === 'pov' && !skier.crashed);
    if (mode === 'pov' && !skier.crashed) return this.updatePov(dt, skier, speedK);
    if (mode === 'cine') return this.updateCine(dt, skier);

    let back = 2.1 + 0.7 * speedK + 0.7 * this.air;
    let height = 0.95 + 0.15 * speedK + 0.35 * this.air - 0.25 * comp;
    let sideOff = 0;
    if (mode === 'far') { back = 6.2 + 2.0 * speedK; height = 2.6 + 0.6 * speedK; }
    if (mode === 'ride') { back = 7.5; height = 3.2; sideOff = 2.2; }
    if (mode === 'side') { back = -0.6 - 0.8 * speedK; height = 1.0 + 0.3 * this.air; sideOff = 4.2 + 0.8 * speedK; }
    back += 2.5 * this.crash;
    height += 1.4 * this.crash;
    const target = this._target.copy(skier.position).addScaledVector(this.dir, -back);
    if (sideOff) {
      this._right.set(-this.dir.z, 0, this.dir.x);
      target.addScaledVector(this._right, sideOff);
    }
    target.y += height;
    // stay above the snow (deep powder included)
    const ground = Math.max(heightAt(target.x, target.z), heightAt(target.x * 0.5 + skier.position.x * 0.5, target.z * 0.5 + skier.position.z * 0.5)) + 0.7;
    if (target.y < ground) target.y = ground;

    const lookT = this._lookT.copy(skier.position).addScaledVector(this.dir, mode === 'side' ? 0.6 : 1.6 + 1.2 * speedK);
    lookT.y += 0.85 - 0.2 * comp + 0.2 * this.air - 0.4 * this.crash;

    // springs work on offsets from the skier, so the camera keeps up at any speed
    // and only lags on changes (landings, turns, accelerating): it feels like weight
    target.sub(skier.position);
    lookT.sub(skier.position);
    if (this._first) {
      this.pos.copy(target);
      this.look.copy(lookT);
      this.vel.set(0, 0, 0);
      this.lookVel.set(0, 0, 0);
      this._first = false;
    }
    spring(this.pos, this.vel, target, 45, 0.8, dt);
    spring(this.look, this.lookVel, lookT, 120, 1.0, dt);
    const camPos = this._t.copy(this.pos).add(skier.position);
    const lookAt = this._lookT.copy(this.look).add(skier.position);
    // the lag must never put the camera under the snow
    const g2 = heightAt(camPos.x, camPos.z) + 0.6;
    if (camPos.y < g2) camPos.y = g2;

    const cam = this.camera;
    cam.position.copy(camPos);
    if (this.shake > 0) {
      const s = this.shake * 0.12;
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    // high-speed buzz
    if (skier.onSnow && skier.speed > 18) {
      const b = (skier.speed - 18) * 0.0012;
      cam.position.y += (Math.random() - 0.5) * b;
    }
    cam.up.set(0, 1, 0);
    cam.lookAt(lookAt);
    // lean with carves (switch riding flips which side is inside)
    const rollT = (skier.onSnow ? -skier.roll * 0.22 : 0) * (1 - this.crash);
    this.roll += (rollT - this.roll) * (1 - Math.exp(-4 * dt));
    cam.rotateZ(this.roll);

    const fov = (mode === 'side' ? 50 : 66) + 16 * speedK + 5 * this.air;
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * (1 - Math.exp(-2.5 * dt)); cam.updateProjectionMatrix(); }
  }

  // Eyes inside the helmet, looking where you're going.
  updatePov(dt, skier, speedK) {
    const cam = this.camera;
    const head = skier.rig.m.head;
    head.updateWorldMatrix(true, false);
    this._t.set(0, 0.12, -0.06).applyMatrix4(head.matrixWorld);
    cam.position.copy(this._t);
    if (skier.onSnow && skier.speed > 10) cam.position.y += (Math.random() - 0.5) * (skier.speed - 10) * 0.0015;
    // look blends travel direction with the skis, slightly down
    this._lookT.copy(skier.heading).setY(0).normalize().multiplyScalar(skier.switch ? -0.5 : 0.5).add(this.dir).normalize();
    this._target.copy(cam.position).addScaledVector(this._lookT, 10);
    this._target.y -= 2.2 + (skier.rig.st.comp || 0) * 1.5;
    if (this._first) { this.look.copy(this._target); this._first = false; this.lookVel.set(0, 0, 0); }
    spring(this.look, this.lookVel, this._target, 160, 1.0, dt);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.look);
    this.roll += (-skier.roll * 0.6 - this.roll) * (1 - Math.exp(-6 * dt));
    cam.rotateZ(this.roll);
    // flips roll the view with you
    if (skier.flip) cam.rotateX(skier.flip);
    this.setFov(dt, 84 + 10 * speedK);
  }

  // Trackside cameras: set one up ahead of the skier, pan and zoom as they pass, then leapfrog.
  updateCine(dt, skier) {
    const cam = this.camera;
    const p = skier.position;
    this._right.set(-this.dir.z, 0, this.dir.x);
    const rel = this._t.subVectors(p, this._cine);
    const passed = this._cineOn && rel.dot(this.dir) > 18;
    if (!this._cineOn || passed || rel.length() > 70) {
      this._cineSide = -this._cineSide;
      const ahead = 22 + Math.min(skier.speed, 30) * 0.8;
      this._cine.copy(p).addScaledVector(this.dir, ahead).addScaledVector(this._right, this._cineSide * (6 + Math.random() * 4));
      this._cine.y = heightAt(this._cine.x, this._cine.z) + 1.6 + Math.random() * 2.5;
      // keep a clear line of sight over the snow between camera and skier
      for (let lift = 0; lift < 12; lift++) {
        let clear = true;
        for (let k = 1; k < 8; k++) {
          const f = k / 8;
          const x = this._cine.x + (p.x - this._cine.x) * f;
          const z = this._cine.z + (p.z - this._cine.z) * f;
          const y = this._cine.y + (p.y + 1 - this._cine.y) * f;
          if (y < heightAt(x, z) + 0.4) { clear = false; break; }
        }
        if (clear) break;
        this._cine.y += 1.2;
      }
      this._cineOn = true;
      this._first = true;
    }
    cam.position.copy(this._cine);
    this._target.copy(p);
    this._target.y += 0.9;
    if (this._first) { this.look.copy(this._target); this.lookVel.set(0, 0, 0); this._first = false; }
    spring(this.look, this.lookVel, this._target, 90, 0.9, dt);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.look);
    // zoom so the skier stays a similar size on screen
    const d = cam.position.distanceTo(p);
    this.setFov(dt, THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(2.4 / d)), 14, 60), 6);
  }

  setFov(dt, fov, rate = 2.5) {
    const cam = this.camera;
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * (1 - Math.exp(-rate * dt)); cam.updateProjectionMatrix(); }
  }

  snap() { this._first = true; this._cineOn = false; }
}

function spring(x, v, target, k, zeta, dt) {
  const c = 2 * Math.sqrt(k) * zeta;
  const steps = 2;
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    v.x += (k * (target.x - x.x) - c * v.x) * h;
    v.y += (k * (target.y - x.y) - c * v.y) * h;
    v.z += (k * (target.z - x.z) - c * v.z) * h;
    x.addScaledVector(v, h);
  }
}
