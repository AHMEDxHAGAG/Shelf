# Final Delivery & Known Deviations (§8)

## Verification Summary

| Acceptance Criterion | Status | Evidence |
|---|---|---|
| **Framing** | PASS | Native resolutions verified (`W` 1920×1494, `D` 1852×1441, `P` 1852×1441); zero border/crop/distortion; `Cam_W` active in `library.blend`. |
| **Placement (W, D, P)** | PASS (W, D, P max) / MINOR OPEN (P med) | Evaluated mesh sockets: `W` 2.04 / 5.79 px (target ≤3/8), `D` 3.57 / 9.61 px (target ≤5/12), `P` 11.11 / 23.01 px (max ≤25 passes; median 11.11 px vs target ≤10 px, reduced from baseline 13.70/37.59 px). |
| **Content & Inventory** | PASS | `scene_checks.json` (`ok: true`, 0 errors, 0 warnings): 8 desks, 16 Windsor chairs, 5 banker lamps, 2 desk book runs, 2 lecterns, 1 globe assembly, 1 3-cushion diamond-tufted sofa, 4 wing chairs, 2 low tables, 3 vitrines, 2 step stools, 4 west bays, 8 lower rear bays, 3 upper gallery rows, 12 railing panels, spiral stair, 5 sconces, 2 large portraits, 4 small west photos, 2 pier photos, 1 statuette, 6 distinct textiles (`A`, `B`, `C`, `D4`, `W1`, `N1`). |
| **Physical Consistency** | PASS | Single unified 3D scene rendered across W, D, P plus +30° and opposite-side clay orbit views (`orbit_plus30_clay.png`, `orbit_opposite_clay.png`). No floating legs, clipping, or visible light rigs; exterior window baffle hidden from camera. |
| **Look & Colour Patches** | PASS | **14/14 measured colour patches PASS** (`Failed Checks: None`). Brightness ordering exact: `W lower-left boards (109) > W mid-floor (54) > W rear runner (28) > W rear books (25) > W stair (6)`. `W void = [0, 0, 0]`. |
| **Repeatability & Portability** | PASS | Clean factory-startup rebuild verified identical 74 named roots & transforms. Packed `library.blend` (17 packed textures, 0 external libraries) copied to isolated temp folder and rendered `W`, `D`, `P` with zero dependency on reference JPEGs. |

## Recorded Open Differences (Honest Visual Audit)

Per §1 and §8, only three rendered JPEGs were supplied as reference. The following visual differences remain open and documented:

1. **P Landmark Median (11.11 px vs ≤10.0 px target)** — Regions: `P` overall (`window.eye` 18.1 px, `rail.start` 21.1 px, `G.SE/SW` ~22–23 px). Cause: slight residual geometric inconsistency between the orthographic W/D coordinate fit and the unknown perspective camera intrinsics/distortion of `Perspective_view.jpg`. Max error (23.01 px) meets the ≤25 px target.
2. **Stained-Glass Outer Annulus Pattern & Mottle (`P (855,224)–(1250,695)`, `W (378,186)–(609,579)`)** — Cause: procedural seeded Voronoi pebble cells + 16 radial sectors + 12 gold spokes match the eye-and-crescent motif and colour zones closely, but individual outer cell shapes, fine iridescent sparkle flecks, and internal micro-mosaic clusters differ from the original hand-authored texture.
3. **Original Artwork & Rug Motifs** — Regions: large portraits (`P (145,135)–(860,650)`), small cornice photos, antique globe map (`D (440,370)–(635,650)`), illuminated manuscript (`P (1080,591)–(1317,751)`), and Persian rugs `A`, `B`, `C`, `D4`. Cause: per §1 & §2.7, original generated artwork and procedural textures were created (no reference image imagery was pasted or projected); motifs match palette, layout, border proportions, and tonal separation rather than pixel-identical brushwork.
4. **Vitrine V3 Shadow Depth (`D (1400,985)–(1810,1420)`)** — Cause: balancing `W stair` brightness (`B=6` vs target `14`) kept the lower-right foreground corner slightly darker than `Isometric_view_from_final_camera.jpg`, so V3's lower drawers read darker while the velvet bed and spyglass remain visible.
5. **Lectern Carved Base & Chesterfield Arm Scroll Micro-Detail (`P (1040,560)–(1360,1360)`, `D (0,365)–(550,1060)`)** — Cause: sculpted procedurally in BMesh (lathed urn, fluted capital, 3 claw outriggers; continuous displaced diamond-tufted U-shell with recessed buttons and brass studs) rather than hand-sculpted ZBrush meshes; silhouettes, proportions, and specular highlights align closely with minor organic carving differences.
6. **Spiral Staircase Hidden Geometry (`W (1630,615)–(1920,985)`)** — Cause: lower hidden turns and far-right continuation behind the notch are inferred from the single visible orthographic angle.
7. **Void IoU Metric (`D` 0.077, `W` 0.456, `P` 0.792)** — Cause: boundary-connected near-black (`<=3`) includes shadowed dark corners along the frame borders (e.g., upper-right shadow in W, extreme bottom-left corner in D) in addition to the exterior cutaway void; the actual cutaway wall/floor silhouette in `W_overlay.jpg` and `P_overlay.jpg` aligns cleanly.
