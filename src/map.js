import { groundHeight, runAt, runFrame, runStart, summitSpawn, RUNS, FEATURES, TREELINE, WORLD_EDGE, SUMMIT_PAD } from './world.js';
import { LIFTS, VILLAGES, HOUSES, loadingSpot, structureHit } from './places.js';
import { createNoise2D, fbm } from './noise.js';
import { CHALLENGES, SPOTS, TOKENS } from './spots.js';

const noiseForest = createNoise2D(6061);

// The map: a small heading-up minimap in the HUD and a full-screen trail map
// (N key, the map button, or a tap on the minimap). On the full map you can
// pan / zoom and, in free ride, tap a place (summit, the top of a run, a lift's
// bottom station, a village) to ride from there.
//
// The shaded relief is baked once into a small canvas from groundHeight, a few
// rows per frame so it never stalls the game. Runs, lifts, houses and gates are
// drawn as vectors on top, so they stay sharp at any zoom.

const EXTENT = 4400; // relief covers -EXTENT..EXTENT in x and z
const RES = 512; // relief pixels per side (~17 m each)
const FIT = 3500; // half-size of the area the full map shows when opened

// piste map colours
export const RUN_COLORS = { bowl: '#2f6fe0', park: '#f08a1c', canyon: '#1d1f24', forest: '#d23b3b' };
const LIFT_COLOR = '#2a2d35';

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---- places you can ride from ----
// yaw that faces across the fall line (no sliding off), on the side of (dx, dz)
function acrossYaw(x, z, dx, dz) {
  const e = 2;
  let gx = (groundHeight(x + e, z) - groundHeight(x - e, z)) / (2 * e);
  let gz = (groundHeight(x, z + e) - groundHeight(x, z - e)) / (2 * e);
  const gl = Math.hypot(gx, gz) || 1;
  gx /= gl; gz /= gl;
  let hx = -gz, hz = gx; // along the contour
  if (hx * dx + hz * dz < 0) { hx = -hx; hz = -hz; }
  return Math.atan2(-hx, -hz);
}

function clearSpot(x, z, houses) {
  // nearest spot around (x, z) clear of the houses, but close enough to one
  // that no trees grow there (terrain keeps trees out of house plots)
  for (let rad = 0; rad < 80; rad += 3) {
    for (let a = 0; a < Math.PI * 2; a += rad ? 0.4 : 7) {
      const px = x + Math.cos(a) * rad, pz = z + Math.sin(a) * rad;
      if (structureHit(px, groundHeight(px, pz) + 0.5, pz, 3)) continue;
      if (houses.some((h) => Math.hypot(h.x - px, h.z - pz) < h.R + 3.5)) return [px, pz];
    }
  }
  return [x, z];
}

function buildPlaces() {
  const places = [];
  const s = summitSpawn();
  places.push({ id: 'summit', kind: 'summit', name: 'Summit', x: 0, z: 0, spawn: s });
  for (const run of RUNS) {
    // the drop-in: far enough down that the runs have split apart
    const f = runFrame(run, 650);
    const st = runStart(run, 650);
    places.push({ id: `run-${run.id}`, kind: 'run', run, name: run.name, sub: 'Drop in', x: f.x, z: f.z, spawn: st });
  }
  for (const l of LIFTS) {
    // beside the loading spot, standing across the slope so you don't slide off
    const p = loadingSpot(l);
    let best = null;
    for (const side of [1, -1]) {
      const o = side * (l.stationW / 2 + 8);
      const x = p.x + l.tx * 6 + l.nx * o, z = p.z + l.tz * 6 + l.nz * o;
      if (structureHit(x, groundHeight(x, z) + 0.5, z, 3)) continue;
      best = { x, z, yaw: acrossYaw(x, z, p.x - x, p.z - z), still: true };
      break;
    }
    if (!best) best = { x: p.x, z: p.z, yaw: acrossYaw(p.x, p.z, l.tx, l.tz), still: true };
    const village = VILLAGES.find((v) => v.id === (l.id === 'gondola' ? 'valley' : `base-${l.id}`));
    places.push({ id: `lift-${l.id}`, kind: 'lift', lift: l, name: l.name, sub: village ? `Bottom station · ${village.name}` : 'Bottom station', x: l.x0, z: l.z0, spawn: best });
  }
  for (const v of VILLAGES) {
    if (v.id === 'valley' || v.id.startsWith('base-')) continue; // listed with their lift
    if (v.secret) continue; // found by riding there (freeride.js)
    const [x, z] = clearSpot(v.x, v.z, v.houses);
    // face away from the village centre, across the slope
    places.push({ id: `village-${v.id}`, kind: 'village', name: v.name, sub: v.id === 'hut' ? 'Mountain hut' : 'Hamlet', x: v.x, z: v.z, spawn: { x, z, yaw: acrossYaw(x, z, x - v.x || 1, z - v.z), still: true } });
  }
  // free ride challenges (ride to their start) and secret spots (once found)
  for (const c of CHALLENGES) {
    places.push({ id: `ch-${c.id}`, kind: 'challenge', def: c, name: c.name, sub: `${c.info.label} · ${c.runRef.name}`, x: c.x, z: c.z, spawn: c.spawn });
  }
  for (const sp of SPOTS) {
    if (sp.edge || VILLAGES.some((v) => v.id === sp.id && !v.secret)) continue; // hamlets and the hut are on the map already
    places.push({ id: `spot-${sp.id}`, kind: 'spot', spot: sp, name: sp.name, sub: 'Secret spot', x: sp.x, z: sp.z, spawn: { x: sp.x, z: sp.z, yaw: acrossYaw(sp.x, sp.z, 1, 0), still: true } });
  }
  return places;
}

// ---- vectors ----
function buildRunLines() {
  return RUNS.map((run) => {
    const pts = [];
    const f = {};
    for (let r = SUMMIT_PAD; r <= run.rEnd; r += 12) {
      runFrame(run, r, f);
      pts.push(f.x, f.z);
    }
    return { run, pts: new Float32Array(pts), color: RUN_COLORS[run.id] || '#2f6fe0' };
  });
}

export class MountainMap {
  // opts: { skier, race, lifts, isTouch, onTravel(place), onOpenChange(open) }
  constructor(opts) {
    this.opts = opts;
    this.places = buildPlaces();
    this.runLines = buildRunLines();
    this.relief = document.createElement('canvas');
    this.relief.width = this.relief.height = RES;
    this.reliefCtx = this.relief.getContext('2d');
    this.heights = new Float32Array(RES * RES);
    this.rowsDone = 0;
    this.reliefReady = false;
    // placeholder until the relief is baked
    this.reliefCtx.fillStyle = '#e9f0f7';
    this.reliefCtx.fillRect(0, 0, RES, RES);

    this.mini = document.getElementById('minimap');
    this.miniCtx = this.mini.getContext('2d');
    this.mini.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.toggle(true); });

    this.screen = document.getElementById('map-screen');
    this.canvas = document.getElementById('map-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.info = document.getElementById('map-info');
    this.infoName = document.getElementById('map-info-name');
    this.infoSub = document.getElementById('map-info-sub');
    this.goBtn = document.getElementById('map-go');
    this.open = false;
    this.view = { cx: 0, cz: 0, scale: 1 }; // scale: CSS px per metre
    this.selected = null;
    this.heading = 0;
    this._dirty = false;
    this._bindFullMap();
  }

  // ---- relief baking (call every frame; spends ~budget ms) ----
  bake(budgetMs = 3) {
    if (this.reliefReady) return;
    const t0 = performance.now();
    const H = this.heights;
    const step = (2 * EXTENT) / RES;
    while (this.rowsDone < RES && performance.now() - t0 < budgetMs) {
      const j = this.rowsDone++;
      const z = -EXTENT + (j + 0.5) * step;
      for (let i = 0; i < RES; i++) H[j * RES + i] = groundHeight(-EXTENT + (i + 0.5) * step, z);
    }
    if (this.rowsDone >= RES) this._shade();
  }

  bakeAll() { while (!this.reliefReady) this.bake(1000); }

  _shade() {
    // soften the relief: the snow bumps are smaller than a map pixel and would
    // only show up as noise
    const T = new Float32Array(RES * RES);
    for (let pass = 0; pass < 2; pass++) {
      const A = pass ? T : this.heights, B = pass ? this.heights : T;
      for (let j = 0; j < RES; j++) {
        for (let i = 0; i < RES; i++) {
          let sum = 0, n = 0;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= RES) continue;
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              if (ii < 0 || ii >= RES) continue;
              sum += A[jj * RES + ii]; n++;
            }
          }
          B[j * RES + i] = sum / n;
        }
      }
    }
    const H = this.heights;
    const step = (2 * EXTENT) / RES;
    const img = this.reliefCtx.createImageData(RES, RES);
    const d = img.data;
    const ra = {};
    // light from the north-west, fairly low, like a hand-drawn trail map
    const L = [-0.55, 0.62, -0.56];
    const ll = Math.hypot(...L);
    L[0] /= ll; L[1] /= ll; L[2] /= ll;
    let hMin = Infinity, hMax = -Infinity;
    for (let k = 0; k < H.length; k++) { if (H[k] < hMin) hMin = H[k]; if (H[k] > hMax) hMax = H[k]; }
    for (let j = 0; j < RES; j++) {
      const z = -EXTENT + (j + 0.5) * step;
      for (let i = 0; i < RES; i++) {
        const x = -EXTENT + (i + 0.5) * step;
        const k = j * RES + i;
        const hx = (H[j * RES + Math.min(RES - 1, i + 1)] - H[j * RES + Math.max(0, i - 1)]) / (2 * step);
        const hz = (H[Math.min(RES - 1, j + 1) * RES + i] - H[Math.max(0, j - 1) * RES + i]) / (2 * step);
        const slope = Math.hypot(hx, hz);
        // normal (-hx, 1, -hz)
        const nl = Math.hypot(hx, 1, hz);
        let shade = (-hx * L[0] + L[1] - hz * L[2]) / nl;
        shade = 0.68 + 0.42 * shade;
        const e = (H[k] - hMin) / (hMax - hMin || 1);
        // snow: cool and bright up high, a little warmer and greyer low down
        let R = 214 + 34 * e, G = 226 + 26 * e, B = 240 + 14 * e;
        const r = Math.hypot(x, z);
        runAt(x, z, ra);
        // forest below the treeline, off the runs, not on cliffs
        let forest = smooth(TREELINE, TREELINE + 300, r) * (1 - smooth(WORLD_EDGE + 100, WORLD_EDGE + 400, r));
        if (ra.run) {
          const clear = ra.run.forest ? 5 : 14;
          forest *= smooth(ra.run.W + clear, ra.run.W + clear + 25, Math.abs(ra.d));
        }
        forest *= 1 - smooth(0.55, 0.85, slope);
        // patchy, with open glades, and thick along the Pine Woods trail
        const patch = smooth(-0.25, 0.35, fbm(noiseForest, x * 0.0016, z * 0.0016, 3));
        forest *= ra.run?.forest && Math.abs(ra.d) < 90 ? 0.8 : 0.25 + 0.45 * patch;
        if (forest > 0) {
          R += (92 - R) * forest; G += (128 - G) * forest; B += (100 - B) * forest;
        }
        // rock on steep faces
        const rock = smooth(0.62, 0.9, slope);
        if (rock > 0) { R += (128 - R) * rock; G += (130 - G) * rock; B += (138 - B) * rock; }
        // groomed run floors a touch brighter
        if (ra.mask > 0) { const g = ra.mask * 0.5; R += (252 - R) * g; G += (253 - G) * g; B += (255 - B) * g; }
        d[k * 4] = Math.min(255, R * shade);
        d[k * 4 + 1] = Math.min(255, G * shade);
        d[k * 4 + 2] = Math.min(255, B * shade);
        d[k * 4 + 3] = 255;
      }
    }
    this.reliefCtx.putImageData(img, 0, 0);
    this.reliefReady = true;
    this.heights = null;
    this._dirty = true;
  }

  // ---- drawing helpers (world -> screen through ctx transform) ----
  // The ctx is set up so 1 unit = 1 metre, +x right and +z down (north up).
  _drawWorld(ctx, pxPerM, { houses = true, features = false, gates = null, cull = null } = {}) {
    const E = EXTENT;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.relief, -E, -E, 2 * E, 2 * E);
    const px = 1 / pxPerM; // one screen pixel in metres
    // runs: a white casing under a coloured line
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const pass of [0, 1]) {
      for (const line of this.runLines) {
        const w = Math.max(line.run.W * 1.2, (pass ? 2.6 : 5) * px);
        ctx.lineWidth = pass ? w : w + 2.4 * px;
        ctx.strokeStyle = pass ? line.color : 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        const p = line.pts;
        ctx.moveTo(p[0], p[1]);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
        ctx.stroke();
      }
    }
    // jumps
    if (features) {
      ctx.fillStyle = '#ffd25a';
      for (const k of FEATURES) {
        if (cull && Math.abs(k.x - cull.x) + Math.abs(k.z - cull.z) > cull.r) continue;
        ctx.beginPath();
        ctx.arc(k.x, k.z, Math.max(k.halfW, 2.2 * px), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // houses
    if (houses) {
      ctx.fillStyle = '#7a4a2a';
      for (const h of HOUSES) {
        if (cull && Math.abs(h.x - cull.x) + Math.abs(h.z - cull.z) > cull.r) continue;
        ctx.save();
        ctx.translate(h.x, h.z);
        ctx.rotate(-h.rot);
        const w = Math.max(h.w, 2 * px), dd = Math.max(h.d, 2 * px);
        ctx.fillRect(-w / 2, -dd / 2, w, dd);
        ctx.restore();
      }
    }
    // lifts: line with a tick at every tower, a block at each station
    for (const l of LIFTS) {
      const x1 = l.x0 + l.tx * l.L, z1 = l.z0 + l.tz * l.L;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 4 * px;
      ctx.beginPath(); ctx.moveTo(l.x0, l.z0); ctx.lineTo(x1, z1); ctx.stroke();
      ctx.strokeStyle = LIFT_COLOR;
      ctx.lineWidth = 1.8 * px;
      ctx.setLineDash(l.kind === 'gondola' ? [] : [7 * px, 4 * px]);
      ctx.beginPath(); ctx.moveTo(l.x0, l.z0); ctx.lineTo(x1, z1); ctx.stroke();
      ctx.setLineDash([]);
      const sz = Math.max(l.stationLen, 7 * px);
      ctx.fillStyle = LIFT_COLOR;
      for (const [x, z] of [[l.x0, l.z0], [x1, z1]]) {
        ctx.save();
        ctx.translate(x, z);
        ctx.rotate(Math.atan2(l.tz, l.tx));
        ctx.fillRect(-sz / 2, -sz / 3, sz, (sz * 2) / 3);
        ctx.restore();
      }
    }
    // race gates: the next few, and the finish
    if (gates) {
      const { list, next, finish } = gates;
      for (let i = next; i < Math.min(list.length, next + 6); i++) {
        const g = list[i];
        ctx.strokeStyle = i === next ? '#ff3b6b' : 'rgba(255,59,107,0.55)';
        ctx.lineWidth = (i === next ? 3.5 : 2.5) * px;
        const h = Math.max(g.half, 5 * px);
        ctx.beginPath();
        ctx.moveTo(g.x - g.nx * h, g.z - g.nz * h);
        ctx.lineTo(g.x + g.nx * h, g.z + g.nz * h);
        ctx.stroke();
      }
      if (finish) {
        ctx.strokeStyle = '#111';
        ctx.lineWidth = 4 * px;
        const h = Math.max(finish.half, 7 * px);
        ctx.beginPath();
        ctx.moveTo(finish.x - finish.nx * h, finish.z - finish.nz * h);
        ctx.lineTo(finish.x + finish.nx * h, finish.z + finish.nz * h);
        ctx.stroke();
      }
    }
  }

  _gates() {
    const race = this.opts.race;
    if (!race.course || !race.active) return null;
    return { list: race.course.gates, next: race.next, finish: race.course.finish };
  }

  // ---- minimap ----
  updateMini(dt) {
    const skier = this.opts.skier;
    const c = this.mini;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = c.clientWidth;
    if (!size) return;
    const W = Math.round(size * dpr);
    if (c.width !== W) { c.width = W; c.height = W; }
    // heading-up, smoothed so small wobbles don't spin the map
    const v = skier.velocity;
    const sp = Math.hypot(v.x, v.z);
    const hx = sp > 1.5 ? v.x : skier.heading.x;
    const hz = sp > 1.5 ? v.z : skier.heading.z;
    const target = Math.atan2(hx, -hz);
    let dA = target - this.heading;
    dA -= Math.PI * 2 * Math.round(dA / (Math.PI * 2));
    this.heading += dA * Math.min(1, dt * 4);
    // zoom out a bit at speed
    const radiusM = 420 + Math.min(380, skier.speed * 9);
    const pxPerM = W / 2 / radiusM;
    const ctx = this.miniCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, W);
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, W / 2, W / 2 - dpr, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#dfe8f1';
    ctx.fillRect(0, 0, W, W);
    ctx.translate(W / 2, W / 2);
    ctx.rotate(-this.heading);
    ctx.scale(pxPerM, pxPerM);
    ctx.translate(-skier.position.x, -skier.position.z);
    this._drawWorld(ctx, pxPerM, { houses: true, features: true, gates: this._gates(), cull: { x: skier.position.x, z: skier.position.z, r: radiusM * 1.5 } });
    ctx.restore();
    if (this.opts.race.mode === 'free') this._miniExtras(ctx, W, pxPerM, dpr);
    // skier arrow (always pointing up) and a north marker on the rim
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this._arrow(ctx, W / 2, W / 2, 0, 7 * dpr);
    const nr = W / 2 - 9 * dpr;
    const na = -this.heading - Math.PI / 2;
    ctx.font = `800 ${10 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const nx = W / 2 + Math.cos(na) * nr, ny = W / 2 + Math.sin(na) * nr;
    ctx.fillStyle = 'rgba(10,25,45,0.75)';
    ctx.beginPath(); ctx.arc(nx, ny, 7 * dpr, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText('N', nx, ny + 0.5 * dpr);
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - dpr, 0, Math.PI * 2); ctx.stroke();
  }

  // free ride on the minimap: challenge icons, and tokens once you're close
  _miniExtras(ctx, W, pxPerM, dpr) {
    const fr = this.opts.freeride;
    if (!fr) return;
    const p = this.opts.skier.position;
    const c = Math.cos(-this.heading), s = Math.sin(-this.heading);
    const R = W / 2 - 4 * dpr;
    const toMini = (x, z) => {
      const dx = (x - p.x) * pxPerM, dz = (z - p.z) * pxPerM;
      return [W / 2 + dx * c - dz * s, W / 2 + dx * s + dz * c];
    };
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, W / 2, R, 0, Math.PI * 2);
    ctx.clip();
    for (const t of TOKENS) {
      if (fr.got.has(t.id)) continue;
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      if (d > 160) continue;
      const [x, y] = toMini(t.x, t.z);
      ctx.fillStyle = '#f2c94c';
      ctx.strokeStyle = 'rgba(80,50,0,0.8)';
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath(); ctx.arc(x, y, 3.2 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // other riders
    for (const r of fr.riders?.list || []) {
      const rp = r.position;
      const [x, y] = toMini(rp.x, rp.z);
      if (Math.hypot(x - W / 2, y - W / 2) > R) continue;
      ctx.fillStyle = r.race ? '#ff3b6b' : '#17324f';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath(); ctx.arc(x, y, 3 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // online players: always shown, held on the rim when they're out of range
    for (const r of this.remotes?.list || []) {
      if (!(r.flags & 1)) continue;
      const rp = r.position;
      let [x, y] = toMini(rp.x, rp.z);
      const dx = x - W / 2, dy = y - W / 2, dd = Math.hypot(dx, dy);
      const edge = dd > R - 5 * dpr;
      if (edge) { x = W / 2 + dx / dd * (R - 5 * dpr); y = W / 2 + dy / dd * (R - 5 * dpr); }
      ctx.fillStyle = '#ff3b6b';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath(); ctx.arc(x, y, (edge ? 3 : 4) * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const active = fr.active?.def;
    for (const d of CHALLENGES) {
      if (active && active !== d) continue;
      const [x, y] = toMini(d.x, d.z);
      if (Math.hypot(x - W / 2, y - W / 2) > R) continue;
      this._icon(ctx, x, y, d, 6.5 * dpr, fr.medal(d.id));
    }
    ctx.restore();
  }

  // round challenge icon, ringed in its best medal's colour
  _icon(ctx, x, y, def, r, medal, on = false) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = def.info.color;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, r * (on ? 0.4 : 0.28));
    ctx.strokeStyle = on ? '#ffb020' : medal == null ? '#fff' : ['#f2b705', '#c4ccd4', '#cd7f32'][medal];
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `800 ${Math.round(r * 1.15)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(def.info.icon, x, y + r * 0.06);
  }

  _arrow(ctx, x, y, angle, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.5);
    ctx.lineTo(s, s);
    ctx.lineTo(0, s * 0.45);
    ctx.lineTo(-s, s);
    ctx.closePath();
    ctx.fillStyle = '#ff3b30';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = s * 0.35;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }

  // ---- full map ----
  get canTravel() { return this.opts.race.mode === 'free' || this.opts.race.mode === 'menu'; }

  toggle(open = !this.open) {
    if (open === this.open) return;
    this.open = open;
    this.screen.classList.toggle('hidden', !open);
    document.body.classList.toggle('map-open', open);
    if (open) {
      this.bakeAll();
      this.selected = null;
      this._fit();
      this._center(this.opts.race.mode === 'menu' ? 0 : this.opts.skier.position.x, this.opts.race.mode === 'menu' ? 0 : this.opts.skier.position.z, true);
      this._updateInfo();
      this._resize();
    }
    this.opts.onOpenChange?.(open);
  }

  _fit() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.minScale = this._fitScale(w, h);
    this.view.scale = this.minScale;
    this.view.cx = 0;
    this.view.cz = 0;
  }

  // whole mountain between the title bar and the info bar
  _fitScale(w, h) { return Math.min(w - 110, h - 120) / (2 * FIT); }
  get _oy() { return -14; } // screen centre sits a little above the middle (info bar is taller)

  _center(x, z, keepFit) {
    if (!keepFit) { this.view.cx = x; this.view.cz = z; }
    this._clamp();
    this._dirty = true;
  }

  _clamp() {
    const v = this.view;
    v.scale = Math.min(Math.max(v.scale, this.minScale * 0.9), 2.5);
    const lim = EXTENT - 200;
    v.cx = Math.min(lim, Math.max(-lim, v.cx));
    v.cz = Math.min(lim, Math.max(-lim, v.cz));
  }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this._dirty = true;
  }

  toScreen(x, z) {
    const v = this.view;
    return [this.canvas.clientWidth / 2 + (x - v.cx) * v.scale, this.canvas.clientHeight / 2 + this._oy + (z - v.cz) * v.scale];
  }

  toWorld(sx, sy) {
    const v = this.view;
    return [v.cx + (sx - this.canvas.clientWidth / 2) / v.scale, v.cz + (sy - this.canvas.clientHeight / 2 - this._oy) / v.scale];
  }

  zoomAt(sx, sy, f) {
    const [wx, wz] = this.toWorld(sx, sy);
    this.view.scale *= f;
    this._clamp();
    // keep the point under the finger / cursor still
    const [nx, nz] = this.toWorld(sx, sy);
    this.view.cx += wx - nx;
    this.view.cz += wz - nz;
    this._clamp();
    this._dirty = true;
  }

  render() {
    if (!this.open || !this._dirty) return;
    this._dirty = false;
    const ctx = this.ctx;
    const dpr = this.canvas.width / (this.canvas.clientWidth || 1);
    const v = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#d9e2ec'; // about the colour of the relief's outer edge
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save();
    ctx.translate(this.canvas.width / 2, this.canvas.height / 2 + this._oy * dpr);
    ctx.scale(v.scale * dpr, v.scale * dpr);
    ctx.translate(-v.cx, -v.cz);
    this._drawWorld(ctx, v.scale * dpr, { houses: true, features: v.scale > 0.5, gates: this._gates() });
    // fade the square edge of the relief into the background
    const fade = ctx.createRadialGradient(0, 0, 3900, 0, 0, EXTENT);
    fade.addColorStop(0, 'rgba(217,226,236,0)');
    fade.addColorStop(1, 'rgba(217,226,236,1)');
    ctx.fillStyle = fade;
    ctx.beginPath();
    ctx.rect(-EXTENT * 3, -EXTENT * 3, EXTENT * 6, EXTENT * 6);
    ctx.arc(0, 0, 3890, 0, Math.PI * 2, true);
    ctx.fill();
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._drawLabels(ctx);
    this._drawPlaces(ctx);
    // online players, with their names
    for (const r of this.remotes?.list || []) {
      if (!(r.flags & 1)) continue;
      const [x, y] = this.toScreen(r.position.x, r.position.z);
      ctx.fillStyle = '#ff3b6b';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      this._label(ctx, r.name, x, y - 15, { size: 12, color: '#b0123f' });
    }
    // you
    if (this.opts.race.mode !== 'menu') {
      const s = this.opts.skier;
      const [x, y] = this.toScreen(s.position.x, s.position.z);
      const a = Math.atan2(s.heading.x, -s.heading.z);
      ctx.fillStyle = 'rgba(255,59,48,0.22)';
      ctx.beginPath(); ctx.arc(x, y, 18, 0, Math.PI * 2); ctx.fill();
      this._arrow(ctx, x, y, a, 8);
    }
  }

  _label(ctx, text, x, y, { size = 13, color = '#17324f', weight = 800, halo = 'rgba(255,255,255,0.9)' } = {}) {
    ctx.font = `${weight} ${size}px system-ui, -apple-system, Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = halo;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  _drawLabels(ctx) {
    // run names part way down each run, lift names along the line
    const f = {};
    for (const line of this.runLines) {
      runFrame(line.run, 1800, f);
      const [x, y] = this.toScreen(f.x + f.nx * 130, f.z + f.nz * 130);
      this._label(ctx, line.run.name, x, y, { size: 14, color: line.color === '#1d1f24' ? '#1d1f24' : line.color });
    }
    if (this.view.scale > this.minScale * 1.6) {
      for (const l of LIFTS) {
        const s = l.L * 0.45;
        const [x, y] = this.toScreen(l.x0 + l.tx * s - l.nx * 70, l.z0 + l.tz * s - l.nz * 70);
        this._label(ctx, l.name, x, y, { size: 11, color: LIFT_COLOR, weight: 700 });
      }
    }
  }

  _drawPlaces(ctx) {
    const sel = this.selected;
    const fr = this.opts.freeride;
    const zoomed = this.view.scale > this.minScale * 1.6;
    for (const p of this.places) {
      const [x, y] = this.toScreen(p.x, p.z);
      const on = p === sel;
      const r = on ? 12 : 9;
      if (p.kind === 'challenge') {
        this._icon(ctx, x, y, p.def, on ? 12 : 9.5, fr?.medal(p.def.id) ?? null, on);
        if (on || zoomed) this._label(ctx, p.name, x, y + r + 10, { size: on ? 13 : 11, weight: 700 });
        continue;
      }
      if (p.kind === 'spot') {
        const found = fr?.found.has(p.spot.id);
        ctx.beginPath();
        ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
        ctx.fillStyle = found ? '#1f8fd6' : 'rgba(23,50,79,0.45)';
        ctx.strokeStyle = on ? '#ffb020' : '#fff';
        ctx.lineWidth = on ? 3.5 : 2;
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = `900 ${on ? 12 : 10}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(found ? '⌖' : '?', x, y + 0.5);
        if (found && (on || zoomed)) this._label(ctx, p.name, x, y + r + 10, { size: on ? 13 : 11, weight: 700, color: '#1f5fd6' });
        continue;
      }
      ctx.beginPath();
      if (p.kind === 'summit') {
        ctx.moveTo(x, y - r * 1.2); ctx.lineTo(x + r, y + r * 0.7); ctx.lineTo(x - r, y + r * 0.7); ctx.closePath();
      } else if (p.kind === 'lift') {
        ctx.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
      } else {
        ctx.arc(x, y, r * 0.85, 0, Math.PI * 2);
      }
      ctx.fillStyle = p.kind === 'run' ? RUN_COLORS[p.run.id] : p.kind === 'village' ? '#7a4a2a' : p.kind === 'summit' ? '#17324f' : '#1f5fd6';
      ctx.strokeStyle = on ? '#ffb020' : '#fff';
      ctx.lineWidth = on ? 4 : 2.5;
      ctx.stroke();
      ctx.fill();
      if (p.kind === 'lift') {
        ctx.fillStyle = '#fff';
        ctx.font = `800 ${on ? 13 : 10}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(p.lift.kind === 'gondola' ? 'G' : 'C', x, y + 0.5);
      }
      const roomy = Math.min(this.canvas.clientWidth, this.canvas.clientHeight) > 560;
      const showName = on || (p.kind === 'lift' && roomy) || this.view.scale > this.minScale * 1.6;
      if (showName && p.kind !== 'run') this._label(ctx, p.name, x, p.kind === 'summit' ? y - r - 12 : y + r + 10, { size: on ? 13 : 11, weight: 700 });
    }
  }

  _hit(sx, sy) {
    let best = null, bd = 28;
    for (const p of this.places) {
      const [x, y] = this.toScreen(p.x, p.z);
      const d = Math.hypot(x - sx, y - sy);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  select(p) {
    this.selected = p;
    this._updateInfo();
    this._dirty = true;
  }

  _updateInfo() {
    const p = this.selected;
    if (!p) {
      this.infoName.textContent = this.opts.isTouch ? 'Tap a place to ride from there' : 'Click a place to ride from there';
      this.infoSub.textContent = 'Summit · runs · lift stations · villages · challenges';
      this.goBtn.classList.add('hidden');
      return;
    }
    if (p.kind === 'spot' && !this.opts.freeride?.found.has(p.spot.id)) {
      this.infoName.textContent = 'Secret spot';
      this.infoSub.textContent = `${p.spot.hint}. Ride there to find it.`;
      this.goBtn.classList.add('hidden');
      return;
    }
    this.infoName.textContent = p.name;
    this.infoSub.textContent = p.sub || (p.kind === 'summit' ? 'Top of the mountain' : '');
    if (p.kind === 'challenge') {
      const fr = this.opts.freeride;
      const m = fr?.medal(p.def.id);
      this.infoSub.textContent = `${p.sub} · ${m == null ? p.def.blurb : `${'★'.repeat(3 - m)}${'☆'.repeat(m)}`}`;
    }
    this.goBtn.classList.remove('hidden');
    this.goBtn.disabled = !this.canTravel;
    this.goBtn.textContent = this.canTravel ? (p.kind === 'challenge' ? 'Ride to the start' : 'Ride from here') : 'Free ride only';
  }

  travel() {
    const p = this.selected;
    if (!p || !this.canTravel) return;
    this.toggle(false);
    this.opts.onTravel?.(p);
  }

  _bindFullMap() {
    const c = this.canvas;
    const pts = new Map();
    let moved = 0;
    let pinch = null;
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      c.setPointerCapture?.(e.pointerId);
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      moved = 0;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), scale: this.view.scale };
      }
    });
    c.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
      p.x = e.offsetX; p.y = e.offsetY;
      if (pts.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy);
        this.view.cx -= dx / this.view.scale;
        this.view.cz -= dy / this.view.scale;
        this._clamp();
        this._dirty = true;
      } else if (pts.size === 2 && pinch) {
        moved = 99;
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const want = pinch.scale * (d / (pinch.d || 1));
        this.zoomAt(mx, my, want / this.view.scale);
        // pan with the midpoint too
        if (pinch.mx !== undefined) {
          this.view.cx -= (mx - pinch.mx) / this.view.scale;
          this.view.cz -= (my - pinch.my) / this.view.scale;
          this._clamp();
        }
        pinch.mx = mx; pinch.my = my;
      }
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size === 0 && moved < 8) this.select(this._hit(e.offsetX, e.offsetY));
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); pinch = null; });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    const btn = (id, fn) => document.getElementById(id)?.addEventListener('click', (e) => { e.preventDefault(); fn(); });
    btn('map-close', () => this.toggle(false));
    btn('map-zoom-in', () => this.zoomAt(c.clientWidth / 2, c.clientHeight / 2, 1.6));
    btn('map-zoom-out', () => this.zoomAt(c.clientWidth / 2, c.clientHeight / 2, 1 / 1.6));
    btn('map-me', () => {
      if (this.opts.race.mode === 'menu') { this._fit(); this._dirty = true; return; }
      this.view.scale = Math.max(this.view.scale, this.minScale * 3);
      this._center(this.opts.skier.position.x, this.opts.skier.position.z);
    });
    btn('map-go', () => this.travel());
    window.addEventListener('resize', () => {
      if (!this.open) return;
      const old = this.minScale;
      this._resize();
      const w = c.clientWidth, h = c.clientHeight;
      this.minScale = this._fitScale(w, h);
      this.view.scale *= this.minScale / (old || this.minScale);
      this._clamp();
    });
  }
}
