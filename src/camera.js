import * as THREE from 'three';
import { heightAt } from './terrain.js';

// Chase camera that trails the skier's direction of travel.
export class ChaseCamera {
  constructor(aspect) {
    this.camera = new THREE.PerspectiveCamera(68, aspect, 0.1, 2000);
    this.dir = new THREE.Vector3(0, 0, -1);
    this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.shake = 0;
    this._t = new THREE.Vector3();
    this._first = true;
  }

  update(dt, skier) {
    const v = skier.velocity;
    const hs = Math.hypot(v.x, v.z);
    // follow travel direction when moving, else ski heading
    if (hs > 2) this._t.set(v.x / hs, 0, v.z / hs);
    else this._t.copy(skier.heading).setY(0).normalize();
    this.dir.lerp(this._t, 1 - Math.exp(-3 * dt)).normalize();

    const speedK = Math.min(skier.speed / 35, 1);
    const back = 6.2 + 2.0 * speedK;
    const height = 2.6 + 0.6 * speedK;
    const target = this._t.copy(skier.position).addScaledVector(this.dir, -back);
    target.y += height;
    // never go under the snow
    const ground = heightAt(target.x, target.z) + 1.2;
    if (target.y < ground) target.y = ground;

    if (this._first) { this.pos.copy(target); this._first = false; }
    this.pos.lerp(target, 1 - Math.exp(-6 * dt));

    this.look.copy(skier.position).addScaledVector(this.dir, 4);
    this.look.y += 0.9;

    const cam = this.camera;
    cam.position.copy(this.pos);
    if (this.shake > 0) {
      const s = this.shake * 0.25;
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    cam.lookAt(this.look);
    const fov = 66 + 14 * speedK;
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * (1 - Math.exp(-2 * dt)); cam.updateProjectionMatrix(); }
  }

  snap() { this._first = true; }
}
