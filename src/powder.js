import * as THREE from 'three';
import { heightAt, normalAt } from './terrain.js';
import { snowUniforms, snowSettings } from './snow.js';

// Powder spray: CPU-simulated point sprites.
//  - grains: small, fast, heavy; the sheet of snow thrown off the edges
//  - puffs:  big, slow, light; the cloud of fine powder that hangs behind
// Emitted from the skis on turns/skids, in bursts on landings and crashes,
// and as a light constant plume from the tails at speed.

const VS = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute float aKind;
uniform float pxScale;
varying float vAlpha;
varying float vKind;
varying vec3 vRot; // cos, sin of the sprite's spin; atlas tile
void main() {
  // every particle gets its own puff shape and spin from its slot in the buffer
  float seed = fract(sin(float(gl_VertexID) * 12.9898) * 43758.5453);
  float ang = seed * 6.2831;
  vRot = vec3(cos(ang), sin(ang), floor(fract(seed * 7.13) * 4.0));
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = min(aSize * pxScale / max(-mv.z, 0.1), 256.0);
  // Sprites are flat discs: pull each one towards the camera by its radius so
  // it never slices through the snow it hangs over (hard straight edges along
  // berms and groove walls otherwise).
  mv.xyz += normalize(-mv.xyz) * min(aSize * 0.5, max(-mv.z - 0.3, 0.0));
  gl_Position = projectionMatrix * mv;
  // tiny sprites flicker; fade them instead of letting them alias
  vAlpha = aAlpha * smoothstep(0.6, 2.5, gl_PointSize);
  // with the camera right behind the skier, sprites at the lens read as big
  // discs: fade them out close up
  vAlpha *= smoothstep(0.6, 2.2, -mv.z);
  vKind = aKind;
}`;

const FS = /* glsl */ `
uniform vec3 sunView;
uniform vec3 litColor;
uniform vec3 shadeColor;
uniform sampler2D puffTex;
varying float vAlpha;
varying float vKind;
varying vec3 vRot;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  c.y = -c.y;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  // puffs: a wispy cloud shape from the atlas instead of a round disc
  // grains: the same shapes with a hard edge read as broken clumps of snow
  vec2 q = mat2(vRot.x, vRot.y, -vRot.y, vRot.x) * c * 0.5 + 0.5;
  vec2 tile = vec2(mod(vRot.z, 2.0), floor(vRot.z * 0.5)) * 0.5;
  float dens = texture2D(puffTex, tile + clamp(q, 0.02, 0.98) * 0.5).r;
  if (dens < 0.01) discard;
  // shade as a little sphere lit by the sun
  vec3 n = vec3(c, sqrt(1.0 - r2));
  float lit = clamp(dot(n, sunView) * 0.6 + 0.55, 0.0, 1.0);
  vec3 col = mix(shadeColor, litColor, lit);
  // backlit powder glows: fine snow scatters sunlight forwards, towards the camera
  float fwd = pow(max(-sunView.z, 0.0), 3.0) * (vKind > 0.5 ? 1.1 : 0.6);
  col += litColor * fwd;
  // thin edges of a cloud catch more light than its core
  col = mix(col, litColor * (1.0 + fwd), (1.0 - dens) * 0.25 * vKind);
  float soft = vKind > 0.5 ? dens * 1.6 : smoothstep(0.08, 0.3, dens);
  gl_FragColor = vec4(col, min(vAlpha * soft, 1.0));
}`;

// Four wispy powder-cloud shapes in a 2x2 atlas: lumpy value-noise blobs that
// fade out towards the edge of the sprite, so overlapping puffs read as one
// irregular cloud instead of a stack of round discs.
function makePuffAtlas(size = 128) {
  const half = size / 2;
  const data = new Uint8Array(size * size * 4);
  let a = 0x51f15e;
  const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  const P = 4;
  for (let t = 0; t < 4; t++) {
    const grids = [P, P * 2, P * 4].map((g) => Array.from({ length: g * g }, rnd));
    const noise = (u, v, g, grid) => {
      const x = u * g, y = v * g;
      const ix = Math.floor(x), iy = Math.floor(y);
      let fx = x - ix, fy = y - iy;
      fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
      const at = (i, j) => grid[((j % g) + g) % g * g + (((i % g) + g) % g)];
      return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
    };
    const ox = (t % 2) * half, oy = Math.floor(t / 2) * half;
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const u = x / half, v = y / half;
        const dx = u * 2 - 1, dy = v * 2 - 1;
        const r = Math.hypot(dx, dy);
        const big = noise(u, v, P, grids[0]);
        const fine = noise(u, v, P * 2, grids[1]) * 0.6 + noise(u, v, P * 4, grids[2]) * 0.4;
        // lumpy edge: the low-frequency noise pushes the rim in and out a lot,
        // the finer octaves tear the inside into wisps
        const edge = 0.35 + 0.65 * big;
        const fall = Math.min(1, Math.max(0, (edge - r) / (0.25 + 0.35 * edge)));
        const d = Math.min(1, fall * fall * (3 - 2 * fall) * (0.25 + 1.0 * fine * fine * 1.6));
        const i = ((oy + y) * size + ox + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = Math.round(d * 255);
        data[i + 3] = 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const SNOW_MAX_TIER = { tier: 'high' };
const _l = new THREE.Vector3();
const _r = new THREE.Vector3();
const _right = new THREE.Vector3();
const _n = new THREE.Vector3();
const _v = new THREE.Vector3();

export class PowderSpray {
  constructor(scene, skier, quality) {
    this.skier = skier;
    const N = (this.max = snowSettings(SNOW_MAX_TIER).powderMax);
    this.setQuality(quality);
    this.pos = new Float32Array(N * 3);
    this.vel = new Float32Array(N * 3);
    this.life = new Float32Array(N);    // seconds left
    this.maxLife = new Float32Array(N);
    this.size0 = new Float32Array(N);
    this.size1 = new Float32Array(N);
    this.alpha0 = new Float32Array(N);
    this.drag = new Float32Array(N);
    this.ground = new Float32Array(N * 4); // ground plane: h0, x0, z0 (+ slopes below)
    this.gp = { h: 0, x: 0, z: 0, sx: 0, sz: 0 };
    this.slope = new Float32Array(N * 2);
    this.kind = new Float32Array(N);
    this.next = 0;
    this.carry = 0;
    this.carryPuff = 0;

    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(new Float32Array(N), 1).setUsage(THREE.DynamicDrawUsage);
    this.aAlpha = new THREE.BufferAttribute(new Float32Array(N), 1).setUsage(THREE.DynamicDrawUsage);
    this.aKind = new THREE.BufferAttribute(this.kind, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('aSize', this.aSize);
    g.setAttribute('aAlpha', this.aAlpha);
    g.setAttribute('aKind', this.aKind);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VS,
      fragmentShader: FS,
      uniforms: {
        pxScale: { value: 800 },
        sunView: { value: new THREE.Vector3(0, 1, 0) },
        litColor: { value: new THREE.Color(1.0, 0.99, 0.97) },
        shadeColor: { value: new THREE.Color(0.68, 0.76, 0.88) },
        puffTex: { value: makePuffAtlas() },
      },
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    scene.add(this.points);

    skier.on('land', ({ impact }) => this.burst(Math.min(1, impact / 10)));
    skier.on('crash', () => this.burst(1.2));
  }

  // Buffers are sized for the top tier; lower tiers emit fewer particles, so the
  // amount can follow adaptive quality while playing.
  setQuality(quality) {
    const cfg = snowSettings(quality);
    this.rate = cfg.powderRate;
  }

  // one particle
  emit(x, y, z, vx, vy, vz, life, s0, s1, a, drag, kind) {
    const i = this.next;
    this.next = (i + 1) % this.max;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = this.maxLife[i] = life;
    this.size0[i] = s0; this.size1[i] = s1; this.alpha0[i] = a;
    this.drag[i] = drag;
    this.kind[i] = kind;
    // local ground plane near the skier (cheap collision)
    const gp = this.gp;
    this.ground[i * 4] = gp.h; this.ground[i * 4 + 1] = gp.x; this.ground[i * 4 + 2] = gp.z;
    this.slope[i * 2] = gp.sx; this.slope[i * 2 + 1] = gp.sz;
  }

  setGround(x, z) {
    normalAt(x, z, _n);
    const gp = this.gp;
    gp.h = heightAt(x, z); gp.x = x; gp.z = z;
    gp.sx = -_n.x / _n.y; gp.sz = -_n.z / _n.y;
  }

  burst(k) {
    const s = this.skier;
    const p = s.position;
    const v = s.velocity;
    this.setGround(p.x, p.z);
    const grains = Math.round((60 + 160 * k) * this.rate);
    for (let i = 0; i < grains; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (1.5 + Math.random() * 4) * (0.5 + k);
      this.emit(p.x + Math.cos(a) * 0.3, p.y + 0.05, p.z + Math.sin(a) * 0.3,
        v.x * 0.45 + Math.cos(a) * sp, 1.5 + Math.random() * 3.5 * (0.4 + k), v.z * 0.45 + Math.sin(a) * sp,
        0.8 + Math.random() * 0.7, 0.04 + Math.random() * 0.05, 0.08, 0.95, 1.6, 0);
    }
    const puffs = Math.round((10 + 30 * k) * this.rate);
    for (let i = 0; i < puffs; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = Math.random() * 2.5 * (0.5 + k);
      this.emit(p.x + Math.cos(a) * 0.5, p.y + 0.2, p.z + Math.sin(a) * 0.5,
        v.x * 0.35 + Math.cos(a) * sp, 0.6 + Math.random() * 1.6, v.z * 0.35 + Math.sin(a) * sp,
        1.6 + Math.random() * 1.6, 0.5 + Math.random() * 0.5, 2.2 + Math.random() * 1.6 * (0.5 + k), 0.4, 2.4, 1);
    }
  }

  update(dt, camera, renderer) {
    const s = this.skier;
    const p = s.position;
    const v = s.velocity;
    this.setGround(p.x, p.z);

    if (s.onSnow && !s.crashed && s.speed > 1.5) {
      s.skiPoints(_l, _r);
      _right.crossVectors(s.heading, s.up).normalize();
      const vl = v.dot(_right);
      // snow goes the way the skis slide, i.e. to the outside of the turn
      const dir = Math.abs(vl) > 0.4 ? Math.sign(vl) : Math.sign(s.yawRate || 1);
      const edge = Math.abs(s.edge);
      const spray = s.speed * (1.1 * s.skid + 0.8 * edge * Math.sqrt(edge) + 0.03);
      this.carry += spray * 40 * this.rate * dt;
      while (this.carry >= 1) {
        this.carry -= 1;
        const src = Math.random() < 0.5 ? _l : _r;
        const back = 0.2 + Math.random() * 0.7; // along the ski towards the tail
        const out = (2.5 + s.speed * (0.22 + 0.3 * s.skid)) * (0.4 + Math.random() * 0.8);
        _v.copy(v).multiplyScalar(0.55 + Math.random() * 0.2)
          .addScaledVector(_right, dir * out)
          .addScaledVector(s.up, 1.5 + Math.random() * (2.5 + 3 * edge));
        this.emit(src.x - s.heading.x * back, src.y + 0.04, src.z - s.heading.z * back,
          _v.x + (Math.random() - 0.5), _v.y, _v.z + (Math.random() - 0.5),
          0.6 + Math.random() * 0.7, 0.05 + Math.random() * 0.08, 0.12, 0.95, 1.4, 0);
      }
      // bow wave: the shins and ski tips plough through the powder and throw a
      // constant fan of snow up and out to both sides, even running straight
      this.carryBow = (this.carryBow || 0) + s.speed * 9 * this.rate * dt;
      while (this.carryBow >= 1) {
        this.carryBow -= 1;
        const left = Math.random() < 0.5;
        const src = left ? _l : _r;
        const side = left ? -1 : 1;
        const fwd = Math.random() * 0.5;
        _v.copy(v).multiplyScalar(0.7 + Math.random() * 0.2)
          .addScaledVector(_right, side * (0.8 + Math.random() * 1.4 + s.speed * 0.05))
          .addScaledVector(s.up, 1.4 + Math.random() * 2.2 + s.speed * 0.04);
        this.emit(src.x + s.heading.x * fwd + _right.x * side * 0.12, src.y + 0.12, src.z + s.heading.z * fwd + _right.z * side * 0.12,
          _v.x + (Math.random() - 0.5) * 0.6, _v.y, _v.z + (Math.random() - 0.5) * 0.6,
          0.5 + Math.random() * 0.5, 0.05 + Math.random() * 0.07, 0.12, 0.9, 1.8, 0);
        // some of it breaks up into a fine cloud
        if (Math.random() < 0.15) {
          this.emit(src.x, src.y + 0.25, src.z, v.x * 0.5 + _right.x * side, 0.5 + Math.random(), v.z * 0.5 + _right.z * side,
            1.2 + Math.random(), 0.3 + Math.random() * 0.3, 1.4 + Math.random() * 1.2, 0.35, 2.8, 1);
        }
      }
      // fine powder cloud: a little all the time at speed, a lot in hard turns
      this.carryPuff += (s.speed * 0.35 + spray * 2.2) * this.rate * dt;
      while (this.carryPuff >= 1) {
        this.carryPuff -= 1;
        const src = Math.random() < 0.5 ? _l : _r;
        _v.copy(v).multiplyScalar(0.35 + Math.random() * 0.2).addScaledVector(_right, dir * Math.random() * 2.5);
        this.emit(src.x - s.heading.x * 0.6, src.y + 0.1, src.z - s.heading.z * 0.6,
          _v.x, 0.4 + Math.random() * 1.2, _v.z,
          1.4 + Math.random() * 1.4, 0.35 + Math.random() * 0.3, 1.8 + Math.random() * 1.8, 0.5, 2.6, 1);
      }
    } else if (s.crashed && p.y - heightAt(p.x, p.z) < 0.5 && s.velocity.lengthSq() > 1) {
      this.carryPuff += 30 * dt;
      while (this.carryPuff >= 1) {
        this.carryPuff -= 1;
        this.emit(p.x, p.y + 0.2, p.z, v.x * 0.4 + (Math.random() - 0.5) * 2, 0.5 + Math.random() * 2, v.z * 0.4 + (Math.random() - 0.5) * 2,
          1.5 + Math.random(), 0.5, 2.2, 0.4, 2.4, 1);
      }
    }

    // simulate
    const N = this.max;
    const P = this.pos, V = this.vel;
    const size = this.aSize.array, alpha = this.aAlpha.array;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) { alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      V[i * 3] *= k; V[i * 3 + 2] *= k;
      V[i * 3 + 1] = V[i * 3 + 1] * k - 9.81 * dt * (this.kind[i] > 0.5 ? 0.12 : 1);
      P[i * 3] += V[i * 3] * dt;
      P[i * 3 + 1] += V[i * 3 + 1] * dt;
      P[i * 3 + 2] += V[i * 3 + 2] * dt;
      const g = this.ground[i * 4] + this.slope[i * 2] * (P[i * 3] - this.ground[i * 4 + 1]) +
        this.slope[i * 2 + 1] * (P[i * 3 + 2] - this.ground[i * 4 + 2]);
      if (P[i * 3 + 1] < g) {
        // settles into the snow
        P[i * 3 + 1] = g;
        V[i * 3] *= 0.3; V[i * 3 + 1] = 0; V[i * 3 + 2] *= 0.3;
        // grains vanish into the snow; settled cloud thins out quickly
        this.life[i] = Math.min(this.life[i], this.kind[i] < 0.5 ? 0.15 : 0.6);
      }
      const t = 1 - this.life[i] / this.maxLife[i]; // 0 → 1
      size[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * Math.sqrt(t);
      const fadeIn = Math.min(1, t * 8);
      alpha[i] = this.alpha0[i] * fadeIn * (1 - t) * (1 - t * 0.3);
    }
    this.aPos.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aKind.needsUpdate = true;

    const h = renderer.getDrawingBufferSize(_v).y;
    this.mat.uniforms.pxScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    this.mat.uniforms.sunView.value.copy(snowUniforms.sunDir.value).transformDirection(camera.matrixWorldInverse);
  }
}
