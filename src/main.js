import * as THREE from 'three';
import { detectQuality, createRenderer, createLights, createSky } from './renderer.js';
import { Terrain, pathX, heightAt } from './terrain.js';
import { Skier } from './skier.js';
import { ChaseCamera } from './camera.js';
import { controls, initControls } from './controls.js';
import { Hud } from './hud.js';
import { createBackdrop } from './backdrop.js';
import { SnowTrails } from './trails.js';
import { PowderSpray } from './powder.js';
import { snowUniforms } from './snow.js';

const canvas = document.getElementById('game');
const quality = detectQuality();
const renderer = createRenderer(canvas, quality);
const scene = new THREE.Scene();
createSky(scene, quality);
const lights = createLights(scene, quality);
const backdrop = createBackdrop(scene);

const terrain = new Terrain(scene, quality);
const skier = new Skier(scene);
const chase = new ChaseCamera(window.innerWidth / window.innerHeight);
const hud = new Hud();
initControls(canvas);
const trails = new SnowTrails(renderer, scene, skier, quality);
const powder = new PowderSpray(scene, skier, quality);

skier.reset();
terrain.update(skier.position.x, skier.position.z, Infinity);

skier.on('land', ({ airTime, spin }) => {
  const turns = Math.round(Math.abs(spin) / (Math.PI * 2) * 2) / 2; // nearest 180
  const deg = turns * 360;
  if (deg >= 180) hud.flash(`${deg}!`);
  else if (airTime > 1) hud.flash(`${airTime.toFixed(1)}s air`);
  chase.shake = Math.min(1, airTime * 0.4);
});
skier.on('respawn', () => chase.snap());
skier.on('crash', ({ reason }) => {
  hud.flash(reason === 'tree' ? 'Tree!' : 'Wipeout!', 1.8);
  chase.shake = 1;
});

// Exposed for other systems (snow trails, audio, debugging).
export const game = { THREE, pathX, heightAt, scene, renderer, camera: chase.camera, terrain, skier, controls, quality, lights, trails, powder, snowUniforms };
window.game = game;

let playing = false;
const startEl = document.getElementById('start');
document.getElementById('go').addEventListener('click', () => {
  startEl.classList.add('hidden');
  document.body.classList.add('playing');
  playing = true;
  canvas.focus?.();
});

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  chase.camera.aspect = window.innerWidth / window.innerHeight;
  chase.camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

const timer = new THREE.Timer();
timer.connect(document);
export function frame(dt) {
  if (playing) skier.update(dt, controls, terrain);
  else skier.animate(dt, controls);
  trails.update(dt);
  terrain.update(skier.position.x, skier.position.z, 2);
  lights.follow(skier.position);
  snowUniforms.sunDir.value.copy(lights.sun.position).sub(lights.sun.target.position).normalize();
  chase.update(dt, skier);
  powder.update(dt, chase.camera, renderer);
  backdrop.follow(chase.camera);
  hud.update(dt, skier);
  renderer.render(scene, chase.camera);
}
game.frame = frame;
game.snapCamera = () => chase.snap();
game.start = () => document.getElementById('go').click();

renderer.setAnimationLoop((t) => {
  timer.update(t);
  if (game.paused) return;
  frame(Math.min(timer.getDelta(), 0.05));
});
