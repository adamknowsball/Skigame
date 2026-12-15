import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LIFTS, stationHousings, liftNear } from './places.js';

// Chairlifts and a gondola: steel towers with sheave trains, stations with a
// bull wheel under a canopy and a drive house, sagging haul cables, and chairs or
// cabins that go round the loop. Free ride: stop at a bottom station and ride up
// (E or the lift button). Jump drops you off the chair, T skips to the top.
//
// Line layout (towers, cable heights) is in places.js.

const RIDE_SPEED = 42; // m/s while you ride (the lift runs fast-forward)
const ACCEL = 5;

const C = {
  steel: new THREE.Color(0x8c959e),
  steelDark: new THREE.Color(0x4c545c),
  concrete: new THREE.Color(0xa8a49c),
  house: new THREE.Color(0xc7c9c4),
  band: new THREE.Color(0x2c5aa0),
  snow: new THREE.Color(0xf1f5fb),
  wheel: new THREE.Color(0xd8a51c),
  seat: new THREE.Color(0x1f3c6e),
  frame: new THREE.Color(0x5d6670),
  cabin: new THREE.Color(0xb3262a),
  cabinRoof: new THREE.Color(0xd9dde2),
  glassFrame: new THREE.Color(0x30353b),
};

// a primitive, coloured and placed (yaw about y, then translate)
function part(geo, color, x = 0, y = 0, z = 0, yaw = 0, rx = 0, rz = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  if (rx || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, 0, rz)));
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([color.r, color.g, color.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (r0, r1, h, seg = 8) => new THREE.CylinderGeometry(r0, r1, h, seg);

// ---- chair (4 seats) in its own frame: grip at the origin, +z = travel ----
function chairGeometry(hang) {
  const P = [];
  const seatY = -hang;
  P.push(part(box(0.3, 0.25, 0.4), C.steelDark, 0, -0.05, 0)); // grip
  P.push(part(cyl(0.05, 0.05, hang - 0.15, 6), C.frame, 0, -(hang - 0.15) / 2 - 0.1, -0.42));
  P.push(part(box(0.1, 0.1, 0.46), C.frame, 0, -0.12, -0.2)); // grip arm
  P.push(part(box(2.3, 0.07, 0.07), C.frame, 0, seatY + 0.68, -0.42)); // back top bar
  P.push(part(box(2.3, 0.12, 0.55), C.seat, 0, seatY, 0)); // seat cushion
  P.push(part(box(2.3, 0.62, 0.09), C.seat, 0, seatY + 0.36, -0.3, 0, -0.18)); // backrest
  P.push(part(box(2.34, 0.06, 0.62), C.frame, 0, seatY - 0.09, 0)); // seat pan
  // safety bar down over the laps, with the footrest
  for (const sx of [-1.18, 1.18]) P.push(part(box(0.05, 0.05, 0.9), C.frame, sx, seatY + 0.68, 0.0));
  P.push(part(box(2.36, 0.05, 0.05), C.frame, 0, seatY + 0.68, 0.45));
  for (const sx of [-0.6, 0.6]) P.push(part(box(0.05, 1.1, 0.05), C.frame, sx, seatY + 0.13, 0.46));
  P.push(part(box(1.6, 0.05, 0.22), C.frame, 0, seatY - 0.42, 0.5));
  const g = mergeGeometries(P);
  g.computeBoundingSphere();
  return g;
}

// ---- gondola cabin: grip at the origin, cabin floor at -hang ----
const CAB = { w: 1.9, d: 2.0, h: 2.15 };
function cabinGeometry(hang) {
  const P = [];
  const fy = -hang;
  P.push(part(box(0.32, 0.3, 0.5), C.steelDark, 0, -0.05, 0));
  P.push(part(cyl(0.06, 0.06, hang - CAB.h - 0.1, 6), C.frame, 0, -0.2 - (hang - CAB.h - 0.1) / 2, 0));
  P.push(part(box(CAB.w + 0.1, 0.12, CAB.d + 0.1), C.cabinRoof, 0, fy + CAB.h, 0)); // roof
  P.push(part(box(CAB.w * 0.7, 0.18, CAB.d * 0.6), C.cabinRoof, 0, fy + CAB.h + 0.14, 0));
  P.push(part(box(CAB.w, 0.85, CAB.d), C.cabin, 0, fy + 0.425, 0)); // lower body
  P.push(part(box(CAB.w + 0.02, 0.1, CAB.d + 0.02), C.glassFrame, 0, fy + 0.85, 0));
  // corner posts between the windows
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.push(part(box(0.1, CAB.h - 0.9, 0.1), C.glassFrame, sx * (CAB.w / 2 - 0.04), fy + 0.9 + (CAB.h - 0.9) / 2, sz * (CAB.d / 2 - 0.04)));
  P.push(part(box(CAB.w - 0.1, 0.06, CAB.d - 0.1), C.frame, 0, fy + 0.03, 0)); // floor
  const g = mergeGeometries(P);
  g.computeBoundingSphere();
  return g;
}
function cabinGlass(hang) {
  const g = new THREE.BoxGeometry(CAB.w - 0.06, CAB.h - 1.0, CAB.d - 0.06);
  g.translate(0, -hang + 0.9 + (CAB.h - 1.0) / 2, 0);
  return g;
}

// ---- towers and stations (static, one merged mesh per lift) ----
function staticGeometry(l) {
  const P = [];
  const yaw = Math.atan2(l.tx, l.tz); // local +z along the line
  for (const t of l.towers) {
    const base = t.ground - 1.2;
    const armY = t.top - 0.75;
    const H = armY - base;
    P.push(part(box(1.8, 1.6, 1.8), C.concrete, t.x, base + 0.4, t.z, yaw));
    P.push(part(cyl(0.36, 0.5, H, 10), C.steel, t.x, base + H / 2, t.z));
    // cross arm and sheave trains on each side (cable rides on top of the wheels)
    const arm = new THREE.BoxGeometry(l.side * 2 + 1.0, 0.45, 0.5);
    P.push(part(arm, C.steel, t.x, armY, t.z, yaw));
    // ladder rail
    P.push(part(box(0.06, H - 2, 0.06), C.steelDark, t.x + l.tx * 0.55, base + H / 2 + 1, t.z + l.tz * 0.55));
    for (const side of [-1, 1]) {
      const ox = t.x + l.nx * side * l.side, oz = t.z + l.nz * side * l.side;
      P.push(part(box(0.22, 0.3, 3.0), C.steelDark, ox, t.top - 0.45, oz, yaw));
      for (const k of [-1.1, -0.37, 0.37, 1.1]) {
        P.push(part(cyl(0.22, 0.22, 0.12, 7), C.steelDark, ox + l.tx * k, t.top - 0.22, oz + l.tz * k, yaw, 0, Math.PI / 2));
      }
      P.push(part(box(0.08, 0.6, 0.08), C.steelDark, ox, armY + 0.3, oz));
    }
  }
  // stations
  const [hb, ht] = stationHousings(l);
  for (const [s0, s1, pad, wheelS, canopyS0, canopyS1] of [
    [hb[0], hb[1], hb[2], 0, -4, l.stationLen * 0.4],
    [ht[0], ht[1], ht[2], l.L, l.L - l.stationLen * 0.4, l.L + 4],
  ]) {
    const W = l.stationW;
    const cableY = pad + l.hang + 0.55;
    const at = (s, o = 0) => [l.x0 + l.tx * s + l.nx * o, l.z0 + l.tz * s + l.nz * o];
    // drive house: light cladding, blue band, snowy roof
    const hs = (s0 + s1) / 2;
    const hLen = s1 - s0;
    const top = cableY + 2.6;
    const [hx, hz] = at(hs);
    P.push(part(box(W, top - pad + 2, hLen), C.house, hx, (top + pad - 2) / 2, hz, yaw));
    // concrete base, window band (control room glass), blue band under the roof
    P.push(part(box(W + 0.1, 2.6, hLen + 0.1), C.concrete, hx, pad - 0.7, hz, yaw));
    P.push(part(box(W + 0.06, 1.1, hLen + 0.06), C.glassFrame, hx, cableY + 0.3, hz, yaw));
    for (let k = 1; k < 6; k++) {
      // mullions across the long sides
      const [mx, mz] = at(s0 + (hLen * k) / 6);
      P.push(part(box(W + 0.12, 1.1, 0.12), C.house, mx, cableY + 0.3, mz, yaw));
    }
    P.push(part(box(W + 0.05, 0.6, hLen + 0.05), C.band, hx, top - 0.8, hz, yaw));
    // service door on the side
    {
      const [dx, dz] = at(hs, W / 2 + 0.03);
      P.push(part(box(0.06, 2.1, 1.0), C.steelDark, dx, pad + 1.05, dz, yaw));
    }
    P.push(part(box(W + 1.2, 0.35, hLen + 1.2), C.steelDark, hx, top + 0.1, hz, yaw));
    for (const side of [-1, 1]) {
      // low gable roof, ridge along the line, snow on it
      const half = W / 2 + 0.6;
      const pitch = 0.32;
      const [rx, rz] = at(hs, side * half / 2);
      const g = new THREE.BoxGeometry(half / Math.cos(pitch), 0.4, hLen + 1.2);
      P.push(part(g, C.snow, rx, top + 0.3 + Math.tan(pitch) * half / 2, rz, yaw, 0, side * pitch));
    }
    // canopy over the loading area, on four posts outside the cables
    const cs = (canopyS0 + canopyS1) / 2;
    const cl = canopyS1 - canopyS0;
    const roofY = cableY + 1.4;
    const [cx, cz] = at(cs);
    P.push(part(box(W, 0.35, cl), C.steelDark, cx, roofY, cz, yaw));
    P.push(part(box(W - 0.1, 0.3, cl - 0.1), C.snow, cx, roofY + 0.32, cz, yaw));
    for (const so of [canopyS0 + 0.6, canopyS1 - 0.6]) {
      for (const side of [-1, 1]) {
        const [px, pz] = at(so, side * (W / 2 - 0.4));
        const ground = pad - 1.5;
        P.push(part(cyl(0.14, 0.16, roofY - ground, 8), C.steel, px, (roofY + ground) / 2, pz));
      }
    }
    // bull wheel and its frame
    const [wx, wz] = at(wheelS);
    P.push(part(new THREE.TorusGeometry(l.side, 0.16, 6, 28), C.wheel, wx, cableY, wz, 0, Math.PI / 2));
    P.push(part(box(0.4, 1.3, 0.4), C.steelDark, wx, cableY + 0.7, wz));
    const [bx, bz] = at(wheelS + (wheelS === 0 ? -2.5 : 2.5));
    P.push(part(box(0.5, 0.5, 5), C.steelDark, (wx + bx) / 2, cableY + 1.2, (wz + bz) / 2, yaw));
  }
  const g = mergeGeometries(P);
  g.computeBoundingSphere();
  return g;
}

function cableGeometry(l) {
  const pts = [];
  const p = {};
  const step = 6;
  for (const up of [true, false]) {
    for (let s = 0; s < l.L; s += step) {
      const u0 = up ? s : 2 * l.L - s;
      const u1 = up ? Math.min(s + step, l.L) : 2 * l.L - Math.min(s + step, l.L);
      l.loopPoint(u0, p); pts.push(p.x, p.y + 0.02, p.z);
      l.loopPoint(u1, p); pts.push(p.x, p.y + 0.02, p.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  g.computeBoundingSphere();
  return g;
}

const _p = {};
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3();

export class Lifts {
  constructor(scene, quality) {
    this.quality = quality;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
    this.glass = new THREE.MeshStandardMaterial({ color: 0x9fb8cc, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.35, depthWrite: false });
    this.cableMat = new THREE.LineBasicMaterial({ color: 0x1c1d1f, fog: true });
    this.lifts = LIFTS.map((l) => {
      const st = new THREE.Mesh(staticGeometry(l), this.mat);
      st.castShadow = true;
      st.receiveShadow = true;
      this.group.add(st);
      const cable = new THREE.LineSegments(cableGeometry(l), this.cableMat);
      this.group.add(cable);
      const n = Math.max(4, Math.floor((2 * l.L) / l.spacing));
      const geo = l.kind === 'gondola' ? cabinGeometry(l.hang) : chairGeometry(l.hang);
      const cars = new THREE.InstancedMesh(geo, this.mat, n);
      cars.castShadow = quality.tier !== 'low';
      cars.frustumCulled = false;
      this.group.add(cars);
      let glass = null;
      if (l.kind === 'gondola') {
        glass = new THREE.InstancedMesh(cabinGlass(l.hang), this.glass, n);
        glass.frustumCulled = false;
        glass.renderOrder = 2;
        this.group.add(glass);
      }
      return { l, cars, glass, n, gap: (2 * l.L) / n, phase: Math.random() * 100, speed: l.speed, sway: Math.random() * 6 };
    });
    this.ride = null;
    this.t = 0;
  }

  // lift whose loading spot the skier is standing at (free ride), or null
  near(p) { return liftNear(p.x, p.z, 26); }

  carU(L, i) { return L.phase + i * L.gap; }

  update(dt, camPos) {
    this.t += dt;
    for (const L of this.lifts) {
      const l = L.l;
      // speed: fast-forward while someone rides, slowing down for the top
      let target = l.speed;
      if (this.ride && this.ride.L === L) {
        const left = l.L - this.rideS();
        target = Math.max(l.speed, Math.min(RIDE_SPEED, Math.sqrt(2 * ACCEL * Math.max(0, left - 10)) + l.speed));
      }
      L.speed += Math.max(-ACCEL * dt * 2, Math.min(ACCEL * dt, target - L.speed));
      L.phase = (L.phase + L.speed * dt) % (2 * l.L);
      // only cars near the camera are drawn (the fog hides the rest)
      const range = this.quality.tier === 'low' ? 900 : this.quality.tier === 'medium' ? 1400 : 1900;
      const mx = (l.x0 + l.x0 + l.tx * l.L) / 2, mz = (l.z0 + l.z0 + l.tz * l.L) / 2;
      if (Math.hypot(camPos.x - mx, camPos.z - mz) > l.L / 2 + range) {
        L.cars.count = 0;
        if (L.glass) L.glass.count = 0;
        continue;
      }
      let k = 0;
      for (let i = 0; i < L.n; i++) {
        l.loopPoint(this.carU(L, i), _p);
        if (Math.abs(_p.x - camPos.x) > range || Math.abs(_p.z - camPos.z) > range) continue;
        const yaw = Math.atan2(_p.up ? l.tx : -l.tx, _p.up ? l.tz : -l.tz);
        // a little swing in the wind, and when passing over the towers
        const sw = Math.sin(this.t * 1.3 + i * 1.7 + L.sway) * 0.03;
        _e.set(sw * 0.5, yaw, sw, 'YXZ');
        _q.setFromEuler(_e);
        _v.set(_p.x, _p.y, _p.z);
        _m.compose(_v, _q, _s);
        L.cars.setMatrixAt(k, _m);
        if (L.glass) L.glass.setMatrixAt(k, _m);
        k++;
      }
      L.cars.count = k;
      if (L.glass) L.glass.count = k;
      L.cars.instanceMatrix.needsUpdate = true;
      if (L.glass) L.glass.instanceMatrix.needsUpdate = true;
    }
  }

  get riding() { return !!this.ride; }

  rideU() { return ((this.carU(this.ride.L, this.ride.i) % (2 * this.ride.L.l.L)) + 2 * this.ride.L.l.L) % (2 * this.ride.L.l.L); }
  rideS() { const u = this.rideU(); return u < this.ride.L.l.L ? u : 0; }

  // Sit the skier on the car that is closest to the loading spot (the whole
  // loop is nudged so that car is right there).
  board(skier, l) {
    const L = this.lifts.find((x) => x.l === l);
    if (!L) return false;
    const want = 2;
    let best = 0, bd = 1e9;
    const loop = 2 * l.L;
    for (let i = 0; i < L.n; i++) {
      let d = (this.carU(L, i) - want) % loop;
      if (d > loop / 2) d -= loop;
      if (d < -loop / 2) d += loop;
      if (Math.abs(d) < Math.abs(bd)) { bd = d; best = i; }
    }
    L.phase -= bd;
    this.ride = { L, i: best, seat: l.kind === 'gondola' ? 0 : (Math.random() < 0.5 ? -0.3 : 0.3) };
    skier.seated = true;
    skier.crashed = false;
    skier.rig.reset();
    skier._safe.length = 0;
    this.placeRider(skier, 0);
    return true;
  }

  placeRider(skier, dt) {
    const { L, seat } = this.ride;
    const l = L.l;
    l.loopPoint(this.rideU(), _p);
    const gondola = l.kind === 'gondola';
    // root sits so the pelvis lands on the seat / bench
    // (in the cabin: in the middle, where the skis fit between the walls)
    const back = gondola ? 0.1 : 0.05;
    skier.position.set(_p.x + l.tx * back + l.nx * seat, _p.y - l.hang + (gondola ? 0.04 : -0.45), _p.z + l.tz * back + l.nz * seat);
    skier.velocity.set(l.tx * L.speed, _p.dy * L.speed, l.tz * L.speed);
    skier.speed = 0;
    skier.onSnow = false;
    skier.airborne = false;
    skier.airTime = 0;
    skier.yaw = Math.atan2(-l.tx, -l.tz);
    skier.heading.set(l.tx, 0, l.tz);
    skier.tuckAmount = 0;
    skier.brakeAmount = 0;
    skier.yawRate = 0;
    skier.roll = 0;
  }

  // per frame while riding; returns 'top' when the car reaches the top station
  updateRide(dt, skier, idle) {
    const l = this.ride.L.l;
    if (this.rideU() >= l.L - 2.5) { this.arrive(skier); return 'top'; }
    this.placeRider(skier, dt);
    skier.animate(dt, idle);
    return null;
  }

  // off at the top: step out beside the station, pointing down the slope
  arrive(skier) {
    const l = this.ride.L.l;
    this.ride = null;
    skier.seated = false;
    const x = l.x0 + l.tx * (l.L - 3) + l.nx * (l.side + 5);
    const z = l.z0 + l.tz * (l.L - 3) + l.nz * (l.side + 5);
    const dx = l.nx * 0.6 - l.tx, dz = l.nz * 0.6 - l.tz;
    skier.spawnAt(x, z, Math.atan2(-dx, -dz), 2);
    skier._safe.length = 0;
  }

  skip(skier) { if (this.ride) this.arrive(skier); }

  get canDrop() { return !!this.ride && this.ride.L.l.kind !== 'gondola'; }

  // jump off the chair: falls from wherever the car is (gondola doors stay shut)
  drop(skier) {
    if (!this.canDrop) return;
    const l = this.ride.L.l;
    const v = Math.min(this.ride.L.speed, 7);
    this.ride = null;
    skier.seated = false;
    skier.position.y -= 0.2;
    skier.velocity.set(l.tx * v, 0, l.tz * v);
    skier.airborne = true;
    skier.airTime = 0.25;
    skier.onSnow = false;
    skier.rig.reset();
  }

  cancel(skier) {
    if (!this.ride) return;
    this.ride = null;
    skier.seated = false;
  }

  name() { return this.ride ? this.ride.L.l.name : ''; }
}
