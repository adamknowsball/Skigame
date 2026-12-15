// Online play with no game server: browsers find each other through public
// Nostr relays (Trystero) and then talk directly over WebRTC data channels.
// The relays only see an encrypted handshake; game data goes peer to peer.
//
//   const net = new Net();
//   net.on('state', ({ id, snap }) => ...)  // 15 Hz rider state from a peer
//   await net.join('mountain', { name, look });
//
// Events: status {state: 'connecting'|'online'|'offline', room, error}
//         join {id} · leave {id} · profile {id, name, look}
//         state {id, buf (Float64Array)} · race {id, ...} · result {id, ...}
//
// Each peer's clock is its own performance.now(); `offset(id)` estimates
// local - remote time from the state stream (includes the one-way latency,
// which is what interpolation and race starts want anyway).

const APP_ID = 'adamknowsball/skigame/powder-line';
export const PUBLIC_ROOM = 'mountain';
const MAX_USERS = 16;

const params = new URLSearchParams(location.search);
// tests: ?relay=ws://localhost:7777 points at a local relay instead of the public ones
const relayUrls = params.getAll('relay');

export class Net {
  constructor() {
    this.room = null;
    this.roomName = null;
    this.state = 'offline';
    this.peers = new Map(); // id -> { name, look, offset, last }
    this.listeners = {};
    this.profile = { name: 'Rider', look: 'black' };
    this._shard = 0;
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); return this; }
  emit(name, data) { for (const fn of this.listeners[name] || []) fn(data); }

  get online() { return this.state === 'online'; }
  get count() { return this.peers.size; }

  setStatus(state, error = null) {
    this.state = state;
    this.emit('status', { state, room: this.roomName, error });
  }

  async join(roomName, profile) {
    await this.leave();
    Object.assign(this.profile, profile);
    this.roomName = roomName;
    this._shard = 0;
    return this._connect();
  }

  async _connect() {
    this.setStatus('connecting');
    let mod;
    try {
      mod = await import('trystero');
    } catch (e) {
      this.setStatus('offline', 'Could not load the online code. Check your connection.');
      return false;
    }
    const roomId = this._shard ? `${this.roomName}-${this._shard + 1}` : this.roomName;
    const cfg = { appId: APP_ID, maxUsers: MAX_USERS };
    if (relayUrls.length) cfg.relayConfig = { urls: relayUrls };
    // several tabs on one device are separate riders
    cfg.identity = 'none';
    let room;
    try {
      room = mod.joinRoom(cfg, roomId);
    } catch (e) {
      this.setStatus('offline', 'Online play is not supported in this browser.');
      return false;
    }
    this.room = room;
    this.roomId = roomId;
    const state = room.makeAction('s');
    const hello = room.makeAction('hi');
    const race = room.makeAction('race');
    const result = room.makeAction('res');
    this._send = { state, hello, race, result };

    room.onPeerJoin(({ peerId }) => {
      if (this.room !== room) return;
      this.peers.set(peerId, { name: '', look: 'black', offset: null, offs: [], last: performance.now() });
      hello.send(this.profile, { target: peerId }).catch(() => {});
      this.emit('join', { id: peerId });
    });
    room.onPeerLeave(({ peerId }) => {
      if (this.room !== room || !this.peers.has(peerId)) return;
      const p = this.peers.get(peerId);
      this.peers.delete(peerId);
      this.emit('leave', { id: peerId, name: p.name });
    });
    hello.onMessage((data, { peerId }) => {
      const p = this.peers.get(peerId);
      if (!p || !data || typeof data !== 'object') return;
      p.name = cleanName(data.name);
      p.look = typeof data.look === 'string' ? data.look.slice(0, 20) : 'black';
      this.emit('profile', { id: peerId, name: p.name, look: p.look });
    });
    state.onMessage((data, { peerId }) => {
      const p = this.peers.get(peerId);
      if (!p) return;
      const buf = toF64(data);
      if (!buf || buf.length < SNAP_LEN) return;
      const now = performance.now();
      p.last = now;
      // offset = local - remote; keep the smallest of the last couple of seconds
      // (the packet that arrived fastest), so jitter doesn't push it around
      const o = now - buf[0];
      p.offs.push(o);
      if (p.offs.length > 40) p.offs.shift();
      let m = Infinity;
      for (const v of p.offs) m = Math.min(m, v);
      p.offset = p.offset == null ? m : p.offset + (m - p.offset) * 0.2;
      this.emit('state', { id: peerId, buf, time: now });
    });
    race.onMessage((data, { peerId }) => {
      if (!this.peers.has(peerId) || !data || typeof data !== 'object') return;
      this.emit('race', { id: peerId, ...data });
    });
    result.onMessage((data, { peerId }) => {
      if (!this.peers.has(peerId) || !data || typeof data !== 'object') return;
      this.emit('result', { id: peerId, ...data });
    });
    let fullErrs = 0;
    room.onError((err) => {
      if (this.room !== room) return;
      if (err.code === 'room-full' && this.peers.size === 0 && ++fullErrs >= 2 && this._shard < 8) {
        // the public mountain is busy: try the next one
        this._shard++;
        this.leave(true).then(() => this._connect());
      } else if (err.code === 'peer-connect-failed') {
        // no TURN relay: some networks (strict mobile / office NATs) can't connect directly
        this.emit('status', { state: this.state, room: this.roomName, error: "Couldn't connect to one rider: their network or yours blocks direct connections. Try Wi-Fi." });
      } else if (err.code === 'relay-failed') {
        this.setStatus('offline', 'Could not reach the matchmaking relays.');
      }
    });
    try {
      await room.ready;
    } catch (e) {
      if (this.room === room) this.setStatus('offline', 'Could not go online.');
      return false;
    }
    if (this.room !== room) return false;
    this.setStatus('online');
    return true;
  }

  async leave(keepName = false) {
    const room = this.room;
    if (!room) return;
    this.room = null;
    this._send = null;
    for (const [id, p] of this.peers) this.emit('leave', { id, name: p.name, quiet: true });
    this.peers.clear();
    if (!keepName) { this.roomName = null; this.setStatus('offline'); }
    try { await room.leave(); } catch { /* already gone */ }
  }

  setProfile(profile) {
    Object.assign(this.profile, profile);
    this._send?.hello.send(this.profile).catch(() => {});
  }

  sendState(buf) {
    if (!this._send || !this.peers.size) return;
    this._send.state.send(buf).catch(() => {});
  }

  sendRace(data) { this._send?.race.send(data).catch(() => {}); }
  sendResult(data) { this._send?.result.send(data).catch(() => {}); }

  offset(id) { return this.peers.get(id)?.offset ?? null; }
  name(id) { return this.peers.get(id)?.name || 'Rider'; }
}

// state packet layout (Float64Array)
export const SNAP = {
  t: 0, x: 1, y: 2, z: 3, vx: 4, vy: 5, vz: 6, yaw: 7, yawRate: 8, steer: 9,
  flags: 10, tuck: 11, brake: 12, flip: 13, grab: 14, skid: 15, roll: 16,
};
export const SNAP_LEN = 17;
export const FLAG = { visible: 1, onSnow: 2, airborne: 4, crashed: 8, switch: 16, seated: 32, racing: 64 };
export const GRABS = [null, 'Mute', 'Tail', 'Japan', 'Safety'];

function toF64(data) {
  if (data instanceof Float64Array) return data;
  if (data instanceof ArrayBuffer) return data.byteLength % 8 ? null : new Float64Array(data);
  if (ArrayBuffer.isView(data)) {
    if (data.byteLength % 8) return null;
    return new Float64Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  }
  return null;
}

export function cleanName(s) {
  const n = String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16);
  return n || 'Rider';
}
