import { Online } from './online.js'; // first: its key guard must run before the game's key handlers
import * as THREE from 'three';
import { detectQuality, createRenderer, createLights, createSky } from './renderer.js';
import { Terrain, heightAt } from './terrain.js';
import * as world from './world.js';
import { runAt, summitSpawn, RUNS, WORLD_EDGE } from './world.js';
import { createLandmarks } from './landmarks.js';
import { Skier } from './skier.js';
import { LOOKS } from './skiermodel.js';
import { ChaseCamera } from './camera.js';
import { controls, initControls, haptic } from './controls.js';
import { AdaptiveQuality, FrameLimiter, MODES } from './quality.js';
import { Hud } from './hud.js';
import { createBackdrop } from './backdrop.js';
import { SnowTrails } from './trails.js';
import { PowderSpray } from './powder.js';
import { snowUniforms } from './snow.js';
import { CourseView } from './gates.js';
import { Race } from './race.js';
import { RaceUI } from './raceui.js';
import { PostFX } from './postfx.js';
import { createContactShadow } from './contact.js';
import { SkiAudio } from './audio.js';
import { Lifts } from './lifts.js';
import { createVillages } from './village.js';
import { MountainMap } from './map.js';
import { Riders, autopilot } from './npcs.js';
import { FreeRide, CHALLENGE_BY_ID, TOKENS, SPOTS } from './freeride.js';
import { FreeRideView } from './freerideview.js';
import { FreeRideUI } from './freerideui.js';
import { TimeOfDay } from './timeofday.js';

const canvas = document.getElementById('game');
const quality = detectQuality();
const renderer = createRenderer(canvas, quality);
const scene = new THREE.Scene();
const sky = createSky(scene, quality, renderer);
const lights = createLights(scene, quality);
const backdrop = createBackdrop(scene, quality);
const adaptive = new AdaptiveQuality({ renderer, scene, lights, quality });

const terrain = new Terrain(scene, quality);
createLandmarks(scene);
const villages = createVillages(scene);
const lifts = new Lifts(scene, quality);
const skier = new Skier(scene);
const chase = new ChaseCamera(window.innerWidth / window.innerHeight);
const hud = new Hud();
const post = new PostFX(renderer, scene, chase.camera, quality);
adaptive.onChange(() => { post.setQuality(quality); post.setSize(); sky.setFar(quality.fogFar); });
initControls(canvas);
const trails = new SnowTrails(renderer, scene, skier, quality);
const powder = new PowderSpray(scene, skier, quality);
const contact = createContactShadow(scene, renderer, skier, trails);
adaptive.onChange(() => powder.setQuality(quality));
// time of day: sun/moon, sky, haze, snow, glow (start screen and pause buttons, L key)
const tod = new TimeOfDay({ renderer, scene, sky, lights, backdrop, post, powder, snowUniforms, villages });
const timeBtns = [document.getElementById('time'), document.getElementById('time-pause')].filter(Boolean);
const timeLabel = () => { for (const b of timeBtns) b.textContent = `Time: ${tod.label}`; };
timeLabel();
for (const b of timeBtns) b.addEventListener('click', () => { tod.next(); timeLabel(); });
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyL' && !e.repeat) { tod.next(); timeLabel(); hud.flash(tod.label, 1.2); }
});
const audio = new SkiAudio(skier, { terrain });
audio.addMuteButton(document.getElementById('sound'));
audio.addMuteButton(document.getElementById('sound-pause'));

skier.reset();
terrain.update(skier.position.x, skier.position.z, Infinity);

skier.on('land', ({ airTime, spin }) => {
  // trick points and popups are handled by the race (race.js / raceui.js)
  chase.shake = Math.min(1, airTime * 0.4);
  if (airTime > 0.4) haptic(Math.min(60, 15 + airTime * 20));
});
skier.on('respawn', () => chase.snap());
skier.on('crash', ({ reason }) => {
  hud.flash(reason === 'tree' ? (terrain.lastHit?.label || (terrain.lastHit?.rock ? 'Rock!' : 'Tree!')) : 'Wipeout!', 1.8);
  chase.shake = 1;
  haptic([40, 40, 80]);
});

// Exposed for other systems (snow trails, audio, debugging).
export const game = { THREE, heightAt, RUNS, world, scene, renderer, camera: chase.camera, terrain, skier, controls, quality, lights, adaptive, trails, powder, snowUniforms, sky, post, audio, lifts, villages, tod };
window.game = game;

// Runs: start gate, gates, finish, timer, score. Free ride is the whole open mountain.
const courseView = new CourseView(scene);
const race = new Race({ skier, terrain, view: courseView });

// Free ride activities: challenges you ride into, tokens, secret spots, other
// riders on the mountain (fewer on slow phones), outfits to unlock.
const riders = new Riders(scene, terrain, { count: quality.tier === 'low' ? 2 : quality.tier === 'medium' ? 4 : 6, trails });
const freeride = new FreeRide({ skier, race, view: new CourseView(scene), riders });
const frView = new FreeRideView(scene, freeride);
skier.rig.lookAllowed = (name) => freeride.lookAllowed(name);
if (!freeride.lookAllowed(skier.rig.look)) skier.rig.setLook('black');
game.riders = riders;
game.autopilot = autopilot;
game.spots = { TOKENS, SPOTS };
game.goToChallenge = (id) => goToChallenge(CHALLENGE_BY_ID[id]);
game.freeride = freeride;
freeride.on('token', () => { audio.chime('token'); haptic(20); });
freeride.on('spot', () => audio.chime('spot'));
freeride.on('start', () => audio.chime('start'));
freeride.on('fail', ({ reason }) => { if (reason !== 'Cancelled') audio.chime('fail'); });
let retry = null; // the challenge R / restart goes back to, for a while after a result
freeride.on('result', ({ def, medal }) => {
  audio.chime(medal != null ? 'medal' : 'fail');
  if (def.kind !== 'speed') retry = { def, until: performance.now() + 9000 };
});
freeride.on('start', () => { retry = null; });

// Online: other players on the mountain (peer to peer, no server), race together.
const online = new Online({
  scene, trails, skier, race, hud, isTouch: controls.isTouch,
  look: () => skier.rig.look,
  enterFree: () => { if (!playing || race.mode !== 'free') freeRide(); else setPaused(false); },
  joinRace: (course, startsIn, slot) => {
    raceUI.hideResults();
    enterPlay();
    setPaused(false);
    lifts.cancel(skier);
    freeride.cancel(true);
    frUI.toggle(false);
    if (map.open) map.toggle(false);
    race.startCourse(course);
    // your own lane in the start gate
    const h = race.course.spawn;
    skier.home = { ...h, x: h.x + Math.cos(h.yaw) * slot, z: h.z - Math.sin(h.yaw) * slot };
    skier.reset();
    race.countdown = Math.max(1, startsIn / 1000);
    race.goAt = performance.now() + race.countdown * 1000;
    chase.snap();
  },
  onOpenChange: (open) => {
    audio.setActive(!open && playing && !game.paused);
    if (open) audio.update(0);
  },
});
game.online = online;
race.on('finish', (r) => online.finished(r));
race.on('menu', () => online.endRace());
race.on('free', () => online.endRace());
document.getElementById('play-online')?.addEventListener('click', () => online.show(true));
document.getElementById('online-pause')?.addEventListener('click', () => online.show(true));
let playing = false;
const startEl = document.getElementById('start');
function enterPlay() {
  startEl.classList.add('hidden');
  document.body.classList.add('playing');
  playing = true;
  canvas.focus?.();
  // phones: go fullscreen so the browser bars don't eat the screen
  if (controls.isTouch && !document.fullscreenElement) {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  }
}
function showMenu() {
  lifts.cancel(skier);
  freeride.cancel(true);
  frUI.toggle(false);
  playing = false;
  game.paused = false;
  pausedEl.classList.add('hidden');
  document.body.classList.remove('playing');
  startEl.classList.remove('hidden');
  race.toMenu();
  chase.snap();
}
game.race = race;
const freeRide = () => { enterPlay(); race.freeRide(); chase.snap(); hud.flash('Pick a side and drop in', 2.4); };
document.body.classList.toggle('freeride', false);
race.on('free', () => document.body.classList.add('freeride'));
race.on('start', () => { lifts.cancel(skier); freeride.cancel(true); document.body.classList.remove('freeride'); });
race.on('menu', () => document.body.classList.remove('freeride'));

// Free ride: back to the summit (T or the mountain button), run names as you
// enter them, and a hint at the bottom of the mountain.
function toSummit() {
  if (!playing || race.mode !== 'free') return;
  if (lifts.riding) { lifts.skip(skier); chase.snap(); hud.flash('Top of the lift', 1.4); return; }
  freeride.cancel();
  skier.home = summitSpawn();
  skier.reset();
  chase.snap();
  hud.flash('Summit', 1.4);
}
window.addEventListener('keydown', (e) => { if (e.code === 'KeyT' && !e.repeat) toSummit(); });

// Lifts: stop at a bottom station in free ride and press E (or the lift button)
// to ride up. Jump drops off the chair, T / the summit button skips to the top.
const liftPrompt = document.getElementById('lift-prompt');
let nearLift = null;
let promptText = '';
function boardLift() {
  if (!playing || game.paused || race.mode !== 'free' || lifts.riding || !nearLift || skier.crashed) return;
  if (lifts.board(skier, nearLift)) {
    freeride.cancel();
    chase.snap();
    controls.consumeJump();
    hud.flash(nearLift.name, 1.6);
  }
}
window.addEventListener('keydown', (e) => { if (e.code === 'KeyE' && !e.repeat) boardLift(); });
document.getElementById('t-lift')?.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); boardLift(); });
function setPrompt(text) {
  if (text === promptText) return;
  promptText = text;
  liftPrompt.textContent = text;
  liftPrompt.classList.toggle('hidden', !text);
}
function liftTick() {
  const free = playing && race.mode === 'free';
  nearLift = free && !lifts.riding && !skier.crashed && skier.speed < 9 ? lifts.near(skier.position) : null;
  document.body.classList.toggle('can-ride', !!nearLift);
  document.body.classList.toggle('riding', lifts.riding);
  const touch = controls.isTouch;
  if (lifts.riding) {
    const drop = lifts.canDrop ? (touch ? ' · Jump to drop off' : ' · Space drop off') : '';
    setPrompt(`${lifts.name()}${drop} · ${touch ? '⛰' : 'T'} skip to the top`);
  }
  else if (nearLift) setPrompt(touch ? `Tap 🚡 to ride the ${nearLift.name}` : `Press E to ride the ${nearLift.name}`);
  else setPrompt('');
}

// Camera angles (C or the camera button) and outfits (start screen).
const nextCamera = () => hud.flash(chase.nextMode(), 1.2);
window.addEventListener('keydown', (e) => { if (e.code === 'KeyC' && !e.repeat) nextCamera(); });
document.getElementById('t-cam')?.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); nextCamera(); });
const lookBtn = document.getElementById('look');
const lookLabel = () => { if (lookBtn) lookBtn.textContent = `Outfit: ${LOOKS[skier.rig.look].label}`; };
lookLabel();
lookBtn?.addEventListener('click', () => { skier.rig.nextLook(); lookLabel(); });
document.getElementById('t-summit')?.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); toSummit(); });
const _where = {};
let whereT = 0;
let lastRun = null;
let baseT = 0;
let atEdge = false;
function freeRideTick(dt) {
  if ((whereT -= dt) > 0) return;
  whereT = 0.5;
  const p = skier.position;
  runAt(p.x, p.z, _where);
  const run = _where.mask > 0.6 ? _where.run : null;
  if (run && run !== lastRun) hud.flash(_where.canyon > 0.5 ? `${run.name}: the slot` : run.name, 1.6);
  if (run || _where.mask < 0.1) lastRun = run;
  // at the bottom and stopped: suggest going back up
  const hint = controls.isTouch ? 'Ride a lift up, or tap ⛰ for the summit' : 'Ride a lift up, or press T for the summit';
  if (_where.r > 3350 && skier.speed < 3 && !skier.crashed) {
    baseT += 0.5;
    if (baseT === 2) hud.flash(hint, 2.5);
  } else baseT = 0;
  const edge = _where.r > WORLD_EDGE - 100;
  if (edge && !atEdge) hud.flash(`Edge of the map. ${hint}`, 2.5);
  atEdge = edge;
}
// Map: minimap in the HUD, full trail map on N / the map button / a tap on the
// minimap. The game waits while the full map is open. In free ride (or from the
// start screen) pick a place on it to ride from there.
const map = new MountainMap({
  skier, race, lifts, isTouch: controls.isTouch,
  freeride,
  onTravel: (p) => {
    if (!playing) freeRide();
    lifts.cancel(skier);
    freeride.cancel(true);
    skier.home = p.spawn;
    skier.reset();
    if (p.spawn.still) skier.velocity.set(0, 0, 0); // lift stations and villages: standing still
    chase.snap();
    hud.flash(p.name, 1.8);
  },
  onOpenChange: (open) => {
    audio.setActive(!open && playing && !game.paused);
    if (open) audio.update(0);
  },
});
game.map = map;
map.remotes = online.remotes;
function toggleMap() {
  if (game.paused) return;
  frUI.toggle(false);
  map.toggle();
}

// Journal: J, the progress chip under the minimap, the start screen or pause.
// The game waits while it's open. Go rides to a challenge's start.
function goToChallenge(def) {
  if (!playing) freeRide();
  if (race.mode !== 'free') return;
  lifts.cancel(skier);
  freeride.cancel(true);
  skier.home = def.spawn;
  skier.reset();
  chase.snap();
  hud.flash(def.name, 1.8);
}
const frUI = new FreeRideUI(freeride, skier, {
  isTouch: controls.isTouch,
  canTravel: () => race.mode === 'free' || race.mode === 'menu',
  onGo: goToChallenge,
  onLook: (name) => { skier.rig.setLook(name); lookLabel(); },
  onOpenChange: (open) => {
    audio.setActive(!open && playing && !game.paused);
    if (open) audio.update(0);
  },
});
freeride.on('unlock', () => lookLabel());
function toggleJournal() {
  if (game.paused || map.open) return;
  frUI.toggle();
}
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'KeyJ') { toggleJournal(); e.preventDefault(); }
  else if (frUI.open && (e.code === 'Escape' || e.code === 'KeyP')) { frUI.toggle(false); e.stopImmediatePropagation(); }
}, true);
document.getElementById('open-journal')?.addEventListener('click', () => frUI.toggle(true));
document.getElementById('journal-pause')?.addEventListener('click', () => { setPaused(false); frUI.toggle(true); });
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.code === 'KeyN') { toggleMap(); e.preventDefault(); }
  // Esc closes the map instead of pausing
  else if (map.open && (e.code === 'Escape' || e.code === 'KeyP')) { map.toggle(false); e.stopImmediatePropagation(); }
}, true);
document.getElementById('t-map')?.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); toggleMap(); });
document.getElementById('open-map')?.addEventListener('click', () => map.toggle(true));

const raceUI = new RaceUI(race, {
  onPlay: (i) => { online.endRace(); enterPlay(); race.startCourse(i); chase.snap(); },
  onFree: freeRide,
  onMenu: showMenu,
});
// skier stands still in the start gate / brakes to a stop after the finish
const idle = { steer: 0, tuck: false, brake: false, consumeJump: () => false, consumeRestart: () => false };
const coast = { ...idle, brake: true };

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
  audio.setActive(!p);
  if (p) audio.update(0);
}
document.getElementById('resume').addEventListener('click', () => setPaused(false));
document.getElementById('quit').addEventListener('click', showMenu);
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

const netState = (animate = true) => ({
  skier, ctl: controls, playing, animate,
  racing: !!online.together && race.active,
});

const timer = new THREE.Timer();
timer.connect(document);
export function frame(dt) {
  if (playing && race.course && controls.consumeRestart() && race.mode !== 'finished') { race.restart(); chase.snap(); }
  // free ride: R / restart goes back to the start of the challenge you're on (or just did)
  if (playing && race.mode === 'free' && !lifts.riding) {
    if (retry && performance.now() > retry.until) retry = null;
    if ((freeride.active || retry) && controls.consumeRestart()) {
      const def = freeride.active?.def || retry.def;
      retry = null;
      freeride.cancel(true);
      skier.home = def.spawn;
      skier.reset();
      chase.snap();
      hud.flash(def.name, 1.4);
    }
  }
  if (!playing) controls.consumeRestart();
  // cars move first, so a rider sits on their car's position for this frame
  lifts.update(dt, chase.camera.position);
  if (lifts.riding) {
    controls.consumeRestart();
    if (controls.consumeJump() && lifts.canDrop) { lifts.drop(skier); hud.flash('Drop!', 1); }
    else if (lifts.updateRide(dt, skier, idle) === 'top') { chase.snap(); hud.flash('Top of the lift', 1.4); }
  } else if (!playing || race.holding) skier.animate(dt, idle);
  else skier.update(dt, race.coasting ? coast : controls, terrain);
  liftTick();
  race.update(dt);
  raceUI.update();
  trails.update(dt);
  terrain.update(skier.position.x, skier.position.z, quality.chunkBuildsPerFrame, skier.velocity.x, skier.velocity.z);
  const free = playing && race.mode === 'free';
  if (free && !lifts.riding) { freeRideTick(dt); freeride.update(dt); }
  riders.update(dt, skier.position, chase.camera.position, free);
  online.update(dt, netState());
  frView.update(dt, free || race.mode === 'menu', skier.position);
  frUI.update(free);
  lights.follow(skier.position, skier.velocity);
  snowUniforms.sunDir.value.copy(lights.sun.position).sub(lights.sun.target.position).normalize();
  chase.update(dt, skier);
  powder.update(dt, chase.camera, renderer);
  backdrop.follow(chase.camera);
  sky.follow(chase.camera, dt);
  tod.update(dt, chase.camera);
  hud.update(dt, skier);
  if (playing) map.updateMini(dt);
  contact.update();
  audio.setActive(playing && !game.paused);
  audio.update(dt);
  post.render(dt);
}
game.frame = frame;
game.snapCamera = () => chase.snap();
game.chase = chase;
game.start = (i = 0) => raceUI.onPlay(i);
game.freeRide = freeRide;


// On touch devices with 90-120 Hz screens, draw at 60 to save battery and heat.
const limiter = new FrameLimiter(controls.isTouch);
let lastDraw = 0;
let mapNetT = 0;
renderer.setAnimationLoop((t) => {
  if (controls.consumePause()) setPaused(!game.paused);
  if (!limiter.shouldDraw(t)) return;
  timer.update(t);
  const dt = timer.getDelta();
  map.bake(controls.isTouch ? 2 : 3);
  // menus open: the game waits, but online players keep hearing from us
  const waiting = map.open || frUI.open || game.paused || online.open;
  if (waiting) online.update(Math.min(dt, 0.05), netState(false));
  if (map.open) {
    if (online.net.count && (mapNetT -= dt) <= 0) { mapNetT = 0.5; map._dirty = true; }
    map.render(); lastDraw = 0; return;
  }
  if (waiting) { lastDraw = 0; return; }
  if (lastDraw) adaptive.sample((t - lastDraw) / 1000);
  lastDraw = t;
  frame(Math.min(dt, 0.05));
  if (showFps && (fpsTimer -= dt) <= 0) {
    fpsTimer = 0.5;
    fpsEl.textContent = `${adaptive.fps.toFixed(0)} fps  ${quality.tier} x${quality.scale.toFixed(2)}  pr ${renderer.getPixelRatio().toFixed(2)}`;
  }
});
