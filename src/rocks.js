import * as THREE from 'three';
import * as snow from './snow.js';
import { createNoise2D } from './noise.js';

// Boulders and outcrops for the mountain (placed by terrain.js).
// A few lumpy shape variants, built once and instanced per chunk.
// Snow settles on the upward faces (vertex colours in the fallback material;
// snow.js's rock material does it by world normal when it is there).

const noise = createNoise2D(2718);

export function buildRockGeometries(tier = 'medium') {
  const detail = tier === 'high' ? 2 : 1;
  const out = [];
  for (let v = 0; v < 5; v++) {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const pos = g.attributes.position;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i);
      // big facets + small chips, flat-ish bottom
      const a = 0.32 * noise(p.x * 1.1 + v * 7, p.z * 1.1 + p.y * 0.7);
      const b = 0.1 * noise(p.x * 3.3 + v * 3, p.y * 3.3 - p.z);
      p.multiplyScalar(1 + a + b);
      if (p.y < -0.2) p.y = -0.2 + (p.y + 0.2) * 0.3;
      pos.setXYZ(i, p.x, p.y, p.z);
    }
    // facetted look: unshare vertices so every face has its own normal
    const ng = g.index ? g.toNonIndexed() : g.clone();
    ng.computeVertexNormals();
    const n = ng.attributes.normal;
    const col = new Float32Array(n.count * 3);
    const c = new THREE.Color();
    const rock = new THREE.Color(0.36, 0.34, 0.33);
    const rock2 = new THREE.Color(0.27, 0.26, 0.27);
    const snowC = new THREE.Color(0.93, 0.95, 0.98);
    for (let i = 0; i < n.count; i += 3) {
      const ny = (n.getY(i) + n.getY(i + 1) + n.getY(i + 2)) / 3;
      c.copy(rock).lerp(rock2, (Math.sin(i * 12.9898) * 43758.5453) % 1 * 0.5 + 0.5);
      if (ny > 0.55) c.lerp(snowC, Math.min(1, (ny - 0.55) * 3.5));
      for (let k = 0; k < 3; k++) col.set([c.r, c.g, c.b], (i + k) * 3);
    }
    ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
    ng.computeBoundingSphere();
    g.dispose();
    out.push(ng);
  }
  return out;
}

export function createRockMaterialSafe() {
  // Prefer the shared rock material (lighting/fog matched) when snow.js has one.
  if (typeof snow.createRockMaterial === 'function') return snow.createRockMaterial();
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, flatShading: true });
}
