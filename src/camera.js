import * as THREE from 'three';
import { heightAt } from './terrain.js';

// Close, dynamic chase camera.
// - sits low and close behind the direction of travel, pulls back a little with speed
// - springy follow (lags on acceleration, catches up), FOV opens with speed
// - leans with the skier in carves, dips when the knees absorb a landing
// - in the air it rises and widens a bit so spins and flips read well
// - after a crash it backs off to watch the tumble
// Reads only position / velocity / heading, so it works whichever way downhill is.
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

    const back = 2.1 + 0.7 * speedK + 0.7 * this.air + 2.5 * this.crash;
    const height = 0.95 + 0.15 * speedK + 0.35 * this.air + 1.4 * this.crash - 0.25 * comp;
    const target = this._target.copy(skier.position).addScaledVector(this.dir, -back);
    target.y += height;
    // stay above the snow (deep powder included)
    const ground = Math.max(heightAt(target.x, target.z), heightAt(target.x * 0.5 + skier.position.x * 0.5, target.z * 0.5 + skier.position.z * 0.5)) + 0.7;
    if (target.y < ground) target.y = ground;

    const lookT = this._lookT.copy(skier.position).addScaledVector(this.dir, 1.6 + 1.2 * speedK);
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

    const fov = 66 + 16 * speedK + 5 * this.air;
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * (1 - Math.exp(-2.5 * dt)); cam.updateProjectionMatrix(); }
  }

  snap() { this._first = true; }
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
