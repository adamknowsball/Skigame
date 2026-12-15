// Recorded sound. Real recordings, mixed live from the skier's physics:
//   wind     a steady open-mountain wind bed; louder and brighter with speed
//   glide    skis running on soft snow (a field recording), pitch and level by speed
//   turns    single carved turns cut from the same recording, fired as an edge bites
//   spray    a skier tearing past, for hockey stops, hard skids and slides
//   impacts  snow crunches, soft thuds and body hits for landings and crashes,
//            branches and wood knocks for trees
// Sources and licences: public/sounds/CREDITS.md.
//
// Browsers only allow audio after a user gesture, so it starts on the first
// tap or key press. M (or the sound button) mutes; the choice is saved.

const MUTE_KEY = 'powderline.muted';
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'click', 'keydown'];
const BASE = `${import.meta.env.BASE_URL}sounds/`;

// Loops are stored with 0.1 s of wrap-around padding at each end; the loop
// runs between the paddings, so the MP3 encoder's start delay never clicks.
const LOOP_PAD = 0.1;
const SOUNDS = {
  wind: { loop: 30.0 },
  glide: { loop: 15.8 },
  turn: { n: 5 },
  spray: {},
  whoosh: {},
  branches: {},
  snow: { n: 5 },
  thud: { n: 4 },
  body: { n: 3 },
  wood: { n: 3 },
};

// A short silent WAV. Playing it from an <audio> element during a tap moves
// iOS onto the media audio channel, so the game is heard even with the
// ringer switch on silent (Web Audio alone follows the ringer switch).
function silentWav() {
  const n = 800, rate = 8000;
  const b = new Uint8Array(44 + n);
  const v = new DataView(b.buffer);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class SkiAudio {
  constructor(skier, opts = {}) {
    this.skier = skier;
    this.terrain = opts.terrain;
    this.ctx = null;
    this.muted = localStorage.getItem(MUTE_KEY) === '1';
    this.active = false; // false in menus / pause
    this.buffers = {};
    this.gust = 0;
    this.gustTarget = 0;
    this.gustT = 0;
    this.powder = 0;
    this.lastEdge = 0;
    this.turnCooldown = 0;
    this.sprayCooldown = 0;
    this.slideT = 0;

    // iOS Safari only counts touchend / click as a user gesture (not
    // pointerdown or touchstart), so listen for all of them and keep trying
    // until the context is really running.
    const unlock = () => {
      this.start();
      if (this.ctx?.state === 'running') {
        for (const ev of UNLOCK_EVENTS) window.removeEventListener(ev, unlock, true);
      }
    };
    for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, unlock, true);
    window.addEventListener('keydown', (e) => { if (e.code === 'KeyM' && !e.repeat) this.toggleMute(); });

    skier.on('jump', ({ velocity } = {}) => this.jump(velocity));
    skier.on('land', ({ impact, airTime }) => this.land(impact, airTime));
    skier.on('crash', ({ reason }) => this.crash(reason));
  }

  start() {
    this.unlockMedia();
    if (this.ctx) { this.wake(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    // Safari 17+: play like media, not like a ringtone (ignores the silent switch)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older browsers */ }
    let ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { ctx = new AC(); }
    this.ctx = ctx;
    this.wake();

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.25;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    this.out = ctx.createGain();
    this.out.connect(this.master);
    this.applyMute();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) ctx.suspend(); else this.wake();
    });
    // iOS 'interrupted' (a call, Siri, another app's audio): pick up again on the next tap
    ctx.onstatechange = () => {
      if (ctx.state !== 'running') for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, () => this.start(), { capture: true, once: true });
    };
    this.load();
  }

  async load() {
    const ctx = this.ctx;
    const get = async (name) => {
      const res = await fetch(`${BASE}${name}.mp3`);
      const data = await res.arrayBuffer();
      // Safari's old decodeAudioData only takes callbacks
      return new Promise((ok, fail) => ctx.decodeAudioData(data, ok, fail));
    };
    // the beds first, so riding sounds right away; one-shots after
    const order = ['wind', 'glide', ...Object.keys(SOUNDS).filter((k) => !SOUNDS[k].loop)];
    for (const key of order) {
      const def = SOUNDS[key];
      const names = def.n ? Array.from({ length: def.n }, (_, i) => `${key}${i}`) : [key];
      try {
        this.buffers[key] = await Promise.all(names.map(get));
      } catch (e) {
        console.warn('sound failed to load', key, e);
        continue;
      }
      if (def.loop) this.startBed(key, def.loop);
    }
  }

  startBed(key, length) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.buffers[key][0];
    src.loop = true;
    src.loopStart = LOOP_PAD;
    src.loopEnd = LOOP_PAD + length;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 20000;
    filter.Q.value = 0.5;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter);
    filter.connect(gain);
    let tail = gain;
    if (key === 'wind' && ctx.createStereoPanner) {
      this.windPan = ctx.createStereoPanner();
      gain.connect(this.windPan);
      tail = this.windPan;
    }
    tail.connect(this.out);
    src.start(0, LOOP_PAD + Math.random() * length);
    this[key] = { src, filter, gain };
  }

  // resume a suspended / interrupted context; on iOS this also needs a sound
  // to be started inside the gesture, so play one silent sample
  wake() {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'running' || document.hidden) return;
    ctx.resume?.().catch(() => {});
    try {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    } catch { /* ignore */ }
  }

  unlockMedia() {
    if (this.mediaUnlocked || !/iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) || !('ontouchend' in document)) return;
    this.mediaUnlocked = true;
    try {
      const el = (this.mediaEl = new Audio(silentWav()));
      el.loop = true;
      el.setAttribute('playsinline', '');
      el.volume = 0.01;
      el.play().catch(() => { this.mediaUnlocked = false; });
    } catch { this.mediaUnlocked = false; }
  }

  addMuteButton(el) {
    if (!el) return;
    (this.buttons ||= []).push(el);
    this.applyMute();
    el.addEventListener('click', (e) => { e.stopPropagation(); this.start(); this.toggleMute(); });
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    this.applyMute();
  }

  applyMute() {
    for (const b of this.buttons || []) b.textContent = this.muted ? 'Sound: Off' : 'Sound: On';
    if (this.ctx) this.out.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.05);
  }

  // Short UI chimes for free ride: 'token', 'spot', 'medal', 'start', 'fail'.
  chime(kind) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const notes = {
      token: [[1318.5, 0], [1975.5, 0.07]],
      spot: [[659.3, 0], [880, 0.12], [1318.5, 0.24]],
      medal: [[784, 0], [987.8, 0.1], [1174.7, 0.2], [1568, 0.32]],
      start: [[880, 0], [880, 0.18]],
      fail: [[392, 0], [311.1, 0.16]],
    }[kind] || [[880, 0]];
    const t0 = ctx.currentTime + 0.01;
    for (const [f, dt] of notes) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = kind === 'fail' ? 'triangle' : 'sine';
      o.frequency.value = f;
      const t = t0 + dt;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + (kind === 'token' ? 0.35 : 0.6));
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + 0.7);
    }
  }

  // Short UI chimes for free ride: 'token', 'spot', 'medal', 'start', 'fail'.
  chime(kind) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const notes = {
      token: [[1318.5, 0], [1975.5, 0.07]],
      spot: [[659.3, 0], [880, 0.12], [1318.5, 0.24]],
      medal: [[784, 0], [987.8, 0.1], [1174.7, 0.2], [1568, 0.32]],
      start: [[880, 0], [880, 0.18]],
      fail: [[392, 0], [311.1, 0.16]],
    }[kind] || [[880, 0]];
    const t0 = ctx.currentTime + 0.01;
    for (const [f, dt] of notes) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = kind === 'fail' ? 'triangle' : 'sine';
      o.frequency.value = f;
      const t = t0 + dt;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + (kind === 'token' ? 0.35 : 0.6));
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + 0.7);
    }
  }

  // menus and pause: fade the mountain out; riding: fade it in
  setActive(on) { this.active = on; }

  update(dt) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state !== 'running') { if (this.active) this.wake(); return; }
    const t = ctx.currentTime;
    const s = this.skier;
    this.master.gain.setTargetAtTime(this.active ? 1.0 : 0.35, t, 0.25);

    const speed = s.speed || 0;
    const sp = clamp01(speed / 30);
    const onSnow = s.onSnow && !s.airborne && !s.crashed ? 1 : 0;
    const air = s.airborne ? 1 : 0;

    // gusts: a slow random walk
    this.gustT -= dt;
    if (this.gustT <= 0) {
      this.gustT = 2 + Math.random() * 4;
      this.gustTarget = Math.random();
    }
    this.gust += (this.gustTarget - this.gust) * (1 - Math.exp(-dt * 0.6));

    // wind: a quiet mountain breeze standing still, a roar past the ears at speed
    if (this.wind) {
      const w = this.wind;
      w.gain.gain.setTargetAtTime(0.22 + 0.12 * this.gust + sp * sp * 1.4 + air * sp * 0.4, t, 0.2);
      w.filter.frequency.setTargetAtTime(700 + 9000 * sp * sp + 600 * this.gust, t, 0.25);
      w.src.playbackRate.setTargetAtTime(0.9 + 0.35 * sp + 0.05 * this.gust, t, 0.3);
      if (this.windPan) this.windPan.pan.setTargetAtTime((this.gust - 0.5) * 0.5, t, 0.6);
    }

    // skis on the snow
    const powderTarget = (s.powderDrag || 0) > 0 ? 1 : 0;
    this.powder += (powderTarget - this.powder) * (1 - Math.exp(-dt * 4));
    const skid = s.skid || 0;
    const edge = s.edge || 0;
    const brake = s.brakeAmount || 0;
    if (this.glide) {
      const g = this.glide;
      const moving = clamp01(speed / 10);
      g.gain.gain.setTargetAtTime(onSnow * moving * (0.55 + 0.6 * sp + 0.4 * skid), t, 0.07);
      g.src.playbackRate.setTargetAtTime(0.75 + 0.45 * sp + 0.1 * skid, t, 0.1);
      // deep powder is softer and duller than packed snow
      g.filter.frequency.setTargetAtTime(this.powder > 0.5 ? 2500 + 3000 * sp : 7000 + 9000 * sp, t, 0.15);
    }

    // a fresh carve: the edge swings to the other side, or bites in hard
    this.turnCooldown -= dt;
    this.sprayCooldown -= dt;
    if (onSnow && speed > 5) {
      const swing = Math.abs(edge - this.lastEdge) / Math.max(dt, 1e-3);
      const crossed = Math.sign(edge) !== Math.sign(this.lastEdge) && Math.abs(edge) > 0.25;
      if (this.turnCooldown <= 0 && (crossed || swing > 4) && Math.abs(edge) > 0.3) {
        this.turnCooldown = 0.45;
        this.play('turn', { gain: 0.35 + 0.5 * sp * Math.abs(edge), rate: 0.85 + 0.35 * sp, pan: Math.sign(edge) * 0.25 });
      }
      // hockey stop / hard skid: a big spray
      if (this.sprayCooldown <= 0 && (brake > 0.6 || skid > 0.55) && speed > 8) {
        this.sprayCooldown = 2.2;
        this.play('spray', { gain: 0.4 + 0.5 * sp, rate: 0.9 + 0.2 * sp });
      }
    }
    this.lastEdge = edge;

    // tumbling in a crash: snow crunches while the body slides
    if (s.crashed && speed > 2) {
      this.slideT -= dt;
      if (this.slideT <= 0) {
        this.slideT = 0.12 + Math.random() * 0.2;
        this.play('snow', { gain: 0.3 + 0.4 * clamp01(speed / 15), rate: 0.8 + Math.random() * 0.3 });
      }
    }
  }

  // ---- one-shots ----
  play(key, { gain = 0.5, rate = 1, pan = 0, delay = 0, lowpass = 0 } = {}) {
    const ctx = this.ctx;
    const bufs = this.buffers[key];
    if (!ctx || ctx.state !== 'running' || this.muted || !bufs) return;
    const tt = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = pick(bufs);
    src.playbackRate.value = rate * (0.94 + Math.random() * 0.12);
    let node = src;
    if (lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lowpass;
      node.connect(f);
      node = f;
    }
    const g = ctx.createGain();
    g.gain.value = gain;
    node.connect(g);
    node = g;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      node.connect(p);
      node = p;
    }
    node.connect(this.out);
    src.start(tt);
  }

  jump(velocity) {
    const up = velocity ? Math.hypot(velocity.x, velocity.z) : this.skier.speed || 0;
    this.play('snow', { gain: 0.35, rate: 1.1 });
    if (up > 14) this.play('whoosh', { gain: 0.25 + 0.35 * clamp01((up - 14) / 16), rate: 1.1, delay: 0.05 });
  }

  land(impact = 0, airTime = 0) {
    const k = clamp01(impact / 12 + airTime * 0.12);
    if (k < 0.05) return;
    // boots and skis slamming into snow: crunch + a soft heavy thud underneath
    this.play('snow', { gain: 0.45 + 0.5 * k, rate: 0.9 - 0.15 * k });
    this.play('snow', { gain: 0.3 * k, rate: 0.75, delay: 0.03 });
    if (k > 0.2) this.play('thud', { gain: 0.3 + 0.6 * k, rate: 0.8, lowpass: 900 });
    if (k > 0.45 || this.powder > 0.5) this.play('spray', { gain: 0.2 + 0.3 * k, rate: 1.15 });
  }

  crash(reason) {
    const solid = reason === 'tree';
    const rock = solid && this.terrain?.lastHit?.rock;
    if (solid) {
      if (rock) this.play('body', { gain: 0.9, rate: 0.75 });
      else {
        this.play('wood', { gain: 0.8, rate: 0.8 });
        this.play('branches', { gain: 0.7, delay: 0.04 });
        // snow dumping off the branches
        this.play('snow', { gain: 0.4, rate: 0.7, delay: 0.25 });
      }
    }
    this.play('body', { gain: 0.7, rate: 0.85 });
    this.play('thud', { gain: 0.8, rate: 0.75, lowpass: 1200 });
    this.play('spray', { gain: 0.5, rate: 1.0, delay: 0.05 });
    for (let i = 1; i < 4; i++) this.play('thud', { gain: 0.45 - i * 0.1, rate: 0.7 + Math.random() * 0.2, lowpass: 900, delay: i * 0.24 + Math.random() * 0.08 });
  }
}
