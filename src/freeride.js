import { buildCourse, gateLocal } from './courses.js';
import { runAt, runFrame } from './world.js';
import { CHALLENGES, CHALLENGE_BY_ID, SPOTS, TOKENS, MAX_STARS, medalFor, lowerIsBetter } from './spots.js';

// Free ride activities: challenges you ride into, tokens to collect, secret
// spots to find, and the outfits they unlock. Everything is saved.
//
// The game calls update(dt) every frame while free riding (not on a lift).
// Events (on(name, fn)):
//   token  {token, count, total}
//   spot   {spot, count, total}
//   start  {def}                    a challenge began
//   tick   {}                       (none; the UI reads `active` each frame)
//   result {def, value, medal, prev, best, newBest, text}
//   fail   {def, reason}
//   unlock {unlock}
//   change {}                       anything in the save changed

const STORE = 'powderline.freeride.v1';
const _f = {};

// Outfits unlocked by playing free ride (looks in skiermodel.js).
export const UNLOCKS = [
  { look: 'sunset', label: 'Sunset outfit', need: { stars: 3 }, text: 'Earn 3 challenge stars' },
  { look: 'retro', label: 'Retro outfit', need: { tokens: 12 }, text: 'Collect 12 tokens' },
  { look: 'camo', label: 'Snow Camo outfit', need: { spots: 6 }, text: 'Find 6 secret spots' },
  { look: 'neon', label: 'Neon outfit', need: { stars: 21 }, text: 'Earn 21 challenge stars' },
  { look: 'gold', label: 'Gold outfit', need: { tokens: TOKENS.length, golds: 7 }, text: `Collect all ${TOKENS.length} tokens and win 7 golds` },
];

const fmtTime = (t) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${s.toFixed(2)} s`;
};
export function formatValue(def, v) {
  if (v == null) return '-';
  switch (def.kind) {
    case 'trial': case 'slalom': return fmtTime(v);
    case 'speed': return `${Math.round(v)} km/h`;
    case 'air': return `${v.toFixed(1)} m`;
    case 'tricks': return `${Math.round(v)} pts`;
    case 'race': return v === 0 ? 'Won' : v === 1 ? 'Close 2nd' : 'Finished';
    default: return String(v);
  }
}
export const MEDAL_NAMES = ['Gold', 'Silver', 'Bronze'];

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE)) || {};
    return { tokens: s.tokens || [], spots: s.spots || [], ch: s.ch || {} };
  } catch { return { tokens: [], spots: [], ch: {} }; }
}

export class FreeRide {
  constructor({ skier, race, view, riders }) {
    this.skier = skier;
    this.race = race;
    this.view = view; // CourseView for the active trial / slalom / race
    this.riders = riders;
    this.save = load();
    this.got = new Set(this.save.tokens);
    this.found = new Set(this.save.spots);
    this.listeners = {};
    this.active = null;
    this._prev = new Map(); // challenge id -> last 'along' at its start gate
    this._spotT = 0;
    this._lastGround = { x: 0, z: 0 };
    this._unlocked = new Set(UNLOCKS.filter((u) => this.meets(u)).map((u) => u.look));

    skier.on('land', (e) => this.onLand(e));
    skier.on('crash', (e) => this.onCrash(e));
    race.on('points', (e) => { if (this.active?.def.kind === 'tricks' && race.mode === 'free') this.active.points += e.pts; });
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, data) { for (const fn of this.listeners[name] || []) fn(data); }

  // ---- progress ----
  medal(id) { return this.save.ch[id]?.medal ?? null; }
  best(id) { return this.save.ch[id]?.best ?? null; }
  get stars() {
    let n = 0;
    for (const c of CHALLENGES) { const m = this.medal(c.id); if (m != null) n += 3 - m; }
    return n;
  }
  get golds() { return CHALLENGES.filter((c) => this.medal(c.id) === 0).length; }
  get counts() {
    return { stars: this.stars, maxStars: MAX_STARS, tokens: this.got.size, maxTokens: TOKENS.length, spots: this.found.size, maxSpots: SPOTS.length, golds: this.golds };
  }
  meets(u) {
    const c = this.counts;
    const n = u.need;
    return (!n.stars || c.stars >= n.stars) && (!n.tokens || c.tokens >= n.tokens) && (!n.spots || c.spots >= n.spots) && (!n.golds || c.golds >= n.golds);
  }
  // locked outfits can't be picked
  lookAllowed(name) {
    const u = UNLOCKS.find((x) => x.look === name);
    return !u || this._unlocked.has(name);
  }

  persist() {
    this.save.tokens = [...this.got];
    this.save.spots = [...this.found];
    try { localStorage.setItem(STORE, JSON.stringify(this.save)); } catch { /* private mode */ }
    for (const u of UNLOCKS) {
      if (!this._unlocked.has(u.look) && this.meets(u)) {
        this._unlocked.add(u.look);
        this.emit('unlock', { unlock: u });
      }
    }
    this.emit('change', {});
  }

  reset() {
    this.save = { tokens: [], spots: [], ch: {} };
    this.got.clear();
    this.found.clear();
    this._unlocked = new Set();
    this.persist();
  }

  // ---- per frame (free ride only) ----
  update(dt) {
    const s = this.skier;
    const p = s.position;
    this.updateRivals();
    if (s.onSnow && !s.crashed) { this._lastGround.x = p.x; this._lastGround.z = p.z; }
    this.checkTokens();
    if ((this._spotT -= dt) <= 0) { this._spotT = 0.25; this.checkSpots(); }
    this.checkGates();
    if (this.active) this.updateActive(dt);
  }

  checkTokens() {
    const s = this.skier;
    if (s.crashed) return;
    const p = s.position;
    const cy = p.y + 0.9; // body centre
    for (const t of TOKENS) {
      const dx = t.x - p.x, dz = t.z - p.z;
      if (dx * dx + dz * dz > 7) continue;
      if (Math.abs(t.y - cy) > 2.2 || this.got.has(t.id)) continue;
      this.got.add(t.id);
      this.emit('token', { token: t, count: this.got.size, total: TOKENS.length });
      this.persist();
    }
  }

  checkSpots() {
    const p = this.skier.position;
    const r = Math.hypot(p.x, p.z);
    for (const sp of SPOTS) {
      if (this.found.has(sp.id)) continue;
      const hit = sp.edge ? r > sp.edge : Math.hypot(sp.x - p.x, sp.z - p.z) < sp.radius;
      if (!hit) continue;
      this.found.add(sp.id);
      this.emit('spot', { spot: sp, count: this.found.size, total: SPOTS.length });
      this.persist();
    }
  }

  // start arches (and speed traps, which work any time)
  checkGates() {
    const s = this.skier;
    const p = s.position;
    for (const c of CHALLENGES) {
      const g = c.start;
      const dx = p.x - g.x, dz = p.z - g.z;
      if (dx * dx + dz * dz > 120 * 120) { this._prev.delete(c.id); continue; }
      const l = gateLocal(g, p.x, p.z);
      const before = this._prev.get(c.id);
      this._prev.set(c.id, l.along);
      if (before == null || before >= 0 || l.along < 0 || s.crashed) continue;
      if (Math.abs(l.lateral) > g.half + 1) continue;
      if (c.kind === 'speed') this.speedTrap(c);
      else if (!this.active || this.active.def.id === c.id) this.start(c);
    }
  }

  // race rivals stand at their start, waiting for you, when you're near
  updateRivals() {
    const p = this.skier.position;
    const w = this._waiting;
    if (w && (this.active || Math.hypot(w.def.x - p.x, w.def.z - p.z) > 320)) {
      if (!this.active || this.active.rival !== w.rider) this.riders.remove(w.rider);
      this._waiting = null;
    }
    if (this._waiting || this.active) return;
    for (const c of CHALLENGES) {
      if (c.kind !== 'race' || Math.hypot(c.x - p.x, c.z - p.z) > 240) continue;
      this._waiting = { def: c, rider: this.riders.rival(c) };
      break;
    }
  }

  speedTrap(def) {
    const kmh = this.skier.speed * 3.6;
    this.finish(def, kmh, { keepActive: true });
  }

  // ---- challenges ----
  start(def) {
    this.cancel(true);
    const a = { def, t: 0, points: 0, next: 0, made: 0, missed: 0, phase: 'go' };
    if (def.kind === 'trial' || def.kind === 'slalom' || def.kind === 'race') {
      const course = def.kind === 'race'
        ? { gates: [], start: def.start, finish: def.finish }
        : buildCourse({ run: def.run, r0: def.r0, length: def.length, spacing: def.spacing, width: def.width, sway: def.sway || 0, airGates: false, seed: def.id.length * 31 + def.r0 });
      course.start = def.start;
      course.finish = def.finish;
      a.course = course;
      this.view.build(course);
    }
    if (def.kind === 'tricks') {
      a.course = { gates: [], start: def.start, finish: def.finish };
      this.view.build(a.course);
    }
    if (def.kind === 'race') {
      const w = this._waiting;
      a.rival = w && w.def === def ? w.rider : this.riders.rival(def);
      this._waiting = null;
      a.rival.hold(false);
      a.rivalT = null;
    }
    if (def.kind === 'air') a.phase = 'approach';
    this.active = a;
    this.emit('start', { def });
  }

  // stop the current challenge (travel, summit, lift, menu)
  cancel(silent = false) {
    const a = this.active;
    if (!a) return;
    this.active = null;
    this.view.clear();
    if (a.rival) this.riders.remove(a.rival);
    if (!silent) this.emit('fail', { def: a.def, reason: 'Cancelled' });
  }

  fail(reason) {
    const def = this.active.def;
    this.cancel(true);
    this.emit('fail', { def, reason });
  }

  // back to the start of the current challenge (R / restart button)
  restartActive() {
    const a = this.active;
    if (!a) return false;
    const def = a.def;
    this.cancel(true);
    this.skier.home = def.spawn;
    this.skier.reset();
    this.emit('restart', { def });
    return true;
  }

  updateActive(dt) {
    const a = this.active;
    const def = a.def;
    const s = this.skier;
    const p = s.position;
    a.t += dt;
    if (a.course) this.view.update(dt, a.next);

    // wandered off (back uphill or far off the side of the run)
    const r = Math.hypot(p.x, p.z);
    const f = runFrame(def.runRef, r, _f);
    if (Math.hypot(f.x - p.x, f.z - p.z) > def.runRef.W + 120 || r < def.start.r - 250) return this.fail('Off course');

    switch (def.kind) {
      case 'trial':
      case 'slalom': {
        const g = a.course.gates[a.next];
        if (g) {
          const l = gateLocal(g, p.x, p.z);
          if (l.along >= 0) {
            if (Math.abs(l.lateral) <= g.half) { g.state = 'made'; a.made++; } else { g.state = 'missed'; a.missed++; this.emit('missed', { penalty: this.penalty(def) }); }
            a.next++;
          }
        } else if (gateLocal(def.finish, p.x, p.z).along >= 0) {
          this.finish(def, a.t + a.missed * this.penalty(def));
        }
        if (a.t > def.medals[2] * 2.5) this.fail('Too slow');
        break;
      }
      case 'tricks':
        if (gateLocal(def.finish, p.x, p.z).along >= 0) this.finish(def, a.points);
        else if (a.t >= def.limit) this.finish(def, a.points, { timeUp: true });
        break;
      case 'air':
        if (a.phase === 'approach') {
          // past the kicker without leaving the ground, or took too long
          const k = def.kicker;
          const along = (p.x - k.x) * -k.ux + (p.z - k.z) * -k.uz;
          // only a take-off from the kicker itself counts (not a hop on the way)
          if (s.airborne && along > -6 && along < 12) { a.phase = 'air'; a.from = { ...this._lastGround }; }
          else if ((along > 40 && !s.airborne) || a.t > 20) this.fail('Missed the kicker');
        }
        break;
      case 'race': {
        const r = a.rival;
        const rp = r.position;
        if (a.rivalT == null && gateLocal(def.finish, rp.x, rp.z).along >= 0) {
          a.rivalT = a.t;
          this.emit('rival', { name: def.rival.name });
        }
        if (gateLocal(def.finish, p.x, p.z).along >= 0) {
          const behind = a.rivalT == null ? -1 : a.t - a.rivalT;
          const medal = behind < 0 ? 0 : behind < 5 ? 1 : 2;
          a.raceTime = a.t;
          a.behind = behind;
          this.finish(def, medal);
        } else if (a.rivalT != null && a.t - a.rivalT > 90) this.fail(`${def.rival.name} won`);
        break;
      }
    }
  }

  penalty(def) { return def.kind === 'slalom' ? 2 : 3; }

  onLand({ position }) {
    const a = this.active;
    if (!a || a.def.kind !== 'air' || a.phase !== 'air') return;
    const len = Math.hypot(position.x - a.from.x, position.z - a.from.z);
    this.finish(a.def, len);
  }

  onCrash() {
    const a = this.active;
    if (!a) return;
    if (a.def.kind === 'air' && a.phase === 'air') this.fail('Crashed the landing');
  }

  // record a result; medal from the challenge's targets
  finish(def, value, { keepActive = false, timeUp = false } = {}) {
    const a = this.active;
    if (!keepActive) {
      this.active = null;
      // leave the course up a moment so the finish arch doesn't vanish under you
      clearTimeout(this._clearT);
      const rival = a?.rival;
      this._clearT = setTimeout(() => {
        if (!this.active) this.view.clear();
        if (rival) this.riders.remove(rival);
      }, 2500);
    }
    const medal = medalFor(def, value);
    const prev = this.save.ch[def.id] || null;
    const better = def.kind === 'race' ? (x, y) => x < y : lowerIsBetter(def) ? (x, y) => x < y : (x, y) => x > y;
    const newBest = !prev || prev.best == null || better(value, prev.best);
    const rec = {
      best: newBest ? value : prev.best,
      medal: prev?.medal == null ? medal : medal == null ? prev.medal : Math.min(prev.medal, medal),
    };
    const improved = medal != null && (prev?.medal == null || medal < prev.medal);
    this.save.ch[def.id] = rec;
    this.persist();
    this.emit('result', { def, value, medal, prev, rec, newBest, improved, timeUp, race: def.kind === 'race' ? { time: a?.raceTime, behind: a?.behind } : null });
  }

  // where you are on the active challenge, 0..1
  progress() {
    const a = this.active;
    if (!a || !a.def.r1) return 0;
    const p = this.skier.position;
    return Math.min(1, Math.max(0, (Math.hypot(p.x, p.z) - a.def.r0) / a.def.length));
  }

  // the run you're on (for hints)
  static runHere(x, z) { return runAt(x, z).run; }
}

export { CHALLENGES, CHALLENGE_BY_ID, SPOTS, TOKENS };
