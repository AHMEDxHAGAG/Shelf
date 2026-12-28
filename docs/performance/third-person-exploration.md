# Third-Person Exploration & Graphics Optimization Report

Date: 2026-12-28  
Branch: `feat/third-person-exploration-and-graphics-perf` (from `origin/stage`)  
Raw metrics: [benchmark-results.json](third-person-exploration/benchmark-results.json)  
Automated browser test: [tests/room-exploration.browser.mjs](../../tests/room-exploration.browser.mjs)  
Test fixture: [tests/fixtures/room-exploration.html](../../tests/fixtures/room-exploration.html)

## Summary of changes

1. **Third-person exploration rig (`src/features/library/cameraRig.ts`)**
   - Frame-rate-independent exponential follow smoothing (`1 - exp(-rate * dt)`), clamped orbit pitch (`-47°` to `+19.5°`), subtle collision-checked shoulder offset, and gentle auto-follow behind tap-to-walk paths (yielding to manual orbit drag).
   - Multi-ray whisker collision probe against room architecture/enclosure with immediate push-in (preventing wall/shelf/mezzanine clipping), smooth pull-out recovery, room bounds + mezzanine soffit clamping, and progressive local avatar opacity fade when backed tightly against a wall.
   - Desktop mouse-wheel zoom and mobile two-finger pinch orbit zoom (`1.15 m`–`4.0 m`) while preserving existing pinch-to-zoom on focused shelf bays.
   - Natural avatar orientation in third-person (facing travel direction during WASD/arrow/tap movement) and self-avatar exclusion from world hover/tap picking.
2. **Seamless First-Person ↔ Third-Person switching**
   - Persisted preference (`shelf.cameraPerspective`, default `third-person`).
   - One-click HUD toggle (`3rd` / `1st`) in desktop & mobile walk bars, seated `Look around` bar, and `More → Controls & help`, plus `V` keyboard shortcut (documented in `ShortcutsDialog` and `LibraryGuide`).
   - Preserves seating, desk/PDF reading (`readingCamera` / `deskBookCamera`), shelf inspection, stairs, radio, whiteboard, chat, emotes, and book carrying (3D hand-carried book in third-person, first-person hands in first-person).
3. **Persistent Accessible High Graphics setting (`src/features/library/graphicsSettings.ts`)**
   - Accessible `role="switch"` toggle (`aria-checked`, `aria-describedby`) in `More → Controls & help`, persisted in `localStorage` (`shelf.highGraphics`).
   - Performant defaults (`false` / Standard) on mobile, coarse-pointer, reduced-motion, low-memory (`<= 4 GB`), low-core (`< 8`), or software WebGL (`SwiftShader`/`llvmpipe`/`Mesa`) devices; defaults `true` only on capable multi-core desktop hardware.
4. **Measured rendering optimizations**
   - **Batched Spine Label Atlas (`src/features/library/bookRenderer.ts`)**: Collapses up to 96 per-book `SpineLabel_*` meshes, materials, and `CanvasTexture` objects into **1 single PBR `MeshStandardMaterial` mesh + 1 shared `CanvasTexture` atlas** (`2048×2048` in Standard, `2048×4096` in High Graphics), plus floor-level visibility culling on `RowEndCover_*` while walking.
   - **Dynamic resolution + adaptive motion window (`src/features/library/sceneController.ts`, `graphicsSettings.ts`)**: Fixes a slow-GPU regression where frame intervals `> 55 ms` caused the walking resolution scaler to snap back to full resting resolution (`2.1M px`) mid-motion. Standard mode uses `520k px` moving / `1.15M px` resting; High Graphics uses `1.0M px` moving / `2.1M px` resting.
   - **Shadow & dynamic light tiering (`src/features/library/roomLighting.ts`, `sceneController.ts`)**: Standard mode uses `1024×1024` baked `PCFShadowMap`, 1 pooled active `PointLight` (folding stained-glass bounce into `RoomLamps`), warmer hemisphere/fill compensation (`0.96` / `0.52`), and tighter distant-reader LOD (`2.1 m` / `1.75 m`). High Graphics uses `2048×2048` `PCFShadowMap`, 4 active point lights, and `3.3 m` / `2.7 m` reader LOD.
   - **Frustum-cull cache & compositor blur (`src/features/library/roomLoader.ts`, `library.css`)**: Skips redundant `Static_*` frustum loops when camera matrices are unchanged, and replaces heavy `backdrop-filter: blur(26px)` HUD blur with crisp warm walnut surfaces in Standard mode (`data-graphics="standard"`).

## Measured performance (Before vs After)

Repeatable scenario: real `room.glb`, `reader.glb`, and `whiteboard.glb` with **120 catalog books** and **8 online library members** (local player + 7 friends across reading and browsing states), **8 warmup frames + 30 continuously animated walking/orbiting frames**, and **12 shelf close-up render frames**.

### Desktop (`1280 × 720`, `deviceScaleFactor = 2`)

| Scenario | Draw calls | GPU textures | Active point lights | Shadow map | Buffer pixels | Avg frame interval | p50 / p95 frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline Shelf** (`origin/stage`) | 111 | 93 | 4 | 1536² | 2,098,152 (1932×1086) | 28.97 ms (CPU submit) | 5.9 / 348.6 ms |
| **Standard Shelf** (High OFF) | **40 (-64%)** | **22 (-76%)** | **1** | **1024²** | 1,148,916 (1429×804) | **8.52 ms** (CPU submit) | 4.1 / 30.4 ms |
| **High Shelf** (High ON) | **40 (-64%)** | **22 (-76%)** | 4 | 2048² | 2,098,152 (1932×1086) | **7.55 ms** (CPU submit) | 5.3 / 37.3 ms |
| **Baseline Walking 1P** (`origin/stage`) | 109 | 54 | 4 | 1536² | 2,098,152 (1932×1086) | 963.23 ms | 1313.7 / 1674.5 ms |
| **Standard Walking 1P** (High OFF) | **75 (-31%)** | 47 | **1** | **1024²** | **518,940 (961×540)** | **243.67 ms (-74.7%)** | **287.7 / 613.2 ms** |
| **Standard Walking 3P** (High OFF) | 148 | 57 | **1** | **1024²** | **518,940 (961×540)** | **393.84 ms (-59.1% vs 1P base)** | **396.8 / 478.5 ms** |
| **High Walking 3P** (High ON) | 148 | 57 | 4 | 2048² | 999,750 (1333×750) | 708.93 ms | 710.5 / 776.3 ms |

### Mobile (`390 × 844`, `deviceScaleFactor = 2`, `mobile = true`)

| Scenario | Draw calls | GPU textures | Active point lights | Shadow map | Buffer pixels | Avg frame interval | p50 / p95 frame |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline Shelf** (`origin/stage`) | 135 | 116 | 4 | 1536² | 740,610 (585×1266) | 7.27 ms (CPU submit) | 5.7 / 13.5 ms |
| **Standard Shelf** (High OFF) | **46 (-66%)** | **27 (-77%)** | **1** | **1024²** | 513,785 (487×1055) | **3.03 ms** (CPU submit) | 2.3 / 9.4 ms |
| **High Shelf** (High ON) | **46 (-66%)** | **27 (-77%)** | 4 | 2048² | 740,610 (585×1266) | **1.62 ms** (CPU submit) | 1.6 / 2.7 ms |
| **Baseline Walking 1P** (`origin/stage`) | 62 | 50 | 4 | 1536² | 740,610 (585×1266) | 357.87 ms | 350.0 / 914.7 ms |
| **Standard Walking 1P** (High OFF) | **59 (-5%)** | 43 | **1** | **1024²** | **329,160 (390×844)** | **135.14 ms (-62.2%)** | **143.9 / 409.7 ms** |
| **Standard Walking 3P** (High OFF) | 109 | 53 | **1** | **1024²** | **329,160 (390×844)** | **195.93 ms (-45.3% vs 1P base)** | **178.1 / 358.0 ms** |
| **High Walking 3P** (High ON) | 109 | 53 | 4 | 2048² | 740,610 (585×1266) | 486.34 ms | 458.3 / 795.4 ms |

## Visual verification screenshots

| View | Standard (High Graphics OFF) | High Graphics ON |
| --- | --- | --- |
| Desktop Third-Person | ![Desktop 3P Standard](third-person-exploration/desktop-3p-standard.png) | ![Desktop 3P High](third-person-exploration/desktop-3p-high.png) |
| Desktop Shelf Bay (Readable Spines) | ![Desktop Shelf Standard](third-person-exploration/desktop-shelf-standard.png) | ![Desktop Shelf High](third-person-exploration/desktop-shelf-high.png) |
| Desktop First-Person | ![Desktop 1P Standard](third-person-exploration/desktop-1p-standard.png) | — |
| Mobile Third-Person / First-Person | ![Mobile 3P Standard](third-person-exploration/mobile-3p-standard.png) | ![Mobile 1P Standard](third-person-exploration/mobile-1p-standard.png) |

## Limitations & follow-up notes

- **Software rasterizer environment**: Measurements were captured in headless Chromium using ANGLE/SwiftShader software WebGL on Windows, not on a physical smartphone or dedicated/integrated hardware GPU. Relative reductions in draw calls, pixel count, active point lights, texture binds, and frame times directly indicate reduced CPU/GPU workload, but absolute milliseconds under SwiftShader do not represent hardware FPS targets (e.g., 60 FPS desktop / 30–60 FPS mobile) or mobile thermal throttling behavior over long sessions.
- **Third-person draw-call delta**: Showing the full animated local avatar (`reader.glb`, ~38 sub-meshes) plus the wider frustum from `2.35 m` behind the character adds draw calls relative to first-person (`148` vs `75` on desktop; `109` vs `59` on mobile). Even with this added detail, Standard third-person still cuts average walking frame times by **59.1% on desktop** and **45.3% on mobile** versus the `origin/stage` first-person baseline. Future asset work could merge static sub-parts of `reader.glb` (coat/collar/shoes/rim) to further cut per-active-avatar draw calls.
- **Coordination with UX worker `ctx_3ffa9b31c2fe`**: Kept camera rig and graphics settings modular (`cameraRig.ts`, `graphicsSettings.ts`) and avoided modifying `manifest.ts` desk offsets, `openDeskAisles`, or sofa seating layout so both branches merge cleanly.
