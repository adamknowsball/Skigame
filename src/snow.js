import * as THREE from 'three';

// Snow surface shading, shared by the terrain chunks, the kickers and the
// high-detail deformable patch around the skier (see trails.js).
//
// Every snow material reads the same uniforms (snowUniforms):
//   trailMap      RGBA8 render target of ski tracks around the player
//                 R = groove depth, G = berm (pushed-up snow), B = packed snow
//   trailCenter   world XZ at the centre of trailMap
//   trailSize     world size (m) covered by trailMap
//   trailTexel    world size of one trailMap texel
//   trailDepth    metres of depth for R = 1
//   trailBerm     metres of height for G = 1
//   holeMin/Max   XZ rect where the coarse terrain is cut away (the patch
//                 draws the snow there instead)
//   sunDir        world direction towards the sun (sparkles)

// Snow detail per quality tier. Uses quality.tier when present (adaptive
// quality), otherwise guesses from the terrain mesh density.
const SNOW_TIERS = {
  low: { trailRes: 1024, trailSize: 80, patchSize: 32, patchSubdiv: 10, powderMax: 1400, powderRate: 0.5 },
  medium: { trailRes: 1024, trailSize: 96, patchSize: 36, patchSubdiv: 12, powderMax: 2600, powderRate: 0.75 },
  high: { trailRes: 2048, trailSize: 128, patchSize: 48, patchSubdiv: 12, powderMax: 6000, powderRate: 1 },
};
export function snowSettings(quality) {
  const tier = SNOW_TIERS[quality.tier] ? quality.tier : quality.chunkSegments >= 48 ? 'high' : 'medium';
  return SNOW_TIERS[tier];
}

export const snowUniforms = {
  trailMap: { value: blankTexture() },
  trailCenter: { value: new THREE.Vector2(0, 0) },
  trailSize: { value: 1 },
  trailTexel: { value: 1 },
  trailDepth: { value: 0.4 }, // deep, fluffy powder: skis plough in up to the boots
  trailBerm: { value: 0.17 },
  holeMin: { value: new THREE.Vector2(1e9, 1e9) },
  holeMax: { value: new THREE.Vector2(-1e9, -1e9) },
  sunDir: { value: new THREE.Vector3(0.45, 0.83, 0.3).normalize() },
  sparkle: { value: 1 },
  // time of day (timeofday.js): colour of the ice glints and of the light
  // scattered inside the powder on the shaded side
  glintColor: { value: new THREE.Vector3(1.0, 0.97, 0.92) },
  scatterColor: { value: new THREE.Vector3(0.55, 0.68, 0.85) },
  // deformable patch (only used by the patch material)
  patchOrigin: { value: new THREE.Vector2(0, 0) },
  patchSize: { value: 1 },
  coarseTex: { value: null },
  coarseStep: { value: 1 },
  patchSpacing: { value: 0.2 },
};

function blankTexture() {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

// Periodic value noise so the grain tiles without seams or swirls.
function periodicNoise(size, period, seed) {
  const rnd = new Float32Array(period * period);
  let a = seed >>> 0;
  for (let i = 0; i < rnd.length; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    rnd[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const out = new Float32Array(size * size);
  const k = period / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = x * k, gy = y * k;
      const ix = Math.floor(gx), iy = Math.floor(gy);
      let fx = gx - ix, fy = gy - iy;
      fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
      const x1 = (ix + 1) % period, y1 = (iy + 1) % period;
      const v00 = rnd[iy * period + ix], v10 = rnd[iy * period + x1];
      const v01 = rnd[y1 * period + ix], v11 = rnd[y1 * period + x1];
      out[y * size + x] = (v00 + (v10 - v00) * fx) * (1 - fy) + (v01 + (v11 - v01) * fx) * fy;
    }
  }
  return out;
}

function makeGrainNormalMap(size = 256) {
  // soft wind-blown lumps + fine crystal grain
  const h = new Float32Array(size * size);
  const octaves = [[8, 1.0], [16, 0.5], [32, 0.3], [64, 0.18], [128, 0.12]];
  octaves.forEach(([period, amp], o) => {
    const n = periodicNoise(size, period, 1234 + o * 77);
    for (let i = 0; i < h.length; i++) h[i] += n[i] * amp;
  });
  const data = new Uint8Array(size * size * 4);
  const strength = 5.0;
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

let grainMap = null;

const TRAIL_PARS = /* glsl */ `
uniform sampler2D trailMap;
uniform vec2 trailCenter;
uniform float trailSize;
uniform float trailTexel;
uniform float trailDepth;
uniform float trailBerm;
vec2 trailUv(vec2 xz) { return (xz - trailCenter) / trailSize + 0.5; }
// fades tracks out towards the edge of the window so nothing pops
float trailFade(vec2 uv) {
  vec2 e = min(uv, 1.0 - uv);
  return smoothstep(0.0, 0.06, min(e.x, e.y));
}
// height offset (m) of the snow at a world XZ
float trailHeight(vec4 t) {
  return -t.r * trailDepth + t.g * trailBerm * (1.0 - t.r);
}
`;

const VERT_PARS = /* glsl */ `
varying vec3 vSnowWorld;
#ifdef ROCK_SLOPES
varying vec3 vSnowN;
#endif
${TRAIL_PARS}
#ifdef SNOW_PATCH
uniform vec2 patchOrigin;
uniform float patchSize;
uniform sampler2D coarseTex;
uniform float coarseStep;
uniform float patchSpacing;
// Same surface as the coarse terrain mesh: PlaneGeometry splits each cell
// along the (x0,z1)-(x1,z0) diagonal and interpolates linearly per triangle.
vec4 coarseSample(vec2 local) {
  vec2 g = local / coarseStep;
  vec2 ci = floor(g + 1e-4);
  vec2 f = clamp(g - ci, 0.0, 1.0);
  ivec2 i = ivec2(ci);
  vec4 A = texelFetch(coarseTex, i, 0);
  vec4 B = texelFetch(coarseTex, i + ivec2(0, 1), 0);
  vec4 C = texelFetch(coarseTex, i + ivec2(1, 1), 0);
  vec4 D = texelFetch(coarseTex, i + ivec2(1, 0), 0);
  if (f.x + f.y <= 1.0) return A + f.x * (D - A) + f.y * (B - A);
  return C + (1.0 - f.x) * (B - C) + (1.0 - f.y) * (D - C);
}
#endif
`;

// ---- procedural rock (shared by createRockMaterial and rockSlopes snow) ----
// World-space 3D noise, so it needs no UVs and never stretches on cliffs.
// Layered strata, mottled grey-brown stone and thin dark cracks; the height
// it returns drives a screen-space bump (no extra texture fetches).
const ROCK_GLSL = /* glsl */ `
float rHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float rNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(rHash(i), rHash(i + vec3(1, 0, 0)), f.x), mix(rHash(i + vec3(0, 1, 0)), rHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(rHash(i + vec3(0, 0, 1)), rHash(i + vec3(1, 0, 1)), f.x), mix(rHash(i + vec3(0, 1, 1)), rHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float rFbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * rNoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
// pw: world size of one pixel at p (length(fwidth(p))), passed in so this can
// be called inside branches
vec3 rockAlbedo(vec3 p, float pw, out float h) {
  float n = rFbm(p * 0.7);
  float strata = sin(p.y * 2.4 + n * 7.0) * 0.5 + 0.5;
  float far = smoothstep(0.15, 0.6, pw * 9.0);
  float crack = (1.0 - smoothstep(0.0, 0.035, abs(rNoise(p * 1.3 + n) - 0.5))) * (1.0 - smoothstep(0.02, 0.08, pw));
  // fine grain fades out with distance instead of turning into speckle
  float fine = mix(rNoise(p * 9.0), 0.5, far);
  h = n * 0.8 + strata * 0.25 + fine * 0.08 - crack * 0.35;
  vec3 c = mix(vec3(0.07, 0.068, 0.066), vec3(0.22, 0.205, 0.19), smoothstep(0.25, 0.75, n));
  c = mix(c, vec3(0.27, 0.24, 0.2), strata * 0.3);
  c *= (1.0 - crack * 0.55) * (0.9 + fine * 0.2);
  return c;
}
// screen-space bump (as three's bumpmap chunk), view space
vec3 rockBump(vec3 surfPos, vec3 surfNorm, float h, float strength, float faceDir) {
  vec3 vSigmaX = normalize(dFdx(surfPos)); vec3 vSigmaY = normalize(dFdy(surfPos));
  vec3 vN = surfNorm;
  vec3 R1 = cross(vSigmaY, vN); vec3 R2 = cross(vN, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDir;
  vec2 dH = vec2(dFdx(h), dFdy(h)) * strength;
  vec3 vGrad = sign(fDet) * (dH.x * R1 + dH.y * R2);
  return normalize(abs(fDet) * surfNorm - vGrad);
}
// how much snow settles on a surface with this world normal
float rockSnow(vec3 p, vec3 n, float lo, float hi) {
  float e = (rNoise(p * 0.9) - 0.5) * 0.14 + (rNoise(p * 3.7) - 0.5) * 0.06;
  return smoothstep(lo, hi, n.y + e);
}
`;

const FRAG_PARS = /* glsl */ `
varying vec3 vSnowWorld;
#ifdef ROCK_SLOPES
varying vec3 vSnowN;
${ROCK_GLSL}
#endif
${TRAIL_PARS}
uniform vec2 holeMin;
uniform vec2 holeMax;
uniform vec3 sunDir;
uniform float sparkle;
uniform vec3 glintColor;
uniform vec3 scatterColor;

vec3 snowHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yzz) * p.zyx);
}
// Tiny ice crystals: each world cell holds a facet with a random tilt that
// flashes when it mirrors the sun into the camera.
float snowGlints(vec3 wp, vec3 V, vec3 L) {
  vec3 H = normalize(L + V);
  float s = 0.0;
  for (int layer = 0; layer < 2; layer++) {
    float scale = layer == 0 ? 22.0 : 9.0;
    vec2 p = wp.xz * scale;
    vec2 c = mod(floor(p), 4096.0);
    vec2 f = fract(p);
    vec3 h = snowHash(vec3(c, float(layer) * 7.0));
    vec3 h2 = snowHash(vec3(c.yx + 13.7, float(layer) + 3.0));
    float present = step(0.55, h.z);
    float dot_ = 1.0 - smoothstep(0.06, 0.2, length(f - (h.xy * 0.6 + 0.2)));
    vec3 n = normalize(vec3(h2.x - 0.5, 1.4, h2.y - 0.5));
    float g = pow(max(dot(n, H), 0.0), 900.0);
    float footprint = length(fwidth(p));
    float fade = 1.0 - smoothstep(0.35, 1.2, footprint);
    s += present * dot_ * g * fade * (layer == 0 ? 1.0 : 0.6);
  }
  return s;
}
`;

// Shared fragment logic: trail colour, packed-snow gloss, groove normals.
const FRAG_TRAIL_COLOR = /* glsl */ `
#include <color_fragment>
vec2 sUv = trailUv(vSnowWorld.xz);
float sFade = trailFade(sUv);
vec4 sTrail = texture2D(trailMap, sUv) * sFade;
// grooves sit in their own shade and look bluish-grey; packed snow greys a bit
float sCav = clamp(sTrail.r * 1.2 - sTrail.g * 0.3, 0.0, 1.0);
diffuseColor.rgb *= mix(vec3(1.0), vec3(0.74, 0.82, 0.94), sCav * 0.75);
diffuseColor.rgb *= 1.0 - sTrail.b * 0.07;
float sRock = 0.0;
float sRockH = 0.0;
#ifdef ROCK_SLOPES
{
  // steep faces (over ~40 degrees) shed their snow and show the rock
  vec3 rp = vSnowWorld * 0.5;
  float rPw = length(fwidth(rp));
  sRock = (1.0 - rockSnow(rp, normalize(vSnowN), 0.68, 0.74)) * (1.0 - sTrail.r);
  // only pay for the rock where there is some (no derivatives in here)
  if (sRock > 0.0) {
    vec3 rc = rockAlbedo(rp, rPw, sRockH);
    diffuseColor.rgb = mix(diffuseColor.rgb, rc, sRock);
  }
}
#endif
`;

const FRAG_ROUGHNESS = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.5, sTrail.b * 0.6);
roughnessFactor = mix(roughnessFactor, 0.9, sRock);
`;

const FRAG_NORMAL = /* glsl */ `
// track relief from the trail heightfield (world-space gradient)
vec2 sGrad = vec2(0.0);
if (sFade > 0.0) {
  vec2 dx = vec2(trailTexel / trailSize, 0.0);
  vec2 dz = vec2(0.0, trailTexel / trailSize);
  float hL = trailHeight(texture2D(trailMap, sUv - dx));
  float hR = trailHeight(texture2D(trailMap, sUv + dx));
  float hD = trailHeight(texture2D(trailMap, sUv - dz));
  float hU = trailHeight(texture2D(trailMap, sUv + dz));
  sGrad = clamp(vec2(hR - hL, hU - hD) / (2.0 * trailTexel) * sFade, -2.5, 2.5);
}
vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.21 + 0.37 ).xyz * 2.0 - 1.0;
// packed snow in the tracks is smoother than the fluffy powder around it.
// The grain is mapped flat from above, so on steep groove walls it would
// stretch into streaks: fade it out there.
float sSteep = smoothstep(0.35, 1.4, length(sGrad));
mapN.xy = (mapN.xy + mapN2.xy * 0.8) * normalScale * (1.0 - 0.6 * sTrail.b) * (1.0 - 0.85 * sSteep);
normal = normalize( tbn * mapN );
#ifdef ROCK_SLOPES
normal = rockBump(-vViewPosition, normal, sRockH, 1.6 * sRock, faceDirection);
#endif
{
  vec3 vx = mat3(viewMatrix) * vec3(1.0, 0.0, 0.0);
  vec3 vz = mat3(viewMatrix) * vec3(0.0, 0.0, 1.0);
  normal = normalize(normal - (sGrad.x * vx + sGrad.y * vz));
}
`;

const FRAG_SPARKLE = /* glsl */ `
#include <lights_fragment_end>
{
  vec3 sV = normalize(cameraPosition - vSnowWorld);
  float sLit = smoothstep(0.05, 0.45, dot(reflectedLight.directDiffuse, vec3(0.333)));
  float sg = snowGlints(vSnowWorld, sV, sunDir) * sLit * sparkle * (1.0 - sTrail.b * 0.7) * (1.0 - sRock);
  reflectedLight.directSpecular += glintColor * sg * 6.0;
  // soft light scattering inside the powder: lifts the shaded side a little
  float sWrap = clamp(dot(normalize(vNormal), normalize(mat3(viewMatrix) * sunDir)) * 0.5 + 0.5, 0.0, 1.0);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * scatterColor * 0.08 * sWrap;
}
`;

/**
 * Snow material.
 *  hole:  cut the coarse terrain away where the deformable patch is drawn
 *  patch: the deformable patch itself (vertices follow the coarse surface,
 *         then sink into the tracks)
 *  rockSlopes: faces steeper than ~40 degrees show procedural rock (default on;
 *         snow pixels only pay for the snow/rock test)
 */
export function createSnowMaterial({ hole = false, patch = false, rockSlopes = true } = {}) {
  grainMap ||= makeGrainNormalMap();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xf3f7fc,
    roughness: 0.82,
    metalness: 0,
    normalMap: grainMap,
    normalScale: new THREE.Vector2(0.38, 0.38),
  });
  mat.defines = {};
  if (hole) mat.defines.SNOW_HOLE = '';
  if (patch) mat.defines.SNOW_PATCH = '';
  if (rockSlopes) mat.defines.ROCK_SLOPES = '';
  mat.customProgramCacheKey = () => `snow-${hole}-${patch}-${rockSlopes}`;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, snowUniforms);
    let vs = shader.vertexShader;
    vs = vs.replace('#include <common>', '#include <common>\n' + VERT_PARS);
    if (patch) {
      vs = vs.replace('#include <beginnormal_vertex>', /* glsl */ `
        vec2 pLocal = position.xz;
        vec2 pWorld = patchOrigin + pLocal;
        vec4 pc = coarseSample(pLocal);
        vec3 objectNormal = normalize(pc.xyz);
        vec2 pUv = trailUv(pWorld);
        // box-filter over one vertex spacing: grooves narrower than the
        // mesh would otherwise alias into a sawtooth
        vec2 pd = vec2(patchSpacing * 0.75 / trailSize);
        vec4 pt = 0.25 * (textureLod(trailMap, pUv + vec2(-pd.x, -pd.y), 0.0) + textureLod(trailMap, pUv + vec2(pd.x, -pd.y), 0.0)
                        + textureLod(trailMap, pUv + vec2(-pd.x, pd.y), 0.0) + textureLod(trailMap, pUv + vec2(pd.x, pd.y), 0.0));
        pt *= trailFade(pUv);
        // keep the patch edge exactly on the coarse surface so there are no cracks
        vec2 pe = min(pLocal, patchSize - pLocal);
        float pEdge = smoothstep(0.0, 2.5, min(pe.x, pe.y));
        float pH = pc.w + trailHeight(pt) * pEdge;
      `);
      vs = vs.replace('#include <begin_vertex>', 'vec3 transformed = vec3(pWorld.x, pH, pWorld.y);');
    }
    vs = vs.replace('#include <project_vertex>', /* glsl */ `
      #include <project_vertex>
      vSnowWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #ifdef ROCK_SLOPES
      vSnowN = normalize(mat3(modelMatrix) * objectNormal);
      #endif
      vNormalMapUv = vSnowWorld.xz * 0.25;
    `);
    shader.vertexShader = vs;

    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', '#include <common>\n' + FRAG_PARS);
    if (hole) {
      fs = fs.replace('#include <clipping_planes_fragment>', /* glsl */ `
        #include <clipping_planes_fragment>
        if (all(greaterThan(vSnowWorld.xz, holeMin)) && all(lessThan(vSnowWorld.xz, holeMax))) discard;
      `);
    }
    fs = fs.replace('#include <color_fragment>', FRAG_TRAIL_COLOR);
    fs = fs.replace('#include <roughnessmap_fragment>', FRAG_ROUGHNESS);
    fs = fs.replace('#include <normal_fragment_maps>', FRAG_NORMAL);
    fs = fs.replace('#include <lights_fragment_end>', FRAG_SPARKLE);
    shader.fragmentShader = fs;
  };
  return mat;
}

/**
 * Procedural rock for cliffs, canyon walls, outcrops and boulders.
 * Works on any geometry with normals (no UVs needed), including InstancedMesh.
 *  snow:  let snow settle on upward-facing parts (default true)
 *  scale: size of the rock features (1 = ~2 m strata, cracks every few metres)
 *  tint:  multiplies the stone colour (e.g. warmer canyon rock)
 */
export function createRockMaterial({ snow = true, scale = 1, tint = 0xffffff } = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.88, metalness: 0 });
  mat.defines = { ROCK_SCALE: (0.5 / scale).toFixed(4) };
  if (snow) mat.defines.ROCK_SNOW = '';
  mat.customProgramCacheKey = () => `rock-${snow}-${scale}`;
  mat.onBeforeCompile = (shader) => {
    let vs = shader.vertexShader;
    vs = vs.replace('#include <common>', '#include <common>\nvarying vec3 vRockWorld;\nvarying vec3 vRockN;');
    vs = vs.replace('#include <project_vertex>', /* glsl */ `
      #include <project_vertex>
      {
        vec4 rw = vec4(transformed, 1.0);
        vec3 rn = objectNormal;
        #ifdef USE_INSTANCING
        rw = instanceMatrix * rw;
        rn = mat3(instanceMatrix) * rn;
        #endif
        vRockWorld = (modelMatrix * rw).xyz;
        vRockN = normalize(mat3(modelMatrix) * rn);
      }
    `);
    shader.vertexShader = vs;
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', '#include <common>\nvarying vec3 vRockWorld;\nvarying vec3 vRockN;\n' + ROCK_GLSL);
    fs = fs.replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      vec3 rP = vRockWorld * ROCK_SCALE;
      float rH;
      vec3 rC = rockAlbedo(rP, length(fwidth(rP)), rH);
      float rS = 0.0;
      #ifdef ROCK_SNOW
      // snow on ledges and tops, thinning out on steeper parts
      rS = rockSnow(rP, normalize(vRockN), 0.55, 0.72);
      #endif
      diffuseColor.rgb *= mix(rC, vec3(0.92, 0.95, 0.99), rS);
    `);
    fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.8, rS);');
    fs = fs.replace('#include <normal_fragment_maps>', /* glsl */ `
      #include <normal_fragment_maps>
      normal = rockBump(-vViewPosition, normal, rH, 2.2 * (1.0 - rS * 0.85), faceDirection);
    `);
    shader.fragmentShader = fs;
  };
  return mat;
}
