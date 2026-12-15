import * as THREE from 'three';
import { heightAt, normalAt } from './terrain.js';

// Soft blob shadow under the skier for when real shadows are off (low graphics),
// so the skier still looks planted on the snow instead of floating.
export function createContactShadow(scene, renderer, skier, trails) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.3)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: 0x3a4c66, polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  mesh.renderOrder = 1;
  scene.add(mesh);
  const n = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  return {
    update() {
      mesh.visible = !renderer.shadowMap.enabled && !skier.crashed && !skier.seated;
      if (!mesh.visible) return;
      const p = skier.position;
      const ground = heightAt(p.x, p.z) - (trails?.sink || 0);
      const air = Math.max(0, p.y - heightAt(p.x, p.z));
      const k = 1 / (1 + air * 0.6); // smaller and fainter the higher you fly
      normalAt(p.x, p.z, n);
      mesh.quaternion.setFromUnitVectors(up, n);
      mesh.rotateY(Math.atan2(-skier.heading.x, -skier.heading.z));
      mesh.position.set(p.x, ground + 0.03, p.z);
      mesh.scale.set(0.9 * k + 0.2, 1, 2.0 * k + 0.3);
      mesh.material.opacity = k;
    },
  };
}
