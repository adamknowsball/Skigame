import * as THREE from 'three';
import { HOUSES } from './places.js';
import { mulberry32 } from './noise.js';

// Wooden alpine houses: log chalets with a plastered ground floor and a balcony,
// small log cabins, plank barns, a chapel with a bell tower and a big mountain hut.
// Stone plinths step down the slope, roofs are shallow with deep eaves and a thick
// layer of snow. Everything is drawn into one canvas atlas, and each village is
// merged into one mesh (one draw call, culled as a whole).

const A = 1024; // atlas size (px)
// atlas regions: [x, y, w, h] in canvas pixels
// window centres (u along the tile, v up from its bottom) in the tiles that have them
const WINDOWS = {
  logwin: [[0.264, 0.53], [0.736, 0.53]],
  logdoor: [[0.205, 0.55], [0.795, 0.55]],
  plaster: [[0.5, 0.53]],
};

const R = {
  logwin: [0, 0, 512, 256],
  logdoor: [512, 0, 512, 256],
  plaster: [0, 256, 512, 256],
  stone: [512, 256, 512, 256],
  boards: [0, 512, 512, 256],
  snow: [512, 512, 512, 256],
  dark: [0, 768, 256, 256],
  rail: [256, 768, 256, 256],
  chapel: [512, 768, 256, 256],
  metal: [768, 768, 256, 256],
};

function makeAtlas() {
  const c = document.createElement('canvas');
  c.width = c.height = A;
  const g = c.getContext('2d');
  const e = document.createElement('canvas');
  e.width = e.height = A;
  const ge = e.getContext('2d');
  ge.fillStyle = '#000';
  ge.fillRect(0, 0, A, A);
  const rand = mulberry32(4711);

  const logs = (x, y, w, h) => {
    const band = 21;
    for (let yy = y; yy < y + h; yy += band) {
      const shade = 0.82 + rand() * 0.3;
      g.fillStyle = `rgb(${Math.round(112 * shade)},${Math.round(76 * shade)},${Math.round(47 * shade)})`;
      g.fillRect(x, yy, w, band);
      // grain
      for (let k = 0; k < 40; k++) {
        g.fillStyle = `rgba(${rand() < 0.5 ? '40,24,12' : '160,120,80'},${0.08 + rand() * 0.12})`;
        g.fillRect(x + rand() * w, yy + 2 + rand() * (band - 5), 20 + rand() * 90, 1 + rand());
      }
      // round log: light top, dark gap below
      g.fillStyle = 'rgba(255,230,200,0.12)';
      g.fillRect(x, yy + 2, w, 3);
      g.fillStyle = 'rgba(25,14,6,0.75)';
      g.fillRect(x, yy + band - 3, w, 3);
    }
  };
  const boards = (x, y, w, h, base = [96, 68, 44]) => {
    const bw = 18;
    for (let xx = x; xx < x + w; xx += bw) {
      const s = 0.8 + rand() * 0.35;
      g.fillStyle = `rgb(${Math.round(base[0] * s)},${Math.round(base[1] * s)},${Math.round(base[2] * s)})`;
      g.fillRect(xx, y, bw, h);
      for (let k = 0; k < 10; k++) {
        g.fillStyle = `rgba(30,18,8,${0.08 + rand() * 0.15})`;
        g.fillRect(xx + 2 + rand() * (bw - 4), y + rand() * h, 1, 20 + rand() * 80);
      }
      g.fillStyle = 'rgba(20,12,5,0.8)';
      g.fillRect(xx + bw - 2, y, 2, h);
    }
  };
  const window_ = (x, y, w, h, shutters = true) => {
    if (shutters) {
      for (const sx of [x - w * 0.55, x + w]) {
        g.fillStyle = '#2f5a3a';
        g.fillRect(sx, y, w * 0.55, h);
        g.fillStyle = 'rgba(0,0,0,0.3)';
        for (let yy = y + 6; yy < y + h - 4; yy += 8) g.fillRect(sx + 4, yy, w * 0.55 - 8, 3);
        g.strokeStyle = '#e8e2d0';
        g.lineWidth = 2;
        g.strokeRect(sx + 2, y + 2, w * 0.55 - 4, h - 4);
      }
    }
    g.fillStyle = '#efe9da';
    g.fillRect(x - 5, y - 5, w + 10, h + 10);
    const gr = g.createLinearGradient(x, y, x + w, y + h);
    gr.addColorStop(0, '#5a6f86');
    gr.addColorStop(0.45, '#22303f');
    gr.addColorStop(1, '#141c26');
    g.fillStyle = gr;
    g.fillRect(x, y, w, h);
    // warm light behind the glass (emissive), a bit uneven
    ge.fillStyle = `rgb(${150 + rand() * 60},${95 + rand() * 30},40)`;
    ge.fillRect(x, y, w, h);
    g.fillStyle = '#efe9da';
    g.fillRect(x + w / 2 - 3, y, 6, h);
    g.fillRect(x, y + h / 2 - 3, w, 6);
    ge.fillStyle = '#000';
    ge.fillRect(x + w / 2 - 3, y, 6, h);
    ge.fillRect(x, y + h / 2 - 3, w, 6);
    // flower box
    g.fillStyle = '#5b3b22';
    g.fillRect(x - 10, y + h + 5, w + 20, 14);
    for (let k = 0; k < 14; k++) {
      g.fillStyle = rand() < 0.5 ? '#c4302b' : '#2f6b2f';
      g.beginPath();
      g.arc(x - 6 + rand() * (w + 12), y + h + 4 + rand() * 4, 4 + rand() * 3, 0, Math.PI * 2);
      g.fill();
    }
  };
  const door = (x, y, w, h) => {
    g.fillStyle = '#efe9da';
    g.fillRect(x - 6, y - 6, w + 12, h + 6);
    boards(x, y, w, h, [70, 42, 24]);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(x + 6, y + h * 0.3, w - 12, 4);
    g.fillRect(x + 6, y + h * 0.7, w - 12, 4);
    g.fillStyle = '#c9b27a';
    g.fillRect(x + w - 16, y + h * 0.52, 8, 5);
  };
  const plaster = (x, y, w, h) => {
    g.fillStyle = '#e6e0d3';
    g.fillRect(x, y, w, h);
    for (let k = 0; k < 900; k++) {
      g.fillStyle = `rgba(${rand() < 0.5 ? '120,110,95' : '255,255,250'},${0.05 + rand() * 0.07})`;
      g.fillRect(x + rand() * w, y + rand() * h, 2 + rand() * 6, 2 + rand() * 6);
    }
    // damp at the bottom
    const gr = g.createLinearGradient(0, y + h - 40, 0, y + h);
    gr.addColorStop(0, 'rgba(90,80,70,0)');
    gr.addColorStop(1, 'rgba(90,80,70,0.25)');
    g.fillStyle = gr;
    g.fillRect(x, y + h - 40, w, 40);
  };

  // log wall, two windows
  logs(...R.logwin);
  window_(90, 70, 90, 100);
  window_(332, 70, 90, 100);
  // log wall with a (balcony) door
  logs(...R.logdoor);
  door(512 + 206, 40, 100, 216);
  window_(512 + 70, 70, 70, 90, false);
  window_(512 + 372, 70, 70, 90, false);
  // plastered ground floor with a window
  plaster(...R.plaster);
  window_(206, 256 + 70, 100, 100);
  // stone masonry
  {
    const [x, y, w, h] = R.stone;
    g.fillStyle = '#6d6a66';
    g.fillRect(x, y, w, h);
    for (let row = 0; row < 9; row++) {
      let xx = x - rand() * 40;
      const yy = y + row * 29;
      while (xx < x + w) {
        const sw = 34 + rand() * 46;
        const v = 85 + rand() * 60;
        g.fillStyle = `rgb(${v},${v - 4},${v - 9})`;
        g.beginPath();
        g.roundRect(xx + 2, yy + 2, sw - 4, 25, 7);
        g.fill();
        g.fillStyle = 'rgba(255,255,255,0.12)';
        g.fillRect(xx + 6, yy + 4, sw - 14, 3);
        xx += sw;
      }
    }
  }
  boards(...R.boards);
  // snow on roofs: soft bluish noise
  {
    const [x, y, w, h] = R.snow;
    g.fillStyle = '#f1f5fb';
    g.fillRect(x, y, w, h);
    for (let k = 0; k < 600; k++) {
      g.fillStyle = `rgba(${rand() < 0.6 ? '170,190,215' : '255,255,255'},${0.05 + rand() * 0.08})`;
      g.beginPath();
      g.arc(x + rand() * w, y + rand() * h, 4 + rand() * 16, 0, Math.PI * 2);
      g.fill();
    }
  }
  {
    const [x, y, w, h] = R.dark;
    boards(x, y, w, h, [62, 42, 28]);
  }
  {
    // balcony railing: cut-out boards with a snowy hand rail
    const [x, y, w, h] = R.rail;
    g.fillStyle = '#3a281a';
    g.fillRect(x, y, w, h);
    for (let xx = x; xx < x + w; xx += 32) {
      g.fillStyle = '#7b5634';
      g.fillRect(xx + 3, y + 40, 26, h - 50);
      g.fillStyle = '#2a1a0e';
      g.beginPath();
      g.ellipse(xx + 16, y + h / 2, 6, 14, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = '#6b4a2f';
    g.fillRect(x, y + 22, w, 20);
    g.fillStyle = '#f3f6fb';
    g.fillRect(x, y, w, 24);
  }
  {
    const [x, y, w, h] = R.chapel;
    plaster(x, y, w, h);
    g.fillStyle = '#efe9da';
    g.beginPath();
    g.roundRect(x + 98, y + 40, 60, 150, [30, 30, 0, 0]);
    g.fill();
    g.fillStyle = '#28323e';
    g.beginPath();
    g.roundRect(x + 104, y + 46, 48, 140, [24, 24, 0, 0]);
    g.fill();
    ge.fillStyle = '#7a5a30';
    ge.fillRect(x + 104, y + 60, 48, 126);
  }
  {
    const [x, y, w, h] = R.metal;
    g.fillStyle = '#3d4248';
    g.fillRect(x, y, w, h);
    for (let xx = x; xx < x + w; xx += 21) {
      g.fillStyle = 'rgba(255,255,255,0.1)';
      g.fillRect(xx, y, 3, h);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const emi = new THREE.CanvasTexture(e);
  emi.colorSpace = THREE.SRGBColorSpace;
  return { tex, emi };
}

// ---- geometry ----
class Builder {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.setXform(0, 0, 0, 0); }
  setXform(x, y, z, rot) { this.ox = x; this.oy = y; this.oz = z; this.c = Math.cos(rot); this.s = Math.sin(rot); }
  _v(p) { return [this.ox + p[0] * this.c + p[2] * this.s, this.oy + p[1], this.oz - p[0] * this.s + p[2] * this.c]; }
  _n(n) { return [n[0] * this.c + n[2] * this.s, n[1], -n[0] * this.s + n[2] * this.c]; }
  _uv(reg, u, v) {
    const [x, y, w, h] = R[reg];
    // half-pixel inset so mipmaps don't bleed between regions
    return [(x + 2 + u * (w - 4)) / A, 1 - (y + 2 + (1 - v) * (h - 4)) / A];
  }
  tri(a, b, c, reg, ua, ub, uc) {
    const n = norm(cross(sub(b, a), sub(c, a)));
    const N = this._n(n);
    for (const [p, uv] of [[a, ua], [b, ub], [c, uc]]) {
      this.pos.push(...this._v(p));
      this.nor.push(...N);
      this.uv.push(...this._uv(reg, uv[0], uv[1]));
    }
  }
  // a: bottom-left, b: bottom-right, c: top-right, d: top-left (seen from outside)
  quad(a, b, c, d, reg, u0 = 0, u1 = 1, v0 = 0, v1 = 1) {
    this.tri(a, b, c, reg, [u0, v0], [u1, v0], [u1, v1]);
    this.tri(a, c, d, reg, [u0, v0], [u1, v1], [u0, v1]);
  }
  // wall-like quad split into n tiles so the texture keeps its aspect
  tiled(a, U, V, reg, list) {
    const n = list ? list.length : Math.max(1, Math.min(12, Math.round(len(U) / len(V) / (R[reg][2] / R[reg][3]))));
    const out = norm(cross(U, V));
    for (let i = 0; i < n; i++) {
      const p0 = add(a, mul(U, i / n));
      const p1 = add(a, mul(U, (i + 1) / n));
      const r = list ? list[i] : reg;
      this.quad(p0, p1, add(p1, V), add(p0, V), r);
      // remember where the lit windows are (night glow)
      if (this.glows && WINDOWS[r]) {
        for (const [u, v] of WINDOWS[r]) {
          const q = add(add(add(p0, mul(sub(p1, p0), u)), mul(V, v)), mul(out, 0.25));
          this.glows.push(...this._v(q));
        }
      }
    }
  }
  // axis-aligned box, every side tiled with reg (top optional)
  box(x0, y0, z0, x1, y1, z1, reg, top = null, bottom = null) {
    const h = y1 - y0;
    this.tiled([x0, y0, z1], [x1 - x0, 0, 0], [0, h, 0], reg);
    this.tiled([x1, y0, z0], [x0 - x1, 0, 0], [0, h, 0], reg);
    this.tiled([x1, y0, z1], [0, 0, z0 - z1], [0, h, 0], reg);
    this.tiled([x0, y0, z0], [0, 0, z1 - z0], [0, h, 0], reg);
    if (top) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top);
    if (bottom) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], bottom);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return g;
  }
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Gable roof over x in [-hw, hw], z in [-hd, hd], ridge along z.
// Returns the roof height at the ridge.
function roof(B, hw, hd, yW, pitch, ovx, ovz, thick = 0.32, snowT = 0.28) {
  const t = Math.tan(pitch);
  const yR = yW + hw * t; // ridge (underside)
  const ex = hw + ovx;
  const yE = yR - ex * t; // eave (underside)
  const z0 = -hd - ovz, z1 = hd + ovz;
  const up = thick + snowT;
  for (const side of [1, -1]) {
    const X = side * ex;
    // top (snow), seen from above: bottom edge at the eave
    if (side > 0) {
      B.tiled([X, yE + up, z1], [0, 0, z0 - z1], [-X, yR - yE, 0], 'snow');
      B.tiled([0, yR, z1], [0, 0, z0 - z1], [X, yE - yR, 0], 'dark'); // underside
    } else {
      B.tiled([X, yE + up, z0], [0, 0, z1 - z0], [-X, yR - yE, 0], 'snow');
      B.tiled([0, yR, z0], [0, 0, z1 - z0], [X, yE - yR, 0], 'dark');
    }
    // eave edge: wood, snow on top
    const zz = side > 0 ? [z1, z0] : [z0, z1];
    B.quad([X, yE, zz[0]], [X, yE, zz[1]], [X, yE + thick, zz[1]], [X, yE + thick, zz[0]], 'dark');
    B.quad([X, yE + thick, zz[0]], [X, yE + thick, zz[1]], [X, yE + up, zz[1]], [X, yE + up, zz[0]], 'snow', 0, 1, 0.9, 1);
    // barge boards on the gable ends
    for (const Z of [z0, z1]) {
      const front = Z > 0;
      const a = [X, yE, Z], b = [0, yR, Z], c = [0, yR + up, Z], d = [X, yE + up, Z];
      if ((side > 0) === front) B.quad(b, a, d, c, 'dark');
      else B.quad(a, b, c, d, 'dark');
    }
  }
  return yR + up;
}

function gable(B, hw, z, yW, yR, reg, front) {
  const a = [front ? -hw : hw, yW, z], b = [front ? hw : -hw, yW, z], c = [0, yR, z];
  B.tri(a, b, c, reg, [0, 0], [1, 0], [0.5, 1]);
}

function buildHouse(B, h) {
  const rand = mulberry32(h.seed);
  const hw = h.w / 2, hd = h.d / 2;
  const base = h.baseY - h.floorY;
  const plinthTop = 0.45;
  // stone plinth, down to the lowest ground under the house
  B.box(-hw - 0.08, base, -hd - 0.08, hw + 0.08, plinthTop, hd + 0.08, 'stone');

  if (h.chapel) {
    const yW = 6.2;
    B.box(-hw, plinthTop, -hd, hw, yW, hd, 'chapel');
    const yR = yW + hw * Math.tan(0.75);
    gable(B, hw, hd, yW, yR, 'plaster', true);
    gable(B, hw, -hd, yW, yR, 'plaster', false);
    roof(B, hw, hd, yW, 0.75, 0.5, 0.5, 0.25, 0.25);
    // bell tower at the front, pyramid spire
    const tz = hd + 1.6, ts = 1.7, yT = 13;
    B.box(-ts, base, tz - ts, ts, yT, tz + ts, 'chapel', null);
    const apex = [0, yT + 6.5, tz];
    const cs = [[-ts - 0.2, yT, tz + ts + 0.2], [ts + 0.2, yT, tz + ts + 0.2], [ts + 0.2, yT, tz - ts - 0.2], [-ts - 0.2, yT, tz - ts - 0.2]];
    for (let i = 0; i < 4; i++) B.tri(cs[i], cs[(i + 1) % 4], apex, 'metal', [0, 0], [1, 0], [0.5, 1]);
    return;
  }

  const pitch = h.barn ? 0.5 : h.floors === 1 ? 0.45 : 0.4;
  let y = plinthTop;
  const wallList = (L, H, front) => {
    // pick tiles along a wall: windows, a door in the middle of the front
    const n = Math.max(1, Math.round(L / H / 2));
    const list = [];
    for (let i = 0; i < n; i++) list.push(front && i === Math.floor(n / 2) ? 'logdoor' : 'logwin');
    return list;
  };
  if (h.barn) {
    const yW = y + 3.2;
    B.box(-hw, y, -hd, hw, yW, hd, 'boards');
    const yR = yW + hw * Math.tan(pitch);
    gable(B, hw, hd, yW, yR, 'boards', true);
    gable(B, hw, -hd, yW, yR, 'boards', false);
    roof(B, hw, hd, yW, pitch, 0.6, 0.7);
    return;
  }
  if (h.floors === 2) {
    // plastered ground floor, log upper floor with a balcony on the downhill gable
    const y1 = y + 2.6;
    B.box(-hw, y, -hd, hw, y1, hd, 'plaster');
    y = y1;
  }
  const yW = y + 2.6;
  const H = yW - y;
  B.tiled([-hw, y, hd], [h.w, 0, 0], [0, H, 0], null, wallList(h.w, H, true));
  B.tiled([hw, y, -hd], [-h.w, 0, 0], [0, H, 0], null, wallList(h.w, H, h.floors === 1));
  B.tiled([hw, y, hd], [0, 0, -h.d], [0, H, 0], null, wallList(h.d, H, false));
  B.tiled([-hw, y, -hd], [0, 0, h.d], [0, H, 0], null, wallList(h.d, H, false));
  const yR = yW + hw * Math.tan(pitch);
  gable(B, hw, hd, yW, yR, 'boards', true);
  gable(B, hw, -hd, yW, yR, 'boards', false);
  const top = roof(B, hw, hd, yW, pitch, 1.0, 1.3);
  if (h.floors === 2) {
    // balcony: deck, railing at the front and sides
    const bx = hw - 0.4, by = y - 0.05, bd = 1.3;
    B.box(-bx, by - 0.22, hd, bx, by, hd + bd, 'dark', 'dark', 'dark');
    B.tiled([-bx, by, hd + bd], [2 * bx, 0, 0], [0, 1.05, 0], 'rail');
    B.tiled([bx, by, hd + bd], [0, 0, -bd], [0, 1.05, 0], 'rail');
    B.tiled([-bx, by, hd], [0, 0, bd], [0, 1.05, 0], 'rail');
    // and the inside faces of the railing
    B.tiled([bx, by, hd + bd - 0.02], [-2 * bx, 0, 0], [0, 1.05, 0], 'rail');
  }
  // chimney
  if (rand() < 0.85) {
    const cx = (rand() < 0.5 ? -1 : 1) * hw * (0.25 + rand() * 0.2);
    const cz = (rand() - 0.5) * hd;
    const yRoof = top - Math.abs(cx) * Math.tan(pitch);
    B.box(cx - 0.4, yRoof - 1.2, cz - 0.4, cx + 0.4, yRoof + 1.1, cz + 0.4, 'stone', 'snow');
  }
}

// Night: the windows' emissive goes up (bloom catches it on medium/high) and a
// soft warm glow sprite sits in front of each window, so villages read as
// clusters of light across the valley even on phones without bloom.
const GLOW_VS = /* glsl */ `
attribute float aSeed;
uniform float pxScale;
uniform float night;
varying float vA;
#include <fog_pars_vertex>
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  float d = -mvPosition.z;
  // about 2.4 m across, never under 2.5 px so far villages still twinkle;
  // up close the lit window itself is enough, so the glow fades out
  gl_PointSize = clamp(2.4 * pxScale / max(d, 1.0), 2.5, 90.0);
  vA = night * (0.55 + 0.45 * aSeed) * smoothstep(10.0, 35.0, d) * mix(1.0, 0.65, smoothstep(300.0, 1500.0, d));
  #include <fog_vertex>
}`;
const GLOW_FS = /* glsl */ `
varying float vA;
#include <fog_pars_fragment>
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 9.0);
  float halo = (1.0 - r2) * (1.0 - r2) * 0.35;
  gl_FragColor = vec4(vec3(1.0, 0.62, 0.28) * (core * 2.2 + halo) * vA, 1.0);
  #ifdef USE_FOG
    float fogF = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth * 0.35 );
    gl_FragColor.rgb *= 1.0 - fogF;
  #endif
}`;

export function createVillages(scene) {
  const { tex, emi } = makeAtlas();
  const glowPos = [];
  const mat = new THREE.MeshStandardMaterial({
    map: tex, emissiveMap: emi, emissive: new THREE.Color(1, 0.75, 0.45), emissiveIntensity: 0.55,
    roughness: 0.9, metalness: 0,
  });
  // one mesh per village (houses grouped by 400 m cells)
  const groups = new Map();
  for (const h of HOUSES) {
    const key = Math.round(h.x / 400) + ',' + Math.round(h.z / 400);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const root = new THREE.Group();
  for (const list of groups.values()) {
    const B = new Builder();
    B.glows = glowPos;
    for (const h of list) {
      B.setXform(h.x, h.floorY, h.z, h.rot);
      buildHouse(B, h);
    }
    const mesh = new THREE.Mesh(B.geometry(), mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  // window glows, one in about three windows lit
  const lit = [];
  const seeds = [];
  const rnd = mulberry32(99);
  for (let i = 0; i < glowPos.length; i += 3) {
    if (rnd() < 0.4) continue;
    lit.push(glowPos[i], glowPos[i + 1], glowPos[i + 2]);
    seeds.push(rnd());
  }
  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', new THREE.Float32BufferAttribute(lit, 3));
  gg.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  const glowMat = new THREE.ShaderMaterial({
    vertexShader: GLOW_VS,
    fragmentShader: GLOW_FS,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { pxScale: { value: 800 }, night: { value: 0 } }]),
    fog: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const glows = new THREE.Points(gg, glowMat);
  glows.frustumCulled = false;
  glows.renderOrder = 3;
  glows.visible = false;
  glows.onBeforeRender = (renderer, sc, camera) => {
    const h = renderer.getDrawingBufferSize(_size).y;
    glowMat.uniforms.pxScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
  };
  root.add(glows);
  scene.add(root);
  // 0 = day, 1 = full night (timeofday.js)
  root.setNight = (n) => {
    mat.emissiveIntensity = 0.55 + n * 5.5;
    glowMat.uniforms.night.value = n;
    glows.visible = n > 0.02;
  };
  return root;
}
const _size = new THREE.Vector2();
