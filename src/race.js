import { COURSES, MISS_PENALTY, buildCourse, gateLocal } from './courses.js';
import { summitSpawn } from './world.js';

// Game mode for timed runs: countdown, gates, tricks, near misses, finish.
// It does not move the skier; main.js asks it which controls to feed the skier
// (`race.holding` = stand in the start gate, `race.coasting` = brake after the finish).
//
// Scoring (first version, numbers are guesses to tune):
//   gate made      100
//   air            120 per second in the air (jumps over 0.9 s only)
//   spins          180: 250, 360: 600, 540: 1000, 720: 1500, 900+: 2200
//   flips          900 each (back or front), grabs 200 + 400 per second held,
//                  taking off switch 150; names read like "Switch Backflip 540 Japan"
//   near miss      150 (skim past a tree at speed)
//   all of it is multiplied by the combo: +0.5 for every 3 clean gates in a row (max x4)
//   a missed gate (+3 s) or a crash resets the combo
//   finish bonus   50 per second under the bronze time

// v2: the open mountain (v1 records were on the old single valley)
const STORE = 'powderline.runs.v2';
const SPIN_POINTS = [[900, 2200], [720, 1500], [540, 1000], [360, 600], [180, 250]];

function loadSave() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}

// Points and a name for one landed jump.
export function scoreTrick({ airTime, spin, flips, grab, grabTime, sw }) {
  const deg = Math.round(Math.abs(spin) / Math.PI) * 180;
  let base = 0;
  const parts = [];
  if (sw && (deg >= 180 || flips || grab)) { base += 150; parts.push('Switch'); }
  if (flips) {
    const n = Math.abs(flips);
    base += 900 * n * (n > 1 ? 1.3 : 1);
    parts.push((n === 2 ? 'Double ' : n === 3 ? 'Triple ' : n > 3 ? `${n}x ` : '') + (flips > 0 ? 'Backflip' : 'Frontflip'));
  }
  for (const [d, p] of SPIN_POINTS) if (deg >= d) { base += p; parts.push(deg >= 900 ? `${deg}` : `${d}`); break; }
  if (grab && grabTime > 0.15) { base += Math.round(200 + 400 * Math.min(grabTime, 2)); parts.push(grab); }
  if (airTime > 0.9) {
    base += Math.round(airTime * 120);
    if (!parts.length) parts.push(`${airTime.toFixed(1)}s air`);
  }
  return { base: Math.round(base), label: parts.join(' ') };
}

export const MEDAL_NAMES = ['Gold', 'Silver', 'Bronze'];

export class Race {
  constructor({ skier, terrain, view }) {
    this.skier = skier;
    this.terrain = terrain;
    this.view = view;
    this.save = loadSave();
    this.mode = 'menu'; // menu | countdown | running | finished | free
    this.listeners = {};
    this.unlockAll = new URLSearchParams(location.search).has('unlock');
    skier.on('land', (e) => this.onLand(e));
    skier.on('crash', (e) => this.onCrash(e));
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, data) { for (const fn of this.listeners[name] || []) fn(data); }

  get courses() { return COURSES; }
  record(id) { return this.save[id] || null; }
  isUnlocked(i) {
    if (this.unlockAll || i === 0) return true;
    const prev = this.record(COURSES[i - 1].id);
    return !!(prev && prev.medal != null);
  }

  get holding() { return this.mode === 'countdown'; }
  get coasting() { return this.mode === 'finished'; }
  get active() { return this.mode === 'countdown' || this.mode === 'running'; }

  // ---- flow ----
  startCourse(index) {
    this.index = index;
    this.def = COURSES[index];
    this.course = buildCourse(this.def);
    this.skier.home = this.course.spawn;
    this.view.build(this.course);
    this.restart();
  }

  restart() {
    this.view.reset();
    this.skier.reset();
    this.mode = 'countdown';
    this.countdown = 3;
    this.goAt = 0;
    this.time = 0;
    this.next = 0;
    this.made = 0;
    this.missed = 0;
    this.crashes = 0;
    this.points = 0;
    this.streak = 0;
    this.combo = 1;
    this.bestTrick = null;
    this.nearMisses = 0;
    this.splits = [];
    this._near = [];
    this._seenTrees = new WeakSet();
    this._crashCool = 0;
    this.emit('start', { course: this.course });
    this.emit('count', { n: 3 });
  }

  freeRide() {
    this.view.clear();
    this.course = null;
    this.mode = 'free';
    this.skier.home = summitSpawn();
    this.skier.reset();
    this.emit('free', {});
  }

  toMenu() {
    this.view.clear();
    this.course = null;
    this.mode = 'menu';
    this.skier.home = summitSpawn();
    this.skier.reset();
    this.emit('menu', {});
  }

  // ---- per frame ----
  update(dt) {
    if (this.course) this.view.update(dt, this.next);
    if (this.mode === 'countdown') {
      const before = Math.ceil(this.countdown);
      // online races start on the clock, not on frames, so everyone goes together
      if (this.goAt) this.countdown = (this.goAt - performance.now()) / 1000;
      else this.countdown -= dt;
      const now = Math.ceil(this.countdown);
      if (this.countdown <= 0) {
        this.mode = 'running';
        this.emit('go', {});
      } else if (now !== before) this.emit('count', { n: now });
      return;
    }
    if (this.mode !== 'running') return;
    this.time += dt;
    this._crashCool -= dt;
    const p = this.skier.position;

    // gates, in order
    const g = this.course.gates[this.next];
    if (g) {
      const l = gateLocal(g, p.x, p.z);
      if (l.along >= 0) {
        if (Math.abs(l.lateral) <= g.half) this.gateMade(g);
        else this.gateMissed(g);
        this.next++;
      }
    } else {
      const l = gateLocal(this.course.finish, p.x, p.z);
      if (l.along >= 0) this.finish();
    }

    this.checkNearMiss(dt);
  }

  addPoints(base, label) {
    const pts = Math.round(base * this.combo);
    this.points += pts;
    this.emit('points', { pts, label, combo: this.combo });
    return pts;
  }

  gateMade(g) {
    g.state = 'made';
    this.made++;
    this.streak++;
    this.combo = Math.min(4, 1 + Math.floor(this.streak / 3) * 0.5);
    this.addPoints(100, g.kind === 'air' ? 'Air gate' : 'Gate');
    this.split(g);
  }

  gateMissed(g) {
    g.state = 'missed';
    this.missed++;
    this.streak = 0;
    this.combo = 1;
    this.emit('missed', { penalty: MISS_PENALTY });
    this.split(g);
  }

  // time at this gate (with penalties so far) vs. the best run's time at the same gate
  split(g) {
    const t = this.time + this.missed * MISS_PENALTY;
    this.splits[g.index] = t;
    const best = this.record(this.def.id)?.splits?.[g.index];
    if (best != null) this.emit('split', { delta: t - best });
  }

  onLand({ airTime, spin, flips = 0, grab = null, grabTime = 0, switchTakeoff: sw = false }) {
    if (this.mode !== 'running' && this.mode !== 'free') return;
    const { base, label } = scoreTrick({ airTime, spin, flips, grab, grabTime, sw });
    if (!base) return;
    if (this.mode === 'free') { this.emit('points', { pts: base, label, combo: 1 }); return; }
    const pts = this.addPoints(base, label);
    if (!this.bestTrick || pts > this.bestTrick.pts) this.bestTrick = { pts, label };
  }

  onCrash() {
    if (this.mode !== 'running') return;
    this.crashes++;
    this.streak = 0;
    this.combo = 1;
    this._near.length = 0;
    this._crashCool = 1.5;
    this.emit('crash', {});
  }

  // Skimming past a tree at speed: counts once the skier is safely past it.
  checkNearMiss(dt) {
    const s = this.skier;
    for (let i = this._near.length - 1; i >= 0; i--) {
      const n = this._near[i];
      n.t -= dt;
      if (n.t <= 0) {
        this._near.splice(i, 1);
        if (!s.crashed) { this.nearMisses++; this.addPoints(150, 'Close call'); }
      }
    }
    if (s.crashed || s.speed < 12 || this._crashCool > 0) return;
    const p = s.position;
    const t = this.terrain.treeHit(p.x, p.y, p.z, 1.9);
    if (t && !this._seenTrees.has(t)) {
      this._seenTrees.add(t);
      this._near.push({ t: 0.5 });
    }
  }

  finish() {
    this.mode = 'finished';
    const total = this.time + this.missed * MISS_PENALTY;
    const m = this.def.medals.findIndex((lim) => total <= lim);
    const medal = m < 0 ? null : m;
    const bonus = Math.max(0, Math.round((this.def.medals[2] - total) * 50));
    this.points += bonus;
    const prev = this.record(this.def.id);
    const newTime = !prev || prev.bestTime == null || total < prev.bestTime;
    const newScore = !prev || this.points > (prev.bestScore || 0);
    const rec = {
      bestTime: newTime ? total : prev.bestTime,
      bestScore: newScore ? this.points : prev.bestScore,
      medal: prev?.medal == null ? medal : medal == null ? prev.medal : Math.min(prev.medal, medal),
      splits: newTime ? this.splits.slice() : prev.splits,
    };
    const unlockedNext = this.index + 1 < COURSES.length && !this.isUnlocked(this.index + 1);
    this.save[this.def.id] = rec;
    try { localStorage.setItem(STORE, JSON.stringify(this.save)); } catch { /* private mode */ }
    this.emit('finish', {
      def: this.def, total, raw: this.time, missed: this.missed, made: this.made,
      gates: this.course.gates.length, crashes: this.crashes, points: this.points, bonus,
      medal, newTime, newScore, prevTime: prev?.bestTime, bestTrick: this.bestTrick,
      nearMisses: this.nearMisses, unlocked: unlockedNext && this.isUnlocked(this.index + 1) ? COURSES[this.index + 1] : null,
      hasNext: this.index + 1 < COURSES.length && this.isUnlocked(this.index + 1),
    });
  }

  // progress 0..1 down the course
  progress() {
    if (!this.course) return 0;
    const p = this.skier.position;
    return Math.min(1, Math.max(0, (Math.hypot(p.x, p.z) - this.course.r0) / this.course.length));
  }
}
