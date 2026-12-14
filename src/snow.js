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

const FRAG_PARS = /* glsl */ `
varying vec3 vSnowWorld;
${TRAIL_PARS}
uniform vec2 holeMin;
uniform vec2 holeMax;
uniform vec3 sunDir;
uniform float sparkle;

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
`;

const FRAG_ROUGHNESS = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.5, sTrail.b * 0.6);
`;

const FRAG_NORMAL = /* glsl */ `
vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.21 + 0.37 ).xyz * 2.0 - 1.0;
// packed snow in the tracks is smoother than the fluffy powder around it
mapN.xy = (mapN.xy + mapN2.xy * 0.8) * normalScale * (1.0 - 0.6 * sTrail.b);
normal = normalize( tbn * mapN );
// track relief from the trail heightfield (world-space gradient)
if (sFade > 0.0) {
  vec2 dx = vec2(trailTexel / trailSize, 0.0);
  vec2 dz = vec2(0.0, trailTexel / trailSize);
  float hL = trailHeight(texture2D(trailMap, sUv - dx));
  float hR = trailHeight(texture2D(trailMap, sUv + dx));
  float hD = trailHeight(texture2D(trailMap, sUv - dz));
  float hU = trailHeight(texture2D(trailMap, sUv + dz));
  vec2 grad = vec2(hR - hL, hU - hD) / (2.0 * trailTexel) * sFade;
  grad = clamp(grad, -2.5, 2.5);
  vec3 vx = mat3(viewMatrix) * vec3(1.0, 0.0, 0.0);
  vec3 vz = mat3(viewMatrix) * vec3(0.0, 0.0, 1.0);
  normal = normalize(normal - (grad.x * vx + grad.y * vz));
}
`;

const FRAG_SPARKLE = /* glsl */ `
#include <lights_fragment_end>
{
  vec3 sV = normalize(cameraPosition - vSnowWorld);
  float sLit = smoothstep(0.05, 0.45, dot(reflectedLight.directDiffuse, vec3(0.333)));
  float sg = snowGlints(vSnowWorld, sV, sunDir) * sLit * sparkle * (1.0 - sTrail.b * 0.7);
  reflectedLight.directSpecular += vec3(1.0, 0.97, 0.92) * sg * 6.0;
  // soft light scattering inside the powder: lifts the shaded side a little
  float sWrap = clamp(dot(normalize(vNormal), normalize(mat3(viewMatrix) * sunDir)) * 0.5 + 0.5, 0.0, 1.0);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.55, 0.68, 0.85) * 0.08 * sWrap;
}
`;

/**
 * Snow material.
 *  hole:  cut the coarse terrain away where the deformable patch is drawn
 *  patch: the deformable patch itself (vertices follow the coarse surface,
 *         then sink into the tracks)
 */
export function createSnowMaterial({ hole = false, patch = false } = {}) {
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
  mat.customProgramCacheKey = () => `snow-${hole}-${patch}`;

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
        vec2 pd = vec2(patchSpacing * 0.5 / trailSize);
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
