import * as THREE from 'three';
import { baseHeight, CHUNK_SIZE } from './terrain.js';
import { snowUniforms, createSnowMaterial, snowSettings } from './snow.js';

// Deformable snow.
//
// 1. A trail map (render target) covers a square window that follows the
//    player. Every frame each ski stamps a capsule from where it was to where
//    it is now: a groove (R), the snow it pushes up at the sides (G) and the
//    packed snow it leaves (B). Stamps use MAX blending, so tracks never
//    erase each other. When the player has moved far enough the window is
//    re-centred by copying the old map with a whole-texel offset.
// 2. A dense mesh patch around the player sits exactly on the coarse terrain
//    surface and sinks into the tracks in its vertex shader. The coarse
//    terrain is cut away under it, so the edges line up with no cracks.
// 3. Every snow material (terrain, kickers, patch) reads the trail map for
//    groove normals and colour, so tracks stay visible beyond the patch.

const MAX_STAMPS = 96;

const STAMP_VS = /* glsl */ `
attribute vec4 seg;      // a.xy, b.xy (relative to the trail centre)
attribute vec4 params;   // half width, depth, berm, packed
varying vec2 vP;
varying vec4 vSeg;
varying vec4 vParams;
uniform float halfSize;
void main() {
  vP = position.xy;
  vSeg = seg;
  vParams = params;
  gl_Position = vec4(position.xy / halfSize, 0.0, 1.0);
}`;

const STAMP_FS = /* glsl */ `
varying vec2 vP;
varying vec4 vSeg;
varying vec4 vParams;
void main() {
  vec2 a = vSeg.xy, b = vSeg.zw;
  vec2 ab = b - a;
  float len = length(ab);
  float tu = dot(vP - a, ab) / max(dot(ab, ab), 1e-6);
  float t = clamp(tu, 0.0, 1.0);
  float x = length(vP - a - ab * t) / vParams.x; // 1 = groove wall
  float depth = vParams.y * (1.0 - smoothstep(0.3, 1.05, x)); // wide enough walls for the patch mesh to resolve without stair-stepping
  float berm = vParams.z * smoothstep(0.8, 1.3, x) * (1.0 - smoothstep(1.4, 2.4, x));
  // Berms only along the sides of a moving segment: the round end caps would
  // otherwise pile snow into the next segment's groove every frame (a ladder
  // of ridges). Single-point stamps (landings) keep their round rim.
  float over = max(-tu, tu - 1.0) * len;
  berm *= mix(1.0, 1.0 - smoothstep(0.0, vParams.x * 1.3, over), smoothstep(0.01, 0.06, len));
  float packed = vParams.w * (1.0 - smoothstep(0.85, 1.1, x));
  if (depth + berm + packed <= 0.0) discard;
  gl_FragColor = vec4(depth, berm, packed, 1.0);
}`;

const COPY_FS = /* glsl */ `
uniform sampler2D src;
uniform vec2 offset;
varying vec2 vUv;
void main() {
  vec2 uv = vUv + offset;
  gl_FragColor = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec4(0.0) : texture2D(src, uv);
}`;

const _l = new THREE.Vector3();
const _r = new THREE.Vector3();

export class SnowTrails {
  constructor(renderer, scene, skier, quality) {
    this.renderer = renderer;
    this.skier = skier;
    const cfg = snowSettings(quality);
    this.res = cfg.trailRes;
    this.size = cfg.trailSize;
    this.texel = this.size / this.res;

    const rtOpts = {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    };
    this.targets = [
      new THREE.WebGLRenderTarget(this.res, this.res, rtOpts),
      new THREE.WebGLRenderTarget(this.res, this.res, rtOpts),
    ];
    this.current = 0;
    this.center = new THREE.Vector2(NaN, NaN);

    // stamp batch
    this.stampCount = 0;
    const g = new THREE.BufferGeometry();
    this.stampPos = new THREE.BufferAttribute(new Float32Array(MAX_STAMPS * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.stampSeg = new THREE.BufferAttribute(new Float32Array(MAX_STAMPS * 4 * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.stampParams = new THREE.BufferAttribute(new Float32Array(MAX_STAMPS * 4 * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.stampPos);
    g.setAttribute('seg', this.stampSeg);
    g.setAttribute('params', this.stampParams);
    const idx = [];
    for (let i = 0; i < MAX_STAMPS; i++) { const o = i * 4; idx.push(o, o + 1, o + 2, o, o + 2, o + 3); }
    g.setIndex(idx);
    this.stampGeo = g;
    this.stampMat = new THREE.ShaderMaterial({
      vertexShader: STAMP_VS,
      fragmentShader: STAMP_FS,
      uniforms: { halfSize: { value: this.size / 2 } },
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
    });
    this.stampMesh = new THREE.Mesh(g, this.stampMat);
    this.stampMesh.frustumCulled = false;
    this.stampScene = new THREE.Scene();
    this.stampScene.add(this.stampMesh);
    this.cam = new THREE.Camera();

    this.copyMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: COPY_FS,
      uniforms: { src: { value: null }, offset: { value: new THREE.Vector2() } },
      depthTest: false,
      depthWrite: false,
    });
    this.copyScene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
    quad.frustumCulled = false;
    this.copyScene.add(quad);

    snowUniforms.trailSize.value = this.size;
    snowUniforms.trailTexel.value = this.texel;

    // previous ski points (null = lift the pen)
    this.prevL = null;
    this.prevR = null;
    this.pathL = { p: new Float32Array(4), n: 0 };
    this.pathR = { p: new Float32Array(4), n: 0 };
    this.pathC = { p: new Float32Array(4), n: 0 };
    this.sink = 0;

    skier.on('land', ({ impact }) => this.onLand(impact));
    skier.on('jump', () => this.lift());
    skier.on('respawn', () => this.lift());

    // ---- deformable patch ----
    this.step = CHUNK_SIZE / quality.chunkSegments;
    this.cells = Math.max(4, Math.round(cfg.patchSize / this.step));
    this.patchSize = this.cells * this.step;
    const n = this.cells + 2;
    this.coarseN = n;
    this.coarseData = new Float32Array(n * n * 4);
    this.coarseTex = new THREE.DataTexture(this.coarseData, n, n, THREE.RGBAFormat, THREE.FloatType);
    this.coarseTex.minFilter = this.coarseTex.magFilter = THREE.NearestFilter;
    this.coarseCache = new Map();
    snowUniforms.coarseTex.value = this.coarseTex;
    snowUniforms.coarseStep.value = this.step;
    snowUniforms.patchSize.value = this.patchSize;
    const segs = Math.min(512, Math.round(this.cells * cfg.patchSubdiv * (this.step / 2)));
    snowUniforms.patchSpacing.value = this.patchSize / segs;
    const pg = new THREE.PlaneGeometry(this.patchSize, this.patchSize, segs, segs);
    pg.rotateX(-Math.PI / 2);
    pg.translate(this.patchSize / 2, 0, this.patchSize / 2);
    this.patch = new THREE.Mesh(pg, createSnowMaterial({ patch: true }));
    this.patch.frustumCulled = false;
    this.patch.receiveShadow = true;
    this.patch.visible = false;
    scene.add(this.patch);
    this.patchI = NaN;
    this.patchJ = NaN;
  }

  // Other riders (npcs.js) cut tracks too: skis and a shallower trench.
  addRider(skier) {
    (this.riders ||= []).push({ skier, L: { p: new Float32Array(4), n: 0 }, R: { p: new Float32Array(4), n: 0 }, C: { p: new Float32Array(4), n: 0 } });
    skier.on('respawn', () => this._liftRider(skier));
    skier.on('jump', () => this._liftRider(skier));
  }

  removeRider(skier) {
    if (this.riders) this.riders = this.riders.filter((r) => r.skier !== skier);
  }

  _liftRider(skier) {
    const r = this.riders?.find((x) => x.skier === skier);
    if (r) r.L.n = r.R.n = r.C.n = 0;
  }

  stampRiders() {
    if (!this.riders) return;
    const cx = this.center.x, cz = this.center.y, lim = this.size * 0.45;
    for (const r of this.riders) {
      const s = r.skier;
      const p = s.position;
      if (!s.root.visible || !s.onSnow || s.crashed || Math.abs(p.x - cx) > lim || Math.abs(p.z - cz) > lim) {
        r.L.n = r.R.n = r.C.n = 0;
        continue;
      }
      s.skiPoints(_l, _r);
      const halfW = 0.1 + s.skid * 0.5;
      const groove = 0.75 * (1 - 0.4 * s.skid);
      this.curveStamp(r.L, _l.x, _l.z, halfW, groove, 0.85, 0.6 + 0.4 * s.skid);
      this.curveStamp(r.R, _r.x, _r.z, halfW, groove, 0.85, 0.6 + 0.4 * s.skid);
      this.curveStamp(r.C, (_l.x + _r.x) / 2, (_l.z + _r.z) / 2, 0.32 + halfW * 0.5, 0.45, 1, 0.45);
    }
  }

  lift() {
    this.prevL = this.prevR = null;
    this.pathL.n = this.pathR.n = this.pathC.n = 0;
  }

  // Stamps a smooth (C1) curve instead of straight per-frame segments: from the
  // midpoint of the last two points to the midpoint of the newest two, bent
  // through the middle point (Chaikin). Straight segments meet at small angles,
  // and a low sun shows every one of those kinks on a deep groove wall.
  curveStamp(path, x, z, halfW, depth, berm, packed) {
    const p = path.p;
    if (path.n === 0) { p[0] = p[2] = x; p[1] = p[3] = z; path.n = 1; return; }
    if (Math.hypot(x - p[2], z - p[3]) < 0.02) return; // standing still
    const ax = (p[0] + p[2]) / 2, az = (p[1] + p[3]) / 2;
    const cx = p[2], cz = p[3];
    const bx = (p[2] + x) / 2, bz = (p[3] + z) / 2;
    const N = 4;
    let lx = ax, lz = az;
    for (let i = 1; i <= N; i++) {
      const t = i / N, u = 1 - t;
      const qx = u * u * ax + 2 * u * t * cx + t * t * bx;
      const qz = u * u * az + 2 * u * t * cz + t * t * bz;
      this.stamp(lx, lz, qx, qz, halfW, depth, berm, packed);
      lx = qx; lz = qz;
    }
    p[0] = p[2]; p[1] = p[3]; p[2] = x; p[3] = z;
  }

  // ---- trail map window ----
  recenter(px, pz, vx, vz) {
    // keep more of the window behind the skier (where the tracks are)
    const hv = Math.hypot(vx, vz);
    const back = this.size * 0.22;
    const dx = hv > 1 ? (-vx / hv) * back : 0;
    const dz = hv > 1 ? (-vz / hv) * back : back;
    const tx = Math.round((px + dx) / this.texel) * this.texel;
    const tz = Math.round((pz + dz) / this.texel) * this.texel;
    const c = this.center;
    const r = this.renderer;
    if (Number.isNaN(c.x) || Math.abs(tx - c.x) > this.size * 0.45 || Math.abs(tz - c.y) > this.size * 0.45) {
      // too far (first frame, respawn somewhere else): start clean
      c.set(tx, tz);
      for (const t of this.targets) { r.setRenderTarget(t); r.setClearColor(0x000000, 0); r.clear(true, false, false); }
      r.setRenderTarget(null);
    } else if (Math.abs(tx - c.x) > this.size * 0.08 || Math.abs(tz - c.y) > this.size * 0.08) {
      const src = this.targets[this.current];
      const dst = this.targets[1 - this.current];
      this.copyMat.uniforms.src.value = src.texture;
      this.copyMat.uniforms.offset.value.set((tx - c.x) / this.size, (tz - c.y) / this.size);
      r.setRenderTarget(dst);
      r.render(this.copyScene, this.cam);
      r.setRenderTarget(null);
      this.current = 1 - this.current;
      c.set(tx, tz);
    }
    snowUniforms.trailCenter.value.copy(c);
    snowUniforms.trailMap.value = this.targets[this.current].texture;
  }

  // world XZ capsule from a to b
  stamp(ax, az, bx, bz, halfW, depth, berm, packed) {
    if (this.stampCount >= MAX_STAMPS) return;
    const i = this.stampCount++;
    const cx = this.center.x, cz = this.center.y;
    ax -= cx; az -= cz; bx -= cx; bz -= cz;
    const reach = halfW * 2.4;
    let ux = bx - ax, uz = bz - az;
    const len = Math.hypot(ux, uz);
    if (len > 1e-5) { ux /= len; uz /= len; } else { ux = 1; uz = 0; }
    const nx = -uz, nz = ux;
    const sx = ax - ux * reach, sz = az - uz * reach;
    const ex = bx + ux * reach, ez = bz + uz * reach;
    const p = this.stampPos.array;
    const corners = [
      sx - nx * reach, sz - nz * reach,
      ex - nx * reach, ez - nz * reach,
      ex + nx * reach, ez + nz * reach,
      sx + nx * reach, sz + nz * reach,
    ];
    for (let k = 0; k < 4; k++) {
      p[(i * 4 + k) * 3] = corners[k * 2];
      p[(i * 4 + k) * 3 + 1] = corners[k * 2 + 1];
      p[(i * 4 + k) * 3 + 2] = 0;
      this.stampSeg.array.set([ax, az, bx, bz], (i * 4 + k) * 4);
      this.stampParams.array.set([halfW, depth, berm, packed], (i * 4 + k) * 4);
    }
  }

  onLand(impact) {
    const s = this.skier;
    s.skiPoints(_l, _r);
    const k = Math.min(1, impact / 12);
    const w = 0.3 + 0.45 * k;
    // both skis punch into the powder, plus a body-wide crater on big hits
    this.stamp(_l.x, _l.z, _l.x - s.heading.x * 0.5, _l.z - s.heading.z * 0.5, w * 0.6, 1, 1, 0.6);
    this.stamp(_r.x, _r.z, _r.x - s.heading.x * 0.5, _r.z - s.heading.z * 0.5, w * 0.6, 1, 1, 0.6);
    // landing compresses a crater around the skis; big hits leave a body-sized hole
    this.stamp(s.position.x, s.position.z, s.position.x - s.heading.x * 0.6, s.position.z - s.heading.z * 0.6, w * 1.2, 0.5 + 0.4 * k, 1, 0.5);
    if (k > 0.45) this.stamp(s.position.x, s.position.z, s.position.x, s.position.z, w * 1.8, 0.7 * k, 1, 0.4);
    this.lift();
  }

  update(dt) {
    const s = this.skier;
    const p = s.position;
    this.recenter(p.x, p.z, s.velocity.x, s.velocity.z);

    let groove = 0;
    s.powderDrag = 0;
    if (s.crashed) {
      // tumbling body ploughs a wide, messy furrow while it touches the snow
      this.lift();
      if (p.y - baseHeight(p.x, p.z) < 0.6 && s.velocity.lengthSq() > 0.5) {
        const last = this._crashPt;
        if (last) this.stamp(last.x, last.y, p.x, p.z, 0.55, 0.85, 1, 0.5);
        (this._crashPt ||= new THREE.Vector2()).set(p.x, p.z);
      } else this._crashPt = null;
    } else {
      this._crashPt = null;
      if (s.onSnow) {
        s.skiPoints(_l, _r);
        const edge = Math.abs(s.edge);
        const skid = s.skid;
        // Deep powder: each ski cuts its own slot (narrow when carving, a wide
        // smear when skidding) and the boots and shins plough one shared trench
        // between them, throwing the snow up into berms at the sides.
        // (smoothed: per-frame jumps leave visible steps along the walls)
        const sm = this.smooth ||= { halfW: 0.1, groove: 0.7, berm: 0.75, packed: 0.6 };
        const kS = 1 - Math.exp(-10 * dt);
        sm.halfW += (0.1 + skid * 0.55 - sm.halfW) * kS;
        sm.groove += ((0.7 + 0.3 * edge) * (1 - 0.45 * skid) - sm.groove) * kS;
        sm.berm += (0.75 + 0.25 * edge + 0.3 * skid - sm.berm) * kS;
        sm.packed += (0.6 + 0.4 * skid - sm.packed) * kS;
        const { halfW, berm, packed } = sm;
        groove = sm.groove;
        // slower = sinks deeper (no speed to plane on top of the powder)
        const sinkK = 1 - 0.35 * Math.min(1, s.speed / 25);
        // ski spacing moves with the legs; smooth it so the trench walls stay straight
        sm.span = (sm.span ?? 0.3) + (Math.hypot(_l.x - _r.x, _l.z - _r.z) - (sm.span ?? 0.3)) * (1 - Math.exp(-4 * dt));
        const trenchW = sm.span * 0.5 + 0.16 + (halfW - 0.1) * 0.7;
        const trenchD = 0.62 * sinkK * (1 - 0.3 * (halfW - 0.1) / 0.55);
        this.curveStamp(this.pathL, _l.x, _l.z, halfW, groove, berm, packed);
        this.curveStamp(this.pathR, _r.x, _r.z, halfW, groove, berm, packed);
        this.curveStamp(this.pathC, (_l.x + _r.x) / 2, (_l.z + _r.z) / 2, trenchW, trenchD, 1, packed * 0.7);
        this.prevL = true;
        groove *= sinkK;
        // ploughing costs speed, more so when the skis are sideways
        s.powderDrag = 0.045 + 0.3 * skid;
      } else if (s.airborne) {
        this.lift();
      }
    }

    this.stampRiders();
    if (this.stampCount) {
      this.stampPos.needsUpdate = true;
      this.stampSeg.needsUpdate = true;
      this.stampParams.needsUpdate = true;
      this.stampGeo.setDrawRange(0, this.stampCount * 6);
      const r = this.renderer;
      const auto = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(this.targets[this.current]);
      r.render(this.stampScene, this.cam);
      r.setRenderTarget(null);
      r.autoClear = auto;
      this.stampCount = 0;
    }

    // skis ride down in their own grooves instead of floating on top
    const targetSink = Math.min(0.3, groove * snowUniforms.trailDepth.value * 0.8);
    this.sink += (targetSink - this.sink) * (1 - Math.exp(-12 * dt));
    s.root.position.y -= this.sink;

    this.updatePatch(p.x, p.z, s.velocity.x, s.velocity.z);
  }

  // ---- deformable patch ----
  coarsePoint(i, j) {
    const key = i * 100003 + j;
    let v = this.coarseCache.get(key);
    if (!v) {
      const x = i * this.step;
      const z = j * this.step;
      // must match Terrain.buildChunk: baseHeight + central differences over one grid step
      const e = this.step;
      const h = baseHeight(x, z);
      const hx = baseHeight(x + e, z) - baseHeight(x - e, z);
      const hz = baseHeight(x, z + e) - baseHeight(x, z - e);
      const l = Math.hypot(hx, 2 * e, hz);
      v = [-hx / l, 2 * e / l, -hz / l, h];
      if (this.coarseCache.size > 40000) this.coarseCache.clear();
      this.coarseCache.set(key, v);
    }
    return v;
  }

  updatePatch(px, pz, vx, vz) {
    // centred a little behind the skier, where the camera looks at the tracks
    const hv = Math.hypot(vx, vz);
    const back = this.patchSize * 0.18;
    const cx = px - (hv > 1 ? (vx / hv) * back : 0);
    const cz = pz - (hv > 1 ? (vz / hv) * back : -back);
    const i0 = Math.floor((cx - this.patchSize / 2) / this.step);
    const j0 = Math.floor((cz - this.patchSize / 2) / this.step);
    if (i0 !== this.patchI || j0 !== this.patchJ) {
      this.patchI = i0;
      this.patchJ = j0;
      const n = this.coarseN;
      const d = this.coarseData;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const v = this.coarsePoint(i0 + i, j0 + j);
          d.set(v, (j * n + i) * 4);
        }
      }
      this.coarseTex.needsUpdate = true;
      const ox = i0 * this.step;
      const oz = j0 * this.step;
      snowUniforms.patchOrigin.value.set(ox, oz);
      const e = 0.01;
      snowUniforms.holeMin.value.set(ox + e, oz + e);
      snowUniforms.holeMax.value.set(ox + this.patchSize - e, oz + this.patchSize - e);
      this.patch.visible = true;
    }
  }
}
