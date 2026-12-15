import * as THREE from 'three';
import { createNoise2D } from './noise.js';
import { SUN_DIR, HAZE_COLOR } from './renderer.js';

// Distant mountain range: a real 3D heightfield ring around the camera
// (650 m .. 1750 m out), so the horizon has proper peaks, ridges and faces.
//
// It is far too big to light and shadow in real time on a phone, so everything
// slow is baked per vertex (the sun shadows again when the time of day moves it):
//   - snow on gentle slopes, rock on steep faces and ridges
//   - sun shadows cast by other peaks (a short ray-march on the height function)
//   - ambient occlusion in valleys and gullies
// The shader then only does sun + sky light and its own aerial haze (the
// scene fog is tuned for the near terrain and would hide the range entirely).

const R0 = 650;
const R1 = 1750;

const VS = /* glsl */ `
attribute vec2 aShade; // sun visibility, ambient occlusion
varying vec3 vN;
varying vec3 vCol;
varying vec2 vShade;
varying vec3 vWorld;
void main() {
  vN = normal;
  vCol = color;
  vShade = aShade;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FS = /* glsl */ `
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 skyColor;
uniform vec3 groundColor;
uniform vec3 hazeColor;
uniform vec3 hazeSun;
uniform float hazeDensity;
varying vec3 vN;
varying vec3 vCol;
varying vec2 vShade;
varying vec3 vWorld;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  vec3 n = normalize(vN);
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;

  // ---- per-pixel rock and snow ----
  // The mesh is coarse (20-40 m between vertices), so the baked colour alone
  // gives soft grey blobs. Here steep faces break up into rock ribs and snow
  // filled gullies running down the fall line, with layered strata on the
  // cliffs, the way real alpine faces read from a distance.
  // triplanar on the two vertical planes, stretched so features run down the fall line
  vec2 w2 = n.xz * n.xz; w2 /= max(w2.x + w2.y, 1e-4);
  vec2 contour = normalize(vec2(-n.z, n.x) + 1e-4);
  float steep = 1.0 - n.y;                      // 0 flat .. 1 vertical
  // gullies: long streaks down the fall line
  float gully = (vnoise(vec2(vWorld.z * 0.05, vWorld.y * 0.007)) * 0.65 + vnoise(vec2(vWorld.z * 0.15, vWorld.y * 0.022 + 7.0)) * 0.35) * w2.x
              + (vnoise(vec2(vWorld.x * 0.05, vWorld.y * 0.007)) * 0.65 + vnoise(vec2(vWorld.x * 0.15, vWorld.y * 0.022 + 7.0)) * 0.35) * w2.y;
  // patchy wind crust and small outcrops on gentler ground
  float patchN = vnoise(vWorld.xz * 0.018) * 0.6 + vnoise(vWorld.xz * 0.07 + 3.0) * 0.4;
  float rockAmt = smoothstep(0.17, 0.27, steep + (gully - 0.5) * 0.85 + (patchN - 0.5) * 0.2);
  float strata = (vnoise(vec2(vWorld.z * 0.006, vWorld.y * 0.045)) * 0.6 + vnoise(vec2(vWorld.z * 0.03, vWorld.y * 0.14)) * 0.5) * w2.x
               + (vnoise(vec2(vWorld.x * 0.006, vWorld.y * 0.045)) * 0.6 + vnoise(vec2(vWorld.x * 0.03, vWorld.y * 0.14)) * 0.5) * w2.y;
  vec3 rockCol = mix(vec3(0.05, 0.047, 0.045), vec3(0.2, 0.18, 0.16), strata);
  rockCol *= 0.8 + 0.4 * gully;
  vec3 snowCol = vec3(0.9, 0.93, 0.97) * (0.93 + 0.07 * patchN);
  // the baked colour still decides where the big snowfields are
  float bakedSnow = smoothstep(0.35, 0.8, vCol.g);
  rockAmt = max(rockAmt, (1.0 - bakedSnow) * smoothstep(0.25, 0.75, gully * 0.6 + patchN * 0.6));
  vec3 albedo = mix(rockCol, snowCol, 1.0 - rockAmt);
#ifdef CHEAP
  albedo = vCol; rockAmt = 1.0 - bakedSnow;
#endif
  // rock faces read slightly rougher in the light: tilt the normal across the ribs
  vec3 nd = normalize(n + vec3(contour.x, 0.0, contour.y) * (gully - 0.5) * 1.2 * rockAmt);
#ifdef CHEAP
  nd = n;
#endif

  float dotNL = max(dot(nd, sunDir), 0.0);
  // snow in shade is lit by the blue sky; snow in sun is much brighter (about 4:1)
  vec3 sky = mix(groundColor, skyColor, nd.y * 0.5 + 0.5) * vShade.y;
  vec3 col = albedo * (sunColor * dotNL * vShade.x + sky);
  // snow facing the sun gets a soft sheen
  col += sunColor * 0.07 * pow(max(dot(reflect(-sunDir, nd), V), 0.0), 10.0) * vShade.x * (1.0 - rockAmt);
  // aerial perspective: distant faces fade into the haze, which brightens towards the sun
  float glow = pow(max(dot(-V, sunDir), 0.0), 6.0);
  vec3 haze = mix(hazeColor, hazeSun * 1.25, glow * 0.75);
  float f = 1.0 - exp(-dist * hazeDensity);
  col = mix(col, haze, clamp(f, 0.0, 0.92));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createBackdrop(scene, quality = {}) {
  // weak phones: a coarser mesh (and a shorter bake at startup)
  const low = quality.tier === 'low';
  const RINGS = low ? 36 : 56;
  const SEGS = low ? 160 : 256;
  const noise = createNoise2D(777);
  const warp = createNoise2D(4242);

  // ridged multifractal: sharp crests, smooth valleys, detail on the ridges
  function height(x, z) {
    const r = Math.hypot(x, z);
    const wx = x + warp(x * 0.0012, z * 0.0012) * 160;
    const wz = z + warp(z * 0.0012 + 31, x * 0.0012 - 17) * 160;
    let f = 0.0011, amp = 1, w = 1, sum = 0;
    for (let o = 0; o < 4; o++) {
      let n = 1 - Math.abs(noise(wx * f, wz * f));
      n = Math.pow(n, 1.6);
      n *= w;
      w = Math.min(1, n * 1.8);
      sum += n * amp;
      amp *= 0.45;
      f *= 2.03;
    }
    const big = noise(x * 0.0007 + 9, z * 0.0007 - 4) * 0.5 + 0.5;
    // rise up out of the ground at the inner edge, so it meets the play area cleanly
    const rise = THREE.MathUtils.smoothstep(r, R0, R0 + 380);
    return -160 + rise * (90 + sum * (150 + 230 * big));
  }

  const pos = [];
  const radii = [];
  for (let i = 0; i <= RINGS; i++) {
    // denser near, sparser far
    const t = i / RINGS;
    radii.push(R0 + (R1 - R0) * t * t * 0.55 + (R1 - R0) * t * 0.45);
  }
  for (let i = 0; i <= RINGS; i++) {
    for (let j = 0; j < SEGS; j++) {
      const a = (j / SEGS) * Math.PI * 2;
      const x = Math.cos(a) * radii[i];
      const z = Math.sin(a) * radii[i];
      pos.push(x, height(x, z), z);
    }
  }
  const idx = [];
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEGS; j++) {
      const a = i * SEGS + j;
      const b = i * SEGS + ((j + 1) % SEGS);
      const c = a + SEGS;
      const d = b + SEGS;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // make sure the normals point up (winding depends on the ring direction)
  let up = 0;
  for (let k = 1; k < g.attributes.normal.array.length; k += 3) up += g.attributes.normal.array[k];
  if (up < 0) {
    for (let k = 0; k < idx.length; k += 3) { const t = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = t; }
    g.setIndex(idx);
    g.computeVertexNormals();
  }

  // ---- bake ----
  const N = pos.length / 3;
  const col = new Float32Array(N * 3);
  const shade = new Float32Array(N * 2);
  const nrm = g.attributes.normal.array;
  const snow = new THREE.Color(0.9, 0.93, 0.97);
  const rock = new THREE.Color(0.2, 0.19, 0.18);
  const rockDark = new THREE.Color(0.09, 0.085, 0.08);
  const c = new THREE.Color();
  for (let v = 0; v < N; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    const ny = nrm[v * 3 + 1];
    // snow sticks below ~40 degrees; noisy edge
    const n1 = noise(x * 0.02, z * 0.02) * 0.08 + noise(x * 0.07, z * 0.07) * 0.04;
    const snowAmt = THREE.MathUtils.smoothstep(ny + n1, 0.6, 0.76);
    c.copy(rockDark).lerp(rock, noise(x * 0.01 + 3, z * 0.01) * 0.5 + 0.5).lerp(snow, snowAmt);
    col[v * 3] = c.r; col[v * 3 + 1] = c.g; col[v * 3 + 2] = c.b;
    // ambient occlusion: how far below its surroundings the vertex sits
    let avg = 0;
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI * 0.5 + 0.4;
      avg += height(x + Math.cos(a) * 70, z + Math.sin(a) * 70);
    }
    shade[v * 2] = 1;
    shade[v * 2 + 1] = THREE.MathUtils.clamp(1 + (y - avg / 4) / 140, 0.45, 1.1);
  }
  // sun visibility: march towards the sun (or moon) across the heightfield.
  // Done again whenever the light moves; in the day cycle a slice per frame.
  const vis = new Float32Array(N);
  function sunVis(v0, v1, d0) {
    const sh = Math.max(Math.hypot(d0.x, d0.z), 1e-3);
    const ux = d0.x / sh, uz = d0.z / sh;
    const slopeRise = Math.max(d0.y, 0.005) / sh; // metres up per metre towards the sun
    for (let v = v0; v < v1; v++) {
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      let vi = 1;
      let d = 12;
      for (let s = 0; s < 18; s++) {
        const gap = y + slopeRise * d - height(x + ux * d, z + uz * d);
        if (gap < 0) { vi = 0; break; }
        vi = Math.min(vi, gap / (d * 0.08));
        d *= 1.32;
      }
      vis[v] = THREE.MathUtils.clamp(vi, 0, 1);
    }
  }
  sunVis(0, N, SUN_DIR);
  for (let v = 0; v < N; v++) shade[v * 2] = vis[v];
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 2));
  g.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    vertexShader: VS,
    fragmentShader: FS,
    vertexColors: true,
    fog: false,
    defines: low ? { CHEAP: 1 } : {},
    uniforms: {
      sunDir: { value: SUN_DIR.clone() },
      sunColor: { value: new THREE.Color(1.0, 0.9, 0.76).multiplyScalar(1.55) },
      skyColor: { value: new THREE.Color(0.36, 0.45, 0.66) },
      groundColor: { value: new THREE.Color(0.32, 0.34, 0.38) },
      hazeColor: { value: HAZE_COLOR.clone() },
      hazeSun: { value: new THREE.Color(0.8, 0.8, 0.8) },
      hazeDensity: { value: 0.00034 },
    },
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -0.5; // after the sky, before everything else
  scene.add(mesh);
  const aShade = g.attributes.aShade;
  const u = mat.uniforms;
  // re-bake of the sun shadows in progress (day cycle): a slice per frame
  let job = null;
  const SLICE = low ? 1200 : 2000;
  const bakeDir = new THREE.Vector3();
  function commit() {
    for (let v = 0; v < N; v++) shade[v * 2] = vis[v];
    aShade.needsUpdate = true;
  }
  return {
    mesh,
    follow(cam) {
      mesh.position.set(cam.position.x, cam.position.y - 120, cam.position.z);
      if (job) {
        const v1 = Math.min(N, job.v + SLICE);
        sunVis(job.v, v1, bakeDir);
        job.v = v1;
        if (v1 >= N) { job = null; commit(); }
      }
    },
    // light colours for a time of day (timeofday.js)
    setLight(p, sunColor, sunIntensity) {
      u.sunDir.value.copy(p.keyDir);
      u.sunColor.value.copy(sunColor).multiplyScalar(sunIntensity * 0.456);
      u.skyColor.value.setRGB(p.bdSky[0], p.bdSky[1], p.bdSky[2]);
      u.groundColor.value.setRGB(p.bdGround[0], p.bdGround[1], p.bdGround[2]);
      u.hazeColor.value.setRGB(p.haze[0], p.haze[1], p.haze[2]);
      u.hazeSun.value.setRGB(p.hazeSun[0], p.hazeSun[1], p.hazeSun[2]);
      u.hazeDensity.value = 0.00034 * p.fogMul;
    },
    // sun shadows cast by the range: now (a jump in time) or over a few frames
    bakeSun(dir, now = false) {
      bakeDir.copy(dir);
      if (now) { job = null; sunVis(0, N, bakeDir); commit(); }
      else job = { v: 0 };
    },
  };
}
