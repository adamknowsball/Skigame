import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Post-processing, scaled by quality tier:
//   low     straight to the screen (phones that struggle get no extra passes)
//   medium  HDR buffer -> bloom at quarter resolution -> tone map + vignette
//   high    same, with 4x MSAA in the HDR buffer and bloom at half resolution
// Bloom only catches what is far brighter than lit snow: the sun, ice glints
// and sun-lit spray, so the snow itself stays crisp.

const POST_TIERS = {
  low: { enabled: false },
  medium: { enabled: true, samples: 0, bloomScale: 0.25, bloom: 0.12 },
  high: { enabled: true, samples: 4, bloomScale: 0.5, bloom: 0.14 },
};

// Final pass: tone mapping and sRGB (as OutputPass) plus a soft vignette and a
// cool tint in the shadows / warm tint in the highlights (both set per time of day).
function patchOutput(pass) {
  const m = pass.material;
  m.uniforms.vignette = { value: 0.22 };
  m.uniforms.aspect = { value: 1 };
  m.uniforms.gradeLo = { value: new THREE.Vector3(0.97, 0.99, 1.04) };
  m.uniforms.gradeHi = { value: new THREE.Vector3(1.02, 1.0, 0.97) };
  m.uniforms.saturation = { value: 1.12 };
  m.fragmentShader = m.fragmentShader
    .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse;\nuniform float vignette;\nuniform float aspect;\nuniform vec3 gradeLo;\nuniform vec3 gradeHi;\nuniform float saturation;')
    .replace('gl_FragColor = texture2D( tDiffuse, vUv );', /* glsl */ `
      gl_FragColor = texture2D( tDiffuse, vUv );
      vec2 vq = (vUv - 0.5) * vec2(aspect, 1.0);
      gl_FragColor.rgb *= 1.0 - vignette * smoothstep(0.25, 1.05, dot(vq, vq) * 1.6);
      float lum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      float hi = smoothstep(0.15, 1.5, lum);
      gl_FragColor.rgb *= mix(gradeLo, gradeHi, hi);
      // AgX is a little flat: win back some saturation (it runs before tone mapping)
      gl_FragColor.rgb = max(mix(vec3(lum), gl_FragColor.rgb, saturation), 0.0);
    `);
  m.needsUpdate = true;
}

export class PostFX {
  constructor(renderer, scene, camera, quality) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.composer = null;
    this.setQuality(quality);
  }

  build(cfg) {
    this.dispose();
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: cfg.samples });
    const composer = new EffectComposer(r, rt);
    composer.setPixelRatio(r.getPixelRatio());
    composer.setSize(window.innerWidth, window.innerHeight);
    composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), cfg.bloom, 0.35, 4.0);
    // UnrealBloomPass blurs at half the size it is given; shrink it further on weaker tiers
    const setBloomSize = bloom.setSize.bind(bloom);
    bloom.setSize = (w, h) => setBloomSize(Math.max(64, Math.round(w * cfg.bloomScale * 2)), Math.max(64, Math.round(h * cfg.bloomScale * 2)));
    bloom.setSize(size.x, size.y);
    composer.addPass(bloom);
    const out = new OutputPass();
    patchOutput(out);
    composer.addPass(out);
    this.output = out;
    this.bloom = bloom;
    this.composer = composer;
    this.setSize();
    if (this.grade) this.setGrade(this.grade);
  }

  // colour grade and glow for the time of day (timeofday.js)
  setGrade(p) {
    this.grade = p;
    if (!this.composer) return;
    const u = this.output.uniforms;
    u.gradeLo.value.set(...p.gradeLo);
    u.gradeHi.value.set(...p.gradeHi);
    u.saturation.value = p.sat;
    u.vignette.value = p.vignette;
    this.bloom.strength = this.cfg.bloom * p.bloom;
  }

  setQuality(quality) {
    const cfg = POST_TIERS[quality.tier] || POST_TIERS.medium;
    if (cfg === this.cfg) return;
    this.cfg = cfg;
    if (cfg.enabled) this.build(cfg);
    else this.dispose();
  }

  // call after the renderer's size or pixel ratio changed
  setSize() {
    if (!this.composer) return;
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.output.uniforms.aspect.value = window.innerWidth / Math.max(1, window.innerHeight);
  }

  render(dt) {
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    if (!this.composer) return;
    this.composer.renderTarget1.dispose();
    this.composer.renderTarget2.dispose();
    for (const p of this.composer.passes) p.dispose?.();
    this.composer = null;
  }
}
