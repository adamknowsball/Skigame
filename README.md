# Powder Line

A browser downhill skiing game built with Three.js and Vite. Runs on PC and mobile.

```
npm install
npm run dev      # local dev server (also reachable from a phone on the same Wi-Fi)
npm run build    # static build in dist/
```

## Controls

- PC: A/D or ←/→ carve, W/↑ tuck, S/↓ brake, Space jump, R respawn
- Touch: drag left/right anywhere to carve, on-screen buttons for Tuck, Brake and Jump

## Layout

| File | What it does |
| --- | --- |
| `src/main.js` | Wires everything up, owns the main loop (`frame(dt)`), exposes `window.game` |
| `src/renderer.js` | Renderer, lights, sky. `detectQuality()` holds every quality knob (pixel ratio, shadows, view distance, mesh density) |
| `src/controls.js` | The single `controls` object (`steer`, `tuck`, `brake`, `consumeJump()`), keyboard + touch input |
| `src/terrain.js` | Height function, run path, kickers, chunk streaming, trees, tree collisions |
| `src/snow.js` | Snow shading (grain, sparkles, track colour and relief), shared snow uniforms, snow detail per quality tier |
| `src/trails.js` | Deformable snow: trail map that follows the player, ski/landing/crash stamps, high-detail patch that sinks into the tracks |
| `src/powder.js` | Powder spray particles on turns, skids, landings and crashes |
| `src/skier.js` | Skier physics (fixed 120 Hz step), body + leg IK, events |
| `src/camera.js` | Chase camera |
| `src/backdrop.js` | Distant mountain ring |
| `src/hud.js` | Speed / distance / airtime HUD |

## Hooks for other systems

`skier` exposes `position`, `velocity`, `heading`, `up`, `speed`, `onSnow`, `airborne`, `airTime`,
`edge` (-1..1), `skid` (0..1), `crashed`, and `skiPoints(outL, outR)`.
Events: `skier.on('jump' | 'land' | 'crash' | 'respawn', fn)`; `land` carries `{ impact, airTime, spin, position }`.

World convention: downhill is -Z, Y is up, units are metres.

## Deformable snow

- `trails.js` keeps a render target (`trailMap`) centred a bit behind the skier. Each frame both skis stamp a
  capsule from their last position: R = groove depth, G = pushed-up berm, B = packed snow (MAX blending).
  Carving cuts narrow deep lines, skidding a wide shallow swath; landings and crashes leave craters and furrows.
- Around the skier a dense mesh patch sits exactly on the coarse terrain surface and sinks into the tracks in its
  vertex shader. The coarse terrain chunks discard their fragments under it, so the edges line up without cracks.
- Every snow material reads the trail map for groove normals and tint, so tracks stay visible past the patch.
- Detail per quality tier lives in `snowSettings()` in `snow.js`.
