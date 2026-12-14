import './race.css';
import { MISS_PENALTY } from './courses.js';
import { MEDAL_NAMES } from './race.js';

// Menu (run select), race HUD, countdown, point popups and the results screen.

const $ = (id) => document.getElementById(id);
const fmt = (t) => {
  if (t == null) return '--:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};
const MEDAL_CLASS = ['gold', 'silver', 'bronze'];

export class RaceUI {
  constructor(race, { onPlay, onFree, onMenu }) {
    this.race = race;
    this.onPlay = onPlay;
    this.el = {
      menu: $('start'), list: $('run-list'), hud: $('race-hud'), time: $('r-time'),
      gates: $('r-gates'), score: $('r-score'), combo: $('r-combo'), bar: $('r-bar'),
      count: $('countdown'), pops: $('pops'), split: $('r-split'), results: $('results'),
    };
    $('free-ride').addEventListener('click', onFree);
    $('res-retry').addEventListener('click', () => { this.hideResults(); race.restart(); });
    $('res-next').addEventListener('click', () => { this.hideResults(); onPlay(race.index + 1); });
    $('res-menu').addEventListener('click', () => { this.hideResults(); onMenu(); });

    race.on('start', () => this.showHud(true));
    race.on('free', () => this.showHud(false));
    race.on('menu', () => { this.showHud(false); this.renderMenu(); });
    race.on('count', ({ n }) => this.bigCount(String(n)));
    race.on('go', () => this.bigCount('GO!', true));
    race.on('points', ({ pts, label, combo }) => this.pop(`${label} <b>+${pts}</b>${combo > 1 ? ` <i>x${combo}</i>` : ''}`));
    race.on('missed', ({ penalty }) => this.pop(`Missed gate <b class="bad">+${penalty}s</b>`, 'bad'));
    race.on('crash', () => this.pop('Crash <b class="bad">combo lost</b>', 'bad'));
    race.on('split', ({ delta }) => this.showSplit(delta));
    race.on('finish', (r) => setTimeout(() => this.showResults(r), 1200));
    this.renderMenu();
  }

  renderMenu() {
    const r = this.race;
    this.el.list.innerHTML = '';
    r.courses.forEach((c, i) => {
      const rec = r.record(c.id);
      const open = r.isUnlocked(i);
      const b = document.createElement('button');
      b.className = 'run-card' + (open ? '' : ' locked');
      const medal = rec?.medal != null ? `<span class="medal ${MEDAL_CLASS[rec.medal]}" title="${MEDAL_NAMES[rec.medal]}"></span>` : '';
      b.innerHTML = `
        <div class="rc-top"><span class="rc-num">${i + 1}</span><span class="rc-name">${c.name}</span>${medal}</div>
        <div class="rc-blurb">${open ? c.blurb : `Get a medal on ${r.courses[i - 1].name} to unlock`}</div>
        <div class="rc-meta"><span>${c.length} m</span><span>Gold ${fmt(c.medals[0])}</span>
          <span>Best ${fmt(rec?.bestTime)}</span>${rec?.bestScore ? `<span>${rec.bestScore} pts</span>` : ''}</div>`;
      if (open) b.addEventListener('click', () => this.onPlay(i));
      else b.disabled = true;
      this.el.list.appendChild(b);
    });
  }

  showHud(on) {
    document.body.classList.toggle('racing', on);
    this.el.split.className = '';
    this.el.pops.innerHTML = '';
  }

  update() {
    const r = this.race;
    if (!r.course || !(r.mode === 'running' || r.mode === 'countdown' || r.mode === 'finished')) return;
    const pen = r.missed * MISS_PENALTY;
    this.el.time.textContent = fmt(r.time + pen);
    this.el.gates.textContent = `${r.made}/${r.course.gates.length}`;
    this.el.score.textContent = r.points;
    this.el.combo.textContent = `x${r.combo}`;
    this.el.combo.classList.toggle('hot', r.combo > 1);
    this.el.bar.style.width = `${(r.progress() * 100).toFixed(1)}%`;
  }

  bigCount(text, go = false) {
    const c = this.el.count;
    c.textContent = text;
    c.className = 'show' + (go ? ' go' : '');
    void c.offsetWidth; // restart the animation
    c.classList.add('anim');
    clearTimeout(this._countT);
    this._countT = setTimeout(() => { c.className = ''; }, go ? 700 : 950);
  }

  pop(html, cls = '') {
    const d = document.createElement('div');
    d.className = 'pop ' + cls;
    d.innerHTML = html;
    this.el.pops.prepend(d);
    while (this.el.pops.children.length > 4) this.el.pops.lastChild.remove();
    setTimeout(() => d.classList.add('out'), 1600);
    setTimeout(() => d.remove(), 2100);
  }

  showSplit(delta) {
    const s = this.el.split;
    s.textContent = `${delta <= 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)}`;
    s.className = 'show ' + (delta <= 0 ? 'good' : 'bad');
    clearTimeout(this._splitT);
    this._splitT = setTimeout(() => { s.className = ''; }, 1800);
  }

  showResults(r) {
    const head = r.medal != null ? `${MEDAL_NAMES[r.medal]} medal` : 'Finished';
    const medalIcon = r.medal != null ? `<div class="medal big ${MEDAL_CLASS[r.medal]}"></div>` : '';
    const nextNeed = r.medal == null ? `Bronze is ${fmt(r.def.medals[2])}` :
      r.medal > 0 ? `${MEDAL_NAMES[r.medal - 1]} is ${fmt(r.def.medals[r.medal - 1])}` : 'Fastest medal there is';
    $('res-body').innerHTML = `
      ${medalIcon}
      <h2>${head}</h2>
      <div class="res-course">${r.def.name}</div>
      <div class="res-time">${fmt(r.total)}${r.newTime ? '<span class="tag">Best time</span>' : ''}</div>
      <div class="res-sub">${nextNeed}${r.prevTime != null && !r.newTime ? ` · your best ${fmt(r.prevTime)}` : ''}</div>
      <table class="res-table">
        <tr><td>Gates</td><td>${r.made}/${r.gates}${r.missed ? ` <span class="bad">(${r.missed} missed, +${r.missed * MISS_PENALTY}s)</span>` : ''}</td></tr>
        <tr><td>Crashes</td><td>${r.crashes}</td></tr>
        <tr><td>Best trick</td><td>${r.bestTrick ? `${r.bestTrick.label} (${r.bestTrick.pts})` : '-'}</td></tr>
        <tr><td>Close calls</td><td>${r.nearMisses}</td></tr>
        <tr><td>Time bonus</td><td>${r.bonus}</td></tr>
        <tr class="sum"><td>Score</td><td>${r.points}${r.newScore ? '<span class="tag">Best</span>' : ''}</td></tr>
      </table>
      ${r.unlocked ? `<div class="unlock">Unlocked: ${r.unlocked.name}</div>` : ''}`;
    $('res-next').classList.toggle('hidden', !r.hasNext);
    this.el.results.classList.remove('hidden');
    document.body.classList.add('results');
  }

  hideResults() {
    this.el.results.classList.add('hidden');
    document.body.classList.remove('results');
  }
}
