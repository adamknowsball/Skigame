import './online.css';
import { Net, PUBLIC_ROOM, cleanName } from './net.js';
import { RemotePlayers } from './remote.js';
import { COURSES } from './courses.js';

// Online play: the panel (name, public mountain or a private room code, invite
// link, who's here, race together), the HUD chip, race invites and the shared
// results table. Rooms in the URL (?room=ABCD) join straight away.

const $ = (id) => document.getElementById(id);
const NAME_KEY = 'powderline-name';
const START_DELAY = 8000; // ms from "start race" to GO, time for others to join
const fmt = (t) => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(2).padStart(5, '0')}`;
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
// Keys typed in the panel are not game controls. Installed when this module
// loads, so it runs before the game's own key handlers (capture phase).
let active = null;
const guard = (e) => {
  const o = active;
  if (!o || !o.open || !o.panel.contains(e.target)) return;
  e.stopImmediatePropagation();
  if (e.type !== 'keydown') return;
  if (e.code === 'Escape') { o.show(false); e.preventDefault(); return; }
  if (e.key === 'Enter') {
    if (e.target.id === 'on-name') { o.setName(e.target.value); e.target.blur(); }
    if (e.target.id === 'on-code') o.body.querySelector('[data-act=code]')?.click();
  }
};
window.addEventListener('keydown', guard, true);
window.addEventListener('keyup', guard, true);

const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

export class Online {
  // hooks: { scene, trails, skier, race, hud, isTouch, look(): string,
  //          enterFree(), joinRace(courseIndex, startsInMs, slot), onOpenChange(open) }
  constructor(hooks) {
    this.h = hooks;
    active = this;
    this.net = new Net();
    this.remotes = new RemotePlayers(hooks.scene, this.net, { trails: hooks.trails });
    this.open = false;
    this.invite = null; // { rid, course, at (local ms), from }
    this.together = null; // { rid, course, results: Map(id -> {name, total}), me }
    let name = '';
    try { name = localStorage.getItem(NAME_KEY) || ''; } catch { /* private mode */ }
    this.name = cleanName(name || `Rider ${100 + Math.floor(Math.random() * 900)}`);
    this.buildDom();

    const net = this.net;
    net.on('status', ({ state, error }) => {
      document.body.classList.toggle('net-on', state !== 'offline');
      this.chip.classList.toggle('on', state === 'online');
      if (error) this.error = error;
      if (state === 'online') this.error = null;
      this.render();
    });
    net.on('join', () => this.render());
    net.on('profile', ({ name }) => { this.h.hud.flash(`${name} joined`, 1.6); this.render(); });
    net.on('leave', ({ name, quiet }) => { if (!quiet && name) this.h.hud.flash(`${name} left`, 1.4); this.render(); });
    net.on('race', (m) => this.onRaceMsg(m));
    net.on('result', (m) => this.onResult(m));

    // ?room=CODE: invited by a link
    const room = cleanCode(new URLSearchParams(location.search).get('room'));
    if (room) { this.join(room); this.show(true); }
  }

  get online() { return this.net.online; }

  buildDom() {
    const panel = document.createElement('div');
    panel.id = 'online';
    panel.className = 'hidden';
    panel.innerHTML = `<div class="j-card"><div class="j-head"><h2>Play online</h2><button id="on-close" aria-label="Close">&#x2715;</button></div><div id="on-body"></div></div>`;
    document.body.appendChild(panel);
    this.panel = panel;
    this.body = $('on-body');
    $('on-close').addEventListener('click', () => this.show(false));
    panel.addEventListener('pointerdown', (e) => { if (e.target === panel) this.show(false); });
    // Esc on the panel itself (no input focused)
    window.addEventListener('keydown', (e) => {
      if (this.open && (e.code === 'Escape' || e.code === 'KeyP')) { this.show(false); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);

    const chip = document.createElement('div');
    chip.id = 'net-chip';
    chip.innerHTML = '<i></i><span>Online</span>';
    chip.title = 'Online (O)';
    chip.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.show(true); });
    document.body.appendChild(chip);
    this.chip = chip;

    const inv = document.createElement('div');
    inv.id = 'net-invite';
    inv.className = 'hidden';
    document.body.appendChild(inv);
    this.inviteEl = inv;
    inv.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'join') this.acceptInvite();
      else this.dismissInvite();
    });

    const res = document.createElement('div');
    res.id = 'res-net';
    res.className = 'hidden';
    $('res-body')?.after(res);
    this.resEl = res;

    window.addEventListener('keydown', (e) => {
      if (e.repeat || this.open) return;
      if (e.code === 'KeyO') { this.show(true); e.preventDefault(); }
      else if (e.code === 'KeyY' && this.invite) { this.acceptInvite(); e.preventDefault(); }
    });

    this.body.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'public') this.join(PUBLIC_ROOM);
      else if (act === 'create') this.join(makeCode());
      else if (act === 'code') {
        const code = cleanCode($('on-code')?.value);
        if (code) this.join(code);
      } else if (act === 'leave') this.leave();
      else if (act === 'copy') this.shareLink();
      else if (act === 'ride') { this.show(false); this.h.enterFree(); }
      else if (act === 'race') this.startRace(+b.dataset.i);
    });
    this.body.addEventListener('change', (e) => {
      if (e.target.id === 'on-name') this.setName(e.target.value);
    });
  }

  setName(v) {
    this.name = cleanName(v);
    try { localStorage.setItem(NAME_KEY, this.name); } catch { /* private mode */ }
    this.net.setProfile({ name: this.name });
  }

  show(on = !this.open) {
    if (on === this.open) return;
    this.open = on;
    this.panel.classList.toggle('hidden', !on);
    document.body.classList.toggle('online-open', on);
    if (on) this.render();
    this.h.onOpenChange?.(on);
  }

  async join(room) {
    const nameEl = $('on-name');
    if (nameEl) this.setName(nameEl.value);
    this.error = null;
    const ok = await this.net.join(room, { name: this.name, look: this.h.look() });
    if (ok && room !== PUBLIC_ROOM) {
      // keep the room in the address bar, so a reload or a shared link comes back here
      const u = new URL(location.href);
      u.searchParams.set('room', room);
      history.replaceState(null, '', u);
    }
    this.render();
  }

  leave() {
    this.net.leave();
    this.dismissInvite();
    const u = new URL(location.href);
    if (u.searchParams.has('room')) { u.searchParams.delete('room'); history.replaceState(null, '', u); }
    this.render();
  }

  inviteUrl() {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('room', this.net.roomName);
    return u.toString();
  }

  async shareLink() {
    const url = this.inviteUrl();
    if (this.h.isTouch && navigator.share) {
      try { await navigator.share({ title: 'Ride with me in Powder Line', url }); return; } catch { /* closed */ }
    }
    try {
      await navigator.clipboard.writeText(url);
      this.copied = true;
      this.render();
      setTimeout(() => { this.copied = false; this.render(); }, 1800);
    } catch {
      prompt('Copy this link', url); // eslint-disable-line no-alert
    }
  }

  render() {
    const net = this.net;
    const n = net.count;
    this.chip.querySelector('span').textContent = net.online ? `${n + 1} online` : net.state === 'connecting' ? 'Connecting' : 'Offline';
    if (!this.open) return;
    const st = net.state;
    const isPublic = net.roomName === PUBLIC_ROOM;
    const statusText = st === 'online'
      ? (isPublic ? 'On the public mountain' : `In room ${esc(net.roomName)}`) + ` · ${n + 1} rider${n ? 's' : ''}`
      : st === 'connecting' ? 'Connecting…' : 'Offline';
    const nameRow = `<div><label for="on-name">Your name</label><input id="on-name" maxlength="16" autocomplete="nickname" value="${esc(this.name)}"></div>`;
    let html = nameRow + `<div class="on-status ${st}"><i></i>${statusText}</div>`;
    if (this.error) html += `<div class="on-err">${esc(this.error)}</div>`;
    if (st === 'offline') {
      html += `<button class="primary on-big" data-act="public">Ride the public mountain</button>
        <div class="on-note">Everyone who picks this rides the same mountain together.</div>
        <hr>
        <button class="on-big" data-act="create">Make a private room</button>
        <div><label for="on-code">Or join a friend's room</label>
        <div class="on-row"><input id="on-code" placeholder="CODE" maxlength="12" autocapitalize="characters" autocomplete="off" spellcheck="false"><button data-act="code">Join</button></div></div>
        <div class="on-note">Riders connect straight to each other, no account needed.</div>`;
    } else {
      if (!isPublic) {
        html += `<div><label>Room code</label><div class="on-row" style="align-items:center"><span class="on-code">${esc(net.roomName)}</span>
          <button data-act="copy" style="margin-left:auto">${this.copied ? 'Link copied' : this.h.isTouch && navigator.share ? 'Share invite link' : 'Copy invite link'}</button></div></div>`;
      }
      const players = [`<span class="me">${esc(this.name)} (you)</span>`];
      for (const id of net.peers.keys()) players.push(`<span>${esc(net.name(id))}</span>`);
      html += `<div><label>Riders here</label><div class="on-players">${players.join('')}</div></div>`;
      if (st === 'online' && n === 0) html += `<div class="on-note">${isPublic ? 'Nobody else is on right now. Leave this open or start riding: others show up as they join.' : 'Send the link or code to a friend. They show up on the mountain when they join.'}</div>`;
      html += `<button class="primary on-big" data-act="ride">Ride together (free ride)</button>`;
      html += `<div><label>Race together: everyone here gets an invite, the race starts in ${START_DELAY / 1000} s</label><div class="on-races">${COURSES.map((c, i) => `<button class="go" data-act="race" data-i="${i}"${st !== 'online' ? ' disabled' : ''}>${esc(c.name)}</button>`).join('')}</div></div>`;
      html += `<hr><button data-act="leave">Leave ${isPublic ? 'the public mountain' : 'room'}</button>`;
    }
    const focused = document.activeElement?.id;
    this.body.innerHTML = html;
    if (focused === 'on-name' || focused === 'on-code') $(focused)?.focus();
  }

  // ---- race together ----
  startRace(i) {
    if (!this.net.online) return;
    const rid = Math.random().toString(36).slice(2, 10);
    this.net.sendRace({ type: 'start', rid, course: i, at: performance.now() + START_DELAY, from: this.name });
    this.show(false);
    this.beginRace(rid, i, START_DELAY);
  }

  onRaceMsg(m) {
    if (m.type !== 'start' || !COURSES[m.course] || typeof m.rid !== 'string') return;
    const off = this.net.offset(m.id);
    const at = (typeof m.at === 'number' ? m.at : 0) + (off ?? 0);
    const left = off == null ? START_DELAY - 300 : at - performance.now();
    if (left < 1200) return;
    this.invite = { rid: m.rid.slice(0, 12), course: m.course, at: performance.now() + left, from: this.net.name(m.id) };
    this.renderInvite();
  }

  renderInvite() {
    const inv = this.invite;
    if (!inv) { this.inviteEl.classList.add('hidden'); return; }
    const s = Math.max(0, Math.ceil((inv.at - performance.now()) / 1000));
    const key = this.h.isTouch ? '' : ' (Y)';
    this.inviteEl.innerHTML = `<div class="inv-t"><b>${esc(inv.from)}</b> is starting a race: ${esc(COURSES[inv.course].name)}<small>Starts in ${s} s</small></div>
      <button data-act="join">Join${key}</button><button class="x" data-act="no" aria-label="No thanks">&#x2715;</button>`;
    this.inviteEl.classList.remove('hidden');
    this._invS = s;
  }

  acceptInvite() {
    const inv = this.invite;
    if (!inv) return;
    this.dismissInvite();
    const left = inv.at - performance.now();
    if (left < 600) return;
    this.beginRace(inv.rid, inv.course, left);
  }

  dismissInvite() {
    this.invite = null;
    this.renderInvite();
  }

  beginRace(rid, course, startsIn) {
    this.together = { rid, course, results: new Map(), me: null, racers: new Set() };
    this.resEl.classList.add('hidden');
    // a lane of your own in the start gate (everyone's a ghost to everyone else anyway)
    const slot = (Math.random() - 0.5) * 4;
    this.h.joinRace(course, startsIn, slot);
  }

  // the race ended for us (finish event)
  finished(r) {
    const t = this.together;
    if (!t || !this.h.race.def || COURSES.indexOf(this.h.race.def) !== t.course) return;
    t.me = { name: this.name, total: r.total, missed: r.missed };
    this.net.sendResult({ rid: t.rid, total: r.total, missed: r.missed, name: this.name });
    this.renderResults();
  }

  onResult(m) {
    const t = this.together;
    if (!t || m.rid !== t.rid || typeof m.total !== 'number' || !isFinite(m.total)) return;
    t.results.set(m.id, { name: this.net.name(m.id), total: m.total, missed: m.missed | 0 });
    if (!t.me) this.h.hud.flash(`${this.net.name(m.id)} finished: ${fmt(m.total)}`, 2);
    this.renderResults();
  }

  renderResults() {
    const t = this.together;
    if (!t || !t.me) { this.resEl.classList.add('hidden'); return; }
    const rows = [...t.results.entries()].map(([id, r]) => ({ ...r, id }));
    rows.push({ ...t.me, me: true });
    rows.sort((a, b) => a.total - b.total);
    // riders still on the course
    const waiting = this.remotes.list.filter((r) => r.racing && !t.results.has(r.id));
    const place = rows.findIndex((r) => r.me) + 1;
    this.resEl.innerHTML = `<h3>Race results${rows.length > 1 ? ` · you're ${ordinal(place)}` : ''}</h3><table>${rows.map((r, i) =>
      `<tr class="${r.me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.me ? `${r.name} (you)` : r.name)}</td><td>${fmt(r.total)}</td></tr>`).join('')}${waiting.map((r) =>
      `<tr class="wait"><td></td><td>${esc(r.name)}</td><td>still riding…</td></tr>`).join('')}</table>`;
    this.resEl.classList.remove('hidden');
  }

  endRace() {
    this.together = null;
    this.resEl.classList.add('hidden');
  }

  // per frame (also while paused / in menus, so others don't see us freeze)
  update(dt, { skier, ctl, playing, racing, animate = true }) {
    this.remotes.update(dt, { skier, ctl, playing, racing, animate });
    if (this.invite) {
      const s = Math.ceil((this.invite.at - performance.now()) / 1000);
      if (s <= 0) this.dismissInvite();
      else if (s !== this._invS) this.renderInvite();
    }
    // the look you ride in, for everyone else
    if ((this._lookT = (this._lookT || 0) - dt) <= 0) {
      this._lookT = 1;
      const look = this.h.look();
      if (look !== this.net.profile.look && this.net.room) this.net.setProfile({ look });
      if (this.together?.me && this.remotes.list.some((r) => r.racing)) this.renderResults();
    }
  }
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
