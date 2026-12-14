import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createNoise2D, fbm, mulberry32 } from './noise.js';
import { createSnowMaterial } from './snow.js';

// World convention: downhill is -Z. Heights fall as z gets more negative.

const noiseA = createNoise2D(1337);
const noiseB = createNoise2D(4242);

export const CHUNK_SIZE = 96;

// Centre line of the tree-free run. Winds left and right as you go down.
export function pathX(z) {
  return 70 * Math.sin(z * 0.0035) + 25 * Math.sin(z * 0.0091 + 1.3);
}
export function pathSlope(z) {
  return 70 * 0.0035 * Math.cos(z * 0.0035) + 25 * 0.0091 * Math.cos(z * 0.0091 + 1.3);
}

// Terrain without kickers (the snow surface).
export function baseHeight(x, z) {
  const dx = x - pathX(z);
  const w = Math.max(0, Math.abs(dx) - 25);
  const walls = 0.004 * w * w + 0.12 * w;
  const fall = 0.34 * z + 14 * Math.sin(z * 0.0045);
  const rolling = 9 * fbm(noiseA, x * 0.006, z * 0.006, 4);
  const bumps = 0.8 * fbm(noiseB, x * 0.035, z * 0.035, 3);
  return fall + walls + rolling + bumps;
}

// ---- Kickers (jump ramps) placed along the run ----
const KICK_FIRST = -260;
const KICK_SPACING = 240;
const KICK_LEN = 12;     // run-up length (m)
const KICK_H = 2.4;      // lip height (m)
const KICK_HALF_W = 3.5; // flat top half width
const KICK_FADE = 1.2;   // side falloff
const KICK_DROP = 1.0;   // length of the drop behind the lip

// Depths of the kicker lips between z0 (uphill) and z1 (downhill), for courses.
export function kickerZs(z0, z1) {
  const out = [];
  const kMin = Math.max(0, Math.ceil((KICK_FIRST - z0) / KICK_SPACING));
  const kMax = Math.floor((KICK_FIRST - z1) / KICK_SPACING);
  for (let k = kMin; k <= kMax; k++) out.push(KICK_FIRST - k * KICK_SPACING);
  return out;
}

const kickCache = new Map();
function kicker(k) {
  let kk = kickCache.get(k);
  if (!kk) {
    const z = KICK_FIRST - k * KICK_SPACING;
    const x = pathX(z);
    const slope = pathSlope(z);
    const len = Math.hypot(slope, 1);
    // t points uphill along the run, n is lateral
    kk = { x, z, tx: slope / len, tz: 1 / len, nx: 1 / len, nz: -slope / len };
    kickCache.set(k, kk);
  }
  return kk;
}

function kickerProfile(s, u) {
  const au = Math.abs(u);
  if (au > KICK_HALF_W + KICK_FADE) return 0;
  let h;
  if (s >= 0 && s <= KICK_LEN) {
    const t = (KICK_LEN - s) / KICK_LEN;
    h = KICK_H * t * t;
  } else if (s < 0 && s > -KICK_DROP) {
    h = KICK_H * (1 + s / KICK_DROP);
  } else return 0;
  if (au > KICK_HALF_W) {
    const f = 1 - (au - KICK_HALF_W) / KICK_FADE;
    h *= f * f * (3 - 2 * f);
  }
  return h;
}

function kickerHeight(x, z) {
  const k = Math.round((KICK_FIRST - z) / KICK_SPACING);
  if (k < 0) return 0;
  const kk = kicker(k);
  const rx = x - kk.x;
  const rz = z - kk.z;
  const s = rx * kk.tx + rz * kk.tz;
  if (s < -KICK_DROP || s > KICK_LEN) return 0;
  const u = rx * kk.nx + rz * kk.nz;
  return kickerProfile(s, u);
}

// Height used by physics: snow + kickers.
export function heightAt(x, z) {
  return baseHeight(x, z) + kickerHeight(x, z);
}

const EPS = 0.35;
export function normalAt(x, z, out = new THREE.Vector3()) {
  const hx = heightAt(x + EPS, z) - heightAt(x - EPS, z);
  const hz = heightAt(x, z + EPS) - heightAt(x, z - EPS);
  return out.set(-hx, 2 * EPS, -hz).normalize();
}
function baseNormal(x, z, out) {
  const e = 1;
  const hx = baseHeight(x + e, z) - baseHeight(x - e, z);
  const hz = baseHeight(x, z + e) - baseHeight(x, z - e);
  return out.set(-hx, 2 * e, -hz).normalize();
}

// ---- Trees ----
function buildTreeGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6);
  trunk.translate(0, 1.1, 0);
  paint(trunk, () => [0.27, 0.18, 0.12]);
  parts.push(trunk);
  const tiers = [
    { r: 2.2, h: 3.4, y: 1.4 },
    { r: 1.7, h: 2.9, y: 3.2 },
    { r: 1.1, h: 2.4, y: 4.8 },
  ];
  for (const t of tiers) {
    const cone = new THREE.ConeGeometry(t.r, t.h, 8, 1);
    cone.translate(0, t.y + t.h / 2, 0);
    paint(cone, (x, y, z) => {
      const snowy = Math.sin(x * 5.1 + z * 3.7) + Math.sin(z * 6.3 - x * 2.1) + (y - t.y) / t.h;
      return snowy > 0.9 ? [0.9, 0.94, 0.98] : [0.12, 0.27 + 0.05 * Math.sin(x * 9), 0.18];
    });
    parts.push(cone.toNonIndexed());
  }
  const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  g.computeVertexNormals();
  return g;
}
function paint(geo, fn) {
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = fn(pos.getX(i), pos.getY(i), pos.getZ(i));
    col.set(c, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

// ---- Kicker mesh ----
function buildKickerMesh(k, material) {
  const kk = kicker(k);
  const sSteps = 26;
  const uSteps = 20;
  const sMin = -KICK_DROP;
  const uMax = KICK_HALF_W + KICK_FADE;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= sSteps; i++) {
    // denser near the lip
    const a = i / sSteps;
    const s = i === 0 ? sMin : i === 1 ? -0.001 : (a * a) * KICK_LEN;
    for (let j = 0; j <= uSteps; j++) {
      const u = -uMax + (2 * uMax * j) / uSteps;
      const x = kk.x + kk.tx * s + kk.nx * u;
      const z = kk.z + kk.tz * s + kk.nz * u;
      const h = kickerProfile(s, u);
      pos.push(x, baseHeight(x, z) + h - (h < 0.05 ? 0.15 : 0), z);
    }
  }
  const row = uSteps + 1;
  for (let i = 0; i < sSteps; i++) {
    for (let j = 0; j < uSteps; j++) {
      const a = i * row + j;
      const b = a + row;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // make sure faces point up
  const n = g.attributes.normal;
  let up = 0;
  for (let i = 0; i < n.count; i++) up += n.getY(i);
  if (up < 0) {
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    g.setIndex(idx);
    g.computeVertexNormals();
  }
  const m = new THREE.Mesh(g, material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export class Terrain {
  constructor(scene, quality) {
    this.scene = scene;
    this.quality = quality;
    this.group = new THREE.Group();
    scene.add(this.group);
    // chunks are cut away under the deformable patch (trails.js); kickers are not
    this.material = createSnowMaterial({ hole: true });
    this.kickerMaterial = createSnowMaterial();
    this.treeGeometry = buildTreeGeometry();
    this.treeMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
    this.chunks = new Map();
    this.kickers = new Map();
    this.queue = [];
  }

  key(ix, iz) { return ix + ',' + iz; }

  // Keep chunks around (x, z) loaded. maxBuild limits work per frame.
  update(x, z, maxBuild = 2) {
    const S = CHUNK_SIZE;
    const cx = Math.floor(x / S);
    const cz = Math.floor(z / S);
    const side = this.quality.chunksSide;
    const ahead = this.quality.chunksAhead;
    const wanted = new Set();
    const toBuild = [];
    for (let iz = cz - ahead; iz <= cz + 1; iz++) {
      for (let ix = cx - side; ix <= cx + side; ix++) {
        const k = this.key(ix, iz);
        wanted.add(k);
        if (!this.chunks.has(k)) toBuild.push({ ix, iz, d: Math.abs(ix - cx) + Math.abs(iz - cz) });
      }
    }
    for (const [k, c] of this.chunks) {
      if (!wanted.has(k)) {
        this.group.remove(c.mesh, c.trees);
        c.mesh.geometry.dispose();
        if (c.trees) c.trees.dispose();
        this.chunks.delete(k);
      }
    }
    toBuild.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(maxBuild, toBuild.length); i++) this.buildChunk(toBuild[i].ix, toBuild[i].iz);

    // kickers within view range
    const zNear = (cz + 2) * S;
    const zFar = (cz - ahead) * S;
    const kMin = Math.max(0, Math.ceil((KICK_FIRST - zNear) / KICK_SPACING));
    const kMax = Math.floor((KICK_FIRST - zFar) / KICK_SPACING);
    for (const [k, m] of this.kickers) {
      if (k < kMin || k > kMax) { this.group.remove(m); m.geometry.dispose(); this.kickers.delete(k); }
    }
    for (let k = kMin; k <= kMax; k++) {
      if (!this.kickers.has(k)) {
        const m = buildKickerMesh(k, this.kickerMaterial);
        this.group.add(m);
        this.kickers.set(k, m);
      }
    }
  }

  buildChunk(ix, iz) {
    const S = CHUNK_SIZE;
    const seg = this.quality.chunkSegments;
    const geo = new THREE.PlaneGeometry(S, S, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const ox = (ix + 0.5) * S;
    const oz = (iz + 0.5) * S;
    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const n = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + ox;
      const z = pos.getZ(i) + oz;
      pos.setXYZ(i, x, baseHeight(x, z), z);
      baseNormal(x, z, n);
      nor.setXYZ(i, n.x, n.y, n.z);
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true;
    this.group.add(mesh);

    // trees
    const rand = mulberry32((ix * 73856093) ^ (iz * 19349663));
    const trees = [];
    const tries = 70;
    for (let i = 0; i < tries; i++) {
      const x = ox + (rand() - 0.5) * S;
      const z = oz + (rand() - 0.5) * S;
      const dx = Math.abs(x - pathX(z));
      if (dx < 15 + rand() * 18) continue;
      if (dx > 150 && rand() < 0.5) continue;
      const s = 0.7 + rand() * 0.9;
      trees.push({ x, z, y: baseHeight(x, z) - 0.3, s, r: rand() * Math.PI * 2 });
    }
    let inst = null;
    if (trees.length) {
      inst = new THREE.InstancedMesh(this.treeGeometry, this.treeMaterial, trees.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const sc = new THREE.Vector3();
      const p = new THREE.Vector3();
      const yAxis = new THREE.Vector3(0, 1, 0);
      trees.forEach((t, i) => {
        q.setFromAxisAngle(yAxis, t.r);
        sc.setScalar(t.s);
        p.set(t.x, t.y, t.z);
        m.compose(p, q, sc);
        inst.setMatrixAt(i, m);
      });
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.computeBoundingSphere();
      this.group.add(inst);
    }
    this.chunks.set(this.key(ix, iz), { mesh, trees: inst, treeList: trees });
  }

  // Returns the first tree within radius r of (x, z) whose trunk reaches height y, or null.
  treeHit(x, y, z, r = 0.4) {
    const S = CHUNK_SIZE;
    const cx = Math.floor(x / S);
    const cz = Math.floor(z / S);
    for (let iz = cz - 1; iz <= cz + 1; iz++) {
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        const c = this.chunks.get(this.key(ix, iz));
        if (!c) continue;
        for (const t of c.treeList) {
          const d = Math.hypot(x - t.x, z - t.z);
          if (d < r + 0.9 * t.s && y < t.y + 7 * t.s) return t;
        }
      }
    }
    return null;
  }
}
