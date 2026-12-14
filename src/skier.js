import * as THREE from 'three';
import { heightAt, normalAt, pathX, pathSlope } from './terrain.js';

// Skier: a simple arcade-realistic physics model on the analytic terrain,
// plus a procedural low-poly body with 2-bone leg IK.
//
// Public state for other systems (snow trails, audio, camera, HUD):
//   position, velocity, heading (unit, on the snow plane), up (unit)
//   speed (m/s), onSnow (bool), airborne (bool), airTime (s)
//   edge (-1..1, how hard the skier is on the left/right edge)
//   skid (0..1, how much the skis slide sideways)
//   crashed (bool)
//   skiPoints(outL, outR): world positions under the two skis
// Events (skier.on(name, fn)):
//   'jump'   {velocity}
//   'land'   {impact, airTime, spin, position}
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
  constructor(scene) {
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
    this.tuckAmount = 0;
    this.brakeAmount = 0;
    this.roll = 0;
    this.yawRate = 0;
    this.distance = 0;
    this.startZ = 0;
    this._acc = 0;
    this._listeners = {};
    this._visUp = new THREE.Vector3(0, 1, 0);
    this._tumble = new THREE.Euler();

    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    buildBody(this);
    scene.add(this.root);
  }

  on(name, fn) { (this._listeners[name] ||= []).push(fn); return () => this.off(name, fn); }
  off(name, fn) { const a = this._listeners[name]; if (a) this._listeners[name] = a.filter((f) => f !== fn); }
  emit(name, data) { for (const fn of this._listeners[name] || []) fn(data); }

  // Put the skier on the run at depth z, facing downhill.
  spawn(z, speed = 4) {
    const x = pathX(z);
    this.position.set(x, heightAt(x, z), z);
    this.yaw = Math.atan2(pathSlope(z), 1);
    this.heading.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.velocity.copy(this.heading).multiplyScalar(speed);
    this.crashed = false;
    this.crashTimer = 0;
    this.airTime = 0;
    this.airborne = false;
    this.onSnow = true;
    this.spin = 0;
    this.roll = 0;
    this._tumble.set(0, 0, 0);
    this.emit('respawn', { position: this.position.clone() });
  }

  reset() {
    this.startZ = 0;
    this.distance = 0;
    this.spawn(0, 2);
  }

  skiPoints(outL, outR) {
    _x.crossVectors(this.heading, this.up).normalize(); // right
    outL.copy(this.position).addScaledVector(_x, -0.13);
    outR.copy(this.position).addScaledVector(_x, 0.13);
  }

  update(dt, controls, terrain) {
    if (controls.consumeRestart()) this.spawn(this.position.z, 4);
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
    this.distance = Math.max(this.distance, this.startZ - this.position.z);
    this.animate(dt, controls);
  }

  step(dt, controls, terrain, jump) {
    const p = this.position;
    const v = this.velocity;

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
      if (this.crashTimer <= 0) this.spawn(p.z, 4);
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
      v.copy(_f).multiplyScalar(vf).addScaledVector(_l, vl).addScaledVector(_n, vn);

      if (jump) {
        v.addScaledVector(_n, 5.2);
        v.y += 1.0;
        this.onSnow = false;
        this.airborne = true;
        this.airTime = 0;
        this.spin = 0;
        this.emit('jump', { velocity: v.clone() });
      }
    } else {
      // in the air: you can spin
      this.yawRate = -steer * 3.6;
      this.yaw += this.yawRate * dt;
      this.spin += this.yawRate * dt;
      this.skid = 0;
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
    // how far the skis point away from the direction of travel
    _tmp.set(this.velocity.x, 0, this.velocity.z);
    const hs = _tmp.length();
    let misalign = 0;
    if (hs > 1) misalign = Math.acos(THREE.MathUtils.clamp(_tmp.dot(this.heading) / hs, -1, 1));
    // landing switch (backwards) is fine; sideways is not
    if (misalign > Math.PI * 0.62) {
      this.yaw += Math.PI;
      this.heading.multiplyScalar(-1);
      misalign = Math.PI - misalign;
    }
    if (impact > 17 || (misalign > 1.05 && hs > 7)) {
      this.crash(impact > 17 ? 'impact' : 'sideways');
      return;
    }
    this.emit('land', { impact, airTime: air, spin, position: this.position.clone() });
  }

  crash(reason) {
    if (this.crashed) return;
    this.crashed = true;
    this.crashTimer = 2.2;
    this.onSnow = false;
    this.airborne = false;
    this.velocity.multiplyScalar(reason === 'tree' ? -0.15 : 0.6);
    this.emit('crash', { reason, position: this.position.clone() });
  }

  animate(dt, controls) {
    const k = 1 - Math.exp(-10 * dt);
    if (this.onSnow) normalAt(this.position.x, this.position.z, _n);
    else _n.set(0, 1, 0);
    this._visUp.lerp(_n, this.onSnow ? k : 1 - Math.exp(-2 * dt)).normalize();
    this.up.copy(this._visUp);

    // lean into the turn: centripetal accel = v * yawRate
    const lateralAcc = this.onSnow ? this.speed * -this.yawRate : 0;
    const targetRoll = THREE.MathUtils.clamp(Math.atan2(lateralAcc, G), -0.95, 0.95);
    this.roll += (targetRoll - this.roll) * (1 - Math.exp(-7 * dt));
    this.edge = this.roll / 0.95;

    // orientation: up = snow normal, forward = heading
    _f.copy(this.heading).addScaledVector(this.up, -this.heading.dot(this.up)).normalize();
    _x.crossVectors(_f, this.up).normalize();
    _m.makeBasis(_x, this.up, _f.negate());
    this.root.quaternion.setFromRotationMatrix(_m);
    this.root.position.copy(this.position);

    const b = this.body;
    if (this.crashed) {
      this._tumble.x += dt * 6;
      this._tumble.z += dt * 3.5;
      b.rotation.copy(this._tumble);
      b.position.y = 0.3;
    } else {
      this._tumble.set(0, 0, 0);
      b.rotation.set(0, 0, -this.roll);
      b.position.y = 0;
    }
    const crouch = Math.min(1, this.tuckAmount + (this.airborne ? 0.35 : 0) + Math.abs(this.roll) * 0.4);
    poseBody(this, crouch, this.brakeAmount);
  }
}

// ---------- body ----------
const SHIN = 0.47;
const THIGH = 0.47;

function buildBody(s) {
  const jacket = new THREE.MeshStandardMaterial({ color: 0xd8432f, roughness: 0.7 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x23324a, roughness: 0.8 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.5 });
  const skiMat = new THREE.MeshStandardMaterial({ color: 0xf2c230, roughness: 0.35 });
  const helmet = new THREE.MeshStandardMaterial({ color: 0xf5f5f5, roughness: 0.35 });
  const goggle = new THREE.MeshStandardMaterial({ color: 0xff8a1f, roughness: 0.1, metalness: 0.6 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe0b394, roughness: 0.8 });
  const pole = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.3, metalness: 0.7 });

  const mk = (geo, mat, parent = s.body) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  s.parts = { legs: [] };
  for (const side of [-1, 1]) {
    const ski = mk(new THREE.BoxGeometry(0.09, 0.025, 1.65), skiMat);
    ski.position.set(side * 0.13, 0.013, 0.05);
    const tip = mk(new THREE.BoxGeometry(0.09, 0.025, 0.18), skiMat);
    tip.position.set(side * 0.13, 0.05, -0.83);
    tip.rotation.x = 0.45;
    const boot = mk(new THREE.BoxGeometry(0.13, 0.2, 0.3), dark);
    boot.position.set(side * 0.13, 0.12, 0.02);
    const shin = mk(new THREE.CapsuleGeometry(0.07, SHIN - 0.1, 4, 8), pants);
    const thigh = mk(new THREE.CapsuleGeometry(0.085, THIGH - 0.12, 4, 8), pants);
    s.parts.legs.push({ side, shin, thigh });
  }
  const torso = new THREE.Group();
  s.body.add(torso);
  s.parts.torso = torso;
  const chest = mk(new THREE.CapsuleGeometry(0.17, 0.34, 4, 10), jacket, torso);
  chest.position.y = 0.3;
  chest.scale.set(1, 1, 0.8);
  const head = new THREE.Group();
  head.position.y = 0.72;
  torso.add(head);
  mk(new THREE.SphereGeometry(0.11, 12, 10), skin, head);
  const hel = mk(new THREE.SphereGeometry(0.13, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), helmet, head);
  hel.position.y = 0.02;
  const gog = mk(new THREE.BoxGeometry(0.2, 0.06, 0.06), goggle, head);
  gog.position.set(0, 0.0, -0.1);
  s.parts.arms = [];
  for (const side of [-1, 1]) {
    const arm = mk(new THREE.CapsuleGeometry(0.06, 0.42, 4, 8), jacket, torso);
    const p = mk(new THREE.CylinderGeometry(0.012, 0.012, 1.15, 5), pole, torso);
    s.parts.arms.push({ side, arm, pole: p });
  }
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _k = new THREE.Vector3();
const _yUp = new THREE.Vector3(0, 1, 0);

function placeLimb(mesh, a, b) {
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  _tmp.copy(b).sub(a).normalize();
  mesh.quaternion.setFromUnitVectors(_yUp, _tmp);
}

function poseBody(s, crouch, brake) {
  const hipY = 0.98 - 0.36 * crouch;
  const hipZ = 0.08 + 0.1 * crouch;
  for (const leg of s.parts.legs) {
    const stance = 0.13 + brake * 0.08;
    _a.set(leg.side * stance, 0.2, 0.02); // ankle
    _b.set(leg.side * 0.11, hipY, hipZ); // hip
    // 2-bone IK, knee bends forward (-z)
    const d = Math.min(_a.distanceTo(_b), SHIN + THIGH - 0.001);
    const along = (SHIN * SHIN - THIGH * THIGH + d * d) / (2 * d);
    const off = Math.sqrt(Math.max(0, SHIN * SHIN - along * along));
    _tmp.copy(_b).sub(_a).normalize();
    _k.copy(_a).addScaledVector(_tmp, along);
    // perpendicular in the y/z plane pointing forward
    _x.set(0, -_tmp.z, _tmp.y);
    if (_x.z > 0) _x.negate();
    _k.addScaledVector(_x.normalize(), off);
    placeLimb(leg.shin, _a, _k);
    placeLimb(leg.thigh, _k, _b);
  }
  const t = s.parts.torso;
  t.position.set(0, hipY, hipZ);
  t.rotation.set(-(0.25 + 0.75 * crouch), 0, 0);
  for (const arm of s.parts.arms) {
    _a.set(arm.side * 0.22, 0.52, 0); // shoulder (torso space)
    _b.set(arm.side * 0.3, 0.2 + 0.1 * crouch, -0.3 - 0.1 * crouch); // hand
    placeLimb(arm.arm, _a, _b);
    // pole from hand, angled back and down
    _k.set(arm.side * 0.34, -0.85 + 0.4 * crouch, 0.25 + 0.3 * crouch);
    placeLimb(arm.pole, _b, _k);
  }
}
