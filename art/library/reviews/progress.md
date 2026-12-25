# Library Reconstruction Progress

Checklist per `blender-library/IMPLEMENTATION-PLAN.md` (sections 2–8).

- [x] **Appendix A — Camera check**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python-expr ...`
  - Observed: `W: 23 pts, med 0.88 px, max 5.79 px`; `D: 11 pts, med 2.28 px, max 3.71 px`; `P: 14 pts, med 13.70 px, max 37.59 px`.
  - Input SHA-256 hashes verified for W, D, P.
- [x] **Checkpoint 1 — Reproducible headless build setup (§2)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage block --views W,D,P --quality draft`
  - Outputs: `art/library/out/block/{W,D,P}.png`, `library_block.blend`, `landmarks.json`, `scene_checks.json`, `run_meta.json`.
  - Repeatability verified: second clean process produced identical 74 named roots & transforms. Zero startup objects; `90_Review` hidden in renders.
- [x] **Checkpoint 2 — Blockout and W/D/P camera calibration (§3)**
  - Evaluated geometry anchors before refinement: `W 1.48/5.79 px`, `D 2.85/4.05 px`, `P 13.70/37.59 px` (all pass CP2 targets `<=4/10`, `<=7/16`, `<=15/40`).
  - Visual 50% overlays (`W_overlay.jpg`, `D_overlay.jpg`, `P_overlay.jpg`) inspected: W and D tightly locked; P showed known 37.59 px console corner residual.
  - Refined console G (`size=[2.28,1.10,0.72]`, W-invariant `xyz`, `yaw=1.5°`) and P camera (`lens=35.801mm`): `W 1.55/5.79 px`, `D 2.85/9.62 px`, `P 10.33/23.01 px` (logged in `changes.md`).
- [x] **Checkpoint 3 — Architecture, stacks, railing, stair, window & art (§4)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage architecture --views W,P --quality draft`
  - Verified W & P clay renders + overlays: 4 west bays, 8 lower rear bays, 3 upper gallery rows (24 bays), 12 wrought-iron filigree railing panels (transparent in P), spiral staircase reaching gallery landing, real 3D Voronoi eye-and-crescent rose window, 2 large framed portraits, 4 small west cornice frames, 2 lower pier frames, sculpted standing statuette, 5 wall sconces, planked hardwood floor.
  - Landmarks: `W 2.07/5.79 px`, `P 11.10/23.01 px`. Defect fixed: hid exterior window light baffle from camera (`visible_camera=False`) so black void behind west wall stays clean.
- [x] **Checkpoint 4 — Furniture, tufted sofa, globe, lecterns & props (§5)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage furniture --views W,D,P --quality draft`
  - Verified full inventory (`scene_checks.json`): 8 reading desks, 16 Windsor chairs, 5 banker lamps, 2 desk book runs, 2 lecterns (L1/L2), 1 antique globe assembly (octagonal wheel plinth + 4 cabriole legs + meridian/horizon), 1 three-cushion diamond-tufted Chesterfield sofa (S), 4 wing chairs (H1–H4), 2 low tables (T1–T2), 3 vitrine cases (V1–V3 with 4×5 drawers & pitched velvet beds), 2 step stools (K1–K2), 4,872 total objects (`ok: true`, zero errors/warnings).
  - Landmarks: `W 2.04/5.79 px`, `D 3.57/9.61 px`, `P 11.11/23.01 px`.
  - Visual clay defects caught & fixed before surfaces: (1) smoothed Chesterfield rolled crest & tucked base box cleanly inside U-arms with recessed buttons; (2) shifted `L2.cradle_neck` termination behind cradle board so it never pierces the manuscript gutter.
- [x] **Checkpoint 5 — Surfaces, textiles, artwork & close-up inspection (§6)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage surface --views W,D,P --quality draft`
  - Verified W, D, P under broad neutral lighting: 3 distinct Chesterfield seat cushions with deep diamond-tufted leather roll & AO crevices; antique parchment continents & meridian on globe; legible illuminated medieval manuscript spread with gutter & marginalia; all 4 distinct Persian rug families (A, B, C, D4 with fringes) + 2 burgundy runners (W1, N1); glazed naval & sepia portraits; 4 small west cornice photos; stained glass eye-and-crescent rose window.
  - Polish fixes applied before lighting: (1) switched display/picture glass to subtle Fresnel thin-glass so V3 crimson velvet, spyglass & portraits stay crisp without milky glare; (2) recessed `L2.cradle_neck` well behind cradle board; (3) enriched floor plank grain/bump & reduced honey-plank density to ~3%; (4) deepened rug, runner & globe patina tones.
- [x] **Checkpoint 6 — Lighting, haze & measured colour patch verification (§7)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage light --views W,D,P --quality draft`
  - Calibrated over 5 passes with Cycles AgX (neutral look, exposure 0, gamma 1, black world, bounded rear/window haze).
  - **14/14 colour patches PASSED** (`Failed Checks: None`)! Exact brightness ordering preserved (`109 > 53 > 28 > 25 > 6`).
  - MAE dropped to `W=22.00`, `D=31.87`, `P=39.95`. Visual review of `W`, `D`, `P` confirms warm dark library atmosphere, glowing amber sconces, rich stained glass, clear velvet vitrine interiors, natural sofa leather contrast, and clean pitch-black exterior void.
- [x] **Final Delivery — Full-res renders, comparison report & clean-process reopen (§8)**
  - Command: `blender --background --factory-startup --python-exit-code 1 --python art/library/build.py -- --stage final --views W,D,P --quality final --orbit-clay`
  - Delivered at native resolution (512 samples, Cycles OptiX, AgX): `art/library/out/final/{W,D,P}.png`, linear 16-bit `{W,D,P}.exr`, `orbit_plus30_clay.png`, `orbit_opposite_clay.png`, packed `library.blend` (17 packed textures, 24 MB, `Cam_W` active at 1920×1494).
  - Final comparison (`art/library/out/final/compare/report.md`): **14/14 colour patches PASS** (`Failed Checks: None`), MAE `W=22.01`, `D=31.86`, `P=39.94`; landmarks `W 2.04/5.79 px`, `D 3.57/9.61 px`, `P 11.11/23.01 px`.
  - Clean standalone reopen verified in isolated `/tmp/library_standalone_verify` with zero reference JPEGs or external texture directories. Remaining minor open differences documented in `art/library/reviews/deviations.md`.
