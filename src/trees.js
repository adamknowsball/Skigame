import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './noise.js';

// Snow-laden spruce, built once and instanced across the forest.
// Each branch whorl is a star-shaped "skirt": drooping branch tips around the trunk,
// snow piled on the upper side near the trunk and in the hollows, darker needles below.
// Detail follows the quality tier: low 6 whorls x 7 branches (~190 triangles),
// medium 8 x 9 (~310), high 11 x 10 (~460); distant chunks use 4 x 6 (~100).
//
// Size at scale 1: about 7.4 m tall, 2.3 m branch radius at the base (matches treeHit).

const SNOW = new THREE.Color(0xeef3fa);
const SNOW_SHADE = new THREE.Color(0xc9d6e6);
const NEEDLE = new THREE.Color(0x24503b);
const NEEDLE_LIGHT = new THREE.Color(0x3a7350);
const NEEDLE_DARK = new THREE.Color(0x163a2b);
const BARK = new THREE.Color(0x3b2a1e);

const DETAIL = {
  far: { whorls: 4, branches: 6 },
  low: { whorls: 6, branches: 7 },
  medium: { whorls: 8, branches: 9 },
  high: { whorls: 11, branches: 10 },
};

export function buildTreeGeometry(tier = 'medium') {
  const { whorls, branches } = DETAIL[tier] || DETAIL.medium;
  const rand = mulberry32(0x5eed + whorls);
  const H = 7.4;
  const R = 2.3;
  const parts = [];

  const trunk = new THREE.CylinderGeometry(0.07, 0.24, H * 0.92, tier === 'low' || tier === 'far' ? 5 : 7, 1, true);
  trunk.translate(0, (H * 0.92) / 2, 0);
  colour(trunk, () => BARK);
  parts.push(trunk.toNonIndexed());

  const pos = [];
  const nor = [];
  const col = [];
  const c = new THREE.Color();
  const push = (p, n, cc) => { pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); col.push(cc.r, cc.g, cc.b); };
  const up = new THREE.Vector3(0, 1, 0);
  const tmpN = new THREE.Vector3();

  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1); // 0 bottom .. 1 top
    const gap = (H - 2.0) / (whorls - 1);
    const yTop = 1.25 + t * (H - 2.0) + (rand() - 0.5) * 0.12;
    const r = R * Math.pow(1 - t * 0.9, 0.95) * (0.92 + rand() * 0.14);
    const droop = Math.max(r * 0.6, gap * 1.25);
    const centreTop = new THREE.Vector3(0, yTop + 0.12, 0);
    const centreBot = new THREE.Vector3(0, yTop - droop - gap * 0.2, 0);
    const twist = rand() * Math.PI * 2;
    // rim: alternating branch tips and hollows
    const rim = [];
    for (let k = 0; k < branches * 2; k++) {
      const tip = k % 2 === 0;
      const a = twist + (k / (branches * 2)) * Math.PI * 2 + (tip ? (rand() - 0.5) * 0.25 : 0);
      const rr = tip ? r * (0.85 + rand() * 0.25) : r * 0.68;
      const yy = yTop - (tip ? droop * (0.9 + rand() * 0.2) : droop * 0.6);
      const snowy = tip ? rand() < 0.2 + 0.3 * t : rand() < 0.75;
      rim.push({ p: new THREE.Vector3(Math.cos(a) * rr, yy, Math.sin(a) * rr), dir: new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), tip, snowy, shade: rand() });
    }
    for (let k = 0; k < rim.length; k++) {
      const A = rim[k];
      const B = rim[(k + 1) % rim.length];
      // upper surface: snow near the trunk and in hollows, needles at the tips
      tmpN.copy(up).multiplyScalar(1.0);
      push(centreTop, up, SNOW);
      for (const P of [B, A]) {
        tmpN.copy(P.dir).multiplyScalar(0.55).add(up).normalize();
        if (P.tip) c.copy(P.snowy ? SNOW_SHADE : NEEDLE).lerp(NEEDLE_LIGHT, P.snowy ? 0 : P.shade * 0.6);
        else c.copy(P.snowy ? SNOW_SHADE : NEEDLE_LIGHT).lerp(NEEDLE, P.snowy ? P.shade * 0.45 : P.shade * 0.5);
        push(P.p, tmpN, c);
      }
      // underside: dark needles
      for (const P of [A, B]) {
        tmpN.copy(P.dir).multiplyScalar(0.9).addScaledVector(up, 0.1).normalize();
        c.copy(NEEDLE_LIGHT).lerp(NEEDLE_DARK, 0.25 + P.shade * 0.4);
        push(P.p, tmpN, c);
      }
      tmpN.set(0, -1, 0);
      push(centreBot, tmpN, NEEDLE);
    }
  }
  // snowy top spike
  const spike = new THREE.ConeGeometry(0.28, 1.2, tier === 'low' || tier === 'far' ? 5 : 7, 1, true);
  spike.translate(0, H - 0.35, 0);
  colour(spike, (y) => (y > H - 0.4 ? SNOW : NEEDLE));
  parts.push(spike.toNonIndexed());

  const whorl = new THREE.BufferGeometry();
  whorl.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  whorl.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  whorl.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  parts.push(whorl);

  for (const p of parts) p.deleteAttribute('uv');
  const g = mergeGeometries(parts);
  g.computeBoundingSphere();
  return g;
}

function colour(geo, fn) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const cc = fn(pos.getY(i));
    arr[i * 3] = cc.r; arr[i * 3 + 1] = cc.g; arr[i * 3 + 2] = cc.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

export function createTreeMaterial() {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
}
