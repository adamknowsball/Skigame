import * as THREE from 'three';
import { RUNS, runFrame } from './world.js';
import { heightAt } from './terrain.js';

// Summit signposts: one board per run, standing at the top of it and pointing
// down it, so from the summit you can see which way each face goes.

const COLORS = { bowl: '#1f5fd6', park: '#e0601a', canyon: '#8a3b2a', forest: '#1d7a3a' };

function boardTexture(run) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = COLORS[run.id] || '#17324f';
  g.beginPath();
  // arrow-shaped board pointing right (down the run)
  g.moveTo(8, 10); g.lineTo(440, 10); g.lineTo(504, 64); g.lineTo(440, 118); g.lineTo(8, 118); g.closePath();
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.stroke();
  g.fillStyle = '#fff';
  g.font = '800 58px system-ui, sans-serif';
  g.textBaseline = 'middle';
  g.fillText(run.name, 34, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function createLandmarks(scene) {
  const group = new THREE.Group();
  const postMat = new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 0.9 });
  const postGeo = new THREE.CylinderGeometry(0.07, 0.08, 2.6, 6);
  postGeo.translate(0, 1.3, 0);
  const boardGeo = new THREE.PlaneGeometry(2.4, 0.6);
  for (const run of RUNS) {
    const f = runFrame(run, 24);
    // stand to the right of the run line, out of the way
    const x = f.x + f.nx * 6;
    const z = f.z + f.nz * 6;
    const y = heightAt(x, z) - 0.2;
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(x, y, z);
    post.castShadow = true;
    group.add(post);
    const mat = new THREE.MeshStandardMaterial({ map: boardTexture(run), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.7 });
    const board = new THREE.Mesh(boardGeo, mat);
    // board plane's +X points down the run, facing riders coming over the summit
    board.position.set(x - f.nx * 0.08 + f.tx * 1.1, y + 2.2, z - f.nz * 0.08 + f.tz * 1.1);
    board.rotation.y = Math.atan2(-f.tz, f.tx);
    board.castShadow = true;
    group.add(board);
  }
  scene.add(group);
  return group;
}
