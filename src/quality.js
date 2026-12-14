// Graphics quality: preset tiers, a first guess from the device, and an adaptive
// controller that steps quality down (and carefully back up) to hold 60 fps.
//
// Other systems can read `quality.tier` ('low' | 'medium' | 'high') and listen with
// `adaptive.onChange(fn)` to scale their own work (particles, trail resolution...).

const TIERS = {
  low: {
    maxPixelRatio: 1, shadows: false, shadowMapSize: 512, antialias: false,
    chunkSegments: 24, chunksSide: 2, chunksAhead: 3, fogFar: 300, chunkBuildsPerFrame: 1,
  },
  medium: {
    maxPixelRatio: 1.5, shadows: true, shadowMapSize: 1024, antialias: false,
    chunkSegments: 32, chunksSide: 2, chunksAhead: 4, fogFar: 380, chunkBuildsPerFrame: 1,
  },
  high: {
    maxPixelRatio: 2, shadows: true, shadowMapSize: 2048, antialias: true,
    chunkSegments: 48, chunksSide: 3, chunksAhead: 5, fogFar: 480, chunkBuildsPerFrame: 2,
  },
};
export const TIER_NAMES = ['low', 'medium', 'high'];
export const MODES = ['auto', ...TIER_NAMES];

const STORE_KEY = 'skigame.quality';
const MIN_SCALE = 0.7; // lowest dynamic resolution before dropping a tier
const SCALE_STEP = 0.15;

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
}
function save(s) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

export function isMobileDevice() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
}

function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name || '');
  } catch { return ''; }
}

// Best first guess before we have measured anything.
function guessTier() {
  const gpu = gpuName();
  if (/SwiftShader|llvmpipe|softpipe|Software/i.test(gpu)) return 'low';
  const mem = navigator.deviceMemory || 8;
  const cores = navigator.hardwareConcurrency || 8;
  if (isMobileDevice()) {
    // Older / budget mobile GPUs
    if (/Mali-(4|T[67])|Adreno \(TM\) ?[3-5]\d\d|PowerVR|Mali-G(31|51|52|57)\b/i.test(gpu)) return 'low';
    if (mem <= 3 || cores <= 4) return 'low';
    return 'medium';
  }
  if (/Intel.*(HD|UHD) Graphics/i.test(gpu) && !/Iris/i.test(gpu)) return 'medium';
  return 'high';
}

// Builds the quality object every system reads. Its fields are the knobs from the
// tier, plus pixelRatio (with dynamic resolution applied) and the tier name.
export function detectQuality() {
  const saved = load();
  const params = new URLSearchParams(location.search);
  let mode = params.get('quality') || saved.mode || 'auto';
  if (!MODES.includes(mode)) mode = 'auto';
  let tier = mode === 'auto' ? (TIER_NAMES.includes(saved.autoTier) ? saved.autoTier : guessTier()) : mode;
  const quality = { mode, tier, scale: 1, mobile: isMobileDevice(), ...TIERS[tier] };
  // Mesh density and antialiasing can only be set at startup; keep the ones we start with.
  quality.pixelRatio = targetPixelRatio(quality);
  return quality;
}

function targetPixelRatio(q) {
  return Math.max(0.5, Math.min(window.devicePixelRatio || 1, q.maxPixelRatio) * q.scale);
}

export class AdaptiveQuality {
  constructor({ renderer, scene, lights, quality }) {
    this.renderer = renderer;
    this.scene = scene;
    this.lights = lights;
    this.q = quality;
    this.listeners = [];
    this.samples = [];
    this.windowTime = 0;
    this.warmup = 2.5; // seconds to ignore after start / changes (shader compiles, chunk builds)
    this.goodWindows = 0;
    this.ceiling = TIER_NAMES.length; // tier index we failed at; don't climb back to it
    this.lastStepUp = false; // false | 'scale' | 'tier'
    this.upAfter = 6; // good 2 s windows needed before trying a step up
    this.active = quality.mode === 'auto';
    this.saved = load();
    this.fps = 60;
  }

  onChange(fn) { this.listeners.push(fn); }

  // Feed the real time between two rendered frames, in seconds.
  sample(dt) {
    if (dt <= 0 || dt > 1) return; // tab switches and other long gaps
    dt = Math.min(dt, 0.25); // a very slow device still counts as slow
    this.fps += (1 / dt - this.fps) * 0.05;
    if (!this.active) return;
    if (this.warmup > 0) { this.warmup -= dt; return; }
    this.samples.push(dt);
    this.windowTime += dt;
    if (this.windowTime < 2 && this.samples.length < 120) return;

    const s = this.samples.sort((a, b) => a - b);
    const avg = this.windowTime / s.length;
    const p90 = s[Math.floor(s.length * 0.9)];
    this.samples = [];
    this.windowTime = 0;

    // ~52 fps average or regular long frames: too slow.
    if (avg > 1 / 52 || p90 > 1 / 40) {
      // The last climb failed: don't retry a tier, and wait longer before retrying resolution.
      if (this.lastStepUp === 'tier') this.ceiling = this.tierIndex();
      if (this.lastStepUp) this.upAfter = Math.min(this.upAfter * 2, 60);
      this.lastStepUp = false;
      this.goodWindows = 0;
      // Far too slow (under ~30 fps): skip the resolution steps and drop a whole tier.
      if (avg > 1 / 30 && this.tierIndex() > 0) this.setTier(TIER_NAMES[this.tierIndex() - 1], 1);
      else this.stepDown();
    } else if (avg < 1 / 58 && p90 < 1 / 50) {
      this.lastStepUp = false;
      // Solid 60: after a while, try one step up. vsync hides spare headroom,
      // so we can only find out by trying and backing off if it fails.
      if (++this.goodWindows >= this.upAfter) { this.goodWindows = 0; this.stepUp(); }
    } else {
      this.goodWindows = 0;
    }
  }

  tierIndex() { return TIER_NAMES.indexOf(this.q.tier); }

  stepDown() {
    if (this.q.scale - SCALE_STEP >= MIN_SCALE - 1e-6) {
      this.q.scale = +(this.q.scale - SCALE_STEP).toFixed(2);
    } else if (this.tierIndex() > 0) {
      this.setTier(TIER_NAMES[this.tierIndex() - 1], 1);
      return;
    } else return; // already at the floor
    this.apply();
  }

  stepUp() {
    if (this.q.scale < 1) {
      this.q.scale = Math.min(1, +(this.q.scale + SCALE_STEP).toFixed(2));
      this.lastStepUp = 'scale';
      this.apply();
    } else if (this.tierIndex() + 1 < this.ceiling && this.tierIndex() + 1 < TIER_NAMES.length) {
      this.lastStepUp = 'tier';
      this.setTier(TIER_NAMES[this.tierIndex() + 1], MIN_SCALE);
    }
  }

  // Manual choice from the menu ('auto' | 'low' | 'medium' | 'high').
  setMode(mode) {
    this.q.mode = mode;
    this.active = mode === 'auto';
    this.saved.mode = mode;
    save(this.saved);
    this.ceiling = TIER_NAMES.length;
    if (mode === 'auto') this.setTier(TIER_NAMES.includes(this.saved.autoTier) ? this.saved.autoTier : guessTier(), 1);
    else this.setTier(mode, 1);
  }

  setTier(name, scale) {
    const t = TIERS[name];
    // keep startup-only knobs (antialias, chunkSegments) as they are
    const { antialias, chunkSegments } = this.q;
    Object.assign(this.q, t, { tier: name, scale, antialias, chunkSegments });
    this.apply();
  }

  apply() {
    const q = this.q;
    const r = this.renderer;
    const pr = targetPixelRatio(q);
    if (Math.abs(pr - r.getPixelRatio()) > 0.01) {
      q.pixelRatio = pr;
      r.setPixelRatio(pr);
      r.setSize(window.innerWidth, window.innerHeight, false);
    }
    const sun = this.lights.sun;
    if (r.shadowMap.enabled !== q.shadows) {
      r.shadowMap.enabled = q.shadows;
      sun.castShadow = q.shadows;
      // shadow on/off changes shader programs
      this.scene.traverse((o) => {
        const m = o.material;
        if (Array.isArray(m)) m.forEach((x) => { x.needsUpdate = true; });
        else if (m) m.needsUpdate = true;
      });
    }
    if (sun.shadow.mapSize.x !== q.shadowMapSize) {
      sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }
    if (this.scene.fog) this.scene.fog.far = q.fogFar;
    if (q.mode === 'auto') {
      this.saved.autoTier = q.tier;
      save(this.saved);
    }
    this.warmup = 1.5;
    this.samples = [];
    this.windowTime = 0;
    for (const fn of this.listeners) fn(q);
  }
}

// Phones with 90/120 Hz screens burn battery and heat up rendering every refresh.
// This decides, from the measured refresh rate, whether to draw every other frame.
export class FrameLimiter {
  constructor(enabled) {
    this.enabled = enabled;
    this.intervals = [];
    this.skipOdd = false;
    this.decided = !enabled;
    this.count = 0;
    this.last = 0;
  }
  // Returns true when this animation frame should be drawn.
  shouldDraw(t) {
    const dt = this.last ? t - this.last : 0;
    this.last = t;
    if (!this.decided) {
      if (dt > 0 && dt < 50) this.intervals.push(dt);
      if (this.intervals.length >= 60) {
        const s = this.intervals.sort((a, b) => a - b);
        const median = s[s.length >> 1];
        this.skipOdd = median < 9.5; // ~105 Hz or faster: 120 Hz -> 60 fps
        this.decided = true;
      }
      return true;
    }
    if (!this.skipOdd) return true;
    return (this.count++ & 1) === 0;
  }
}
