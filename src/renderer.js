import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// Every quality knob lives in quality.js (tiers, device guess, adaptive controller).
export { detectQuality } from './quality.js';

// One sun for the whole scene: low afternoon sun, slightly ahead of the skier
// and to the left, so shadows stretch back towards the camera and the snow
// glints face the player. Downhill is -Z.
export const SUN_DIR = new THREE.Vector3(-0.78, 0.42, -0.48).normalize();
const SUN_COLOR = new THREE.Color(1.0, 0.9, 0.76);
// Aerial haze: the colour distant snow fades into (matches the sky near the horizon).
export const HAZE_COLOR = new THREE.Color(0xcfdcea);

export function createRenderer(canvas, quality) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance' });
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // AgX keeps bright snow from clipping to flat white and keeps colour in the highlights.
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer;
}

export function createLights(scene, quality) {
  // Most of the fill light comes from the sky environment map (createSky);
  // the hemisphere light only adds a little cool sky / bright snow bounce.
  const hemi = new THREE.HemisphereLight(0xbcd4f2, 0xe8eef6, 0.35);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(SUN_COLOR, 3.4);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  const c = sun.shadow.camera;
  // the camera looks downhill; most of what it sees is ahead of the skier
  c.left = -40; c.right = 40; c.top = 40; c.bottom = -40; c.near = 1; c.far = 320;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 2.5; // soft penumbra
  scene.add(sun);
  scene.add(sun.target);
  const dist = 150;
  const ahead = new THREE.Vector3();
  return {
    hemi,
    sun,
    // keep the shadow frustum centred a little ahead of the player, and snap it
    // to whole shadow texels so the shadow edges don't crawl while moving
    follow(p, vel) {
      ahead.copy(p);
      if (vel) { ahead.x += vel.x * 0.4; ahead.z += vel.z * 0.4; }
      const texel = (c.right - c.left) / sun.shadow.mapSize.x;
      ahead.x = Math.round(ahead.x / texel) * texel;
      ahead.z = Math.round(ahead.z / texel) * texel;
      sun.target.position.copy(ahead);
      sun.position.copy(ahead).addScaledVector(SUN_DIR, dist);
    },
  };
}

// Physically based sky (Preetham scattering + clouds) with a night layer
// (twilight glow, stars, moon), aerial-perspective fog, and an environment map
// baked from that sky so the snow picks up blue sky light in the shade and
// warm light on the sun side. timeofday.js drives all of it.
export function createSky(scene, quality, renderer) {
  scene.fog = new THREE.FogExp2(HAZE_COLOR.clone(), fogDensity(quality.fogFar));
  scene.background = HAZE_COLOR.clone();
  let far = quality.fogFar;
  let fogMul = 1;

  const sky = makeSky(1800);
  sky.frustumCulled = false;
  sky.renderOrder = -2;
  scene.add(sky);

  // Environment lighting: the same sky, plus bright snow below the horizon
  // (snowfields bounce a lot of light back up into shadows).
  const envScene = new THREE.Scene();
  const envSky = makeSky(60);
  envSky.material.uniforms.showSunDisc.value = 0; // the sun itself is the directional light
  envSky.material.uniforms.starAmt.value = 0;
  envScene.add(envSky);
  const groundMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.62, 0.68, 0.76) });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(80, 24).rotateX(-Math.PI / 2), groundMat);
  ground.position.y = -1;
  envScene.add(ground);
  const pmrem = renderer ? new THREE.PMREMGenerator(renderer) : null;
  let envRT = null;
  const envSize = quality.tier === 'low' ? 64 : 128;

  const skies = [sky, envSky];
  return {
    mesh: sky,
    follow(cam, dt = 0) {
      sky.position.copy(cam.position);
      sky.material.uniforms.time.value += dt;
    },
    // FogExp2 has no far distance; keep the old knob meaning "mostly hazed out here"
    setFar(f) { far = f; scene.fog.density = fogDensity(far) * fogMul; },
    setTime(p) {
      fogMul = p.fogMul;
      scene.fog.density = fogDensity(far) * fogMul;
      for (const s of skies) {
        const u = s.material.uniforms;
        u.sunPosition.value.copy(p.sunDir);
        u.turbidity.value = p.turbidity;
        u.rayleigh.value = p.rayleigh;
        u.mieCoefficient.value = p.mie;
        u.mieDirectionalG.value = p.mieG;
        u.cloudCoverage.value = p.clouds;
        u.nightAmt.value = p.night;
        u.twilight.value = p.twilight;
        u.twilightColor.value.setRGB(p.twColor[0], p.twColor[1], p.twColor[2]);
        u.moonDir.value.copy(p.moonDir);
        u.skyTint.value.setRGB(p.skyTint[0], p.skyTint[1], p.skyTint[2]);
        u.moonAmt.value = p.moon;
        if (s === sky) u.starAmt.value = p.stars;
        u.moonCloud.value.setRGB(0.012, 0.016, 0.03).multiplyScalar(p.night * (0.4 + 0.6 * p.moon));
      }
    },
    bakeEnv(p) {
      if (!pmrem) return;
      groundMat.color.setRGB(p.envGround[0], p.envGround[1], p.envGround[2]);
      const rt = pmrem.fromScene(envScene, 0.02, 0.1, 200, { size: envSize });
      scene.environment = rt.texture;
      envRT?.dispose();
      envRT = rt;
    },
  };
}

// ~84% haze at `far` (chunk edges hide behind it)
function fogDensity(far) { return 1.35 / far; }

const SKY_GAIN = 1.0;

// Night layer, added to the Preetham sky before its clouds, so clouds cover
// the stars and the moon.
const NIGHT_PARS = /* glsl */ `
uniform float nightAmt;
uniform float twilight;
uniform vec3 twilightColor;
uniform vec3 moonDir;
uniform float moonAmt;
uniform float starAmt;
uniform vec3 moonCloud;
uniform vec3 skyTint;
vec3 starHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yzz) * p.zyx);
}
`;
const NIGHT_SKY = /* glsl */ `
{
  float up = max(direction.y, 0.0);
  // night dome: deep blue overhead, lighter towards the horizon (airglow)
  texColor += mix(vec3(0.010, 0.016, 0.034), vec3(0.0016, 0.0032, 0.0095), pow(up, 0.45)) * nightAmt;
  // twilight: the glow that lingers over where the sun went down,
  // fading up into blue and around the horizon
  vec2 dh = normalize(direction.xz + 1e-5);
  vec2 sh = normalize(vSunDirection.xz + 1e-5);
  float toward = dot(dh, sh) * 0.5 + 0.5;
  float band = exp(-up * 9.0);
  // low sun: warm the whole lower sky towards the sun (Preetham alone stays too white)
  texColor *= mix(vec3(1.0), skyTint, exp(-up * 2.5) * (0.25 + 0.75 * toward * toward));
  texColor += twilight * (twilightColor * band * (0.15 + 0.85 * toward * toward * toward)
                        + vec3(0.012, 0.022, 0.06) * exp(-up * 2.5) * (0.4 + 0.6 * toward));
  // stars: a hashed point per cell of a sphere grid, at least a pixel wide
  if (starAmt > 0.0 && direction.y > 0.0) {
    vec3 sp = direction * 300.0;
    vec3 cell = floor(sp);
    vec3 h = starHash(cell);
    vec3 h2 = starHash(cell + 17.3);
    float px = length(fwidth(sp));
    float d = length(fract(sp) - 0.5 - (h2 - 0.5) * 0.5);
    float present = step(0.93, h.x);
    float mag = pow(h.y, 8.0) * 2.4 + 0.08;
    float tw = 0.7 + 0.3 * sin(time * (1.5 + h.z * 3.0) + h.x * 40.0);
    float pt = smoothstep(0.45 * px + 0.05, 0.0, d);
    vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.88, 0.72), h2.z);
    texColor += starAmt * present * mag * tw * pt * tint * smoothstep(0.0, 0.18, direction.y);
  }
  // moon: a bright disc with faint maria, a tight halo and a wide glow
  if (moonAmt > 0.0) {
    float cm = dot(direction, moonDir);
    float disc = smoothstep(0.99976, 0.99979, cm);
    vec3 mp = cross(moonDir, direction) * 900.0;
    float maria = starHash(floor(mp * 0.8)).x * 0.15 + starHash(floor(mp * 0.3)).y * 0.2;
    texColor += moonAmt * (disc * vec3(2.4, 2.45, 2.5) * (1.0 - maria)
              + vec3(0.06, 0.075, 0.11) * pow(max(cm, 0.0), 2000.0)
              + vec3(0.012, 0.016, 0.028) * pow(max(cm, 0.0), 40.0));
  }
}
`;

function makeSky(scale) {
  const sky = new Sky();
  sky.scale.setScalar(scale);
  const u = sky.material.uniforms;
  u.turbidity.value = 2.2;
  u.rayleigh.value = 0.9;
  u.mieCoefficient.value = 0.0025;
  u.mieDirectionalG.value = 0.78;
  u.sunPosition.value.copy(SUN_DIR);
  u.cloudCoverage.value = 0.32;
  u.cloudDensity.value = 0.5;
  u.cloudElevation.value = 0.55;
  u.cloudSpeed.value = 0.00003;
  Object.assign(u, {
    nightAmt: { value: 0 },
    twilight: { value: 0 },
    twilightColor: { value: new THREE.Color(0, 0, 0) },
    moonDir: { value: new THREE.Vector3(0, 1, 0) },
    moonAmt: { value: 0 },
    starAmt: { value: 0 },
    moonCloud: { value: new THREE.Color(0, 0, 0) },
    skyTint: { value: new THREE.Color(1, 1, 1) },
  });
  const sub = (src, a, b) => {
    if (!src.includes(a)) console.warn('sky shader: patch point missing:', a.slice(0, 40));
    return src.replace(a, b);
  };
  // the sky shader writes absolute radiance; bring it in line with the sun light
  sky.material.onBeforeCompile = (shader) => {
    let fs = shader.fragmentShader;
    fs = sub(fs, 'uniform float time;', `uniform float time;\n${NIGHT_PARS}`);
    fs = sub(fs, 'vec3 texColor = ( Lin + L0 ) * 0.04 + sundiscColor + vec3( 0.0, 0.0003, 0.00075 );',
      `vec3 texColor = ( Lin + L0 ) * 0.04 + sundiscColor + vec3( 0.0, 0.0003, 0.00075 );\n${NIGHT_SKY}`);
    // clouds catch moonlight at night instead of going pitch black
    fs = sub(fs, 'cloudColor *= max( dayFactor, 0.03 );', 'cloudColor = cloudColor * max( dayFactor, 0.03 ) + moonCloud * shade;');
    fs = sub(fs, '#include <tonemapping_fragment>',
      // Clamped: the raw sun disc overflows half-float buffers (NaN in bloom and
      // the env map), and a sky under the bloom threshold keeps the glow to
      // ice glints instead of a haze over the whole screen.
      `gl_FragColor.rgb = min(gl_FragColor.rgb * ${SKY_GAIN.toFixed(3)}, vec3(3.0));\n#include <tonemapping_fragment>`);
    shader.fragmentShader = fs;
  };
  sky.material.customProgramCacheKey = () => 'sky-gain-night';
  return sky;
}
