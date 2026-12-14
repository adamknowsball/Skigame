import * as THREE from 'three';
import { createNoise2D, fbm } from './noise.js';
import { SUN_DIR, HAZE_COLOR } from './renderer.js';

// Far-away mountain ring that follows the camera, so the horizon is never empty.
// Two layers: a near, sharper ridge and a paler one further back. Faces are
// shaded by the sun (warm lit side, blue shade side) and then sunk into the
// atmospheric haze, so they read as big, distant peaks.
export function createBackdrop(scene) {
  const group = new THREE.Group();
  group.add(ring(777, 1100, 125, 150, 0.5, 0));
  group.add(ring(911, 1350, 140, 210, 0.3, 1));
  scene.add(group);
  return {
    mesh: group,
    follow(cam) { group.position.set(cam.position.x, cam.position.y - 120, cam.position.z); },
  };
}

const LIT = new THREE.Color(1.35, 1.25, 1.12);
const SHADE = new THREE.Color(0.5, 0.62, 0.86);
const ROCK = new THREE.Color(0.42, 0.45, 0.52);

function ring(seed, R, base, amp, clarity, layer) {
  const noise = createNoise2D(seed);
  const seg = 320;
  const heights = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    // ridged noise gives sharp summits and saddles instead of soft hills
    const r = 1 - Math.abs(fbm(noise, ca * 2.2 + 5, sa * 2.2 + 5, 5, 2.05, 0.5));
    const big = fbm(noise, ca * 0.9 + 11, sa * 0.9 + 11, 3, 2, 0.5) * 0.5 + 0.5;
    heights.push(base + amp * Math.pow(Math.max(0, r), 2.2) * (0.45 + big));
  }
  const pos = [];
  const col = [];
  const idx = [];
  const n = new THREE.Vector3();
  const c = new THREE.Color();
  const da = (Math.PI * 2) / seg;
  for (let i = 0; i <= seg; i++) {
    const a = i * da;
    const ca = Math.cos(a), sa = Math.sin(a);
    const h = heights[i];
    const dh = (heights[Math.min(seg, i + 4)] - heights[Math.max(0, i - 4)]) / (8 * R * da);
    // face towards the centre, tilted up, leaning with the ridge slope
    n.set(-ca, 0.9, -sa).addScaledVector(new THREE.Vector3(-sa, 0, ca), -dh * 1.5).normalize();
    const lit = THREE.MathUtils.clamp(n.dot(SUN_DIR) * 1.2 + 0.3, 0, 1);
    c.copy(SHADE).lerp(LIT, lit);
    // steep faces show dark rock through the snow
    if (Math.abs(dh) > 0.9) c.lerp(ROCK, Math.min(0.45, (Math.abs(dh) - 0.9) * 0.5));
    c.lerp(HAZE_COLOR, 1 - clarity);
    // three rows: hazy foot, shaded face, summit (so faces don't streak vertically)
    const mid = base * 0.6 + (h - base) * 0.35;
    const cm = c.clone().lerp(HAZE_COLOR, 0.35);
    pos.push(ca * R, -200, sa * R, ca * R, mid, sa * R, ca * R, h, sa * R);
    col.push(HAZE_COLOR.r, HAZE_COLOR.g, HAZE_COLOR.b, cm.r, cm.g, cm.b, c.r, c.g, c.b);
    if (i < seg) {
      const k = i * 3;
      idx.push(k, k + 1, k + 3, k + 1, k + 4, k + 3, k + 1, k + 2, k + 4, k + 2, k + 5, k + 4);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, depthWrite: false }));
  m.renderOrder = -0.5 - layer * 0.1;
  m.frustumCulled = false;
  return m;
}
