import * as THREE from 'three';
import { detectQuality, createRenderer, createLights, createSky } from './renderer.js';
import { Terrain, pathX, heightAt } from './terrain.js';
import { Skier } from './skier.js';
import { ChaseCamera } from './camera.js';
import { controls, initControls, haptic } from './controls.js';
import { AdaptiveQuality, FrameLimiter, MODES } from './quality.js';
import { Hud } from './hud.js';
import { createBackdrop } from './backdrop.js';
import { SnowTrails } from './trails.js';
import { PowderSpray } from './powder.js';
import { snowUniforms } from './snow.js';
import { PostFX } from './postfx.js';

const canvas = document.getElementById('game');
const quality = detectQuality();
const renderer = createRenderer(canvas, quality);
const scene = new THREE.Scene();
const sky = createSky(scene, quality, renderer);
const lights = createLights(scene, quality);
const backdrop = createBackdrop(scene);
const adaptive = new AdaptiveQuality({ renderer, scene, lights, quality });

const terrain = new Terrain(scene, quality);
const skier = new Skier(scene);
const chase = new ChaseCamera(window.innerWidth / window.innerHeight);
const hud = new Hud();
const post = new PostFX(renderer, scene, chase.camera, quality);
adaptive.onChange(() => { post.setQuality(quality); post.setSize(); sky.setFar(quality.fogFar); });
initControls(canvas);
const trails = new SnowTrails(renderer, scene, skier, quality);
const powder = new PowderSpray(scene, skier, quality);
adaptive.onChange(() => powder.setQuality(quality));

skier.reset();
terrain.update(skier.position.x, skier.position.z, Infinity);

skier.on('land', ({ airTime, spin }) => {
  const turns = Math.round(Math.abs(spin) / (Math.PI * 2) * 2) / 2; // nearest 180
  const deg = turns * 360;
  if (deg >= 180) hud.flash(`${deg}!`);
  else if (airTime > 1) hud.flash(`${airTime.toFixed(1)}s air`);
  chase.shake = Math.min(1, airTime * 0.4);
  if (airTime > 0.4) haptic(Math.min(60, 15 + airTime * 20));
});
skier.on('respawn', () => chase.snap());
skier.on('crash', ({ reason }) => {
  hud.flash(reason === 'tree' ? 'Tree!' : 'Wipeout!', 1.8);
  chase.shake = 1;
  haptic([40, 40, 80]);
});

// Exposed for other systems (snow trails, audio, debugging).
export const game = { THREE, pathX, heightAt, scene, renderer, camera: chase.camera, terrain, skier, controls, quality, lights, adaptive, trails, powder, snowUniforms, sky, post };
window.game = game;

let playing = false;
const startEl = document.getElementById('start');
document.getElementById('go').addEventListener('click', () => {
  startEl.classList.add('hidden');
  document.body.classList.add('playing');
  playing = true;
  canvas.focus?.();
  // phones: go fullscreen so the browser bars don't eat the screen
  if (controls.isTouch && !document.fullscreenElement) {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  }
});

// Graphics setting on the start screen: Auto (adaptive) or a fixed tier.
const gfxBtn = document.getElementById('gfx');
const gfxLabel = () => { gfxBtn.textContent = `Graphics: ${quality.mode[0].toUpperCase()}${quality.mode.slice(1)}`; };
gfxLabel();
gfxBtn.addEventListener('click', () => {
  adaptive.setMode(MODES[(MODES.indexOf(quality.mode) + 1) % MODES.length]);
  gfxLabel();
});

// Pause: corner button, Esc / P, or leaving the tab.
const pausedEl = document.getElementById('paused');
function setPaused(p) {
  if (!playing) return;
  game.paused = p;
  pausedEl.classList.toggle('hidden', !p);
}
document.getElementById('resume').addEventListener('click', () => setPaused(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

// ?fps shows frame rate and the current quality level
const fpsEl = document.getElementById('fps');
const showFps = new URLSearchParams(location.search).has('fps');
if (showFps) fpsEl.classList.remove('hidden');
let fpsTimer = 0;

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  chase.camera.aspect = window.innerWidth / window.innerHeight;
  chase.camera.updateProjectionMatrix();
  post.setSize();
}
window.addEventListener('resize', resize);

const timer = new THREE.Timer();
timer.connect(document);
export function frame(dt) {
  if (playing) skier.update(dt, controls, terrain);
  else skier.animate(dt, controls);
  trails.update(dt);
  terrain.update(skier.position.x, skier.position.z, quality.chunkBuildsPerFrame);
  lights.follow(skier.position, skier.velocity);
  snowUniforms.sunDir.value.copy(lights.sun.position).sub(lights.sun.target.position).normalize();
  chase.update(dt, skier);
  powder.update(dt, chase.camera, renderer);
  backdrop.follow(chase.camera);
  sky.follow(chase.camera, dt);
  hud.update(dt, skier);
  post.render(dt);
}
game.frame = frame;
game.snapCamera = () => chase.snap();
game.start = () => document.getElementById('go').click();

// On touch devices with 90-120 Hz screens, draw at 60 to save battery and heat.
const limiter = new FrameLimiter(controls.isTouch);
let lastDraw = 0;
renderer.setAnimationLoop((t) => {
  if (controls.consumePause()) setPaused(!game.paused);
  if (!limiter.shouldDraw(t)) return;
  timer.update(t);
  const dt = timer.getDelta();
  if (game.paused) { lastDraw = 0; return; }
  if (lastDraw) adaptive.sample((t - lastDraw) / 1000);
  lastDraw = t;
  frame(Math.min(dt, 0.05));
  if (showFps && (fpsTimer -= dt) <= 0) {
    fpsTimer = 0.5;
    fpsEl.textContent = `${adaptive.fps.toFixed(0)} fps  ${quality.tier} x${quality.scale.toFixed(2)}  pr ${renderer.getPixelRatio().toFixed(2)}`;
  }
});
