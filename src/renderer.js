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

// Physically based sky (Preetham scattering + clouds), aerial-perspective fog,
// and an environment map baked from that sky so the snow picks up blue sky
// light in the shade and warm light on the sun side.
export function createSky(scene, quality, renderer) {
  scene.fog = new THREE.FogExp2(HAZE_COLOR, fogDensity(quality.fogFar));
  scene.background = HAZE_COLOR.clone();

  const sky = makeSky(1800);
  sky.frustumCulled = false;
  sky.renderOrder = -2;
  scene.add(sky);

  // Environment lighting: the same sky, plus bright snow below the horizon
  // (snowfields bounce a lot of light back up into shadows).
  if (renderer) {
    const envScene = new THREE.Scene();
    const envSky = makeSky(60);
    envSky.material.uniforms.showSunDisc.value = 0; // the sun itself is the directional light
    envScene.add(envSky);
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(80, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.62, 0.68, 0.76) }),
    );
    ground.position.y = -1;
    envScene.add(ground);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(envScene, 0.02, 0.1, 200, { size: quality.tier === 'low' ? 64 : 128 });
    scene.environment = env.texture;
    scene.environmentIntensity = 0.7;
    pmrem.dispose();
    envScene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }

  return {
    mesh: sky,
    follow(cam, dt = 0) {
      sky.position.copy(cam.position);
      sky.material.uniforms.time.value += dt;
    },
    // FogExp2 has no far distance; keep the old knob meaning "mostly hazed out here"
    setFar(far) { scene.fog.density = fogDensity(far); },
  };
}

// ~84% haze at `far` (chunk edges hide behind it)
function fogDensity(far) { return 1.35 / far; }

const SKY_GAIN = 1.0;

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
  // the sky shader writes absolute radiance; bring it in line with the sun light
  sky.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <tonemapping_fragment>',
      // Clamped: the raw sun disc overflows half-float buffers (NaN in bloom and
      // the env map), and a sky under the bloom threshold keeps the glow to
      // ice glints instead of a haze over the whole screen.
      `gl_FragColor.rgb = min(gl_FragColor.rgb * ${SKY_GAIN.toFixed(3)}, vec3(3.0));\n#include <tonemapping_fragment>`,
    );
  };
  sky.material.customProgramCacheKey = () => 'sky-gain';
  return sky;
}
