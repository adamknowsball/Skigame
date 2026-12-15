import * as THREE from 'three';
import { mulberry32 } from './noise.js';
import { groundHeight, featureHeight, featureProfile, featuresIn, runAt, TREELINE, SUMMIT_PAD, WORLD_EDGE } from './world.js';
import { buildRockGeometries, createRockMaterialSafe } from './rocks.js';
import { createSnowMaterial } from './snow.js';
import { structureClear, structureHit } from './places.js';
import { buildTreeGeometry, createTreeMaterial } from './trees.js';

// The world shape (mountain, runs, jump features) lives in world.js.
// This file turns it into chunked meshes with trees, rocks and feature meshes,
// streamed in around the skier in every direction.

export const CHUNK_SIZE = 96;

// Snow surface without jump features (chunk meshes and the trail patch use this).
export const baseHeight = groundHeight;

// Height used by physics: snow + jump features.
export function heightAt(x, z) {
  return groundHeight(x, z) + featureHeight(x, z);
}

const EPS = 0.35;
export function normalAt(x, z, out = new THREE.Vector3()) {
  const hx = heightAt(x + EPS, z) - heightAt(x - EPS, z);
  const hz = heightAt(x, z + EPS) - heightAt(x, z - EPS);
  return out.set(-hx, 2 * EPS, -hz).normalize();
}

// ---- Trees ---- (geometry in trees.js)

// ---- Jump feature meshes (finer than the chunk grid, so lips are crisp) ----
function buildFeatureMesh(k, material) {
  const sSteps = k.kind === 'kicker' ? 26 : 34;
  const uSteps = 20;
  const uMax = k.halfW + k.fade;
  const pos = [];
  const idx = [];
  const span = k.sMax - k.sMin;
  for (let i = 0; i <= sSteps; i++) {
    let s;
    if (k.kind === 'kicker') {
      // denser near the lip
      const a = i / sSteps;
      s = i === 0 ? k.sMin : i === 1 ? -0.001 : (a * a) * k.sMax;
    } else s = k.sMin + (span * i) / sSteps;
    for (let j = 0; j <= uSteps; j++) {
      const u = -uMax + (2 * uMax * j) / uSteps;
      const x = k.x + k.ux * s + k.nx * u;
      const z = k.z + k.uz * s + k.nz * u;
      const h = featureProfile(k, s, u);
      pos.push(x, groundHeight(x, z) + h - (h < 0.05 ? 0.15 : 0), z);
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

const _ra = {};

export class Terrain {
  constructor(scene, quality) {
    this.scene = scene;
    this.quality = quality;
    this.group = new THREE.Group();
    scene.add(this.group);
    // chunks are cut away under the deformable patch (trails.js); features are not.
    // rockSlopes: steep faces (canyon walls, cliffs) show rock where snow.js supports it.
    this.material = createSnowMaterial({ hole: true, rockSlopes: true });
    this.kickerMaterial = createSnowMaterial();
    // near chunks get the detailed spruce, distant ones a light version
    this.treeGeometry = buildTreeGeometry(quality.tier);
    this.treeGeometryFar = buildTreeGeometry('far');
    this.treeMaterial = createTreeMaterial();
    this.rockGeometries = buildRockGeometries(quality.tier);
    this.rockMaterial = createRockMaterialSafe();
    this.chunks = new Map();
    this.lastHit = null;
    this._dir = { x: 0, z: -1 };
  }

  key(ix, iz) { return ix + ',' + iz; }

  // Keep chunks around (x, z) loaded, more of them in the direction of travel
  // (vx, vz). maxBuild limits work per frame.
  update(x, z, maxBuild = 2, vx = 0, vz = 0) {
    const S = CHUNK_SIZE;
    // smoothed travel direction, so a wobble doesn't reshuffle chunks
    const hs = Math.hypot(vx, vz);
    if (hs > 1) {
      const k = Math.min(1, hs / 25) * 0.08;
      this._dir.x += (vx / hs - this._dir.x) * k;
      this._dir.z += (vz / hs - this._dir.z) * k;
      const l = Math.hypot(this._dir.x, this._dir.z) || 1;
      this._dir.x /= l; this._dir.z /= l;
    }
    const ahead = this.quality.chunksAhead;
    const half = Math.max(this.quality.chunksSide, Math.ceil((ahead + 1) / 2));
    // centre the loaded square ahead of the skier
    const shift = (half - 1) * S;
    const cx = Math.floor((x + this._dir.x * shift) / S);
    const cz = Math.floor((z + this._dir.z * shift) / S);
    const sx = Math.floor(x / S);
    const sz = Math.floor(z / S);
    const toBuild = [];
    for (let iz = cz - half; iz <= cz + half; iz++) {
      for (let ix = cx - half; ix <= cx + half; ix++) {
        if (!this.chunks.has(this.key(ix, iz))) {
          // build what is closest to the skier (and ahead) first
          const d = Math.hypot(ix - sx, iz - sz) - 0.6 * ((ix - sx) * this._dir.x + (iz - sz) * this._dir.z);
          toBuild.push({ ix, iz, d });
        }
      }
    }
    // unload with a margin, so turning back and forth doesn't rebuild
    for (const [k, c] of this.chunks) {
      if (Math.abs(c.ix - cx) > half + 1 || Math.abs(c.iz - cz) > half + 1) this.dropChunk(k, c);
    }
    toBuild.sort((a, b) => a.d - b.d);
    for (let i = 0; i < Math.min(maxBuild, toBuild.length); i++) this.buildChunk(toBuild[i].ix, toBuild[i].iz);
    for (const c of this.chunks.values()) {
      const near = Math.max(Math.abs(c.ix - sx), Math.abs(c.iz - sz)) <= 1;
      if (c.trees) c.trees.geometry = near ? this.treeGeometry : this.treeGeometryFar;
    }
  }

  dropChunk(k, c) {
    this.group.remove(c.mesh);
    c.mesh.geometry.dispose();
    if (c.trees) { this.group.remove(c.trees); c.trees.dispose(); }
    for (const r of c.rocks) { this.group.remove(r); r.geometry.dispose(); }
    for (const f of c.features) { this.group.remove(f); f.geometry.dispose(); }
    this.chunks.delete(k);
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
    // heights on the grid plus a one-cell border; normals from central differences
    // over one grid step (trails.js builds its patch the same way, so they match)
    const step = S / seg;
    const N = seg + 3;
    const hg = new Float32Array(N * N);
    const x0 = ix * S - step;
    const z0 = iz * S - step;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) hg[j * N + i] = baseHeight(x0 + i * step, z0 + j * step);
    }
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k) + ox;
      const z = pos.getZ(k) + oz;
      const i = Math.round((x - x0) / step);
      const j = Math.round((z - z0) / step);
      const hx = hg[j * N + i + 1] - hg[j * N + i - 1];
      const hz = hg[(j + 1) * N + i] - hg[(j - 1) * N + i];
      const l = Math.hypot(hx, 2 * step, hz);
      pos.setXYZ(k, x, hg[j * N + i], z);
      nor.setXYZ(k, -hx / l, 2 * step / l, -hz / l);
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = true;
    this.group.add(mesh);

    const rand = mulberry32((ix * 73856093) ^ (iz * 19349663));
    const trees = this.placeTrees(ox, oz, rand);
    const rocks = this.placeRocks(ox, oz, rand);

    let inst = null;
    if (trees.length) {
      inst = new THREE.InstancedMesh(this.treeGeometry, this.treeMaterial, trees.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const sc = new THREE.Vector3();
      const p = new THREE.Vector3();
      const yAxis = new THREE.Vector3(0, 1, 0);
      const tint = new THREE.Color();
      trees.forEach((t, i) => {
        q.setFromAxisAngle(yAxis, t.r);
        sc.set(t.s * t.w, t.s, t.s * t.w); // some slim, some bushy
        p.set(t.x, t.y, t.z);
        m.compose(p, q, sc);
        inst.setMatrixAt(i, m);
        const g = 0.86 + t.tint * 0.18;
        inst.setColorAt(i, tint.setRGB(g, g * (0.98 + t.tint * 0.04), g));
      });
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.computeBoundingSphere();
      this.group.add(inst);
    }

    // rocks: all of a chunk's rocks merged into one mesh (one draw call)
    const rockMeshes = [];
    if (rocks.length) {
      const m = new THREE.Matrix4();
      const nm = new THREE.Matrix3();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const sc = new THREE.Vector3();
      const p = new THREE.Vector3();
      const v = new THREE.Vector3();
      let count = 0;
      for (const r of rocks) count += this.rockGeometries[r.v].attributes.position.count;
      const P = new Float32Array(count * 3);
      const N = new Float32Array(count * 3);
      const C = new Float32Array(count * 3);
      let o = 0;
      for (const r of rocks) {
        e.set(r.tilt, r.rot, r.tilt * 0.6);
        q.setFromEuler(e);
        sc.set(r.s * r.sx, r.s * r.sy, r.s * r.sz);
        p.set(r.x, r.y, r.z);
        m.compose(p, q, sc);
        nm.getNormalMatrix(m);
        const g = this.rockGeometries[r.v];
        const gp = g.attributes.position, gn = g.attributes.normal, gc = g.attributes.color;
        for (let i = 0; i < gp.count; i++, o++) {
          v.fromBufferAttribute(gp, i).applyMatrix4(m);
          P[o * 3] = v.x; P[o * 3 + 1] = v.y; P[o * 3 + 2] = v.z;
          v.fromBufferAttribute(gn, i).applyMatrix3(nm).normalize();
          N[o * 3] = v.x; N[o * 3 + 1] = v.y; N[o * 3 + 2] = v.z;
          C[o * 3] = gc.getX(i); C[o * 3 + 1] = gc.getY(i); C[o * 3 + 2] = gc.getZ(i);
        }
      }
      const rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.BufferAttribute(P, 3));
      rg.setAttribute('normal', new THREE.BufferAttribute(N, 3));
      rg.setAttribute('color', new THREE.BufferAttribute(C, 3));
      rg.computeBoundingSphere();
      const rm = new THREE.Mesh(rg, this.rockMaterial);
      rm.castShadow = true;
      rm.receiveShadow = true;
      this.group.add(rm);
      rockMeshes.push(rm);
    }

    // jump features anchored in this chunk
    const features = [];
    for (const k of featuresIn(ix * S, iz * S, (ix + 1) * S, (iz + 1) * S)) {
      const fm = buildFeatureMesh(k, this.kickerMaterial);
      this.group.add(fm);
      features.push(fm);
    }

    this.chunks.set(this.key(ix, iz), { ix, iz, mesh, trees: inst, treeList: trees, rocks: rockMeshes, rockList: rocks, features });
  }

  // Trees: none above the treeline, none on the groomed runs, thinner on steep
  // ground, a dense forest along the Pine Woods trail.
  placeTrees(ox, oz, rand) {
    const S = CHUNK_SIZE;
    const trees = [];
    const tries = 80;
    for (let i = 0; i < tries; i++) {
      const x = ox + (rand() - 0.5) * S;
      const z = oz + (rand() - 0.5) * S;
      const r0 = rand(), r1 = rand(), r2 = rand(), r3 = rand(), r4 = rand(), r5 = rand();
      runAt(x, z, _ra);
      const r = _ra.r;
      // treeline: thins out over 300 m
      if (r < TREELINE + r0 * 300) continue;
      if (r > WORLD_EDGE + 300) continue;
      if (!structureClear(x, z)) continue; // lift corridors and villages
      if (_ra.run) {
        const run = _ra.run;
        const clear = run.forest ? 3 + r1 * 4 : 6 + r1 * 16;
        if (Math.abs(_ra.d) < (run.canyon ? 30 : (run.W + clear))) continue;
      }
      if (!_ra.run || !_ra.run.forest) {
        // open glades between the forests
        if (r2 < 0.35) continue;
      }
      const slope = slopeAt(x, z);
      if (slope > 0.85 || (slope > 0.6 && r3 < 0.7)) continue;
      const s = 0.7 + r4 * 0.9;
      trees.push({ x, z, y: baseHeight(x, z) - 0.3, s, r: r5 * Math.PI * 2, w: 0.82 + rand() * 0.36, tint: rand() });
    }
    return trees;
  }

  // Rocks: boulder fields above the treeline, outcrops on steep ground and
  // along the canyon walls. Never on a groomed floor.
  placeRocks(ox, oz, rand) {
    const S = CHUNK_SIZE;
    const rocks = [];
    const tries = this.quality.tier === 'low' ? 14 : 26;
    const variants = this.rockGeometries.length;
    for (let i = 0; i < tries; i++) {
      const x = ox + (rand() - 0.5) * S;
      const z = oz + (rand() - 0.5) * S;
      const a = rand(), b = rand(), c = rand();
      runAt(x, z, _ra);
      const r = _ra.r;
      if (r < SUMMIT_PAD + 25) continue;
      if (!structureClear(x, z, -6)) continue;
      const slope = slopeAt(x, z);
      let want = 0;
      let size = 0.6 + b * 1.4;
      if (_ra.run && _ra.canyon > 0.3 && _ra.mask < 0.85) {
        // canyon walls: lots of big rock, but keep the floor clear
        const run = _ra.run;
        if (Math.abs(_ra.d) < run.canyon.W + 1.5) continue;
        want = 0.9; size = 1.4 + b * 3.2;
      } else if (_ra.run && _ra.mask > 0.05) continue;
      else if (r < TREELINE + 200) { want = 0.32; size = 0.6 + b * b * 3.5; }
      else want = 0.06;
      if (slope > 0.7) { want = Math.max(want, 0.6); size = Math.max(size, 1.2 + b * 2.5); }
      if (a > want) continue;
      const y = baseHeight(x, z) - size * 0.35;
      rocks.push({
        x, z, y, s: size, v: Math.floor(c * variants), rot: rand() * Math.PI * 2, tilt: (rand() - 0.5) * 0.5,
        sx: 0.8 + rand() * 0.5, sy: 0.55 + rand() * 0.45, sz: 0.8 + rand() * 0.5, rock: true,
      });
    }
    return rocks;
  }

  // Returns the first tree or rock within radius r of (x, z) that reaches height y, or null.
  // (Rocks have rock: true.) Also kept in this.lastHit for crash messages.
  treeHit(x, y, z, r = 0.4) {
    const st = structureHit(x, y, z, r);
    if (st) return (this.lastHit = st);
    const S = CHUNK_SIZE;
    const cx = Math.floor(x / S);
    const cz = Math.floor(z / S);
    for (let iz = cz - 1; iz <= cz + 1; iz++) {
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        const c = this.chunks.get(this.key(ix, iz));
        if (!c) continue;
        for (const t of c.treeList) {
          const d = Math.hypot(x - t.x, z - t.z);
          if (d < r + 0.9 * t.s && y < t.y + 7 * t.s) return (this.lastHit = t);
        }
        for (const t of c.rockList) {
          const rad = t.s * 0.8 * Math.max(t.sx, t.sz);
          const d = Math.hypot(x - t.x, z - t.z);
          if (d < r + rad && y < t.y + t.s * t.sy * 1.05) return (this.lastHit = t);
        }
      }
    }
    return null;
  }
}

// steepness (rise over run) of the snow at (x, z)
function slopeAt(x, z) {
  const e = 1.5;
  const hx = baseHeight(x + e, z) - baseHeight(x - e, z);
  const hz = baseHeight(x, z + e) - baseHeight(x, z - e);
  return Math.hypot(hx, hz) / (2 * e);
}
