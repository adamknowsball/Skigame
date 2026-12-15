import * as THREE from 'three';
import { Skier } from './skier.js';
import { LOOKS } from './skiermodel.js';
import { nameTag } from './npcs.js';
import { SNAP, SNAP_LEN, FLAG, GRABS } from './net.js';

// Other players. Each one is a Skier (same body, animation, ragdoll and
// snow tracks as yours) whose physics state comes from the network instead
// of from the controls. Snapshots are buffered and played back a little in the
// past (DELAY) so motion stays smooth between 15 Hz packets; when packets
// are late the rider is carried on by its velocity for a moment.

const DELAY = 130; // ms behind the newest snapshot
const MAX_EXTRAP = 350; // ms
const SEND_HZ = 15;
const SHOW_DIST = 900; // m: further than this they're only a dot on the map
const TAG_DIST = 450;
const G = 9.81;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

export function packSnap(skier, ctl, flags, out) {
  const p = skier.position, v = skier.velocity;
  out[SNAP.t] = performance.now();
  out[SNAP.x] = p.x; out[SNAP.y] = p.y; out[SNAP.z] = p.z;
  out[SNAP.vx] = v.x; out[SNAP.vy] = v.y; out[SNAP.vz] = v.z;
  out[SNAP.yaw] = skier.yaw;
  out[SNAP.yawRate] = skier.yawRate;
  out[SNAP.steer] = ctl?.steer || 0;
  let f = flags;
  if (skier.onSnow) f |= FLAG.onSnow;
  if (skier.airborne) f |= FLAG.airborne;
  if (skier.crashed) f |= FLAG.crashed;
  if (skier.switch) f |= FLAG.switch;
  if (skier.seated) f |= FLAG.seated;
  if (ctl?.jumpHeld && skier.grab) f |= 128;
  out[SNAP.flags] = f;
  out[SNAP.tuck] = skier.tuckAmount;
  out[SNAP.brake] = skier.brakeAmount;
  out[SNAP.flip] = skier.flip;
  out[SNAP.grab] = Math.max(0, GRABS.indexOf(skier.grab));
  out[SNAP.skid] = skier.skid;
  out[SNAP.roll] = skier.roll;
  return out;
}

class RemotePlayer {
  constructor(scene, id, { name = 'Rider', look = 'black' } = {}) {
    this.scene = scene;
    this.id = id;
    this.snaps = []; // Float64Array, oldest first
    this.look = LOOKS[look] ? look : 'black';
    this.skier = new Skier(scene, { look: this.look });
    this.skier.root.visible = false;
    this.ctl = { steer: 0, jumpHeld: false };
    this.setName(name);
    this.flags = 0;
    this.visible = false;
    this.racing = false;
  }

  setName(name) {
    this.name = name;
    if (this.tag) { this.scene.remove(this.tag); this.tag.material.map.dispose(); this.tag.material.dispose(); }
    this.tag = nameTag(name, 'rgba(255,59,107,0.78)');
    this.tag.visible = false;
    this.scene.add(this.tag);
  }

  setLook(look) {
    if (!LOOKS[look] || look === this.look) return;
    this.look = look;
    this.skier.rig.setLook(look);
  }

  push(buf) {
    const s = this.snaps;
    // drop out-of-order packets
    if (s.length && buf[SNAP.t] <= s[s.length - 1][SNAP.t]) return;
    s.push(buf);
    if (s.length > 30) s.shift();
  }

  get position() { return this.skier.position; }

  // renderT: the remote clock time to show
  update(dt, renderT, player) {
    const s = this.snaps;
    const sk = this.skier;
    if (!s.length) return;
    let i = s.length - 1;
    while (i > 0 && s[i - 1][SNAP.t] > renderT) i--;
    const b = s[i];
    const a = i > 0 ? s[i - 1] : null;
    const flags = b[SNAP.flags];
    const show = !!(flags & FLAG.visible);
    const crashed = !!(flags & FLAG.crashed);

    // where: hermite between a and b, or carried on from the newest
    if (a && renderT <= b[SNAP.t]) {
      const span = Math.max(1, b[SNAP.t] - a[SNAP.t]);
      const u = Math.max(0, Math.min(1, (renderT - a[SNAP.t]) / span));
      const h = span / 1000;
      const u2 = u * u, u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
      const far = Math.hypot(b[SNAP.x] - a[SNAP.x], b[SNAP.z] - a[SNAP.z]) > 40; // teleported
      for (let k = 0; k < 3; k++) {
        const pa = a[SNAP.x + k], pb = b[SNAP.x + k], va = a[SNAP.vx + k], vb = b[SNAP.vx + k];
        _a.setComponent(k, far ? pb : h00 * pa + h10 * h * va + h01 * pb + h11 * h * vb);
        _b.setComponent(k, far ? vb : va + (vb - va) * u);
      }
      sk.yaw = lerpAngle(a[SNAP.yaw], b[SNAP.yaw], u);
      sk.flip = far ? b[SNAP.flip] : a[SNAP.flip] + (b[SNAP.flip] - a[SNAP.flip]) * u;
    } else {
      const ex = Math.max(0, Math.min(MAX_EXTRAP, renderT - b[SNAP.t])) / 1000;
      const air = flags & FLAG.airborne;
      for (let k = 0; k < 3; k++) {
        let p = b[SNAP.x + k] + b[SNAP.vx + k] * ex;
        if (k === 1 && air) p -= 0.5 * G * ex * ex;
        _a.setComponent(k, p);
        _b.setComponent(k, b[SNAP.vx + k] - (k === 1 && air ? G * ex : 0));
      }
      sk.yaw = b[SNAP.yaw] + b[SNAP.yawRate] * ex;
      sk.flip = b[SNAP.flip];
    }

    const near = Math.hypot(_a.x - player.x, _a.z - player.z) < SHOW_DIST;
    this.visible = show && near;
    this.racing = !!(flags & FLAG.racing);
    this.flags = flags;

    // crashes: the ragdoll runs here on its own, from where they fell
    if (crashed && !sk.crashed) {
      sk.position.copy(_a);
      sk.velocity.copy(_b);
      sk.crash('impact');
    } else if (!crashed && sk.crashed) {
      sk.crashed = false;
      sk.rig.reset();
      this.skier.emit('respawn', {});
    }
    if (!sk.crashed) {
      sk.position.copy(_a);
      sk.velocity.copy(_b);
      sk.heading.set(-Math.sin(sk.yaw), 0, -Math.cos(sk.yaw));
    }
    sk.speed = sk.velocity.length();
    sk.yawRate = b[SNAP.yawRate];
    sk.onSnow = !!(flags & FLAG.onSnow) && !crashed;
    const wasAir = sk.airborne;
    sk.airborne = !!(flags & FLAG.airborne);
    if (sk.airborne && !wasAir) this.skier.emit('jump', {});
    sk.switch = !!(flags & FLAG.switch);
    sk.seated = !!(flags & FLAG.seated);
    sk.tuckAmount = b[SNAP.tuck];
    sk.brakeAmount = b[SNAP.brake];
    sk.skid = b[SNAP.skid];
    sk.grab = GRABS[b[SNAP.grab] | 0] || null;
    this.ctl.steer = b[SNAP.steer];
    this.ctl.jumpHeld = !!(flags & 128);

    sk.root.visible = this.visible;
    if (this.visible) sk.animate(dt, this.ctl);

    // name tag: over the head, readable from further away
    const p = sk.position;
    const d = Math.hypot(p.x - player.x, p.y - player.y, p.z - player.z);
    const tagOn = this.visible && d < TAG_DIST;
    this.tag.visible = tagOn;
    if (tagOn) {
      // about the same size on screen at any distance, a bit smaller up close
      const k = Math.max(0.55, d / 40);
      this.tag.scale.set(2.4 * k, 0.6 * k, 1);
      this.tag.position.set(p.x, p.y + 2.1 + 0.3 * k, p.z);
    }
  }

  dispose() {
    this.scene.remove(this.skier.root);
    this.scene.remove(this.tag);
    this.tag.material.map.dispose();
    this.tag.material.dispose();
    this.skier.root.traverse((o) => { if (o.isMesh) o.geometry?.dispose?.(); });
  }
}

export class RemotePlayers {
  constructor(scene, net, { trails = null } = {}) {
    this.scene = scene;
    this.net = net;
    this.trails = trails;
    this.map = new Map();
    this._buf = new Float64Array(SNAP_LEN);
    this._sendT = 0;
    this._keepT = 0;
    net.on('join', ({ id }) => this.get(id));
    net.on('leave', ({ id }) => this.remove(id));
    net.on('profile', ({ id, name, look }) => {
      const r = this.get(id);
      if (r.name !== name) r.setName(name);
      r.setLook(look);
    });
    net.on('state', ({ id, buf }) => this.get(id).push(buf));
  }

  get list() { return [...this.map.values()]; }

  get(id) {
    let r = this.map.get(id);
    if (!r) {
      r = new RemotePlayer(this.scene, id, { name: this.net.name(id) });
      this.map.set(id, r);
      this.trails?.addRider(r.skier);
    }
    return r;
  }

  remove(id) {
    const r = this.map.get(id);
    if (!r) return;
    this.trails?.removeRider(r.skier);
    r.dispose();
    this.map.delete(id);
  }

  // send our state (15 Hz while riding, a slow keep-alive in menus) and play
  // back everyone else's
  update(dt, { skier, ctl, playing, racing, animate = true }) {
    const net = this.net;
    if (net.online && net.count) {
      const flags = (playing ? FLAG.visible : 0) | (racing ? FLAG.racing : 0);
      this._sendT -= dt;
      if (this._sendT <= 0) {
        this._sendT += playing ? 1 / SEND_HZ : 0.5;
        if (this._sendT < 0) this._sendT = 0;
        net.sendState(packSnap(skier, ctl, flags, this._buf).slice());
      }
    }
    if (!animate) return;
    const now = performance.now();
    for (const r of this.map.values()) {
      const off = net.offset(r.id);
      if (off == null) continue;
      r.update(dt, now - off - DELAY, skier.position);
    }
  }
}

function lerpAngle(a, b, u) {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * u;
}
