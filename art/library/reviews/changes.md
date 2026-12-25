# Scene Calibration & Refinement Change Log

Baseline copied verbatim from `blender-library/layout.json` to `art/library/scene.json`.
Source UV targets and reference image SHA-256 hashes are never modified.

| Stage | Parameter | Old Value | New Value | Affected Views | Reason |
|---|---|---|---|---|---|
| block (CP2) | `furniture[G].size` | `[2.28, 1.06, 0.74]` | `[2.28, 1.10, 0.72]` | W, D, P | §3 step 5 console P corner fit (height -0.02 m, depth +0.04 m) |
| block (CP2) | `furniture[G].xyz` | `[7.88, -8.17, 0]` | `[7.8639, -8.1478, 0]` | W, D, P | W-invariant XY compensation for G height change (`dZ=-0.02`) |
| block (CP2) | `furniture[G].yaw` | `0` | `1.5` | W, D, P | Small console rotation reducing P corner error from 37.59 px to 23.01 px while preserving W (1.55/5.79 px) and D (2.85/9.62 px) |
| block (CP2) | `cameras.P.location` | `[13.5675, -9.72841, 1.624838]` | `[13.5075, -9.72841, 1.621088]` | P | §3 step 4 coordinate refinement reducing P median 13.70->10.33 px and max 37.59->23.01 px |
| block (CP2) | `cameras.P.target` | `[4.510474, -5.617455, 0.590273]` | `[4.540474, -5.617455, 0.590273]` | P | Paired with P camera location refinement |
| block (CP2) | `cameras.P.lens_mm` | `35.976059` | `35.801059` | P | Paired focal length refinement preserving vertical framing and top black strip |
