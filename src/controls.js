// All player input goes through this one object. Physics only reads `controls`.
//   steer: -1 (left) .. 1 (right), analog
//   tuck, brake: booleans
//   consumeJump() / consumeRestart(): edge-triggered presses
export const controls = {
  steer: 0,
  tuck: false,
  brake: false,
  _jump: false,
  _restart: false,
  isTouch: false,
  consumeJump() { const j = this._jump; this._jump = false; return j; },
  consumeRestart() { const r = this._restart; this._restart = false; return r; },
  pressJump() { this._jump = true; },
  pressRestart() { this._restart = true; },
};

const keys = new Set();
let touchSteer = 0;
let touchTuck = false;
let touchBrake = false;

function refresh() {
  let k = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) k -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) k += 1;
  controls.steer = Math.max(-1, Math.min(1, k + touchSteer));
  controls.tuck = keys.has('ArrowUp') || keys.has('KeyW') || touchTuck;
  controls.brake = keys.has('ArrowDown') || keys.has('KeyS') || touchBrake;
}

export function initControls(canvas) {
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    if (e.code === 'Space') { controls.pressJump(); e.preventDefault(); }
    if (e.code === 'KeyR') controls.pressRestart();
    refresh();
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); refresh(); });
  window.addEventListener('blur', () => { keys.clear(); refresh(); });

  // Touch: drag anywhere on the canvas to steer (analog, relative to where the finger went down).
  controls.isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  if (controls.isTouch) document.body.classList.add('is-touch');
  let steerId = null;
  let startX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || steerId !== null) return;
    steerId = e.pointerId;
    startX = e.clientX;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== steerId) return;
    const range = Math.min(window.innerWidth, window.innerHeight) * 0.22;
    touchSteer = Math.max(-1, Math.min(1, (e.clientX - startX) / range));
    refresh();
  });
  const end = (e) => {
    if (e.pointerId !== steerId) return;
    steerId = null;
    touchSteer = 0;
    refresh();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  const hold = (id, set) => {
    const el = document.getElementById(id);
    if (!el) return;
    const on = (e) => { e.preventDefault(); set(true); el.classList.add('on'); refresh(); };
    const off = () => { set(false); el.classList.remove('on'); refresh(); };
    el.addEventListener('pointerdown', on);
    el.addEventListener('pointerup', off);
    el.addEventListener('pointercancel', off);
    el.addEventListener('pointerleave', off);
  };
  hold('t-tuck', (v) => { touchTuck = v; });
  hold('t-brake', (v) => { touchBrake = v; });
  const jump = document.getElementById('t-jump');
  if (jump) jump.addEventListener('pointerdown', (e) => { e.preventDefault(); controls.pressJump(); });
}
