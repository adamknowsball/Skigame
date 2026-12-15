import * as THREE from 'three';
import { DIM, LOOKS, buildSkierModel, createClothMaterial } from './skiermodel.js';
import { heightAt, normalAt } from './terrain.js';

// Procedural animation for the skier model, driven by the physics state:
// athletic stance, carving (inclination + hip angulation + skis on edge),
// tuck, snowplough / hockey-stop braking with upper body facing the fall line,
// pole plants at turn changes, take-off pop, air balance, spin wind-up,
// grabs, a spring that absorbs landings, and a verlet ragdoll for crashes.
//
// Pose is solved as joint positions in model space (root = snow contact, -z forward),
// then each segment mesh is aimed between its joints, so the ragdoll can drive the
// same meshes from particle positions.

const clamp = THREE.MathUtils.clamp;
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _t = new THREE.Vector3();
const _u = new THREE.Vector3();
const _w = new THREE.Vector3();
const _n = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _qa = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _e = new THREE.Euler();
const FWD = new THREE.Vector3(0, 0, -1);

// Two-bone IK from a towards c with a bend towards `pole`. Writes the middle joint and the reached end.
function ik(a, c, l1, l2, pole, outMid, outEnd) {
  _d.subVectors(c, a);
  const d = _d.length() || 1e-4;
  const dc = clamp(d, Math.abs(l1 - l2) + 0.02, (l1 + l2) * 0.999);
  _d.multiplyScalar(1 / d);
  outEnd.copy(a).addScaledVector(_d, dc);
  const along = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  _p.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_p.lengthSq() < 1e-8) _p.set(0, 0, -1).addScaledVector(_d, _d.z);
  _p.normalize();
  outMid.copy(a).addScaledVector(_d, along).addScaledVector(_p, h);
}

// Point a limb segment (+y along the limb) from `from` to `to`, with its -z facing `front`.
function aim(mesh, from, to, front) {
  _y.subVectors(to, from).normalize();
  _z.copy(front).addScaledVector(_y, -front.dot(_y));
  if (_z.lengthSq() < 1e-8) _z.set(0, 0, -1).addScaledVector(_y, -_y.z);
  _z.normalize().negate();
  _x.crossVectors(_y, _z);
  _mat.makeBasis(_x, _y, _z);
  mesh.quaternion.setFromRotationMatrix(_mat);
  mesh.position.copy(from);
}

// Quaternion from an up direction and a rough right direction.
function frameFrom(up, right, out) {
  _y.copy(up).normalize();
  _x.copy(right).addScaledVector(_y, -right.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _mat.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_mat);
}

const qEuler = (x, y, z, order = 'XYZ', out = new THREE.Quaternion()) => out.setFromEuler(_e.set(x, y, z, order));

// Grabs: which hand reaches which ski, where (foot space), and how the skis tilt.
const LOOK_KEY = 'powderline.look';

const GRABS = {
  Mute: { hand: -1, side: 1, pt: [-0.07, -0.085, -0.18], pitch: 0.18 },
  Safety: { hand: 1, side: 1, pt: [0.08, -0.085, 0.04], pitch: 0.2 },
  Japan: { hand: 1, side: 1, pt: [0.0, -0.06, -0.38], pitch: 0.45 },
  Tail: { hand: 1, side: 1, pt: [0.06, -0.09, 0.42], pitch: -0.3 },
};

const JOINTS = [
  'pelvis', 'waist', 'neck', 'head', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR',
  'shoL', 'shoR', 'elbL', 'elbR', 'wriL', 'wriR', 'gripL', 'gripR', 'poleL', 'poleR',
  'tipL', 'tipR', 'tailL', 'tailR',
];

export class SkierRig {
  // opts.look: fixed outfit that is not saved (other riders on the mountain)
  constructor(skier, opts = {}) {
    this.skier = skier;
    this.root = skier.root;
    this.cloth = createClothMaterial();
    this.persist = !opts.look;
    // lookAllowed(name): outfits that are still locked are skipped by nextLook
    this.lookAllowed = () => true;
    let saved = opts.look || 'black';
    if (this.persist) try { saved = localStorage.getItem(LOOK_KEY) || 'black'; } catch { /* private mode */ }
    this.look = LOOKS[saved] ? saved : 'black';
    this.m = buildSkierModel(this.root, this.look, this.cloth).meshes;
    this._prevVel = new THREE.Vector3();
    this._lag = new THREE.Vector3();
    this.J = {};
    for (const k of JOINTS) this.J[k] = new THREE.Vector3();
    this.Q = { pelvis: new THREE.Quaternion(), chest: new THREE.Quaternion(), head: new THREE.Quaternion(), footL: new THREE.Quaternion(), footR: new THREE.Quaternion() };
    this.st = { t: 0, air: 0, grab: 0, grabType: 'Mute', flipW: 0, spinW: 0, comp: 0, compV: 0, pop: 0, plant: 0, plantSide: 1, lastSide: 0, twist: 0, look: 0, sw: 0, swSide: 1 };
    this.ragdoll = null;

    skier.on('jump', () => { this.st.pop = 1; });
    skier.on('land', ({ impact, airTime }) => {
      // knees act like shocks: big drops sink deep and rebound once
      const k = clamp(impact / 10, 0.2, 1.3) * clamp(airTime / 0.5, 0.5, 1);
      this.st.compV += 7.5 * k;
      this.st.grab = 0;
    });
  }

  // Switch outfit (keeps the current pose). Returns the new look's name.
  setLook(name) {
    if (!LOOKS[name]) return this.look;
    for (const k in this.m) {
      const mesh = this.m[k];
      this.root.remove(mesh);
      mesh.geometry.dispose();
      for (const c of mesh.children) c.geometry?.dispose();
    }
    this.look = name;
    this.m = buildSkierModel(this.root, name, this.cloth).meshes;
    if (this.persist) try { localStorage.setItem(LOOK_KEY, name); } catch { /* private mode */ }
    if (this.ragdoll) this.applyRagdoll(); else this.applyPose();
    return name;
  }

  nextLook() {
    const names = Object.keys(LOOKS);
    let i = names.indexOf(this.look);
    for (let n = 0; n < names.length; n++) {
      i = (i + 1) % names.length;
      if (names[i] === 'black' || this.lookAllowed(names[i])) break;
    }
    return this.setLook(names[i]);
  }

  // Airflow over the clothes: relative wind from moving + lag from accelerating + a breeze.
  updateWind(dt) {
    const s = this.skier;
    const u = this.cloth.userData.cloth;
    u.uTime.value += dt;
    const v = s.velocity;
    if (dt > 0) {
      _t.subVectors(v, this._prevVel).multiplyScalar(1 / dt);
      if (_t.lengthSq() > 2500) _t.setLength(50);
      this._lag.lerp(_t.multiplyScalar(-0.0022), 1 - Math.exp(-6 * dt));
    }
    this._prevVel.copy(v);
    const w = u.uWind.value.copy(v).multiplyScalar(-0.0032).add(this._lag);
    w.x += 0.008 * Math.sin(u.uTime.value * 0.7);
    w.z += 0.006;
    if (w.length() > 0.1) w.setLength(0.1);
    u.uGust.value = Math.min(1, 0.12 + s.speed / 24);
  }

  reset() {
    this.ragdoll = null;
    Object.assign(this.st, { seat: this.skier.seated ? 1 : 0, air: 0, grab: 0, flipW: 0, spinW: 0, comp: 0, compV: 0, pop: 0, plant: 0, twist: 0, sw: 0 });
  }

  update(dt, controls) {
    this.updateWind(dt);
    if (this.ragdoll) {
      this.stepRagdoll(dt);
      this.applyRagdoll();
      return;
    }
    this.solvePose(dt, controls);
    this.applyPose();
  }

  // ---------------- animated pose ----------------
  solvePose(dt, controls) {
    const s = this.skier;
    const st = this.st;
    const J = this.J;
    const Q = this.Q;
    st.t += dt;
    const steer = controls ? controls.steer : 0;
    const air = (st.air = damp(st.air, s.airborne ? 1 : 0, s.airborne ? 9 : 16, dt));
    const brake = s.brakeAmount;
    if (s.grab) st.grabType = s.grab;
    st.grab = damp(st.grab, s.grab && controls?.jumpHeld && s.airborne ? 1 : 0, 10, dt);
    const grab = st.grab;
    const G = GRABS[st.grabType] || GRABS.Mute;
    st.flipW = damp(st.flipW, s.airborne ? clamp(Math.abs(s.flipRate) / 5, 0, 1) : 0, 8, dt);
    const flipW = st.flipW * (1 - grab);
    const tk = s.tuckAmount * (1 - grab) * (1 - air * 0.5) * (s.airborne ? 0 : 1);
    st.spinW = damp(st.spinW, s.airborne ? clamp(s.yawRate / 3.6, -1, 1) : 0, 7, dt);
    const spin = st.spinW;
    // sitting on a chairlift / in a gondola
    const seat = (st.seat = damp(st.seat || 0, s.seated ? 1 : 0, 8, dt));

    // knee suspension: a soft, under-damped spring kicked by landings and bumps
    st.compV += Math.min(s.compress, 4) * 0.45;
    s.compress = 0;
    const k = 95;
    const sub = 4;
    for (let i = 0; i < sub; i++) {
      st.compV += (-k * st.comp - 2 * Math.sqrt(k) * 0.32 * st.compV) * (dt / sub);
      st.comp = clamp(st.comp + st.compV * (dt / sub), -0.3, 1);
    }
    const comp = Math.max(0, st.comp);
    st.pop = Math.max(0, st.pop - dt * 3.5);
    const pop = Math.sin(st.pop * Math.PI) * (st.pop > 0 ? 1 : 0);

    // pole plant at each new turn
    if (s.onSnow && !s.airborne && s.speed > 4 && tk < 0.5 && brake < 0.5) {
      const sg = steer > 0.35 ? 1 : steer < -0.35 ? -1 : 0;
      if (sg && sg !== st.lastSide) { st.plant = 1; st.plantSide = sg; }
      if (sg) st.lastSide = sg;
    }
    st.plant = Math.max(0, st.plant - dt / 0.5);
    const plantW = st.plant > 0 ? Math.sin(Math.PI * (1 - st.plant)) : 0;
    const plantElapsed = (1 - st.plant) * 0.5;

    // travel direction relative to the skis (skids, hockey stops)
    _qi.copy(this.root.quaternion).invert();
    _t.copy(s.velocity).applyQuaternion(_qi);
    const hs = Math.hypot(_t.x, _t.z);
    let travel = hs > 1.5 ? Math.atan2(-_t.x, -_t.z) : 0;
    if (Math.abs(travel) > Math.PI / 2) travel -= Math.sign(travel) * Math.PI;
    // riding switch: look back over the shoulder on the side we're travelling
    const swTarget = s.switch && !s.airborne ? 1 : 0;
    if (swTarget && st.sw < 0.05) st.swSide = Math.sign(_t.x || 1);
    st.sw = damp(st.sw, swTarget, 6, dt);
    const sw = st.sw;
    st.twist = damp(st.twist, clamp(travel, -1.1, 1.1) * (1 - air), 8, dt);
    const wedge = brake * clamp(1 - Math.abs(st.twist) / 0.4, 0, 1) * (1 - air);

    const lean = s.roll;
    const L = lean * 0.88;
    const idle = s.speed < 0.5 && s.onSnow ? 1 : 0;
    const breathe = Math.sin(st.t * 2.1) * 0.006 * idle;

    // ---- skis and ankles ----
    const e = clamp(lean * 1.12, -1.05, 1.05) * (1 - air);
    const inside = Math.sign(lean);
    const lead = 0.1 * Math.min(1, Math.abs(lean) / 0.8);
    const w = 0.115 + 0.1 * wedge - 0.015 * air + 0.04 * brake * (1 - wedge);
    for (const side of [-1, 1]) {
      const S = side < 0 ? 'L' : 'R';
      const qf = Q['foot' + S];
      const yaw = side * wedge * 0.36;
      const edge = e - side * wedge * 0.28;
      const pitch = 0.1 * air + G.pitch * grab - 0.1 * flipW;
      qEuler(0, yaw, 0, 'XYZ', qf);
      qf.multiply(qEuler(0, 0, -edge, 'XYZ', _qa));
      qf.multiply(qEuler(pitch, 0, 0, 'XYZ', _qa));
      const lift = 0.1 * air + (side === G.side ? 0.3 : 0.22) * grab + 0.24 * flipW;
      _t.set(side * w, lift, side === inside ? -lead : lead * 0.3);
      J['ankle' + S].copy(_t).add(_u.set(0, DIM.ankleH, -0.03).applyQuaternion(qf));
      if (seat > 0) J['ankle' + S].lerp(_u.set(side * 0.17, 0.1, -0.4), seat);
    }

    // ---- pelvis ----
    const hipH = 0.9 - 0.3 * tk - 0.12 * brake - 0.09 * air - 0.1 * grab - 0.08 * flipW - 0.4 * comp + 0.1 * pop - 0.05 * Math.abs(lean) + breathe;
    const pz = (0.05 + 0.13 * tk + 0.1 * brake + 0.06 * comp) * (1 - seat) + 0.12 * seat;
    const hipS = hipH + (0.5 - hipH) * seat;
    J.pelvis.set(Math.sin(L) * hipS, Math.cos(L) * hipS, pz);
    const pelvisPitch = (1 - seat) * 0.26 - seat * 0.12 + 0.5 * tk + 0.12 * air + 0.34 * comp - 0.12 * brake + 0.3 * grab + 0.35 * flipW - 0.1 * pop;
    const pelvisYaw = st.twist * 0.3 - spin * 0.15;
    qEuler(0, 0, -L * 0.95, 'XYZ', Q.pelvis).multiply(qEuler(-pelvisPitch, pelvisYaw, 0, 'YXZ', _qa));

    // keep both hips within leg reach (pull the pelvis down/towards the feet)
    const reach = (DIM.thigh + DIM.shin) * 0.985;
    for (let pass = 0; pass < 3; pass++) {
      for (const side of [-1, 1]) {
        const S = side < 0 ? 'L' : 'R';
        const hip = J['hip' + S].copy(_u.set(side * DIM.hipHalf, -0.04, 0).applyQuaternion(Q.pelvis)).add(J.pelvis);
        _d.subVectors(J['ankle' + S], hip);
        const d = _d.length();
        if (d > reach) J.pelvis.addScaledVector(_d, (d - reach) / d);
      }
    }
    for (const side of [-1, 1]) {
      const S = side < 0 ? 'L' : 'R';
      J['hip' + S].copy(_u.set(side * DIM.hipHalf, -0.04, 0).applyQuaternion(Q.pelvis)).add(J.pelvis);
    }

    // ---- spine and head ----
    const chestPitch = -0.1 * seat + (1 - seat) * 0.12 + 0.6 * tk + 0.22 * comp + 0.08 * air + 0.2 * grab + 0.3 * flipW - 0.08 * pop + breathe * 2;
    const chestYaw = st.twist * 0.55 + spin * 0.55 + sw * st.swSide * 0.4;
    Q.chest.copy(Q.pelvis).multiply(qEuler(-chestPitch, chestYaw, L * 0.5, 'YZX', _qa));
    J.waist.copy(_u.set(0, DIM.waistUp, 0).applyQuaternion(Q.pelvis)).add(J.pelvis);
    J.neck.copy(_u.set(0, DIM.chestLen, 0).applyQuaternion(Q.chest)).add(J.waist);
    st.look = damp(st.look, steer * 0.25 * (1 - air) * (1 - sw) + spin * 0.6 + st.twist * 0.25 + sw * st.swSide * 1.0, 6, dt);
    const headPitch = (pelvisPitch + chestPitch) * 0.82 - 0.08;
    Q.head.copy(Q.chest).multiply(qEuler(headPitch, st.look, L * 0.3, 'YZX', _qa));
    J.head.copy(_u.set(0, 0.13, 0).applyQuaternion(Q.head)).add(J.neck);

    // ---- arms and poles ----
    const lead2 = spin > 0 ? -1 : 1; // arm on the side we spin towards
    for (const side of [-1, 1]) {
      const S = side < 0 ? 'L' : 'R';
      J['sho' + S].copy(_u.set(side * DIM.shoulder.x, DIM.shoulder.y, DIM.shoulder.z).applyQuaternion(Q.chest)).add(J.waist);
      // hand target in chest space
      _t.set(side * 0.3, 0.12, -0.32);
      _t.lerp(_u.set(side * 0.1, 0.38, -0.34), tk);
      _t.lerp(_u.set(side * 0.38, 0.14, -0.26), brake * (1 - tk));
      _t.lerp(_u.set(side * 0.46, 0.26, -0.12), air * (1 - grab));
      _t.lerp(_u.set(side * 0.2, 0.12, -0.36), flipW);
      const sp = Math.abs(spin);
      if (side === lead2) _t.add(_u.set(side * 0.05, 0.04, 0.32).multiplyScalar(sp));
      else _t.add(_u.set(-side * 0.42, 0.04, -0.06).multiplyScalar(sp));
      _t.add(_u.set(0, -0.14, -0.1).multiplyScalar(comp));
      _t.add(_u.set(0, 0.12, -0.06).multiplyScalar(pop));
      if (side === st.plantSide) _t.lerp(_u.set(side * 0.34, 0.04, -0.48), plantW);
      if (seat > 0) _t.lerp(_u.set(side * 0.22, -0.28, -0.3), seat);
      _t.y += breathe;
      const hand = _w.copy(_t).applyQuaternion(Q.chest).add(J.waist);
      if (side === G.hand && grab > 0.01) {
        const F = G.side < 0 ? 'L' : 'R';
        _u.set(G.pt[0], G.pt[1], G.pt[2]).applyQuaternion(Q['foot' + F]).add(J['ankle' + F]);
        hand.lerp(_u, grab);
      }
      _n.set(side * 0.7, -0.5, 0.6).applyQuaternion(Q.chest);
      ik(J['sho' + S], hand, DIM.upperArm, DIM.foreArm, _n, J['elb' + S], J['wri' + S]);
      _d.subVectors(J['wri' + S], J['elb' + S]).normalize();
      J['grip' + S].copy(J['wri' + S]).addScaledVector(_d, DIM.grip);

      // pole direction in model space
      _t.set(side * 0.12, -0.78, 0.6).normalize();
      _t.lerp(_u.set(side * 0.06, 0.1, 1).normalize(), tk);
      _t.lerp(_u.set(side * 0.4, -0.85, 0.12).normalize(), brake * (1 - tk));
      _t.lerp(_u.set(side * 0.32, -0.8, 0.35).normalize(), air);
      if (side === st.plantSide && plantW > 0) {
        _u.set(side * 0.42, 0, -0.8 + plantElapsed * Math.min(s.speed, 7)).sub(J['grip' + S]).normalize();
        _t.lerp(_u, plantW);
      }
      if (seat > 0) _t.lerp(_u.set(side * 0.12, -0.95, -0.25).normalize(), seat);
      _t.normalize();
      J['pole' + S].copy(J['grip' + S]).addScaledVector(_t, DIM.pole);
    }

    // ---- knees ----
    for (const side of [-1, 1]) {
      const S = side < 0 ? 'L' : 'R';
      _n.copy(FWD).applyQuaternion(Q['foot' + S]);
      _n.x += Math.sin(L) * 0.35 - side * wedge * 0.4;
      _n.y += 0.15;
      ik(J['hip' + S], J['ankle' + S], DIM.thigh, DIM.shin, _n, J['knee' + S], _t);
    }
  }

  applyPose() {
    const J = this.J;
    const Q = this.Q;
    const m = this.m;
    m.pelvis.position.copy(J.pelvis);
    m.pelvis.quaternion.copy(Q.pelvis);
    m.chest.position.copy(J.waist);
    m.chest.quaternion.copy(Q.chest);
    m.head.position.copy(J.neck);
    m.head.quaternion.copy(Q.head);
    for (const S of ['L', 'R']) {
      const qf = Q['foot' + S];
      _n.copy(FWD).applyQuaternion(qf);
      aim(m['thigh' + S], J['hip' + S], J['knee' + S], _n);
      aim(m['shin' + S], J['knee' + S], J['ankle' + S], _n);
      m['foot' + S].position.copy(J['ankle' + S]);
      m['foot' + S].quaternion.copy(qf);
      _n.copy(FWD).applyQuaternion(Q.chest);
      aim(m['upper' + S], J['sho' + S], J['elb' + S], _n);
      aim(m['fore' + S], J['elb' + S], J['wri' + S], _n);
      _d.subVectors(J['pole' + S], J['grip' + S]).negate();
      aim(m['hand' + S], J['wri' + S], J['grip' + S], _d);
      aim(m['pole' + S], J['grip' + S], J['pole' + S], _n);
    }
  }

  // ---------------- crash ragdoll ----------------
  startRagdoll(reason) {
    const s = this.skier;
    const root = this.root;
    root.updateMatrixWorld(true);
    const J = this.J;
    // ski tips and tails from the current foot frames
    for (const S of ['L', 'R']) {
      J['tip' + S].set(0, -DIM.ankleH + 0.02, -0.85).applyQuaternion(this.Q['foot' + S]).add(J['ankle' + S]);
      J['tail' + S].set(0, -DIM.ankleH + 0.02, 0.88).applyQuaternion(this.Q['foot' + S]).add(J['ankle' + S]);
    }
    const names = ['pelvis', 'neck', 'head', 'shoL', 'shoR', 'elbL', 'elbR', 'wriL', 'wriR', 'poleL', 'poleR',
      'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR', 'tipL', 'tipR', 'tailL', 'tailR'];
    const radius = { pelvis: 0.13, neck: 0.09, head: 0.13, sho: 0.08, elb: 0.05, wri: 0.05, pole: 0.01, hip: 0.09, knee: 0.07, ankle: 0.08, tip: 0.012, tail: 0.012 };
    const idx = {};
    const P = names.map((n, i) => {
      idx[n] = i;
      const p = J[n].clone().applyMatrix4(root.matrixWorld);
      return { n, p, prev: p.clone(), r: radius[n.replace(/[LR]$/, '')] ?? 0.06, w: n.startsWith('pole') ? 2 : n === 'pelvis' ? 0.6 : 1, ski: /tip|tail/.test(n) };
    });
    // initial velocity: body keeps its momentum; the upper body is thrown
    // forward (tips caught / hard landing) or back (tree)
    const v = s.velocity;
    _w.copy(s.heading).setY(0).normalize();
    const upper = new Set(['neck', 'head', 'shoL', 'shoR', 'elbL', 'elbR', 'wriL', 'wriR', 'poleL', 'poleR']);
    const lower = new Set(['ankleL', 'ankleR', 'tipL', 'tipR', 'tailL', 'tailR']);
    const throwK = reason === 'tree' ? -2.5 : 2.2 + Math.min(4, v.length() * 0.12);
    const side = (Math.random() - 0.5) * 2;
    const h = 1 / 120;
    for (const q of P) {
      _t.copy(v);
      if (upper.has(q.n)) _t.addScaledVector(_w, throwK).add(_u.set(_w.z * side, -0.5, -_w.x * side));
      if (lower.has(q.n)) _t.addScaledVector(_w, -throwK * 0.5).y += 1.2;
      q.prev.copy(q.p).addScaledVector(_t, -h);
    }
    const C = [];
    const dist = (a, b) => P[idx[a]].p.distanceTo(P[idx[b]].p);
    const stick = (a, b, min = 0, max = 1) => { const r = dist(a, b); C.push([idx[a], idx[b], r * min || r, r * max]); };
    const rigid = (list) => { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) stick(list[i], list[j]); };
    rigid(['pelvis', 'hipL', 'hipR', 'neck', 'shoL', 'shoR']);
    rigid(['head', 'neck', 'shoL', 'shoR']);
    for (const S of ['L', 'R']) {
      stick('sho' + S, 'elb' + S);
      stick('elb' + S, 'wri' + S);
      stick('wri' + S, 'pole' + S);
      stick('hip' + S, 'knee' + S);
      rigid(['knee' + S, 'ankle' + S, 'tip' + S, 'tail' + S]);
      // joint limits: knees and elbows can't fold flat
      C.push([idx['hip' + S], idx['ankle' + S], 0.42, 0.89]);
      C.push([idx['sho' + S], idx['wri' + S], 0.18, 0.56]);
      C.push([idx['pelvis'], idx['knee' + S], 0.2, 1]);
    }
    C.push([idx.ankleL, idx.ankleR, 0.14, 0.9]);
    C.push([idx.kneeL, idx.kneeR, 0.12, 0.8]);
    C.push([idx.tipL, idx.tipR, 0.1, 3]);
    C.push([idx.tailL, idx.tailR, 0.1, 3]);
    this.ragdoll = { P, C, idx, acc: 0 };
    root.position.set(0, 0, 0);
    root.quaternion.identity();
    root.updateMatrixWorld(true);
  }

  stepRagdoll(dt) {
    const R = this.ragdoll;
    const h = 1 / 120;
    R.acc += Math.min(dt, 0.1);
    while (R.acc >= h) {
      R.acc -= h;
      for (const q of R.P) {
        _t.subVectors(q.p, q.prev).multiplyScalar(0.999);
        q.prev.copy(q.p);
        q.p.add(_t);
        q.p.y -= 9.81 * h * h;
      }
      for (let it = 0; it < 8; it++) {
        for (const [a, b, min, max] of R.C) {
          const A = R.P[a];
          const B = R.P[b];
          _d.subVectors(B.p, A.p);
          const d = _d.length() || 1e-5;
          let target = d;
          if (d < min) target = min; else if (d > max) target = max; else continue;
          const k = (d - target) / (d * (A.w + B.w));
          A.p.addScaledVector(_d, k * A.w);
          B.p.addScaledVector(_d, -k * B.w);
        }
        if (it % 2 === 1) this.collide(R);
      }
    }
  }

  collide(R) {
    for (const q of R.P) {
      const g = heightAt(q.p.x, q.p.z) + q.r;
      if (q.p.y < g) {
        normalAt(q.p.x, q.p.z, _n);
        q.p.y = g;
        // friction against the snow: kill the push into it, slow the slide
        _t.subVectors(q.p, q.prev);
        const vn = _t.dot(_n);
        if (vn < 0) _t.addScaledVector(_n, -vn);
        _t.multiplyScalar(q.ski ? 0.992 : 0.975);
        q.prev.copy(q.p).sub(_t);
      }
    }
  }

  applyRagdoll() {
    const R = this.ragdoll;
    const at = (n) => R.P[R.idx[n]].p;
    const J = this.J;
    const m = this.m;
    for (const q of R.P) J[q.n].copy(q.p);
    // pelvis / chest frames from the torso particles
    _u.subVectors(J.neck, J.pelvis);
    _w.subVectors(J.hipR, J.hipL);
    frameFrom(_u, _w, this.Q.pelvis);
    J.waist.copy(J.pelvis).addScaledVector(_u.normalize(), DIM.waistUp);
    _u.subVectors(J.neck, J.waist);
    _w.subVectors(J.shoR, J.shoL);
    frameFrom(_u, _w, this.Q.chest);
    // keep the neck at the chest length so the jacket fits
    J.neck.copy(J.waist).add(_t.set(0, DIM.chestLen, 0).applyQuaternion(this.Q.chest));
    _u.subVectors(J.head, J.neck);
    frameFrom(_u, _w, this.Q.head);
    m.pelvis.position.copy(J.pelvis);
    m.pelvis.quaternion.copy(this.Q.pelvis);
    m.chest.position.copy(J.waist);
    m.chest.quaternion.copy(this.Q.chest);
    m.head.position.copy(J.neck);
    m.head.quaternion.copy(this.Q.head);
    for (const S of ['L', 'R']) {
      const tip = at('tip' + S);
      const tail = at('tail' + S);
      _z.subVectors(tail, tip).normalize();
      _y.subVectors(J['ankle' + S], _p.addVectors(tip, tail).multiplyScalar(0.5));
      _y.addScaledVector(_z, -_y.dot(_z)).normalize();
      _x.crossVectors(_y, _z);
      _mat.makeBasis(_x, _y, _z);
      const qf = this.Q['foot' + S].setFromRotationMatrix(_mat);
      m['foot' + S].quaternion.copy(qf);
      m['foot' + S].position.copy(J['ankle' + S]);
      _n.subVectors(tip, tail).normalize();
      aim(m['thigh' + S], J['hip' + S], J['knee' + S], _n);
      aim(m['shin' + S], J['knee' + S], J['ankle' + S], _n);
      _n.set(0, 0, -1).applyQuaternion(this.Q.chest);
      aim(m['upper' + S], J['sho' + S], J['elb' + S], _n);
      aim(m['fore' + S], J['elb' + S], J['wri' + S], _n);
      _d.subVectors(J['wri' + S], J['elb' + S]).normalize();
      J['grip' + S].copy(J['wri' + S]).addScaledVector(_d, DIM.grip);
      _t.subVectors(J['grip' + S], J['pole' + S]);
      aim(m['hand' + S], J['wri' + S], J['grip' + S], _t);
      aim(m['pole' + S], J['grip' + S], J['pole' + S], _n);
    }
  }

  // Where the body is during a crash (for the camera and respawn).
  ragdollCentre(outPos, outVel) {
    const q = this.ragdoll.P[this.ragdoll.idx.pelvis];
    outPos.copy(q.p);
    const h = heightAt(outPos.x, outPos.z);
    if (outPos.y < h) outPos.y = h;
    if (outVel) outVel.subVectors(q.p, q.prev).multiplyScalar(120);
    return outPos;
  }
}
