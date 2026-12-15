import * as THREE from 'three';
import { heightAt, normalAt } from './terrain.js';
import { summitSpawn } from './world.js';
import { SkierRig } from './skierrig.js';

// Skier: a simple arcade-realistic physics model on the analytic terrain,
// plus a detailed procedural body animated by skierrig.js (IK pose + crash ragdoll).
//
// Public state for other systems (snow trails, audio, camera, HUD):
//   position, velocity, heading (unit, on the snow plane), up (unit)
//   speed (m/s), onSnow (bool), airborne (bool), airTime (s)
//   edge (-1..1, how hard the skier is on the left/right edge)
//   skid (0..1, how much the skis slide sideways)
//   crashed (bool)
//   switch (bool, riding backwards), flip (rad, + = backflip), flipRate, grab (name|null)
//   compress (m/s of bump impacts since the rig last read it; knee suspension)
//   skiPoints(outL, outR): world positions under the two skis
// Events (skier.on(name, fn)):
//   'jump'   {velocity}
//   'land'   {impact, airTime, spin, flips, grab, grabTime, switch, switchTakeoff, position}
//   'crash'  {reason, position}
//   'respawn'{position}

const G = 9.81;
const STEP = 1 / 120;

const _n = new THREE.Vector3();
const _f = new THREE.Vector3();
const _l = new THREE.Vector3();
const _g = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _x = new THREE.Vector3();

export class Skier {
  // opts.look: a fixed outfit (other riders); the player's is saved
  constructor(scene, opts = {}) {
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.heading = new THREE.Vector3(0, 0, -1);
    this.up = new THREE.Vector3(0, 1, 0);
    this.yaw = 0;
    this.speed = 0;
    this.onSnow = true;
    this.airborne = false;
    this.airTime = 0;
    this.edge = 0;
    this.skid = 0;
    this.crashed = false;
    this.crashTimer = 0;
    this.spin = 0;
    this.flip = 0;
    this.flipRate = 0;
    this.grab = null;
    this.grabTime = 0;
    this.switch = false;
    this.compress = 0;
    this.tuckAmount = 0;
    this.brakeAmount = 0;
    this.roll = 0;
    this.yawRate = 0;
    this.distance = 0;
    this.startX = 0;
    this.startZ = 0;
    this._safe = []; // recent safe spots for respawning
    this._safeT = 0;
    this._acc = 0;
    this._listeners = {};
    this._visUp = new THREE.Vector3(0, 1, 0);

    this.root = new THREE.Group();
    this.rig = new SkierRig(this, opts);
    scene.add(this.root);
  }

  on(name, fn) { (this._listeners[name] ||= []).push(fn); return () => this.off(name, fn); }
  off(name, fn) { const a = this._listeners[name]; if (a) this._listeners[name] = a.filter((f) => f !== fn); }
  emit(name, data) { for (const fn of this._listeners[name] || []) fn(data); }

  // Put the skier at (x, z) facing yaw (heading = (-sin yaw, 0, -cos yaw)).
  spawnAt(x, z, yaw, speed = 4) {
    this.position.set(x, heightAt(x, z), z);
    this.yaw = yaw;
    this.heading.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.velocity.copy(this.heading).multiplyScalar(speed);
    this.crashed = false;
    this.crashTimer = 0;
    this.airTime = 0;
    this.airborne = false;
    this.onSnow = true;
    this.spin = 0;
    this.roll = 0;
    this.resetTrick();
    this.switch = false;
    this.rig.reset();
    this.emit('respawn', { position: this.position.clone() });
  }

  resetTrick() {
    this.flip = 0;
    this.flipRate = 0;
    this.grab = null;
    this.grabTime = 0;
  }

  // After a crash (or R in free ride): back to where the skier was safely
  // riding a couple of seconds earlier, facing the way they were going.
  respawn() {
    const s = this._safe;
    const i = Math.max(0, s.length - 5);
    const p = s[i];
    s.length = i + 1; // the spots after it led to the crash
    this._safeT = 1;
    if (p) this.spawnAt(p.x, p.z, p.yaw, 4);
    else this.reset();
  }

  // home: where reset() puts the skier ({x, z, yaw}); the race sets it per course.
  reset() {
    this.distance = 0;
    this._safe.length = 0;
    const h = this.home || summitSpawn();
    this.spawnAt(h.x, h.z, h.yaw, 2);
    this.startX = this.position.x;
    this.startZ = this.position.z;
  }

  skiPoints(outL, outR) {
    _x.crossVectors(this.heading, this.up).normalize(); // right
    outL.copy(this.position).addScaledVector(_x, -0.13);
    outR.copy(this.position).addScaledVector(_x, 0.13);
  }

  update(dt, controls, terrain) {
    if (controls.consumeRestart()) this.respawn();
    if (controls.consumeJump()) this._pendingJump = true;
    this._acc += Math.min(dt, 0.1);
    while (this._acc >= STEP) {
      const j = this._pendingJump && this.onSnow && !this.crashed;
      if (j) this._pendingJump = false;
      this.step(STEP, controls, terrain, j);
      this._acc -= STEP;
    }
    if (!this.onSnow && !this.crashed) this._pendingJump = false;
    this.speed = this.velocity.length();
    this.distance = Math.max(this.distance, Math.hypot(this.position.x - this.startX, this.position.z - this.startZ));
    // remember safe spots: on the snow, moving, not on a wall
    if ((this._safeT -= dt) <= 0 && this.onSnow && !this.crashed && this.speed > 2) {
      normalAt(this.position.x, this.position.z, _n);
      if (_n.y > 0.8) {
        this._safeT = 0.4;
        const v = this.velocity;
        this._safe.push({ x: this.position.x, z: this.position.z, yaw: Math.atan2(-v.x, -v.z) });
        if (this._safe.length > 12) this._safe.shift();
      }
    }
    this.animate(dt, controls);
  }

  step(dt, controls, terrain, jump) {
    const p = this.position;
    const v = this.velocity;

    if (this.crashed && this.rig.ragdoll) {
      // the ragdoll owns the body; follow it
      this.crashTimer -= dt;
      if (this.crashTimer <= 0) this.respawn();
      return;
    }
    if (this.crashed) {
      this.crashTimer -= dt;
      v.y -= G * dt;
      p.addScaledVector(v, dt);
      const h = heightAt(p.x, p.z);
      if (p.y < h) {
        p.y = h;
        normalAt(p.x, p.z, _n);
        const vn = v.dot(_n);
        if (vn < 0) v.addScaledVector(_n, -vn);
        v.multiplyScalar(Math.exp(-2.2 * dt));
      }
      if (this.crashTimer <= 0) this.respawn();
      return;
    }

    const steer = controls.steer;
    const tuck = controls.tuck && !controls.brake;
    const brake = controls.brake;
    this.tuckAmount += ((tuck ? 1 : 0) - this.tuckAmount) * (1 - Math.exp(-6 * dt));
    this.brakeAmount += ((brake ? 1 : 0) - this.brakeAmount) * (1 - Math.exp(-8 * dt));

    // gravity, air drag
    v.y -= G * dt;
    const speed = v.length();
    const drag = 0.0046 - 0.0021 * this.tuckAmount;
    v.multiplyScalar(1 / (1 + drag * speed * dt));

    if (this.onSnow) {
      normalAt(p.x, p.z, _n);
      // steering: slower turns at high speed, sharper turns when braking/skidding
      const hi = Math.min(speed / 30, 1);
      const turnRate = (2.1 - 0.9 * hi) * (1 - 0.35 * this.tuckAmount) + 0.8 * this.brakeAmount;
      this.yawRate = -steer * turnRate;
      this.yaw += this.yawRate * dt;

      // ski frame on the snow plane
      _f.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      _f.addScaledVector(_n, -_f.dot(_n)).normalize();
      _l.crossVectors(_n, _f).normalize();

      const vn = v.dot(_n);
      let vf = v.dot(_f);
      let vl = v.dot(_l);

      // edge grip: lateral velocity bleeds off quickly when carving,
      // much of it turns into forward speed (that's what a carve does).
      const grip = brake ? 2.2 : 10 - 3 * hi;
      const vl2 = vl * Math.exp(-grip * dt);
      const lost = Math.abs(vl - vl2);
      vl = vl2;
      vf += Math.sign(vf || 1) * lost * (brake ? 0.0 : 0.55);

      // snow friction (+ snowplough / hockey stop when braking)
      const mu = 0.035 + 0.5 * this.brakeAmount;
      const normalForce = G * Math.max(_n.y, 0.2);
      const fr = mu * normalForce * dt;
      if (Math.abs(vf) <= fr) vf = 0; else vf -= Math.sign(vf) * fr;
      // deep powder resistance (set each frame by the snow trails, 1/s)
      vf *= Math.exp(-(this.powderDrag || 0) * dt);

      this.skid = Math.min(1, Math.abs(vl) / Math.max(Math.hypot(vf, vl), 1));
      // riding backwards? (after a 180, or turning round slowly)
      if (Math.abs(vf) > 1.5) this.switch = vf < 0;
      v.copy(_f).multiplyScalar(vf).addScaledVector(_l, vl).addScaledVector(_n, vn);

      if (jump) {
        v.addScaledVector(_n, 5.2);
        v.y += 1.0;
        this.onSnow = false;
        this.airborne = true;
        this.airTime = 0;
        this.spin = 0;
        this.resetTrick();
        this.switchTakeoff = this.switch;
        this.emit('jump', { velocity: v.clone() });
      }
    } else {
      // in the air: steer spins, tuck / brake flip forwards / backwards, hold jump to grab
      this.yawRate = -steer * 3.6;
      this.yaw += this.yawRate * dt;
      this.spin += this.yawRate * dt;
      this.skid = 0;
      const flipIn = this.airborne ? (controls.brake ? 1 : 0) - (controls.tuck && !controls.brake ? 1 : 0) : 0;
      let flipTarget = flipIn * (this.grab ? 5.2 : 6.3);
      if (!flipIn && this.airborne && Math.abs(this.flip) > 0.15) {
        // let go mid-flip and the skier carries on round to the next upright (never backwards)
        const T = Math.PI * 2;
        const dir = Math.sign(this.flipRate || this.flip);
        const next = dir > 0 ? Math.ceil(this.flip / T - 0.12) * T : Math.floor(this.flip / T + 0.12) * T;
        flipTarget = THREE.MathUtils.clamp((next - this.flip) * 4, -6.3, 6.3);
      }
      this.flipRate += (flipTarget - this.flipRate) * (1 - Math.exp(-(flipIn ? 5 : 3.5) * dt));
      this.flip += this.flipRate * dt;
      if (controls.jumpHeld && this.airborne && this.airTime > 0.15) {
        if (!this.grab) {
          this.grab = Math.abs(this.flipRate) > 2 ? (this.flipRate > 0 ? 'Tail' : 'Japan')
            : Math.abs(this.yawRate) > 1.5 ? 'Safety' : 'Mute';
        }
        this.grabTime += dt;
      }
    }

    this.heading.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));

    p.addScaledVector(v, dt);

    // ground contact: the snow pushes but never pulls
    const h = heightAt(p.x, p.z);
    const gap = p.y - h;
    if (gap <= 0) {
      normalAt(p.x, p.z, _n);
      const into = v.dot(_n);
      p.y = h;
      if (this.airborne && this.airTime > 0.2) {
        this.land(-into);
        if (this.crashed) return;
      }
      if (into < 0) v.addScaledVector(_n, -into);
      // bumps compress the knees (gravity's share each step is not a bump)
      if (this.onSnow) this.compress += Math.max(0, -into - G * dt * 1.5);
      this.onSnow = true;
      this.airborne = false;
      this.airTime = 0;
    } else if (gap < 0.08 && this.onSnow) {
      // still in contact (small terrain noise)
      this.airTime = 0;
    } else {
      this.onSnow = false;
      this.airTime += dt;
      if (this.airTime > 0.12 && !this.airborne) { this.airborne = true; this.spin = 0; }
    }

    // trees
    const t = terrain.treeHit(p.x, p.y, p.z);
    if (t && this.speed > 2) this.crash('tree');
  }

  land(impact) {
    const air = this.airTime;
    const spin = this.spin;
    const grab = this.grab;
    const grabTime = this.grabTime;
    // flips must come round to (near) upright
    const flips = Math.round(this.flip / (Math.PI * 2));
    const flipLeft = this.flip - flips * Math.PI * 2;
    this.resetTrick();
    if (Math.abs(flipLeft) > 0.85) {
      this.crash('flip');
      return;
    }
    // how far the skis point away from the direction of travel
    _tmp.set(this.velocity.x, 0, this.velocity.z);
    const hs = _tmp.length();
    let misalign = 0;
    if (hs > 1) misalign = Math.acos(THREE.MathUtils.clamp(_tmp.dot(this.heading) / hs, -1, 1));
    // landing switch (backwards) is fine, you ride away backwards; sideways is not
    this.switch = misalign > Math.PI * 0.5;
    if (this.switch) misalign = Math.PI - misalign;
    if (impact > 17 || (misalign > 1.05 && hs > 7)) {
      this.crash(impact > 17 ? 'impact' : 'sideways');
      return;
    }
    this.emit('land', { impact, airTime: air, spin, flips, grab, grabTime, switch: this.switch, switchTakeoff: !!this.switchTakeoff, position: this.position.clone() });
  }

  crash(reason) {
    if (this.crashed) return;
    this.crashed = true;
    this.crashTimer = 2.8;
    this.onSnow = false;
    this.airborne = false;
    this.velocity.multiplyScalar(reason === 'tree' ? -0.15 : 0.6);
    this.rig.startRagdoll(reason);
    this.emit('crash', { reason, position: this.position.clone() });
  }

  animate(dt, controls) {
    const k = 1 - Math.exp(-10 * dt);
    if (this.onSnow) normalAt(this.position.x, this.position.z, _n);
    else _n.set(0, 1, 0);
    this._visUp.lerp(_n, this.onSnow ? k : 1 - Math.exp(-2 * dt)).normalize();
    this.up.copy(this._visUp);

    // lean into the turn: centripetal accel = v * yawRate
    // (riding switch the turn's inside is on the other side of the skis)
    const lateralAcc = this.onSnow ? this.speed * -this.yawRate * (this.switch ? -1 : 1) : 0;
    const targetRoll = THREE.MathUtils.clamp(Math.atan2(lateralAcc, G), -0.95, 0.95);
    this.roll += (targetRoll - this.roll) * (1 - Math.exp(-7 * dt));
    this.edge = this.roll / 0.95;

    // orientation: up = snow normal, forward = heading
    _f.copy(this.heading).addScaledVector(this.up, -this.heading.dot(this.up)).normalize();
    _x.crossVectors(_f, this.up).normalize();
    _m.makeBasis(_x, this.up, _f.negate());
    if (this.rig.ragdoll) {
      // ragdoll segments are placed in world space
      this.root.position.set(0, 0, 0);
      this.root.quaternion.identity();
    } else {
      this.root.quaternion.setFromRotationMatrix(_m);
      this.root.position.copy(this.position);
      if (this.flip !== 0) {
        // flip about the skier's right axis, pivoting at the hips
        _tmp.set(0, 0.95, 0).applyQuaternion(this.root.quaternion);
        this.root.position.add(_tmp);
        this.root.quaternion.multiply(_q.setFromAxisAngle(_g.set(1, 0, 0), this.flip));
        this.root.position.sub(_tmp.set(0, 0.95, 0).applyQuaternion(this.root.quaternion));
      }
    }

    this.rig.update(dt, controls);
    if (this.rig.ragdoll) {
      // camera, trails and respawn follow the tumbling body
      this.rig.ragdollCentre(this.position, this.velocity);
    }
  }
}
