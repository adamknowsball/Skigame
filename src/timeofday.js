import * as THREE from 'three';
import { SUN_DIR } from './renderer.js';

// Time of day: one clock drives the sun (or the moon), the sky, haze, snow,
// powder, distant range, village lights and the colour grade.
//
// The sun follows a real winter path for a mid-latitude ski area (44 N, late
// December): it rises in the south-east around 7:30, peaks at 25 degrees and
// sets in the south-west around 16:30, so even midday light is long and low.
// World axes: east = +x, north = +z, so downhill (-z) faces the sun.
//
// Everything else is a table keyed on sun elevation (degrees), so sunrise and
// sunset share the same light, with a slightly cooler, pinker cast in the
// morning and a deeper orange in the evening.

const LAT = 44 * THREE.MathUtils.DEG2RAD;
const DEC = -21 * THREE.MathUtils.DEG2RAD;

export const TIME_PRESETS = [
  { id: 'sunrise', label: 'Sunrise', hour: 7.9 },
  { id: 'day', label: 'Day', hour: 13.0 },
  { id: 'sunset', label: 'Sunset', hour: 16.1 },
  { id: 'dusk', label: 'Dusk', hour: 17.05 },
  { id: 'night', label: 'Night', hour: 21.5 },
  { id: 'cycle', label: 'Day cycle', hour: null },
];
const STORE_KEY = 'skigame.time';
// day cycle: one game hour per 25 s, nights go by four times faster
const CYCLE_HOUR_SECONDS = 25;

// sun direction (world, unit) for a clock time
export function sunDirection(hour, out = new THREE.Vector3()) {
  const H = (hour - 12) * 15 * THREE.MathUtils.DEG2RAD;
  const e = -Math.cos(DEC) * Math.sin(H);
  const n = Math.cos(LAT) * Math.sin(DEC) - Math.sin(LAT) * Math.cos(DEC) * Math.cos(H);
  const u = Math.sin(LAT) * Math.sin(DEC) + Math.cos(LAT) * Math.cos(DEC) * Math.cos(H);
  return out.set(e, u, n).normalize();
}

// Colours are linear RGB. `key` is the sun above the horizon, the moon below.
// The light swaps between them at -2.5 degrees, where both are dark.
const K = [
  { el: -14, // night: moonlight, deep blue sky, stars, warm windows
    key: [0.42, 0.56, 1.0], keyI: 0.75, hemiSky: [0.05, 0.08, 0.17], hemiGround: [0.07, 0.09, 0.15], hemiI: 0.45,
    haze: [0.010, 0.015, 0.032], hazeSun: [0.010, 0.015, 0.032], fogMul: 0.75, envI: 0.55, envGround: [0.035, 0.05, 0.09],
    exposure: 1.75, turbidity: 2, rayleigh: 1, mie: 0.002, mieG: 0.8, clouds: 0.18, bloom: 1.5,
    night: 1, stars: 1, moon: 1, twilight: 0, skyTint: [1, 1, 1], twColor: [0.0, 0.0, 0.0], windows: 1,
    powderLit: [0.16, 0.21, 0.36], powderShade: [0.04, 0.055, 0.1], glint: [0.55, 0.7, 1.0], glintI: 0.55, scatter: [0.25, 0.35, 0.7],
    bdSky: [0.03, 0.05, 0.1], bdGround: [0.025, 0.03, 0.05], gradeLo: [0.93, 0.98, 1.12], gradeHi: [0.98, 1.0, 1.05], sat: 1.0, vignette: 0.34 },
  { el: -7, // blue hour
    key: [0.48, 0.58, 1.0], keyI: 0.2, hemiSky: [0.11, 0.15, 0.32], hemiGround: [0.12, 0.13, 0.22], hemiI: 0.5,
    haze: [0.05, 0.06, 0.12], hazeSun: [0.22, 0.1, 0.09], fogMul: 0.85, envI: 0.6, envGround: [0.09, 0.1, 0.18],
    exposure: 1.6, turbidity: 3, rayleigh: 1.6, mie: 0.004, mieG: 0.8, clouds: 0.28, bloom: 1.35,
    night: 0.55, stars: 0.35, moon: 0.7, twilight: 1, skyTint: [1, 1, 1], twColor: [0.16, 0.06, 0.035], windows: 0.85,
    powderLit: [0.2, 0.22, 0.36], powderShade: [0.07, 0.08, 0.15], glint: [0.6, 0.65, 1.0], glintI: 0.25, scatter: [0.3, 0.38, 0.75],
    bdSky: [0.08, 0.1, 0.2], bdGround: [0.06, 0.06, 0.1], gradeLo: [0.93, 0.97, 1.1], gradeHi: [1.05, 0.98, 0.98], sat: 1.06, vignette: 0.3 },
  { el: -2.5, // afterglow: sun just gone, sky still burning on the horizon
    key: [1.0, 0.4, 0.2], keyI: 0.0, hemiSky: [0.17, 0.18, 0.36], hemiGround: [0.2, 0.17, 0.24], hemiI: 0.5,
    haze: [0.14, 0.11, 0.17], hazeSun: [0.55, 0.24, 0.14], fogMul: 0.9, envI: 0.65, envGround: [0.16, 0.14, 0.2],
    exposure: 1.45, turbidity: 3.8, rayleigh: 2.0, mie: 0.006, mieG: 0.84, clouds: 0.33, bloom: 1.3,
    night: 0.2, stars: 0.05, moon: 0.4, twilight: 0.7, skyTint: [1.15, 0.85, 0.75], twColor: [0.2, 0.07, 0.035], windows: 0.6,
    powderLit: [0.36, 0.3, 0.4], powderShade: [0.14, 0.14, 0.24], glint: [1.0, 0.6, 0.45], glintI: 0.0, scatter: [0.4, 0.38, 0.7],
    bdSky: [0.14, 0.14, 0.26], bdGround: [0.12, 0.1, 0.13], gradeLo: [0.92, 0.96, 1.1], gradeHi: [1.08, 0.97, 0.92], sat: 1.1, vignette: 0.28 },
  { el: 0.5, // sun on the horizon: deep red-orange, shadows kilometres long
    key: [1.0, 0.3, 0.08], keyI: 3.2, hemiSky: [0.24, 0.24, 0.46], hemiGround: [0.4, 0.26, 0.28], hemiI: 0.4,
    haze: [0.34, 0.24, 0.28], hazeSun: [1.0, 0.4, 0.15], fogMul: 0.95, envI: 0.5, envGround: [0.34, 0.22, 0.24],
    exposure: 1.3, turbidity: 6, rayleigh: 3.0, mie: 0.0045, mieG: 0.92, clouds: 0.38, bloom: 1.4,
    night: 0.05, stars: 0, moon: 0.2, twilight: 0.9, skyTint: [1.55, 0.6, 0.28], twColor: [0.55, 0.16, 0.05], windows: 0.4,
    powderLit: [1.0, 0.55, 0.32], powderShade: [0.34, 0.33, 0.5], glint: [1.0, 0.5, 0.25], glintI: 0.7, scatter: [0.5, 0.45, 0.75],
    bdSky: [0.22, 0.22, 0.38], bdGround: [0.22, 0.17, 0.2], gradeLo: [0.92, 0.96, 1.1], gradeHi: [1.1, 0.97, 0.88], sat: 1.15, vignette: 0.26 },
  { el: 5.5, // sunset / sunrise: warm low sun, blue shadows, pink snow
    key: [1.0, 0.46, 0.18], keyI: 5.2, hemiSky: [0.3, 0.34, 0.62], hemiGround: [0.66, 0.44, 0.4], hemiI: 0.38,
    haze: [0.5, 0.42, 0.46], hazeSun: [1.0, 0.55, 0.26], fogMul: 1, envI: 0.48, envGround: [0.56, 0.4, 0.4],
    exposure: 1.12, turbidity: 5, rayleigh: 2.6, mie: 0.004, mieG: 0.92, clouds: 0.38, bloom: 1.35,
    night: 0, stars: 0, moon: 0, twilight: 0.6, skyTint: [1.5, 0.68, 0.36], twColor: [0.6, 0.24, 0.08], windows: 0.15,
    powderLit: [1.0, 0.68, 0.44], powderShade: [0.45, 0.46, 0.64], glint: [1.0, 0.66, 0.42], glintI: 1.0, scatter: [0.5, 0.52, 0.82],
    bdSky: [0.3, 0.33, 0.52], bdGround: [0.3, 0.26, 0.28], gradeLo: [0.93, 0.97, 1.09], gradeHi: [1.08, 0.98, 0.9], sat: 1.15, vignette: 0.24 },
  { el: 12, // golden hour
    key: [1.0, 0.7, 0.42], keyI: 3.8, hemiSky: [0.42, 0.52, 0.82], hemiGround: [0.74, 0.64, 0.62], hemiI: 0.36,
    haze: [0.6, 0.6, 0.66], hazeSun: [1.0, 0.76, 0.52], fogMul: 1, envI: 0.6, envGround: [0.6, 0.56, 0.6],
    exposure: 1.05, turbidity: 3.2, rayleigh: 1.5, mie: 0.0045, mieG: 0.82, clouds: 0.34, bloom: 1.15,
    night: 0, stars: 0, moon: 0, twilight: 0.15, skyTint: [1.08, 0.95, 0.86], twColor: [0.5, 0.25, 0.1], windows: 0,
    powderLit: [1.0, 0.86, 0.7], powderShade: [0.58, 0.64, 0.8], glint: [1.0, 0.85, 0.66], glintI: 1.0, scatter: [0.55, 0.62, 0.84],
    bdSky: [0.34, 0.41, 0.62], bdGround: [0.32, 0.31, 0.34], gradeLo: [0.95, 0.98, 1.06], gradeHi: [1.05, 0.99, 0.94], sat: 1.13, vignette: 0.22 },
  { el: 20, // the original afternoon look
    key: [1.0, 0.9, 0.76], keyI: 3.4, hemiSky: [0.5, 0.66, 0.89], hemiGround: [0.81, 0.86, 0.92], hemiI: 0.35,
    haze: [0.624, 0.716, 0.823], hazeSun: [0.8, 0.8, 0.8], fogMul: 1, envI: 0.7, envGround: [0.62, 0.68, 0.76],
    exposure: 1.0, turbidity: 2.2, rayleigh: 0.9, mie: 0.0025, mieG: 0.78, clouds: 0.32, bloom: 1,
    night: 0, stars: 0, moon: 0, twilight: 0, skyTint: [1, 1, 1], twColor: [0, 0, 0], windows: 0,
    powderLit: [1.0, 0.99, 0.97], powderShade: [0.68, 0.76, 0.88], glint: [1.0, 0.97, 0.92], glintI: 1.0, scatter: [0.55, 0.68, 0.85],
    bdSky: [0.36, 0.45, 0.66], bdGround: [0.32, 0.34, 0.38], gradeLo: [0.97, 0.99, 1.04], gradeHi: [1.02, 1.0, 0.97], sat: 1.12, vignette: 0.22 },
  { el: 26, // winter noon: a touch whiter
    key: [1.0, 0.94, 0.84], keyI: 3.5, hemiSky: [0.5, 0.66, 0.9], hemiGround: [0.81, 0.86, 0.92], hemiI: 0.35,
    haze: [0.62, 0.72, 0.84], hazeSun: [0.78, 0.8, 0.82], fogMul: 1, envI: 0.7, envGround: [0.63, 0.69, 0.77],
    exposure: 0.98, turbidity: 2.0, rayleigh: 0.85, mie: 0.0022, mieG: 0.78, clouds: 0.3, bloom: 1,
    night: 0, stars: 0, moon: 0, twilight: 0, skyTint: [1, 1, 1], twColor: [0, 0, 0], windows: 0,
    powderLit: [1.0, 1.0, 0.98], powderShade: [0.68, 0.77, 0.9], glint: [1.0, 0.98, 0.94], glintI: 1.0, scatter: [0.55, 0.68, 0.86],
    bdSky: [0.36, 0.46, 0.68], bdGround: [0.32, 0.34, 0.38], gradeLo: [0.97, 0.99, 1.04], gradeHi: [1.02, 1.0, 0.98], sat: 1.1, vignette: 0.22 },
];

// morning light: a little pinker and cooler than the same sun in the evening
const MORNING_TINT = [0.97, 0.95, 1.07];
const MORNING_FIELDS = ['skyTint', 'key', 'hazeSun', 'powderLit', 'glint', 'twColor', 'hemiGround', 'envGround'];

function lerpParams(a, b, t, out) {
  for (const k in a) {
    const va = a[k], vb = b[k];
    if (Array.isArray(va)) {
      const o = out[k] || (out[k] = [0, 0, 0]);
      for (let i = 0; i < 3; i++) o[i] = va[i] + (vb[i] - va[i]) * t;
    } else out[k] = va + (vb - va) * t;
  }
  return out;
}

export function paramsAt(hour, out = {}) {
  const dir = sunDirection(hour, _d);
  const el = Math.asin(dir.y) * THREE.MathUtils.RAD2DEG;
  let i = 0;
  while (i < K.length - 2 && el > K[i + 1].el) i++;
  const a = K[i], b = K[i + 1];
  const t = THREE.MathUtils.clamp((el - a.el) / (b.el - a.el), 0, 1);
  // smooth between keys so the light doesn't change speed at each key
  lerpParams(a, b, t * t * (3 - 2 * t), out);
  const morning = hour < 12 ? THREE.MathUtils.smoothstep(18 - el, 0, 14) : 0;
  if (morning > 0) {
    for (const f of MORNING_FIELDS) for (let c = 0; c < 3; c++) out[f][c] *= 1 + (MORNING_TINT[c] - 1) * morning;
  }
  out.el = el;
  out.sunDir = (out.sunDir || new THREE.Vector3()).copy(dir);
  // the moon: opposite the sun's bearing, 32 degrees up
  const h = Math.hypot(dir.x, dir.z) || 1;
  out.moonDir = (out.moonDir || new THREE.Vector3()).set(-dir.x / h * 0.85, 0.53, -dir.z / h * 0.85).normalize();
  out.moonKey = el < -2.5;
  out.keyDir = out.moonKey ? out.moonDir : out.sunDir;
  return out;
}
const _d = new THREE.Vector3();

function loadSaved() {
  const q = new URLSearchParams(location.search).get('time');
  if (q && TIME_PRESETS.some((p) => p.id === q)) return q;
  try { return localStorage.getItem(STORE_KEY) || 'day'; } catch { return 'day'; }
}

const col = (c, a) => c.setRGB(a[0], a[1], a[2]);
const col3 = (v, a) => v.set(a[0], a[1], a[2]);

export class TimeOfDay {
  /**
   * targets: { renderer, scene, sky, lights, backdrop, post, powder, snowUniforms, villages, camera }
   */
  constructor(t) {
    this.t = t;
    this.p = {};
    this.listeners = [];
    const id = loadSaved();
    this.preset = TIME_PRESETS.find((p) => p.id === id) || TIME_PRESETS[1];
    this.hour = this.preset.hour ?? 8.0;
    this.envTimer = 0;
    this.envKey = null;
    this.bakeDir = new THREE.Vector3();
    this.apply(true);
  }

  get label() { return this.preset.label; }

  onChange(fn) { this.listeners.push(fn); }

  set(id) {
    const p = TIME_PRESETS.find((x) => x.id === id);
    if (!p) return;
    this.preset = p;
    if (p.hour != null) this.hour = p.hour;
    try { localStorage.setItem(STORE_KEY, p.id); } catch { /* private mode */ }
    this.apply(true);
    for (const fn of this.listeners) fn(p);
  }

  next() {
    const i = TIME_PRESETS.indexOf(this.preset);
    this.set(TIME_PRESETS[(i + 1) % TIME_PRESETS.length].id);
  }

  // per frame: advance the cycle, follow the camera for the haze tint
  update(dt, camera) {
    if (this.preset.id === 'cycle' && dt > 0) {
      const el = this.p.el ?? 0;
      const speed = el < -10 ? 4 : 1;
      this.hour = (this.hour + (dt * speed) / CYCLE_HOUR_SECONDS) % 24;
      this.apply(false, dt);
    }
    this.updateHaze(camera);
  }

  // Haze is one colour for the whole near scene (FogExp2), so it is tinted
  // towards the sun-side colour when the camera looks into the sun.
  updateHaze(camera) {
    const { scene } = this.t;
    if (!camera || !scene.fog) return;
    camera.getWorldDirection(_v);
    const p = this.p;
    const g = Math.pow(Math.max(0, _v.dot(p.sunDir) * 0.5 + 0.5), 3) * (p.el > -6 ? 1 : 0);
    col(_c, p.haze);
    col(_c2, p.hazeSun);
    scene.fog.color.copy(_c).lerp(_c2, g * 0.55);
    scene.background.copy(scene.fog.color);
  }

  apply(force = false, dt = 0) {
    const p = paramsAt(this.hour, this.p);
    const { renderer, scene, sky, lights, backdrop, post, powder, snowUniforms, villages } = this.t;

    // sun / moon light
    SUN_DIR.copy(p.keyDir);
    const fade = p.moonKey
      ? THREE.MathUtils.smoothstep(-p.el, 2.5, 6)
      : THREE.MathUtils.smoothstep(p.el, -2.5, 1.5);
    col(lights.sun.color, p.key);
    lights.sun.intensity = p.keyI * fade;
    col(lights.hemi.color, p.hemiSky);
    col(lights.hemi.groundColor, p.hemiGround);
    lights.hemi.intensity = p.hemiI;
    lights.refresh?.();

    // sky, haze, environment
    sky.setTime(p);
    scene.environmentIntensity = p.envI;
    renderer.toneMappingExposure = p.exposure;

    // the environment map is a PMREM bake of the sky: redo it when the light
    // has moved enough (every couple of seconds at most in the day cycle)
    this.envTimer -= dt;
    const key = `${p.el.toFixed(0)}`;
    if (force || (this.envTimer <= 0 && key !== this.envKey)) {
      sky.bakeEnv(p);
      this.envKey = key;
      this.envTimer = 2;
    }

    // snow, powder, distant range, grade, windows
    if (snowUniforms.glintColor) col3(snowUniforms.glintColor.value, p.glint).multiplyScalar(p.glintI * fade);
    if (snowUniforms.scatterColor) col3(snowUniforms.scatterColor.value, p.scatter);
    if (powder) {
      col(powder.mat.uniforms.litColor.value, p.powderLit);
      col(powder.mat.uniforms.shadeColor.value, p.powderShade);
    }
    if (backdrop) {
      backdrop.setLight(p, lights.sun.color, lights.sun.intensity);
      if (force || this.bakeDir.angleTo(p.keyDir) > 0.02) {
        this.bakeDir.copy(p.keyDir);
        backdrop.bakeSun(p.keyDir, force);
      }
    }
    post?.setGrade?.(p);
    villages?.setNight?.(p.windows);
  }
}
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const _c2 = new THREE.Color();
