// Procedural sound: everything is synthesised with Web Audio from a few noise
// buffers, so there are no files to download and it costs almost nothing on a
// phone. Layers follow the skier's physics state every frame:
//   wind     rushing air, rises with speed (and in the air), slow gusts
//   glide    the soft hiss of skis running on snow
//   carve    the grippy scrape of an edge biting in / skidding sideways
//   powder   the deep, muffled whoosh of ploughing through fresh snow
// plus one-shots on events: pop on take-off, thump + crunch on landing,
// crash, tree / rock hits.
//
// Browsers only allow audio after a user gesture, so it starts on the first
// tap or key press. M (or the sound button) mutes; the choice is saved.

const MUTE_KEY = 'powderline.muted';
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'click', 'keydown'];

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

function noiseBuffer(ctx, seconds, colour) {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      if (colour === 'pink') {
        // Paul Kellet's pink noise filter
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      } else if (colour === 'brown') {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w * 0.5;
    }
    // cross-fade the ends so the loop has no click
    const f = Math.min(2048, n >> 3);
    for (let i = 0; i < f; i++) {
      const t = i / f;
      d[i] = d[i] * t + d[n - f + i] * (1 - t);
    }
  }
  return buf;
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));

export class SkiAudio {
  constructor(skier, opts = {}) {
    this.skier = skier;
    this.terrain = opts.terrain;
    this.ctx = null;
    this.muted = localStorage.getItem(MUTE_KEY) === '1';
    this.active = false; // false in menus / pause
    this.gust = 0;
    this.gustTarget = 0;
    this.gustT = 0;
    this.powder = 0;
    this.listeners = [];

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

    skier.on('jump', () => this.pop());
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
    this.white = noiseBuffer(ctx, 2.0, 'white');
    this.pink = noiseBuffer(ctx, 3.0, 'pink');
    this.brown = noiseBuffer(ctx, 4.0, 'brown');

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    this.out = ctx.createGain();
    this.out.connect(this.master);

    // wind: brown noise through a moving band-pass, panned with the gusts
    this.wind = this.loop(this.brown, [
      { type: 'bandpass', frequency: 400, Q: 0.6 },
    ]);
    this.windPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    this.windHi = this.loop(this.pink, [
      { type: 'bandpass', frequency: 1800, Q: 0.9 },
    ]);
    // glide hiss: pink noise, high-passed
    this.glide = this.loop(this.pink, [
      { type: 'highpass', frequency: 900, Q: 0.5 },
      { type: 'lowpass', frequency: 4000, Q: 0.5 },
    ]);
    // carve / skid scrape: white noise band, with a fast tremolo for the
    // grainy chatter of the edge on the snow crystals
    this.carve = this.loop(this.white, [
      { type: 'bandpass', frequency: 2600, Q: 1.1 },
    ]);
    const trem = ctx.createOscillator();
    trem.type = 'triangle';
    trem.frequency.value = 23;
    const tremDepth = ctx.createGain();
    tremDepth.gain.value = 0;
    trem.connect(tremDepth);
    tremDepth.connect(this.carve.gain.gain);
    trem.start();
    this.trem = trem;
    this.tremDepth = tremDepth;
    // powder: deep muffled whoosh
    this.powderL = this.loop(this.brown, [
      { type: 'lowpass', frequency: 420, Q: 0.7 },
    ]);

    if (this.windPan) {
      this.wind.gain.disconnect();
      this.wind.gain.connect(this.windPan);
      this.windPan.connect(this.out);
    }
    this.applyMute();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) ctx.suspend(); else this.wake();
    });
    // iOS 'interrupted' (a call, Siri, another app's audio): pick up again on the next tap
    ctx.onstatechange = () => {
      if (ctx.state !== 'running') for (const ev of UNLOCK_EVENTS) window.addEventListener(ev, () => this.start(), { capture: true, once: true });
    };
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

  // a looping noise source through a filter chain into its own gain
  loop(buffer, filters) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = 0;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    let node = src;
    const fs = filters.map((f) => {
      const b = ctx.createBiquadFilter();
      b.type = f.type;
      b.frequency.value = f.frequency;
      b.Q.value = f.Q;
      node.connect(b);
      node = b;
      return b;
    });
    const gain = ctx.createGain();
    gain.gain.value = 0;
    node.connect(gain);
    gain.connect(this.out);
    src.start(0, Math.random() * buffer.duration);
    return { src, filters: fs, gain };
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

  // menus and pause: fade the mountain out; riding: fade it in
  setActive(on) { this.active = on; }

  update(dt) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.state !== 'running') { if (this.active) this.wake(); return; }
    const t = ctx.currentTime;
    const s = this.skier;
    const k = 0.06; // smoothing time constant (s)
    this.master.gain.setTargetAtTime(this.active ? 1.2 : 0.3, t, 0.25);

    const speed = s.speed || 0;
    const sp = clamp01(speed / 30);
    const onSnow = s.onSnow && !s.airborne && !s.crashed ? 1 : 0;
    const air = s.airborne ? 1 : 0;

    // gusts: a slow random walk
    this.gustT -= dt;
    if (this.gustT <= 0) {
      this.gustT = 1.5 + Math.random() * 3;
      this.gustTarget = Math.random();
    }
    this.gust += (this.gustTarget - this.gust) * (1 - Math.exp(-dt * 0.8));

    // wind: always a faint mountain breeze, a roar at speed
    const windAmt = 0.06 + 0.07 * this.gust + sp * sp * 0.75 + air * sp * 0.25;
    this.wind.gain.gain.setTargetAtTime(windAmt, t, 0.15);
    this.wind.filters[0].frequency.setTargetAtTime(380 + speed * 22 + this.gust * 160, t, 0.2);
    this.windHi.gain.gain.setTargetAtTime(0.035 + 0.04 * this.gust + sp * sp * 0.2, t, 0.15);
    this.windHi.filters[0].frequency.setTargetAtTime(1300 + speed * 45, t, 0.2);
    if (this.windPan) this.windPan.pan.setTargetAtTime((this.gust - 0.5) * 0.6, t, 0.5);

    // snow under the skis
    const powderTarget = (s.powderDrag || 0) > 0 ? 1 : 0;
    this.powder += (powderTarget - this.powder) * (1 - Math.exp(-dt * 4));
    const moving = clamp01(speed / 12);
    const glide = onSnow * moving * (0.22 + 0.12 * sp) * (1 - 0.6 * this.powder);
    this.glide.gain.gain.setTargetAtTime(glide, t, k);
    this.glide.filters[1].frequency.setTargetAtTime(2200 + speed * 90, t, k);

    const skid = s.skid || 0;
    const edge = Math.abs(s.edge || 0);
    const bite = onSnow * clamp01(speed / 8) * (skid * 0.55 + edge * 0.12 + (s.brakeAmount || 0) * 0.2) * (1 - 0.5 * this.powder);
    this.carve.gain.gain.setTargetAtTime(bite, t, 0.04);
    this.tremDepth.gain.setTargetAtTime(bite * 0.6, t, 0.04);
    this.trem.frequency.setTargetAtTime(14 + speed * 1.2, t, 0.1);
    this.carve.filters[0].frequency.setTargetAtTime(1700 + skid * 1800 + speed * 25, t, k);

    const pw = onSnow * this.powder * clamp01(speed / 6) * (0.35 + 0.35 * sp + 0.3 * skid);
    this.powderL.gain.gain.setTargetAtTime(pw, t, 0.08);
    this.powderL.filters[0].frequency.setTargetAtTime(260 + speed * 14 + skid * 300, t, k);
  }

  // ---- one-shots ----
  burst(buffer, { type = 'lowpass', freq = 400, q = 0.7, gain = 0.5, attack = 0.005, decay = 0.25, sweep = 0, delay = 0 }) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.muted) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq * sweep), t + decay);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    src.connect(f); f.connect(g); g.connect(this.out);
    src.start(t, Math.random() * (buffer.duration - 1));
    src.stop(t + attack + decay + 0.05);
  }

  thump(freq, gain, decay, delay = 0) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.muted) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.45, t + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    o.connect(g); g.connect(this.out);
    o.start(t);
    o.stop(t + decay + 0.05);
  }

  pop() {
    if (!this.ctx) return;
    // skis unweighting and snow spraying off the lip
    this.burst(this.pink, { type: 'bandpass', freq: 1400, q: 0.8, gain: 0.18, decay: 0.18, sweep: 0.5 });
    this.burst(this.brown, { type: 'lowpass', freq: 500, gain: 0.25, decay: 0.2 });
  }

  land(impact = 0, airTime = 0) {
    if (!this.ctx) return;
    const k = clamp01(impact / 12 + airTime * 0.12);
    if (k < 0.05) return;
    // body weight hitting the snow: a low thud, then the crunch of compacting snow
    this.thump(85, 0.25 + 0.55 * k, 0.22 + 0.15 * k);
    this.burst(this.brown, { type: 'lowpass', freq: 380, gain: 0.3 + 0.5 * k, decay: 0.25 + 0.25 * k, sweep: 0.5 });
    this.burst(this.white, { type: 'bandpass', freq: 1900, q: 0.9, gain: 0.1 + 0.25 * k, attack: 0.01, decay: 0.3 + 0.3 * k, sweep: 0.6 });
    if (this.powder > 0.5) this.burst(this.pink, { type: 'lowpass', freq: 900, gain: 0.25 * k, attack: 0.03, decay: 0.7, sweep: 0.4 });
  }

  crash(reason) {
    if (!this.ctx) return;
    const solid = reason === 'tree';
    const rock = solid && this.terrain?.lastHit?.rock;
    if (solid) {
      // hitting a trunk or a boulder
      this.thump(rock ? 60 : 110, 0.9, rock ? 0.25 : 0.35);
      this.burst(this.white, { type: 'bandpass', freq: rock ? 900 : 600, q: 2.5, gain: 0.5, attack: 0.002, decay: rock ? 0.12 : 0.2 });
      // snow dumping off the branches
      if (!rock) this.burst(this.pink, { type: 'lowpass', freq: 1600, gain: 0.35, attack: 0.08, decay: 1.0, sweep: 0.4, delay: 0.1 });
    }
    // tumbling through the snow
    this.thump(70, 0.7, 0.3);
    for (let i = 0; i < 3; i++) {
      this.burst(this.brown, { type: 'lowpass', freq: 450, gain: 0.5 - i * 0.12, decay: 0.3, delay: i * 0.22 + Math.random() * 0.08 });
      this.burst(this.white, { type: 'bandpass', freq: 1500, q: 0.8, gain: 0.2 - i * 0.05, attack: 0.01, decay: 0.35, delay: i * 0.22 });
    }
  }
}
