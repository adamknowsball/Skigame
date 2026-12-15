# Powder Line

A browser downhill skiing game built with Three.js and Vite. Runs on PC and mobile.

```
npm install
npm run dev      # local dev server (also reachable from a phone on the same Wi-Fi)
npm run build    # static build in dist/
```

## Controls

- PC: A/D or ←/→ carve, W/↑ tuck, S/↓ brake, Space jump, R respawn
- Touch: drag left/right anywhere to carve (a stick appears under your thumb), on-screen buttons for Tuck, Brake and Jump, pause and restart in the top-right corner
- Esc / P or the corner button pauses; the game also pauses when you leave the tab
- L (or the *Time* button on the start screen / pause menu) changes the time of day
- Free ride: stop at a lift's bottom station and press E (or the blue lift button) to ride up. On a chairlift Space / Jump drops you off; T or the summit button skips to the top

## Graphics quality

`src/quality.js` has three tiers (low, medium, high). On first load it guesses one from the device
(GPU name, memory, cores, phone or not). In **Auto** mode it then watches real frame times: below ~52 fps it
lowers render resolution in steps, then drops a tier (shadows off, shorter view distance); after a stretch of
solid 60 fps it tries one step back up, and stops trying a tier that failed. The tier it settles on is saved
for the next visit. The start screen's *Graphics* button switches between Auto and a fixed tier.

On phones with 90-120 Hz screens the game draws at 60 fps to save battery and heat.
Add `?fps` to the URL to see frame rate, tier and resolution scale; `?quality=low|medium|high` forces a tier.

## Time of day

`src/timeofday.js` drives the light from one clock: Sunrise, Day, Sunset, Dusk, Night, or a running Day cycle
(saved for the next visit; `?time=sunset` etc. picks one from the URL). The sun follows a real winter path
(rises south-east, peaks at 25 degrees, sets south-west); at night the moon takes over as the shadow-casting light.
Everything else comes from a table keyed on sun elevation: sun/moon colour and strength, sky scattering, a
warm horizon tint, twilight glow, stars and moon in the sky shader, haze colour (tinted when you look into the
sun), environment map (re-baked when the sun moves), snow glints, powder colour, the distant range's light and
baked shadows, lit village windows with glow sprites, exposure, bloom and the colour grade.

## Online

*Play online* on the start screen (or O, or *Online* in the pause menu). There is no game server: browsers find
each other through public Nostr relays ([Trystero](https://github.com/dmotz/trystero), loaded only when you go
online) and then send rider state straight to each other over WebRTC, 15 times a second. The relays only see an
encrypted handshake.

- *Ride the public mountain*: everyone who picks it shares one mountain (it spills into `mountain-2`... past 16 riders).
- *Make a private room*: a 5-letter code and an invite link (`?room=CODE`) that joins straight away.
- Other riders are full skiers (same body, animation, ragdoll and snow tracks as yours), played back 130 ms in the
  past with Hermite interpolation, with name tags and pink dots on the minimap and trail map (`src/remote.js`).
- *Race together*: pick a run in the panel; everyone in the room gets an invite and the countdown ends on the same
  clock for all (each peer's clock offset is estimated from the state stream). Finish times are shared into a
  results table (`src/online.js`).
- No TURN relay is configured, so a few networks (strict mobile carrier or office NATs) can't connect directly;
  the panel says so when it happens. A TURN server can be added in `src/net.js` (`turnConfig`).
- Local test without the public relays: run a NIP-01 relay on your machine and open `?relay=ws://localhost:7777`.

## Layout

| File | What it does |
| --- | --- |
| `src/main.js` | Wires everything up, owns the main loop (`frame(dt)`), exposes `window.game` |
| `src/net.js` | Online connection (Trystero rooms over Nostr + WebRTC), state packet layout, clock offsets |
| `src/remote.js` | Other online players: snapshot buffer, interpolation, a Skier per player |
| `src/online.js` / `online.css` | Online panel, HUD chip, race invites, race-together results |
| `src/renderer.js` | Renderer, lights, sky (with night layer), environment map |
| `src/timeofday.js` | Time-of-day presets and day cycle: sun/moon path and per-elevation lighting table |
| `src/quality.js` | Quality tiers, device guess, adaptive quality controller, 60 fps frame limiter |
| `src/controls.js` | The single `controls` object (`steer`, `tuck`, `brake`, `consumeJump()`), keyboard + touch input |
| `src/terrain.js` | Height function, run path, kickers, chunk streaming, trees, tree collisions |
| `src/snow.js` | Snow shading (grain, sparkles, track colour and relief), shared snow uniforms, snow detail per quality tier |
| `src/trails.js` | Deformable snow: trail map that follows the player, ski/landing/crash stamps, high-detail patch that sinks into the tracks |
| `src/powder.js` | Powder spray particles on turns, skids, landings and crashes |
| `src/skier.js` | Skier physics (fixed 120 Hz step), body + leg IK, events |
| `src/camera.js` | Chase camera |
| `src/backdrop.js` | Distant mountain ring |
| `src/hud.js` | Speed / distance / airtime HUD |
| `src/places.js` | Lift lines (stations, towers, cable heights), village layout, clearings for trees/rocks, structure collisions |
| `src/lifts.js` | Chairlift and gondola meshes, moving chairs/cabins, riding a lift |
| `src/village.js` | Wooden alpine houses, chapel and hut (canvas texture atlas), one merged mesh per village |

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
