import * as THREE from 'three';
import { createNoise2D, fbm } from './noise.js';

// Snow surface material. Kept deliberately simple and self-contained so the
// deformable-snow / trail work can replace or extend it in one place.

function makeGrainNormalMap(size = 256) {
  const noise = createNoise2D(99);
  const h = new Float32Array(size * size);
  // tileable noise by sampling on a torus
  const R = size / (2 * Math.PI);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ax = (x / size) * Math.PI * 2;
      const ay = (y / size) * Math.PI * 2;
      const u = Math.cos(ax) * 0.9 + Math.cos(ay) * 0.9;
      const v = Math.sin(ax) * 0.9 + Math.sin(ay) * 0.9 + Math.cos(ax + ay) * 0.4;
      h[y * size + x] = fbm(noise, u * R * 0.08 + 10, v * R * 0.08 + 3, 4, 2.2, 0.55);
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 2.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)];
      const r = h[y * size + ((x + 1) % size)];
      const d = h[((y - 1 + size) % size) * size + x];
      const u = h[((y + 1) % size) * size + x];
      const nx = (l - r) * strength;
      const ny = (d - u) * strength;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      data[i] = ((nx / len) * 0.5 + 0.5) * 255;
      data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      data[i + 2] = ((nz / len) * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createSnowMaterial() {
  const normalMap = makeGrainNormalMap();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xf3f7fc,
    roughness: 0.82,
    metalness: 0,
    normalMap,
    normalScale: new THREE.Vector2(0.38, 0.38),
  });
  // World-space UVs so the grain lines up across terrain chunks and kickers.
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <uv_vertex>',
      '#include <uv_vertex>\nvNormalMapUv = (modelMatrix * vec4(position, 1.0)).xz * 0.25;'
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
       vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.21 + 0.37 ).xyz * 2.0 - 1.0;
       mapN.xy = (mapN.xy + mapN2.xy * 0.8) * normalScale;
       normal = normalize( tbn * mapN );`
    );
  };
  return mat;
}
