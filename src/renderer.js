import * as THREE from 'three';

// Every quality knob lives here so it can be scaled in one place.
export function detectQuality() {
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
  return mobile
    ? { pixelRatio: Math.min(window.devicePixelRatio, 1.5), shadows: true, shadowMapSize: 1024, antialias: false,
        chunkSegments: 32, chunksSide: 2, chunksAhead: 4, fogFar: 380 }
    : { pixelRatio: Math.min(window.devicePixelRatio, 2), shadows: true, shadowMapSize: 2048, antialias: true,
        chunkSegments: 48, chunksSide: 3, chunksAhead: 5, fogFar: 480 };
}

export function createRenderer(canvas, quality) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance' });
  renderer.setPixelRatio(quality.pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer;
}

export function createLights(scene, quality) {
  const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x8aa0bd, 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  const c = sun.shadow.camera;
  c.left = -45; c.right = 45; c.top = 45; c.bottom = -45; c.near = 1; c.far = 260;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  scene.add(sun);
  scene.add(sun.target);
  const offset = new THREE.Vector3(60, 110, 40);
  return {
    hemi,
    sun,
    // keep the shadow frustum centred on the player
    follow(p) {
      sun.position.copy(p).add(offset);
      sun.target.position.copy(p);
    },
  };
}

export function createSky(scene, quality) {
  const horizon = new THREE.Color(0xc9dcef);
  scene.fog = new THREE.Fog(horizon, 80, quality.fogFar);
  scene.background = horizon;
  const geo = new THREE.SphereGeometry(1000, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { top: { value: new THREE.Color(0x3f78c4) }, bottom: { value: horizon } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; vec4 p = modelViewMatrix*vec4(position,1.0); gl_Position = projectionMatrix*p; gl_Position.z = gl_Position.w; }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = normalize(vP).y; gl_FragColor = vec4(mix(bottom, top, pow(clamp(h*1.4+0.05,0.0,1.0),0.6)),1.0); }',
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);
  return sky;
}
