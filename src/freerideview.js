import * as THREE from 'three';
import { heightAt } from './terrain.js';
import { CHALLENGES, SPOTS, TOKENS } from './spots.js';

// 3D look of the free ride activities: an arch at the start of every challenge
// (radar arches for speed traps), medal flags beside the big air landings,
// spinning gold tokens with a faint light beam so you can spot them from afar,
// and the cairn and shrine at two of the secret spots.

const postMat = new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.6, metalness: 0.3 });
const MEDAL_HEX = [0xf2b705, 0xc4ccd4, 0xcd7f32];

function bannerTexture(title, sub, bg, fg) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fillRect(0, c.height - 14, c.width, 14);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 92;
  g.font = `900 ${size}px system-ui, sans-serif`;
  while (g.measureText(title).width > c.width - 60 && size > 40) { size -= 4; g.font = `900 ${size}px system-ui, sans-serif`; }
  g.fillText(title, c.width / 2, sub ? 78 : c.height / 2);
  if (sub) {
    g.globalAlpha = 0.85;
    g.font = '700 40px system-ui, sans-serif';
    g.fillText(sub, c.width / 2, 150);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function arch(g, title, sub, bg, fg, height) {
  const group = new THREE.Group();
  const ends = [-1, 1].map((s) => {
    const x = g.x + g.nx * g.half * s;
    const z = g.z + g.nz * g.half * s;
    return new THREE.Vector3(x, heightAt(x, z), z);
  });
  const top = Math.max(ends[0].y, ends[1].y) + height;
  for (const e of ends) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.35, top - e.y + 0.6, 0.35), postMat);
    post.position.set(e.x, (top + e.y) / 2 - 0.3, e.z);
    post.castShadow = true;
    group.add(post);
  }
  const span = ends[0].distanceTo(ends[1]);
  const h = Math.min(span * 192 / 1024, 3.2);
  const mat = new THREE.MeshStandardMaterial({ map: bannerTexture(title, sub, bg, fg), roughness: 0.8, side: THREE.DoubleSide });
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(span, h), mat);
  banner.position.set((ends[0].x + ends[1].x) / 2, top + h / 2 - 0.4, (ends[0].z + ends[1].z) / 2);
  banner.rotation.y = Math.atan2(-g.nz, g.nx);
  banner.castShadow = true;
  group.add(banner);
  return group;
}

function flagPole(x, z, color, label) {
  const group = new THREE.Group();
  const y = heightAt(x, z);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 3.4, 6), new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.4 }));
  pole.position.set(x, y + 1.5, z);
  group.add(pole);
  const c = document.createElement('canvas');
  c.width = 128; c.height = 80;
  const g = c.getContext('2d');
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, 128, 80);
  g.fillStyle = '#17324f';
  g.font = '900 40px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, 64, 42);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const flag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex }));
  flag.scale.set(1.3, 0.8, 1);
  flag.position.set(x, y + 3.2, z);
  group.add(flag);
  return group;
}

function cairn(x, z) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x6d6a66, roughness: 0.95, flatShading: true });
  let y = heightAt(x, z) - 0.2;
  const sizes = [0.9, 0.75, 0.6, 0.48, 0.36];
  sizes.forEach((s, i) => {
    const m = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), mat);
    m.scale.y = 0.6;
    m.rotation.y = i * 1.3;
    m.position.set(x + (i % 2 ? 0.08 : -0.06), y + s * 0.5, z);
    m.castShadow = true;
    y += s * 0.68;
    group.add(m);
  });
  // a string of little prayer flags from the top to a stick
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 5), new THREE.MeshStandardMaterial({ color: 0x5a4632 }));
  const sx = x + 3.2, sz = z + 0.6;
  const sy = heightAt(sx, sz);
  stick.position.set(sx, sy + 1.2, sz);
  group.add(stick);
  const cols = [0x2f6fe0, 0xf4f4f4, 0xd8282b, 0x3ccf6a, 0xf2b705];
  for (let i = 0; i < 9; i++) {
    const t = (i + 0.5) / 9;
    const f = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.22), new THREE.MeshStandardMaterial({ color: cols[i % 5], side: THREE.DoubleSide, roughness: 0.9 }));
    f.position.set(x + (sx - x) * t, y + (sy + 2.4 - y) * t - Math.sin(t * Math.PI) * 0.5 - 0.13, z + (sz - z) * t);
    f.rotation.y = Math.atan2(sz - z, sx - x);
    group.add(f);
  }
  return group;
}

function shrine(x, z) {
  const group = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2c, roughness: 0.9 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1c, roughness: 0.8 });
  const y = heightAt(x, z);
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.6, 0.22), wood);
  post.position.set(x, y + 0.7, z);
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.8, 0.6), wood);
  box.position.set(x, y + 1.85, z);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.85, 0.55, 4), roofMat);
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.85);
  roof.position.set(x, y + 2.52, z);
  const bell = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.6), new THREE.MeshStandardMaterial({ color: 0xc89b3c, metalness: 0.8, roughness: 0.35 }));
  bell.position.set(x, y + 1.42, z + 0.34);
  const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 6), new THREE.MeshStandardMaterial({ color: 0xffe2a0, emissive: 0xffa040, emissiveIntensity: 1.5 }));
  candle.position.set(x, y + 1.8, z + 0.2);
  for (const m of [post, box, roof]) { m.castShadow = true; group.add(m); }
  group.add(bell, candle);
  return group;
}

export class FreeRideView {
  constructor(scene, freeride) {
    this.scene = scene;
    this.fr = freeride;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.time = 0;

    // challenge markers
    this.markers = new Map();
    for (const c of CHALLENGES) {
      const g = new THREE.Group();
      const color = c.info.color;
      if (c.kind === 'speed') {
        g.add(arch(c.gate, 'SPEED TRAP', `${c.runRef.name} · Gold ${c.medals[0]} km/h`, '#f2b705', '#17324f', 5.2));
      } else {
        const sub = c.kind === 'race' ? `vs ${c.rival.name} · to ${c.to}` : c.kind === 'air' ? `Gold ${c.medals[0]} m` : `${c.info.label} · ${c.kind === 'tricks' ? `${c.limit} s` : `${c.length} m`}`;
        g.add(arch(c.start, c.name.replace('Big Air: ', 'BIG AIR · ').toUpperCase(), sub, color, '#ffffff', 4.4));
      }
      if (c.kind === 'air') {
        // medal flags beside the landing, measured from the lip
        const k = c.kicker;
        c.medals.forEach((m, i) => {
          for (const side of [-1, 1]) {
            const o = side * (k.halfW + 3.5 + i * 0.6);
            const x = k.x - k.ux * m + k.nx * o, z = k.z - k.uz * m + k.nz * o;
            g.add(flagPole(x, z, MEDAL_HEX[i], `${m}`));
          }
        });
      }
      this.group.add(g);
      this.markers.set(c.id, g);
    }

    // secret spot props
    for (const s of SPOTS) {
      if (s.cairn) this.group.add(cairn(s.x, s.z));
      if (s.shrine) this.group.add(shrine(s.x, s.z));
    }

    // tokens: coins + light beams, instanced
    const n = TOKENS.length;
    const coinGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.12, 24);
    coinGeo.rotateX(Math.PI / 2);
    const coinMat = new THREE.MeshStandardMaterial({ color: 0xf2c94c, metalness: 0.85, roughness: 0.28, emissive: 0xc08a18, emissiveIntensity: 0.85 });
    this.coins = new THREE.InstancedMesh(coinGeo, coinMat, n);
    this.coins.castShadow = true;
    this.coins.frustumCulled = false;
    const grad = document.createElement('canvas');
    grad.width = 4; grad.height = 128;
    const gg = grad.getContext('2d');
    const lg = gg.createLinearGradient(0, 0, 0, 128);
    // alpha maps read the green channel: black (clear) at the top, white at the foot
    lg.addColorStop(0, '#000');
    lg.addColorStop(0.6, '#444');
    lg.addColorStop(0.93, '#aaa');
    lg.addColorStop(1, '#000');
    gg.fillStyle = lg;
    gg.fillRect(0, 0, 4, 128);
    const beamTex = new THREE.CanvasTexture(grad);
    const beamGeo = new THREE.CylinderGeometry(0.16, 0.3, 34, 8, 1, true);
    beamGeo.translate(0, 17, 0);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xffb21f, alphaMap: beamTex, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.beams = new THREE.InstancedMesh(beamGeo, beamMat, n);
    this.beams.frustumCulled = false;
    this.group.add(this.coins, this.beams);
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this.updateTokens(0);
    // a quick flash where a token was grabbed
    this.burst = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.burst.visible = false;
    this.group.add(this.burst);
    this._burstT = 0;
    freeride.on('token', ({ token }) => {
      this.burst.position.set(token.x, token.y, token.z);
      this._burstT = 0.45;
      this.burst.visible = true;
    });
  }

  // near: the player's position (beams fade out when you're close, so the coin shows)
  updateTokens(dt, near = null) {
    this.time += dt;
    const m = this._m;
    TOKENS.forEach((t, i) => {
      const got = this.fr.got.has(t.id);
      if (got) {
        this._s.setScalar(0);
      } else this._s.setScalar(1);
      this._p.set(t.x, t.y + Math.sin(this.time * 2 + i) * 0.15, t.z);
      this._q.setFromAxisAngle(this._up, this.time * 2.2 + i);
      m.compose(this._p, this._q, this._s);
      this.coins.setMatrixAt(i, m);
      this._p.set(t.x, t.y - 1.5, t.z);
      this._q.identity();
      if (!got && near) {
        const d = Math.hypot(t.x - near.x, t.z - near.z);
        const k = Math.min(1, Math.max(0, (d - 15) / 30));
        this._s.set(k, k ? 1 : 0, k);
      }
      m.compose(this._p, this._q, this._s);
      this.beams.setMatrixAt(i, m);
    });
    this.coins.instanceMatrix.needsUpdate = true;
    this.beams.instanceMatrix.needsUpdate = true;
  }

  // show: free ride only (races keep the mountain clean)
  update(dt, show, near) {
    this.group.visible = show;
    if (!show) return;
    this.updateTokens(dt, near);
    const a = this.fr.active;
    for (const [id, g] of this.markers) g.visible = !(a && a.def.id === id && a.def.kind !== 'speed' && a.def.kind !== 'air');
    if (this._burstT > 0) {
      this._burstT -= dt;
      const k = 1 - this._burstT / 0.45;
      this.burst.scale.setScalar(0.6 + k * 2.6);
      this.burst.material.opacity = 0.7 * (1 - k);
      if (this._burstT <= 0) this.burst.visible = false;
    }
  }
}
