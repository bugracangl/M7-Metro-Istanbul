---
name: m7-metro-standards
description: Architecture, visual identity, skill routing, and engineering rules for the Istanbul M7 Metro Line Passenger Simulation (Vite + Vanilla TypeScript + Three.js).
---

# Istanbul M7 Metro Line Passenger Simulation — Project Standards

Follow these standards across every phase and future chat so the simulation remains architecturally consistent, visually authentic, and error-free.

## 1. Tech Stack & Physics Policy
- **Stack**: Vite + Vanilla TypeScript + Three.js (`three`).
- **No Heavy Physics Engines**: Do **not** add Ammo.js, Rapier, cannon-es, or similar physics engines.
- **Collision & Movement**: Use lightweight custom AABB wall collision (`WallCollider`) paired with directional/flat walkable height surfaces (`WalkableSurface`) and smooth vertical interpolation for stairs and ramps.
- **Update Loop**: Deterministic `requestAnimationFrame` loop in `src/core/GameEngine.ts` with `deltaTime` clamped to `<= 0.05s`. Keep hot update paths allocation-light.

## 2. Perspective & Scale
- **View**: Realistic first-person passenger perspective (`PointerLockControls`).
- **Scale**: `1 unit = 1 meter`.
- **Eye Height**: `1.70m` above the current walkable floor/stair surface.

## 3. Skill Routing Across Phases
- **Phase 0 (Core Foundation)**: `threejs-gameplay-systems`
- **Phase 1 & 2 (Stations, Tunnels & Train)**: `threejs-aaa-graphics-builder` + `threejs-gameplay-systems`
- **Phase 3 (UI, Audio & Release QA)**: `threejs-game-ui-designer` + `threejs-qa-release`, plus local Python `edge-tts` and Web Audio API.
- **Forbidden Paid External Asset Skills**: **NEVER** invoke `threejs-3d-generator`, `threejs-image-generator`, or `threejs-audio-generator`.

## 4. M7 Visual Identity
- **M7 Line Pink**: `#EC93B5`
- **Signage Navy**: `#1A2B5C`
- **Warning Red**: `#C8232C`
- **Train Turquoise Stripe**: `#5CC0DC`
- **Tactile Yellow**: `#E5B82E`
- **Logo Asset**: `/assets/images/m7logo.png` (located at `public/assets/images/m7logo.png`; resolve via `import.meta.env.BASE_URL` so `base: './'` works in both dev and production builds).

## 5. Reference Materials
- Authentic station/train reference photos and audio samples are stored in `refs/`. Never delete or overwrite `refs/` or `public/assets/images/m7logo.png`.

## 6. Folder Layout
```text
public/
  assets/
    images/         # m7logo.png
    audio/
      announcements/ # 51 edge-tts MP3 files (00..16 approaching_tr, approaching_en, arrival)
scripts/
  generate_announcements.py # Automated Python edge-tts generator for all 17 stations
src/
  main.ts           # Entrypoint wiring state, engine, world, player, interaction, audio, HUD
  style.css         # UI & overlay styling
  audio/
    AudioManager.ts       # Web Audio API VVVF motor synthesis, cabin PA filter/reverb, chime & SFX
  core/
    GameEngine.ts         # WebGLRenderer (antialias, ACESFilmicToneMapping, pixelRatio <= 2), resize, clamped loop
    PlayerController.ts   # PointerLockControls, 1.70m eye height, WASD/Shift, head-bob, AABB + stair ramps
    InteractionSystem.ts  # 3.0m center-screen raycaster, [E] prompt & callback dispatch
  data/
    stations.ts           # Complete 17-station M7 dataset (indices 0..16) & M7 color constants
  state/
    MetroState.ts         # currentStationIndex, direction, trainPhase, playerZone, timeScale
  world/
    MetroGeometry.ts      # Shared M7 track, door, car, gangway & direction coordinate constants
    SignageGenerator.ts   # High-DPI CanvasTexture signs, live LED boards, train LCDs & 17-station PSD route diagrams
    StationBuilder.ts     # Modular upper concourse (5 turnstiles), stair/escalator shaft, island & side_tunnel platforms, PAKS
    StationManager.ts     # Station lifecycle, GPU disposal, RoomEnvironment lighting, F8 dev station cycling & PAKS API
    TunnelSystem.ts       # Pooled scrolling tunnel tubes with local clipping cutout for active station
    TrainBuilder.ts       # Walkable 4-car open-gangway Hyundai Rotem M7 train with 16 synchronized doors & driverless windshields
    TrainController.ts    # 17-station operational state machine, treadmill scroll, X rebase & Phase 3 audio event hooks
  ui/
    HUD.ts                # Start/pause overlays, crosshair, [E] prompt, F3 debug overlay, F9 timeScale badge
```

## 7. Train & Journey Architecture
- **Train-Anchored Treadmill**: While `playerZone === 'TRAIN'` and `IN_TUNNEL`, the train stays anchored at `z = 0` while `StationManager.setStationOffsetZ()` and `TunnelSystem.setScroll()` scroll the world relative to the train (zero player clipping or floating-point jitter).
- **Dual Collision Layers**: `PlayerController` separates `'station'` and `'train'` layers. Station rebuilds clear only `'station'`; train colliders attach only when docked or riding.
- **Station Alignment**: `StationManager` root must be snapped to `z = 0` before any PAKS or train doors open.
- **Floating-Origin X Rebase**: At pre-swap (15s before arrival), apply identical `dx` to the train root, train colliders, player (`translateBy`), and tunnel tubes in one frame when switching between `island` (`±7.10`) and `side_tunnel` (`-6.10`).
- **No Light Toggling**: Never add/remove lights after startup or toggle `.visible` on lights or their parents; park the train at `z = -travelSign * 1000` beyond the far plane instead.
- **Tunnel Clipping Hole**: Tunnel materials use `localClippingEnabled = true` with `clipIntersection: true` planes synced to the active station's `[centerZ - 46.5, centerZ + 46.5]` span.
- **Direction Convention**: `MAHMUTBEY` trains travel `+Z` (`travelSign = +1`), `YILDIZ` trains travel `-Z` (`travelSign = -1`).

## 8. Mandatory Engineering & Quality Rules
1. **Dynamic Signage**: All station signs, LED departure boards, and route maps must be rendered dynamically via `THREE.CanvasTexture`.
2. **Relative Base Path**: Always keep `base: './'` in `vite.config.ts`.
3. **Verbatim Turkish Text**: Preserve all user-facing Turkish strings verbatim with proper Turkish characters (`ı, İ, ğ, Ğ, ü, Ü, ş, Ş, ö, Ö, ç, Ç`).
4. **Authentic Tone**: Keep visuals, UI, audio, and announcements strictly realistic and authentic to Istanbul Metro Line M7.
5. **Phase-End Verification**: Always run `npm run build` (zero TypeScript/Vite errors) and verify the live dev server in Chrome DevTools with **zero console errors and zero WebGL errors** at the end of every phase.
