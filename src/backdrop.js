import * as THREE from 'three';
import { createNoise2D, fbm } from './noise.js';

// Far-away mountain ring that follows the camera, so the horizon is never empty.
export function createBackdrop(scene) {
  const noise = createNoise2D(777);
  const seg = 160;
  const R = 1100;
  const pos = [];
  const col = [];
  const idx = [];
  const snow = new THREE.Color(0xeef4fb);
  const base = new THREE.Color(0xc9dcef); // matches the fog/horizon colour
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const h = 120 + 260 * Math.max(0, fbm(noise, ca * 1.6 + 5, sa * 1.6 + 5, 5, 2.1, 0.55) + 0.25);
    pos.push(ca * R, -200, sa * R, ca * R, h, sa * R);
    const c = base.clone().lerp(snow, Math.min(1, (h - 120) / 200));
    col.push(base.r, base.g, base.b, c.r, c.g, c.b);
    if (i < seg) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false }));
  m.renderOrder = -0.5;
  m.frustumCulled = false;
  scene.add(m);
  return {
    mesh: m,
    follow(cam) { m.position.set(cam.position.x, cam.position.y - 120, cam.position.z); },
  };
}
