import * as THREE from 'three';
import { heightAt } from './terrain.js';

// 3D look of a course: start arch, gates (two flag panels each), finish arch.
// Gate state colours: next gate glows, made gates turn green, missed turn grey.

const COLORS = { left: 0xd8282b, right: 0x1f5fd6, air: 0xffa31a };
const poleGeo = new THREE.CylinderGeometry(0.03, 0.035, 1, 6);
poleGeo.translate(0, 0.5, 0);
const panelGeo = new THREE.PlaneGeometry(1, 1, 6, 3);
const poleMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f4, roughness: 0.4 });
const postMat = new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.6, metalness: 0.3 });

function bannerTexture(text, bg, fg, checker = false) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 160;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  if (checker) {
    const s = 20;
    for (let y = 0; y < 2; y++) for (let x = 0; x < c.width / s; x++) {
      g.fillStyle = (x + y) % 2 ? '#111' : '#fff';
      g.fillRect(x * s, y * s, s, s);
      g.fillRect(x * s, c.height - (2 - y) * s, s, s);
    }
  }
  g.fillStyle = fg;
  g.font = '900 92px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class CourseView {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.gates = [];
    this.time = 0;
    this._banners = {};
  }

  clear() {
    for (const o of [...this.group.children]) this.group.remove(o);
    for (const g of this.gates) g.mat.dispose();
    this.gates = [];
  }

  build(course) {
    this.clear();
    this.course = course;
    this.group.add(this.arch(course.start, 'START', '#17324f', '#ffffff', false, 4.2));
    this.group.add(this.arch(course.finish, 'FINISH', '#ffffff', '#111111', true, 6));
    for (const g of course.gates) this.addGate(g);
  }

  // One flag panel: two poles with a cloth between them.
  panel(group, x, z, outward, nx, nz, mat, h, w) {
    const y0 = heightAt(x, z);
    const x2 = x + nx * outward * w;
    const z2 = z + nz * outward * w;
    const y1 = heightAt(x2, z2);
    for (const [px, py, pz] of [[x, y0, z], [x2, y1, z2]]) {
      const p = new THREE.Mesh(poleGeo, poleMat);
      p.position.set(px, py - 0.2, pz);
      p.scale.y = h + 0.2;
      p.castShadow = true;
      group.add(p);
    }
    const cloth = new THREE.Mesh(panelGeo, mat);
    cloth.position.set((x + x2) / 2, (y0 + y1) / 2 + h * 0.68, (z + z2) / 2);
    cloth.scale.set(w, h * 0.55, 1);
    cloth.rotation.y = Math.atan2(-nz, nx);
    cloth.castShadow = true;
    group.add(cloth);
    return cloth;
  }

  addGate(g) {
    const color = g.kind === 'air' ? COLORS.air : g.index % 2 ? COLORS.right : COLORS.left;
    const mat = new THREE.MeshStandardMaterial({
      color, roughness: 0.75, side: THREE.DoubleSide, emissive: color, emissiveIntensity: 0,
      transparent: true,
    });
    const group = new THREE.Group();
    const h = g.kind === 'air' ? 4.5 : 2.4;
    const w = g.kind === 'air' ? 1.4 : 1.2;
    const cloths = [];
    for (const s of [-1, 1]) {
      const x = g.x + g.nx * g.half * s;
      const z = g.z + g.nz * g.half * s;
      cloths.push(this.panel(group, x, z, s, g.nx, g.nz, mat, h, w));
    }
    this.group.add(group);
    this.gates.push({ gate: g, group, mat, cloths, color: new THREE.Color(color) });
  }

  arch(g, text, bg, fg, checker, height) {
    const group = new THREE.Group();
    const ends = [-1, 1].map((s) => {
      const x = g.x + g.nx * g.half * s;
      const z = g.z + g.nz * g.half * s;
      return new THREE.Vector3(x, heightAt(x, z), z);
    });
    const top = Math.max(ends[0].y, ends[1].y) + height;
    for (const e of ends) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.35, top - e.y + 0.6, 0.35), postMat);
      post.position.set(e.x, (top + e.y) / 2 + 0.3 - 0.6, e.z);
      post.castShadow = true;
      group.add(post);
    }
    const span = ends[0].distanceTo(ends[1]);
    const tex = bannerTexture(text, bg, fg, checker);
    const bannerMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, side: THREE.DoubleSide });
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(span, span * 160 / 1024), bannerMat);
    banner.position.set((ends[0].x + ends[1].x) / 2, top + 0.2, (ends[0].z + ends[1].z) / 2);
    banner.rotation.y = Math.atan2(-g.nz, g.nx);
    banner.castShadow = true;
    group.add(banner);
    return group;
  }

  update(dt, nextIndex) {
    this.time += dt;
    const pulse = 0.35 + 0.35 * Math.sin(this.time * 6);
    for (const v of this.gates) {
      const st = v.gate.state;
      if (v.gate.index === nextIndex && st === 'open') {
        v.mat.emissiveIntensity = pulse;
        v.mat.opacity = 1;
      } else if (st === 'made') {
        v.mat.color.setHex(0x3ccf6a);
        v.mat.emissive.setHex(0x3ccf6a);
        v.mat.emissiveIntensity = 0.15;
        v.mat.opacity = 0.55;
      } else if (st === 'missed') {
        v.mat.color.setHex(0x777777);
        v.mat.emissiveIntensity = 0;
        v.mat.opacity = 0.45;
      } else {
        v.mat.color.copy(v.color);
        v.mat.emissive.copy(v.color);
        v.mat.emissiveIntensity = 0;
        v.mat.opacity = 1;
      }
      // flags flutter a little
      const sway = Math.sin(this.time * 3 + v.gate.index) * 0.06;
      for (const c of v.cloths) c.rotation.z = sway;
    }
  }

  reset() {
    for (const v of this.gates) v.gate.state = 'open';
  }
}
