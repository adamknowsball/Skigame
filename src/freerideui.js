import './freeride.css';
import { gateLocal } from './courses.js';
import { LOOKS } from './skiermodel.js';
import { CHALLENGES, SPOTS, TOKENS, lowerIsBetter } from './spots.js';
import { UNLOCKS, formatValue, MEDAL_NAMES } from './freeride.js';

// Free ride screens: the progress chip under the minimap (tap it for the
// journal), the challenge HUD, the "challenge ahead" prompt, result cards,
// little toasts for tokens / spots / unlocks, and the journal itself (all
// challenges with medals and a button to go there, secret spots, outfits).

const $ = (id) => document.getElementById(id);
const MEDAL_CLASS = ['gold', 'silver', 'bronze'];
const starsHtml = (medal) => {
  const n = medal == null ? 0 : 3 - medal;
  return `<span class="fr-stars">${'★'.repeat(n)}<i>${'★'.repeat(3 - n)}</i></span>`;
};

export class FreeRideUI {
  // opts: { isTouch, onGo(def), onSpot(spot), onOpenChange(open), onLook(name) }
  constructor(fr, skier, opts) {
    this.fr = fr;
    this.skier = skier;
    this.opts = opts;
    this.el = {
      chip: $('fr-chip'), hud: $('ch-hud'), title: $('ch-title'), value: $('ch-value'), sub: $('ch-sub'), bar: $('ch-bar'),
      prompt: $('ch-prompt'), result: $('ch-result'), toasts: $('fr-toasts'), journal: $('journal'), jBody: $('j-body'),
    };
    this.open = false;
    this._promptText = '';
    this._resultT = null;
    this.el.chip.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.toggle(true); });
    $('j-close').addEventListener('click', () => this.toggle(false));
    this.el.journal.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) {
        const def = CHALLENGES.find((c) => c.id === go.dataset.go);
        this.toggle(false);
        opts.onGo?.(def);
        return;
      }
      const look = e.target.closest('[data-look]');
      if (look && !look.disabled) { opts.onLook?.(look.dataset.look); this.renderJournal(); }
      if (e.target.closest('#j-reset')) {
        if (this._armed) { fr.reset(); this._armed = false; this.renderJournal(); } else {
          this._armed = true;
          e.target.textContent = 'Tap again to wipe all free ride progress';
        }
      }
    });

    fr.on('change', () => this.renderChip());
    fr.on('token', ({ count, total }) => this.toast(`<b class="tok">●</b> Token ${count}/${total}`, 'token'));
    fr.on('spot', ({ spot, count, total }) => this.toast(`Secret spot found: <b>${spot.name}</b> <small>${count}/${total}</small>`, 'spot', 3.2));
    fr.on('unlock', ({ unlock }) => this.toast(`Unlocked: <b>${unlock.label}</b> <small>pick it in the journal</small>`, 'unlock', 4));
    fr.on('start', ({ def }) => this.toast(`${def.info.icon} ${def.name}: go!`, 'start', 1.6));
    fr.on('fail', ({ def, reason }) => { if (reason !== 'Cancelled') this.toast(`${def.name}: ${reason}`, 'bad', 2.4); });
    fr.on('missed', ({ penalty }) => this.toast(`Missed flag <b class="bad">+${penalty}s</b>`, 'bad', 1.2));
    fr.on('rival', ({ name }) => this.toast(`${name} is down!`, 'bad', 1.6));
    fr.on('result', (r) => this.showResult(r));
    this.renderChip();
  }

  renderChip() {
    const c = this.fr.counts;
    this.el.chip.innerHTML = `<span><b class="tok">●</b>${c.tokens}<small>/${c.maxTokens}</small></span><span><b class="star">★</b>${c.stars}<small>/${c.maxStars}</small></span><span><b class="pin">⌖</b>${c.spots}<small>/${c.maxSpots}</small></span>`;
  }

  // ---- per frame ----
  update(free) {
    document.body.classList.toggle('fr-on', free);
    const a = this.fr.active;
    document.body.classList.toggle('challenge', !!(free && a));
    if (!free) { this.setPrompt(''); return; }
    if (a) {
      const def = a.def;
      this.el.title.textContent = `${def.info.icon} ${def.name}`;
      let value = '', sub = '';
      switch (def.kind) {
        case 'trial': case 'slalom': {
          const pen = a.missed * this.fr.penalty(def);
          value = formatValue(def, a.t + pen);
          const next = def.medals.findIndex((m) => a.t + pen <= m);
          sub = `${def.kind === 'slalom' ? 'Flags' : 'Checkpoints'} ${a.made}/${a.course.gates.length}` + (next >= 0 ? ` · ${MEDAL_NAMES[next]} ${formatValue(def, def.medals[next])}` : ' · no medal');
          break;
        }
        case 'tricks': {
          value = `${Math.round(a.points)} pts`;
          const next = def.medals.slice().reverse().find((m) => a.points < m);
          sub = `${Math.max(0, def.limit - a.t).toFixed(0)} s left` + (next ? ` · next medal ${next}` : ' · Gold!');
          break;
        }
        case 'air':
          value = a.phase === 'air' ? 'Flying…' : 'Hit the kicker';
          sub = `Gold ${def.medals[0]} m · Silver ${def.medals[1]} m · Bronze ${def.medals[2]} m`;
          break;
        case 'race': {
          value = formatValue({ kind: 'trial' }, a.t);
          const rp = a.rival.position, p = this.skier.position;
          const lead = Math.hypot(p.x, p.z) - Math.hypot(rp.x, rp.z);
          sub = a.rivalT != null ? `${def.rival.name} finished` : lead >= 0 ? `Ahead of ${def.rival.name} by ${Math.round(lead)} m` : `${def.rival.name} leads by ${Math.round(-lead)} m`;
          break;
        }
      }
      this.el.value.textContent = value;
      this.el.sub.textContent = sub;
      this.el.bar.style.width = `${(this.fr.progress() * 100).toFixed(1)}%`;
      this.el.bar.parentElement.style.display = def.r1 ? '' : 'none';
      this.setPrompt('');
      return;
    }
    // challenge ahead?
    const s = this.skier;
    const p = s.position;
    let text = '';
    for (const c of CHALLENGES) {
      if (c.kind === 'speed') continue;
      const l = gateLocal(c.start, p.x, p.z);
      if (l.along < -70 || l.along > 0 || Math.abs(l.lateral) > c.start.half + 25) continue;
      const m = this.fr.medal(c.id);
      text = `${c.info.icon} ${c.name} · ride through the arch` + (m != null ? ` · best ${formatValue(c, this.fr.best(c.id))}` : '');
      break;
    }
    this.setPrompt(text);
  }

  setPrompt(text) {
    if (document.body.classList.contains('can-ride') || document.body.classList.contains('riding')) text = '';
    if (text === this._promptText) return;
    this._promptText = text;
    this.el.prompt.textContent = text;
    this.el.prompt.classList.toggle('hidden', !text);
  }

  toast(html, cls = '', time = 2) {
    const d = document.createElement('div');
    d.className = `fr-toast ${cls}`;
    d.innerHTML = html;
    this.el.toasts.prepend(d);
    while (this.el.toasts.children.length > 3) this.el.toasts.lastChild.remove();
    setTimeout(() => d.classList.add('out'), time * 1000);
    setTimeout(() => d.remove(), time * 1000 + 500);
  }

  showResult(r) {
    const { def, value, medal, rec, newBest, improved } = r;
    const head = medal != null ? `${MEDAL_NAMES[medal]}!` : def.kind === 'race' ? 'Finished' : 'No medal';
    let line = formatValue(def, value);
    if (def.kind === 'race') {
      const b = r.race?.behind;
      line = b == null || b < 0 ? `You beat ${def.rival.name}` : `${def.rival.name} won by ${b.toFixed(1)} s`;
    }
    let next = '';
    if (def.medals && medal !== 0) {
      const want = medal == null ? 2 : medal - 1;
      next = `${MEDAL_NAMES[want]} is ${formatValue(def, def.medals[want])}`;
    } else if (def.kind === 'race' && medal !== 0) next = 'Win the race for gold';
    const retry = this.opts.isTouch ? 'Tap ↺ to try again' : 'R to try again';
    const el = this.el.result;
    el.innerHTML = `
      <div class="chr-top">${medal != null ? `<span class="medal ${MEDAL_CLASS[medal]}"></span>` : ''}<div><div class="chr-head">${head}</div><div class="chr-name">${def.name}</div></div>${starsHtml(rec.medal)}</div>
      <div class="chr-value">${line}${newBest && def.kind !== 'race' ? '<span class="tag">Best</span>' : ''}${improved ? '<span class="tag up">New medal</span>' : ''}</div>
      <div class="chr-sub">${[next, def.kind !== 'speed' ? retry : ''].filter(Boolean).join(' · ')}</div>`;
    el.classList.remove('hidden', 'out');
    void el.offsetWidth;
    el.classList.add('in');
    this.lastResult = def;
    clearTimeout(this._resultT);
    this._resultT = setTimeout(() => { el.classList.add('out'); el.classList.remove('in'); }, def.kind === 'speed' ? 3200 : 5000);
  }

  // ---- journal ----
  toggle(open = !this.open) {
    if (open === this.open) return;
    this.open = open;
    this._armed = false;
    this.el.journal.classList.toggle('hidden', !open);
    document.body.classList.toggle('journal-open', open);
    if (open) this.renderJournal();
    this.opts.onOpenChange?.(open);
  }

  renderJournal() {
    const fr = this.fr;
    const c = fr.counts;
    const canGo = this.opts.canTravel?.() ?? true;
    const rows = CHALLENGES.map((d) => {
      const m = fr.medal(d.id);
      const best = fr.best(d.id);
      const targets = d.medals ? `Gold ${formatValue(d, d.medals[0])}` : `vs ${d.rival.name}`;
      return `<div class="j-row">
        <span class="j-icon" style="background:${d.info.color}">${d.info.icon}</span>
        <div class="j-main"><div class="j-name">${d.name}</div><div class="j-sub">${d.info.label} · ${d.runRef.name} · ${targets}${best != null ? ` · best ${formatValue(d, best)}` : ''}</div></div>
        ${starsHtml(m)}
        <button data-go="${d.id}" ${canGo ? '' : 'disabled'}>Go</button>
      </div>`;
    }).join('');
    const spots = SPOTS.map((s) => {
      const f = fr.found.has(s.id);
      return `<div class="j-spot ${f ? 'found' : ''}"><b>${f ? s.name : '???'}</b><small>${f ? 'Found' : s.hint}</small></div>`;
    }).join('');
    const looks = UNLOCKS.map((u) => {
      const ok = fr.lookAllowed(u.look);
      const L = LOOKS[u.look];
      const sw = `#${L.jacket.toString(16).padStart(6, '0')}`;
      const ac = `#${L.yoke.toString(16).padStart(6, '0')}`;
      const on = this.skier.rig.look === u.look;
      return `<button class="j-look ${ok ? '' : 'locked'} ${on ? 'on' : ''}" data-look="${u.look}" ${ok ? '' : 'disabled'}>
        <i style="background:linear-gradient(135deg, ${sw} 55%, ${ac} 55%)"></i><b>${L.label}</b><small>${ok ? (on ? 'Wearing' : 'Wear it') : u.text}</small></button>`;
    }).join('');
    this.el.jBody.innerHTML = `
      <div class="j-stats">
        <div><b class="star">★</b> ${c.stars}<small>/${c.maxStars} stars</small></div>
        <div><b class="tok">●</b> ${c.tokens}<small>/${c.maxTokens} tokens</small></div>
        <div><b class="pin">⌖</b> ${c.spots}<small>/${c.maxSpots} spots</small></div>
      </div>
      <h3>Challenges <small>ride through an arch to start one${canGo ? ', or tap Go to ride there' : ''}</small></h3>
      <div class="j-list">${rows}</div>
      <h3>Secret spots</h3>
      <div class="j-spots">${spots}</div>
      <h3>Outfits <small>tokens are hidden all over the mountain: in the trees, above kickers, deep in the canyon</small></h3>
      <div class="j-looks">${looks}</div>
      <button id="j-reset" class="ghost">Reset free ride progress</button>`;
  }
}

export { TOKENS, lowerIsBetter };
