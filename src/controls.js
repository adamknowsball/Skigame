// All player input goes through this one object. Physics only reads `controls`.
//   steer: -1 (left) .. 1 (right), analog
//   tuck, brake: booleans (in the air: front flip / back flip)
//   jumpHeld: jump key/button held (in the air: grab)
//   consumeJump() / consumeRestart() / consumePause(): edge-triggered presses
export const controls = {
  steer: 0,
  tuck: false,
  brake: false,
  jumpHeld: false,
  _jump: false,
  _restart: false,
  isTouch: false,
  consumeJump() { const j = this._jump; this._jump = false; return j; },
  consumeRestart() { const r = this._restart; this._restart = false; return r; },
  pressJump() { this._jump = true; },
  pressRestart() { this._restart = true; },
  _pause: false,
  consumePause() { const p = this._pause; this._pause = false; return p; },
  pressPause() { this._pause = true; },
};

const keys = new Set();
let touchSteer = 0;
let touchTuck = false;
let touchBrake = false;
let touchJump = false;

function refresh() {
  let k = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) k -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) k += 1;
  controls.steer = Math.max(-1, Math.min(1, k + touchSteer));
  controls.tuck = keys.has('ArrowUp') || keys.has('KeyW') || touchTuck;
  controls.brake = keys.has('ArrowDown') || keys.has('KeyS') || touchBrake;
  controls.jumpHeld = keys.has('Space') || touchJump;
}

export function initControls(canvas) {
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    if (e.code === 'Space') { controls.pressJump(); e.preventDefault(); }
    if (e.code === 'KeyR') controls.pressRestart();
    if (e.code === 'Escape' || e.code === 'KeyP') controls.pressPause();
    refresh();
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); refresh(); });
  window.addEventListener('blur', () => { keys.clear(); refresh(); });

  // Touch: drag anywhere on the canvas to steer (analog, relative to where the finger went down).
  // A small stick appears under the thumb; if the finger goes past full lock the centre
  // follows it, so steering back the other way responds immediately.
  controls.isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  if (controls.isTouch) document.body.classList.add('is-touch');
  const stick = document.getElementById('t-stick');
  const knob = stick?.querySelector('i');
  let steerId = null;
  let startX = 0;
  let startY = 0;
  const range = () => Math.max(50, Math.min(window.innerWidth, window.innerHeight) * 0.16);
  const showStick = (x, y, dx) => {
    if (!stick) return;
    stick.style.transform = `translate(${x}px, ${y}px)`;
    knob.style.transform = `translateX(${dx}px)`;
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || steerId !== null) return;
    steerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
    stick?.classList.add('on');
    showStick(startX, startY, 0);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== steerId) return;
    const R = range();
    let dx = e.clientX - startX;
    if (dx > R) { startX = e.clientX - R; dx = R; }
    if (dx < -R) { startX = e.clientX + R; dx = -R; }
    // small dead zone, then a gentle curve for fine carving near the centre
    const raw = dx / R;
    const a = Math.max(0, (Math.abs(raw) - 0.06) / 0.94);
    touchSteer = Math.sign(raw) * (0.55 * a + 0.45 * a * a);
    showStick(startX, startY, dx);
    refresh();
  });
  const end = (e) => {
    if (e.pointerId !== steerId) return;
    steerId = null;
    touchSteer = 0;
    stick?.classList.remove('on');
    refresh();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  // no long-press menus / text selection on phones
  window.addEventListener('contextmenu', (e) => e.preventDefault());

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
  const tap = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
  };
  // jump: tap to pop, keep holding in the air to grab
  hold('t-jump', (v) => { touchJump = v; if (v) { controls.pressJump(); haptic(12); } });
  tap('t-restart', () => controls.pressRestart());
  tap('t-pause', () => controls.pressPause());
}

// Short vibration on phones that support it (Android; iOS Safari ignores it).
export function haptic(ms) {
  if (controls.isTouch && navigator.vibrate) {
    try { navigator.vibrate(ms); } catch { /* not allowed yet */ }
  }
}
