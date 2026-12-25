# Reconstruct the library in Blender

Build **one editable 3D scene** that reproduces the three supplied views. Deliver the packed Blender file, repeatable headless build, three full-resolution renders and comparison evidence. Start with the camera check in [Appendix A](#appendix-a-camera-check). Stop at every numbered checkpoint and fix failures before continuing.

**Scope** — Still scene, geometry, materials, lights, cameras and renders only. Leave the application untouched. This is a reconstruction plan. The companion files contain placement estimates and reference measurements. No model has been built yet.

### Handoff to the implementing agent

> Read `blender-library/IMPLEMENTATION-PLAN.md` and `blender-library/layout.json`, inspect all three original JPEGs and run Appendix A. Execute sections 2–8 in order. Keep a checklist in `art/library/reviews/progress.md`. At each checkpoint record the command, outputs, measured errors, visible defects and fixes. If interrupted, resume at the first unchecked item using the last verified checkpoint. Produce the actual packed scene and comparison evidence before reporting completion.

## 1. What to match

Open all three original JPEGs at native size. Keep them visible while working. Paths below are relative to the repository root.

| ID | File in `3d Library Inspiration/` | Resolution | Use it to decide |
|---|---|---:|---|
| W | [mike-wood-finaliso-01.jpg](../3d%20Library%20Inspiration/mike-wood-finaliso-01.jpg) | 1920 × 1494 | Final composition, inventory, silhouettes, crops, atmosphere, overall value range |
| D | [Isometric_view_from_final_camera.jpg](../3d%20Library%20Inspiration/Isometric_view_from_final_camera.jpg) | 1852 × 1441 | Tufting, globe stand, lectern, case, books, floor seams, rug borders and reflection widths |
| P | [Perspective_view.jpg](../3d%20Library%20Inspiration/Perspective_view.jpg) | 1852 × 1441 | Height, thickness, foreground overlap, window design, gallery construction and the faces of objects |

![Primary view of the supplied library](../3d%20Library%20Inspiration/mike-wood-finaliso-01.jpg)

**Evidence and limits.** Only rendered JPEGs are available. The original meshes, back sides, map artwork, fonts, shaders, light powers, lens metadata and physical scale are unknown. Match visible evidence as closely as possible. A pixel-identical result cannot be guaranteed. Record each unresolved difference by view, pixel region and cause. Never mark a placeholder as finished.

Three kinds of numbers appear below.

- **Measured** values include image dimensions, hand-picked image landmarks, sampled colours and the fitted W-to-D transformation. Expect a few pixels of uncertainty around soft edges.
- **Starting values** include all world dimensions, placements, repeat counts behind occluders, P camera parameters, material values, lights and render settings. They form a coherent first build. Refine them against the references.
- **Targets** are proposed acceptance thresholds. They describe work still to be verified on real renders.

If views disagree, preserve W framing, use D for local shape and P to resolve depth. Keep the same assets, object transforms and lights across views. Check exposure and camera settings before assuming a scene change. Do not use a reference image as a camera background, room texture, projection, reflection or compositing layer in the delivered renders.

## 2. Set up a reproducible build

Use **Blender 5.3.1 in background mode** for the authoritative build. This is the installed version used for the calibration check. Blender MCP is optional for inspecting a copy and testing changes interactively. Record every accepted change in the generator or an authored asset. Rebuild from a fresh process to confirm it survives. Never clear an existing live session or overwrite someone's working file.

Read [layout.json](layout.json) before writing the generator. Keep it as the baseline. Copy it to `art/library/scene.json` for refinements. Keep source UV targets and hashes unchanged. Record the old value, new value, affected views and reason in `reviews/changes.md`. The JPEGs are local, untracked inputs at planning time. Make them available at the exact path above in any new checkout.

Create this tree **during implementation**. These are future files.

```text
art/library/
  build.py                  entry point, argument parsing, build order, save and render
  scene.json                working copy of the calibration and placement data
  lib/
    primitives.py           boxes, bevels, lathe, sweeps, curves, UVs, linked instances
    cameras.py              W, D, P and projected landmark report
    shell.py                cutaway, balcony, stacks, railing, stair, plank generation
    ornament.py             window, eye reliefs, portrait frames, statuette
    furniture.py            desks, chairs, sofa, low tables, cases, steps
    props.py                books, lamps, globe, lecterns, papers, display contents
    surfaces.py             shader groups, textile maps, glass and wood
    lighting.py             lights, volume, colour management, compositor
    checks.py               transforms, mesh checks, supports, inventory and paths
  assets/                   authored .blend parts, textures and sources.csv
  compare.py                external image comparison and report
  reviews/                  stage reports, deviations, contact sheets and crops
  out/                      versioned checkpoints, final .blend, renders and logs
```

Implement the following command interface first. Run from the repository root. The flags after `--` belong to the future script. Blender must exit nonzero on an exception, missing input or failed required check. Do not swallow exceptions.

```bash
blender --version
blender --background --factory-startup --python-exit-code 1 \
  --python art/library/build.py -- --stage block --views W,D,P --quality draft
blender --background --factory-startup --python-exit-code 1 \
  --python art/library/build.py -- --stage final --views W,D,P --quality final
python art/library/compare.py --references "3d Library Inspiration" \
  --renders art/library/out/final --layout art/library/scene.json
```

1. Resolve paths from the script location. Validate the three input hashes and dimensions. Save all output under a new run directory. Save the Blender version, scene configuration and seed with the render logs.
2. In the isolated background process remove the startup cube, light and camera. Set metric units, scale 1, square pixels, 100% output for measurements, frame 1 and seed 4317. Use a separate deterministic random stream per named asset, e.g. seed plus the index in a sorted, fixed list. Never use a process-randomized hash.
3. Create collections `00_Cameras`, `10_Shell`, `20_Stacks`, `30_Window_Art`, `40_Textiles`, `50_Reading`, `60_Lounge`, `70_Props`, `80_Lights`, `90_Review`. Hide review markers in renders. Give each asset an empty root named by layout ID and stable part names such as `R4.lamp.shade`. Keep transforms local to the root. Use linked mesh data for repeats and unique roots for placement.
4. Support cumulative stages `block`, `architecture`, `furniture`, `surface`, `light`, `final`. Save a separate checkpoint for each. During blockout use neutral diffuse clay and broad temporary lights. Replace all proxies and remove temporary lights before `light`. Reopening a checkpoint must preserve all prior work.
5. For each view explicitly set active camera **and** scene resolution from JSON before rendering. Disable crop, border, resolution scaling, lens distortion, vignette and depth of field. Save the final file with W active at W resolution. Save ungraded linear EXRs and display-referred sRGB PNGs separately.
6. Save draft renders under `out/<stage>/` as `W.png`, `D.png`, `P.png`. Archive an earlier run before replacing these paths. Keep the unmodified input files outside all build directories.
7. Use original procedural work or documented assets for missing artwork. Record path, author, origin, licence or permission, edits and assigned material in `assets/sources.csv`. The three JPEGs serve as visual references. Do not assume extra texture files exist. Make an asset list before modelling and track missing artwork until replaced.

**Checkpoint 1** — Appendix A succeeds. A clean run creates the requested three images at the right sizes with no startup objects or review markers. A second run produces the same named roots and transforms.

## 3. Establish the scene and cameras

![Ground floor and separate upper gallery with placement IDs](floor-plan.svg)

[Open the full-size plan](floor-plan.svg) · [Open the machine-readable layout](layout.json)

### Data conventions

- Origin is the floor at the intersection of the west wall and rear shelf front, approximately W pixel (647,435). +X runs along the rear cases to the right. +Y goes into the gallery. +Z is up. Floor in the reading room lies at negative Y. North means +Y.
- Arrays of bounds use `[xmin,xmax,ymin,ymax,zmin,zmax]` with the last pair omitted for XY. Sizes are full extents along local X, Y, Z. Furniture `xyz` is the centre of the bottom footprint. Apply yaw about +Z in degrees, with zero facing −Y. West-wall pictures face +X. Vitrine drawers face +X. Chair fronts point toward their table. Use physical dimensions before bevels and apply scale once.
- Rug `xy` is its centre. Bottom Z is 0.001 and top is 0.012. Desk `xy` is the footprint centre on top of its rug. Desk props are `[kind,local_x,local_y,local_yaw_degrees]` on the top surface. `fixed_centers` are absolute world coordinates, including the centres of the luminous shades and the open spread. Do not add the parent transform twice.
- `anchors` contains named **review points**, with approximate starting XYZ and fixed target UV per view. Null means no measurement. Use actual generated mesh features to evaluate the finished build. A bare marker can pass calibration even when its object is missing.
- Coordinates in the JPEGs use the top left as (0,0), U right and V down. Match the native frame including all black areas. Measure before resizing.

### Camera lock

Set camera local −Z toward `target - location`, local Y up, horizontal sensor fit, zero shift and roll, clipping 0.01–100 m. Use the precise JSON values. The table below is rounded.

| Camera | Location | Aim point | Horizontal framing |
|---|---|---|---|
| W | (19.423, −21.910, 17.683) | (5.221, −2.273, 0) | Orthographic width 17.77778 m |
| D | (22.965, −26.804, 17.683) | (8.763, −7.167, 0) | Orthographic width 7.76688 m |
| P | (13.568, −9.728, 1.625) | (4.510, −5.617, 0.590) | Perspective 35.976 mm on 36 mm sensor |

Long straight edges in W have slopes near +0.4263 and −0.8150. Fitting perpendicular room axes gives about 36.12° downward elevation. The working scale of 108 px/m along a screen-parallel axis sets ordinary reading desks near 0.74 m high. Use these equations to debug placement and recover positions of additional visible details.

```text
W.u = 647 + 87.51131 X + 63.29116 Y
W.v = 435 + 37.30607 X - 51.58229 Y - 87.24405 Z

Given W.u, W.v and a known surface height Z, solve
[87.51131   63.29116] [X]   [W.u - 647]
[37.30607  -51.58229] [Y] = [W.v - 435 + 87.24405 Z]

D.u ≈ 2.20785447 W.u - 1194.098
D.v ≈ 2.20785447 W.v - 1777.877
```

The W-to-D fit used 3,243 inlier feature pairs, with median residual about 0.53 px for the fitted similarity transform. The equations omit a negligible rotation. Render D independently at full resolution so its fine detail survives. If W changes, recalculate D from the same basis.

### Blockout procedure

1. Create the floor, west wall with opening, rear bank, gallery, handrail line, outer stair cylinder and shelf rows as boxes. Place every rug as a thin slab. Add all furniture envelopes, desk chairs, portrait rectangles, window rings, lamp shades, globe sphere and tilted book planes. Use the layout IDs.
2. Overlay each clay render and reference at 50% opacity in review outputs only. Blink between them. Fix common drift across the whole image with the camera. Fix a local error with that object's root, size or pivot. A constant position error across one floor often means a wrong Z plane.
3. Fit W first. Keep the diagonal lower edge, empty black corners, cropped upper stacks, cropped right rug and stair in place. In D check the sofa arm at lower left, globe at upper left of centre, open book right of centre, case at lower right. Keep the carpet corner and cabinet feet visible.
4. Fit P with W and D locked. Start with eye, portrait centres, rail start, globe, L2 and A.SE. Minimize the sum of squared pixel distances for those features by changing P location, aim and lens in small increments. Try ±0.02 m, ±0.1° and ±0.25 mm, keep improvements and halve the steps when progress stops. Check the other landmarks after each pass. Preserve vertical alignment and the black strip above the west wall.
5. The calibrated baseline misses G's three P corners by roughly 29–38 px. Confirm the visible top edges in P, then test G height and a small rotation. For a height change, invert the W equations again at the new height to preserve its top centre. Recheck the globe, legs, book and all three views. Never move an individual prop only for one camera. Keep the best common fit and list any remaining conflict.

**Checkpoint 2** — Compare projected real block features to all non-null anchors. Target median/max Euclidean distances in pixels of W ≤4/10, D ≤7/16, P ≤15/40 at blockout. Verify the frame edges independently. Get the shapes and overlaps right before modelling mouldings.

## 4. Build the architecture

### 4.1 Floor, shell and circulation

1. Make the ground footprint from `floor_xy_bounds`. Extend the ground locally under the full stair footprint for support. Add a dark 0.08 m slab below Z=0. Keep its exposed front lip thin. Stagger the last few board ends slightly along the cutaway. The front edge passes near W (57,1223) and (349,1348). Leave the front, east and ceiling open. There is black void beyond the model.
2. Run planks parallel to X. Begin with widths 0.20–0.26 m, lengths 1.4–3.5 m, gaps 1–2 mm, edge bevel 0.8–1.5 mm. Offset each starting joint by at least 0.32 m from its neighbour. Clip the last board in each row to the footprint. Give each its own grain origin and slight value change. Include scattered honey-coloured repairs among medium-dark boards as in D below the large rug. Avoid a repeating checker pattern.
3. Build the west wall from the JSON bounds. Cut the real circular aperture **before** adding trim. Add a 0.09 m dark skirting and a restrained light-brown top cap ending at Z=4.36. Leave a clear band of brown plaster above the portraits. Finish inside faces, window reveals, exposed ends and the wall thickness.
4. Make the gallery slab from its bounds minus the rectangular stair notch. Add dark panelled fascia between Z=1.96 and 2.22, thin gold edging, a plank top and a muted oxblood aisle strip along the front. Put the main rail on the front edge, then wrap its ends around the notch, leaving a clear landing. Continue the short visible return to the right edge. Add dark rear/side closure surfaces only where visible through the shelves. Preserve the shadowed recess beneath the far-left end of the balcony.
5. Centre the spiral on the layout axis. Use 15 rises of 0.148 m. For tread i from 0 to 14, span angles `start + i × 24°` to `start + (i+1) × 24°`, measured from +X toward +Y. Top Z is `(i+1) × 0.148`. Use an inner radius of 0.10 m around a dark post and outer radius 1.08 m. Extrude 0.045 m downward. Join the top tread flush to the +Y landing with a short bridge across the remaining gap. Trim slab and bridge to avoid overlap. Cut a walkable entry and exit in the rail.
6. Follow tread noses with continuous curved wood stringer and dark polished handrail 0.70 m above. Add three slender iron balusters per step, a second lower curved band and decorative end posts. Check W (1630,615)–(1920,985) for the two sweeping arcs, narrow vertical bars, visible triangular treads and deep shadows. The hidden stair path is inferred. The first and last steps share a radial boundary. Keep the lower approach clear of the underside of the landing and trim the final balusters at the exit. Change handedness and start angle together if the front arc is reversed.

### 4.2 Bookcases, pillars and railing

| Area | Build rule | Visible treatment |
|---|---|---|
| West | Four bays in the given Y intervals, fronts at X=0.35, two larger piers at the listed Y positions. Case top Z=1.90, pier top ≈2.10 | Five horizontal book rows per bay, thin dividers, broad end panel, stepped cornice |
| Rear ground | Five pier centres, four 2.02 m clear spans. Split each span in two equal bays. Shelves extend behind Y=0 by 0.34 m. Fit under fascia | Eight bays, five rows each, pilasters, framed photos and sconces |
| Gallery | Repeat five piers and eight bays across X at each of three Y centres. Bottom Z=2.22, cap ≈4.26, depth 0.36 m. Front faces −Y | Three receding rows with aisles. Highest contrast on front row. Preserve the cropped caps above |
| Far right | Continue a short dark case and fascia beyond the stair only where W shows them | Keep the landing clear. Do not bring another full wall into frame |

Build one master carcass with 35 mm side boards, a recessed back, 25 mm shelves, 65 mm plinth, stepped top lip, narrow face strips and small edge highlights. Divide the remaining clear height evenly among five openings. Extend each pier slightly beyond the books. Use inset rectangular panels, chamfered corners, stacked cap plates and an embossed almond eye with short rays on the front block. Repeat a radial rosette on the square top face, visible in W. Model the five wall sconces now using the shade centres in the JSON and the shapes in §7. Leave bulbs off until lighting. Put small matted monochrome frames on lower piers near W (1010,485) and (1237,584). Fit two light wooden step stools K1 and K2 with four splayed legs, crossbars, low tread and upper platform.

**Book generator**

1. Make at least 12 linked variants with a page block, two thin covers, rounded spine and raised binding bands. Keep the spine facing the aisle. Give each visible spine a faded title strip, tiny gold rules or a worn label. Vary band count and label position.
2. For each shelf, reserve 0.015 m at both ends. Draw widths 0.024–0.063 m, depth 0.18–0.28 m, height 68–96% of clear opening. Group 3–9 related bindings together. Fill 90–98% of the width. Stop before the next book overlaps the side. Use small gaps for the occasional lean under 8°, with the base still supported.
3. Weight colours toward umber, forest, faded red, olive, dark navy and old vellum. Keep the front faces within about 0.025 m of one another. Shuffle seed, thickness and series order per bay. Use the same family at reduced mesh detail for distant rows. Check at native W and P scale for bright repetition, empty shelves and flat printed book walls.

**Gallery ironwork** — Over the 12.26 m main span, start with 12 framed panels. Put square posts at seams, continuous top and bottom rails, paired mirrored C-scrolls and a central diamond/leaf in each. Use bevelled curves of radius 0.006–0.010 m for scrolls, 0.018 m bars and a wider wood cap. Compare W along the line from (634,191) to (1708,644) and P above the lower lamp. The burgundy aisle and shelf shadows must be visible through the filigree.

### 4.3 Window and wall art

Use P for the motif. Inspect rectangle (855,224)–(1250,695). The foreshortened W view alone will give the wrong shape.

1. On the YZ plane centre three concentric profiles on `window_center_yz`. Use 128 segments. Outer radius 1.82 m, opening 1.66 m, glass 1.59 m. Sweep a stepped honey-brown stone/wood surround, narrow gilded inner bead and dark inset reveal. Recess the glass to X=−0.21. Check the W silhouette near (378,186)–(609,579).
2. Trace the design in **normalised disc coordinates**. In a review copy mark the top, bottom and side points of the inner rim in P. Rectify the plane using the projected camera and wall plane, then trace boundaries as curves. Intersect each P camera ray with X=−0.21, subtract the centre in YZ, divide by the glass radius. Keep points inside the disc. Reconstruct the obscured lower part by following adjacent arcs. Save the curves as reusable scene data. Trace contours only.
3. Place the blue-violet iris and warm pale crescent at the centre, inside an ivory almond eye outlined in gold. Start with an almond 0.76 m wide × 0.35 m high and iris radius 0.115 m. Add rings at about 0.24, 0.46 and 0.73 m, a gold sunburst of alternating long and short spokes and roughly 16 radial sectors. Match the asymmetric purple wedges on the left and the red, amber and olive wedges elsewhere to P.
4. Fill the outer annulus with uneven rounded jewel cells, including large hot pink/red edge pieces, small amber clusters and leaf greens. Trace the largest shapes individually. Subdivide remaining spaces into irregular facets with a fixed seed. Build real thin panes and dark 6–12 mm lead strips, with brighter brass outlines in the inner rings. Avoid extra seams where two cells share an edge. Keep pane colours varied within each cell with fine cloudy noise and tiny bright flecks.
5. Separate the visible glass from its light source. Use a thin coloured translucent/emissive material and an external soft source facing +X with a black baffle outside the opening. Keep the eye legible in P and the recessed, duller glass in W. Use angle-dependent reflection and the reveal for this change. Retain red highlights in the lower-left W panes and subdued haze toward the room.
6. Mount the two large portraits at their fixed centres. Start with outer Y × Z sizes 1.48 × 1.62 m and 1.94 × 1.50 m. Dark thin frames, light mats, slightly reflective glazing. The left portrait shows a seated naval officer in a white peaked cap and decorated dark uniform against muted blue-green. The right shows an older moustached man in a dark suit in sepia. Match face size, pose, tonal separation and crops in P. Use original painted studies or documented matching artwork.
7. Place four small leaned frames on the west cornice at the specified Y positions, X≈0.10, height 0.30–0.43 m. Alternate vertical and nearly square formats. Add a pale carved draped standing statuette on a small plinth above the central pier, about 0.62 m tall. Model the head, leaning torso, bent arm and folds. Keep its outline clear between the large portraits.

**Checkpoint 3** — Compare W and P crops of the window, portraits, shelf tops, gallery and stair. Count four west bays, eight lower rear bays, three upper rows, four small west pictures, two large portraits, two lower pier pictures, one statue and five visible wall shades. Confirm that P sees through the ironwork, the books face outward and the stair reaches a real landing. Inspect a top view for intersections.

## 5. Furnish the room

### 5.1 Reading desks and seating

Build one 0.73 × 1.43 m writing table, long dimension along Y. Start at the rug surface and end at world Z=0.74. Make a 32 mm top with softened corners, thin dark apron, four turned taper legs inset 0.075 m and small feet. Use a lathed profile with two bulbs and narrow rings above the lower taper. Put a subtly worn olive-brown writing surface inside a slim darker edge. Preserve the broad, broken diagonal reflections in D.

For each desk, place two dark Windsor-style chairs at local X=±0.52, Y≈0, facing inward. Left yaw +90°, right yaw −90°. Start with a 0.41 × 0.40 m scooped seat at 0.43 m above the rug, four splayed legs, low H-stretchers, seven fine curved spindles and a bowed top rail reaching 0.86 m. Tuck the seat partly under the top. Offset along Y by up to 0.10 m and yaw by up to 6° to match visible backs. Paired chairs on obscured sides are inferred. Check for rail or knee collisions.

| Back row, west to east | Contents | Front row, west to east | Contents |
|---|---|---|---|
| R1 | Green lamp and upright books at the near short end | R2 | One closed dark book |
| R3 | Green lamp and loose cream page | R4 | Green lamp with clear reflection |
| R5 | Bare top with worn highlight | R6 | Upright books at far short end and loose page |
| R7 | Green lamp and small closed book | R8 | Green lamp and narrow dark book |

Use the JSON offsets, then check each prop against W. An upright run is 10–14 distinct books spanning about 0.55 m along X with varied cream page tops. Add a thin support at each end. A page is about 0.20 × 0.27 m with faint irregular lines and a slightly raised corner. Closed books have page edges, spine and offset covers. Keep R5 empty.

Make **five banker lamps**. Turn a 0.075 m radius stepped brass base, narrow 0.20 m stem, pivot yoke, tiny pull chain and a glossy bottle-green curved shade about 0.24 m long with a pale inner surface and thin brass rim. Run the long shade axis along local Y. Start at 0.29 m overall height. Keep the shade dark enough to read as green. Inspect D around (825,150) for the stem, specular flecks, dark base and shadow.

### 5.2 Console, globe and lecterns

- **G** — Thin dark 2.28 × 1.06 m figured-walnut top at Z=0.74. Add a moulded edge, shallow apron and four long square-to-taper legs. Scatter one loose sheet near (8.18,−7.92) and one closed brown book near (8.60,−8.20). Leave room for the carved stand on the left.
- **Globe** — Use the fixed sphere centre and radius 0.29 m. Create a UV sphere with a parchment world map, dark coastlines, fine longitude/latitude, small cartouche marks and a softly varnished finish. Put the seam away from P. Add a slim tilted brass meridian ring with top pivot and a dark horizontal horizon ring of outer radius 0.38 m. Build a polygonal plinth on G, about 0.76 m across and 0.19 m high, raised mouldings, carved radial wheel inserts and four swept S-shaped supports meeting the horizon. Leave open air under the sphere. Check D (440,370)–(635,650) and P (435,449)–(706,810).
- **L2** — Build a turned foot, three curved claw-like outriggers at 120°, stacked lobed collars, thin stem, fluted flaring capital and tilted wood cradle with a bottom lip. Use 16 flutes and 48 radial segments on the turned parts. Start with a 0.49 × 0.36 m cradle inclined 58° above horizontal, high edge away from the reader. Position the open spread at the given world centre. Keep a real connection between the offset cradle and stem.
- **Open manuscript** — Make two slightly curled page blocks meeting at a recessed gutter. Add thick cover boards, stitched binding, irregular stacked edges, raised page tips, cream leaves and darkened margins. Draw two dense uneven text fields with red initials, tiny marginal figures and coloured heraldic marks. Use the P crop (1080,591)–(1317,751) to set text density. Show the book face to both W and P. The support legs must reach the floor in P.
- **L1** — Reuse the pedestal near the northwest corner of A. Rotate it as specified so W mainly sees the edge and back of its inclined folio. Check W around (797,563). Its feet straddle the rug edge. Adjust each foot to the actual surface underneath.

### 5.3 Sofa, low tables, chairs and cases

1. Start S with a plinth, thin piping, recessed front apron with evenly spaced studs and short feet. Make **three separate seat cushions** with slight crown, compressed corners and rounded seams. Form a continuous U-shaped back and two rolled arms of similar height. Sweep a padded scroll profile along the U. Finish each exposed front roll with an inset spiral welt.
2. Build diamond tufting into the curved upholstery. Unwrap the inner surface by distance along the U and height. Stagger button rows by half a pitch, starting at 0.18 m horizontal and 0.12 m vertical spacing. Subdivide to at least 12 samples per pitch. Depress button centres by 0.025–0.04 m, taper folds along lines to neighbouring buttons, puff the diamond centres outward 0.012–0.022 m and add separate small recessed buttons. Carry the folds over the roll and around both bends. Leave the cushions smooth. Check the profile from P and W. A flat normal map cannot produce the scalloped top edge.
3. H1–H4 use dark tobacco/oxblood leather, tall tapered backs, turned front legs, small wings, rolled arms, inset seats and visible rear upholstery seams. Match the outward-facing rear of H2 and the side of H1 in W. Point H3 and H4 toward T2 and leave the right group cropped. T1 and T2 have thin, dark square tops and four plain tapered legs. Keep open gaps between all seats and tables.
4. V1–V3 are glass-topped museum cases. Use a stepped base, dark walnut carcass ending at about 0.80 m, four columns of small drawers on the long +X face, horizontal dividers, inset labels and brass pulls. Add a long ridge parallel to Y and two sloping glass panels over a red velvet bed. Use 3–5 mm glass, thin wood end triangles and a raised centre spine. Inspect D (1400,985)–(1810,1420) to match the slopes.
5. Place different contents under the glass. V1 has two small volumes, a pale card and slim dark instrument with gold details. V2 has a pale document, slim metal tool, round brass object and small book. V3 has a long black-and-gold instrument, a coin-like object and small volumes. Keep objects on the velvet and clear of the glass. Preserve distinct bases where V1 and V2 nearly touch.

**Checkpoint 4** — Confirm eight tables, sixteen starting desk chairs, five banker lamps, two desk book runs, two lecterns, one globe assembly, one three-cushion sofa, four wing chairs, two low tables, three cases and two step stools. Check D for turned legs, distinct book tops, curved upholstery, visible buttons and readable case contents. Check P for the globe silhouette against the west shelves, L2 in front of the lower-right glass, and the cropped sofa on the left. Fix hovering feet, clipping and unsupported props before applying finishes.

## 6. Match surfaces and artwork

### Textile construction

Cut the rugs to the JSON footprints. Give them a woven underside, softly bevelled edge, 2–4 mm pile variation and a fine thread normal. Map each design once across its own UV rectangle. Use 4096 px along the long edge as a starting resolution. Inspect the design at actual render size before increasing texture resolution.

| ID | Pattern to reproduce | Key checks |
|---|---|---|
| A | Cream and muted red floral field with dark navy scalloped medallions, rust blossoms, scrolling vines, broad navy floral border and narrow red guard stripes | W behind L2 and D beneath R4/R6. Leave the central pattern visible between desks |
| B | Tobacco-red border with repeated cream geometric vine, narrow black bands, small repeating ochre/black lozenges and a larger central red-green diamond | Two desks only. Keep the dark wood gap to A and the turned corner near L2 |
| C | Angular ivory motifs on brick, charcoal and burgundy grounds, nested stepped medallions, many thin alternating borders and a fine pale fringe | D behind the sofa arm and along the bottom-right diagonal. Keep noticeably brighter edges than A |
| D4 | Circular tan ground, dark brown floral medallion, concentric scroll bands, cream radial fringe | W at right. Show a partial circle with the outer edge cut by the frame |
| W1, N1 | Long plain faded burgundy runners with thin darker piping and low-contrast woven ribs | Preserve the floor strip beside cases and the slight change of angle. Trim or mitre the meeting ends so the pile never flickers |

For A, B and C use the inverse W floor mapping at Z=0.012 to mark border widths, motif centres and repeat spacing. Start each outer border at 7–10% of the short side. Trace one repeat as original vector paths, mirror it along each side, draw corner turns and fill the exposed fields. Complete covered areas by continuing the rhythm. Vary dye intensity subtly per thread and fade footpaths. Use D for the fine outlines. Four different patterns are required. Do not paste any photographed furniture, shadows or floor highlights into the textile maps.

### Shader starting values

Use Principled BSDF materials. The colour column gives **suggested unlit sRGB swatches**. If assigning numeric socket colours, convert sRGB to linear first. Load roughness, height, metallic and normal maps as non-colour data. Start with real-world UV scales and tune one material family at a time.

| Material | Base sRGB | Roughness | Detail |
|---|---|---:|---|
| Planks | `#795638` | .42–.62 | Long fibres along X, knots, end grain, fine cracks, pale worn strips. Avoid uniform gloss |
| Stack walnut | `#492A1B` | .35–.51 | Grain follows each board, darker recessed panels, narrow warm edge rub |
| Console and vitrine | `#54301E` | .27–.41 | Figured veneer, varied polish, slender highlights at corners |
| Desk tops | `#786747` | .28–.49 | Mottled bronze-olive wear, scratches, rough patches breaking up light streaks |
| Sofa | `#99532A` | .34–.48 | Cognac leather, fine pores, darker valleys, polished folds and piping |
| Wing chairs | `#48231B` | .29–.48 | Oxblood to espresso variation, rubbed edges |
| Wrought iron | `#27211B` | .37–.58 | Metallic .75, irregular patina, slender highlights |
| Brass | `#C39249` | .18–.36 | Metallic 1, locally dull around joints, brighter on lamps |
| Banker's shade | `#073C1C` | .14–.24 | Glossy curved green outer shell, warm pale inner shell |
| Paper and vellum | `#D9BF91` | .65–.86 | Irregular fibres and edge staining. Keep the leaf faces matte |
| Wall | `#513729` | .77–.90 | Low-contrast plaster variation. Keep broad areas quiet |
| Textile and felt | Pattern maps | .75–.94 | Restrained sheen, directional weave, no hard reflections |
| Display glazing | Neutral | .04–.10 | Transmission 1, IOR 1.50, correct thickness and outward normals |

Use bevels where the reference has glints. Start at 0.5–2 mm for metal and small hard parts, 2–5 mm for furniture and 5–12 mm for architectural wood. Keep vertical timber grain vertical. Break obvious repeats with material variation and offset maps. Inspect grazing edges in P for inflated bevels, glancing glare, mirrored writing, stretched textures and paper-thin profiles.

**Checkpoint 5** — Render close crops under neutral broad lights. Check the sofa for three distinct pads separated by two narrow seams. On the globe distinguish continents and meridian. On the lectern distinguish the gutter, text and marginalia. In V3 see both the sloped glass rim and the objects below. Confirm all four rug families, the two plain runners and an absence of baked-in scene imagery.

## 7. Recreate light and atmosphere

The room reads as warm, dark and unevenly illuminated. The strongest local colours belong to the window and shades. The floor at lower left is much brighter than the stair. Deep brown shadow detail remains in the upper cases. Use the following test rig to start calibration. Adjust the proposed power values against the reference patches.

1. Use Cycles, black world, opaque film and a black void. Start with AgX, neutral look, exposure 0 and gamma 1. Keep a record of the view transform, look and exposure. Use one transform across all three outputs. Keep the background black when adding fill.
2. Set up rectangular area lights with local −Z aimed at the target. Put a 5 × 3 m warm soft key near (3,−13,5.8) aimed at (5,−9,0), starting at 650 W, 3500 K. Add a 5 × 4 m low fill at (10,−5,6.8) aimed at (8,−4,0), 180 W, 3900 K. Keep both outside camera sightlines. Tune until the lower-left wood is brighter than the reading zone and the stair remains recessed.
3. Add the window source at (−0.55,−2.40,2.10), facing +X through the opening, roughly 3 m diameter, 350 W, 3200 K. Begin with pane emission strengths 0.25–1.5 and a few brighter jewel cells. Test with and without the source. If the leadwork blocks too much light, use a soft area just inside the opening, invisible to the camera, and reduce the outside source. Avoid an evenly luminous disc.
4. Each sconce has a small cream tapered shade (0.21 m high, lower radius 0.10 m), brass wall plate, hooked arm and socket. Align the shade centre to the corresponding point in the layout. Use a softly emitting shade and a small 4–10 W light, radius 0.05 m, near 2350 K, clear of opaque surfaces. Look for a localized gold pool on wood and the statue. Start banker lamps with reflective green shells and no bulb power. Add at most a weak local pool if the desk highlights require it.
5. With the volume off, adjust key power and shape, then fill, window, sconces and finally desk reflections. If all desk streaks are missing, move or resize a broad source in the reflection direction. If only one top looks wrong, check normals, grain and roughness. Preserve the warm glint on G and isolated white glints on the antique globe.
6. Add a bounded haze volume around the rear stacks and window only. Start with density 0.003–0.010 m⁻¹ and anisotropy 0.20–0.35. Compare on/off. Use enough to separate successive rows and show a faint amber shaft in P. Keep foreground upholstery and the exterior void clear. Add very restrained glare only on the brightest shade/window pixels if needed. Avoid lens flares, fake fog planes, blur or a full-image brown overlay.
7. Draft with 32 samples and denoise for speed. Evaluate materials and grain at 128 samples. Start the final at 512 samples, adaptive threshold 0.005, 10 total bounces, 4 diffuse, 4 glossy, 8 transmission, 2 volume. Compare raw and denoised crops. Increase samples locally or globally if glass sparkles or fine rug outlines smear. Use the same sampling seed on repeat comparisons.

### Measured colour checks

These are **rendered JPEG pixel values** including all illumination. For each spot take the per-channel median of the inclusive square centred on (u,v) with half-width r. Use 8-bit sRGB. Compare PNG after view transform. The brightness column is the median of `0.2126 R + 0.7152 G + 0.0722 B` on encoded pixel values, a repeatable comparison statistic.

| View and surface | u, v, r | Median RGB | Brightness |
|---|---|---|---:|
| W void | 72,70,40 | `#000000` | 0 |
| W lower-left boards | 139,1199,28 | `#81664F` | 106 |
| W mid-floor | 457,868,32 | `#463522` | 55 |
| W rear runner | 1460,835,14 | `#371A13` | 32 |
| W rear books | 1292,190,31 | `#231912` | 27 |
| W stair | 1740,866,23 | `#120D08` | 14 |
| W lower shade | 765,389,6 | `#D09D39` | 161 |
| W hot glass | 424,501,5 | `#ED4139` | 104 |
| D seat leather | 234,850,24 | `#472A13` | 46 |
| D upper sofa roll | 438,730,18 | `#623C23` | 66 |
| D green shade | 820,129,5 | `#041B01` | 20 |
| D open spread | 1154,613,23 | `#645D4F` | 93 |
| P manuscript | 1199,677,40 | `#6C5738` | 89 |
| P plaster | 1344,314,20 | `#2A2014` | 33 |

**Checkpoint 6** — Keep the void at 0–2 in all channels. Target brightness within 10 levels and each RGB median within 15 levels for broad areas. For tiny spots with r≤6 allow 25 levels after verifying their location. Preserve the ordering of the floor, runner, books and stair. If a spot straddles the wrong object, correct geometry first. Review colours and pattern contrast visually even if the numeric checks pass.

## 8. Prove the match and deliver

### Comparison loop

For **each** W, D and P at native resolution, save a reference/render pair, 50% overlay, absolute RGB difference at 3× gain, outlined silhouettes and a contact sheet of the regions below. Do not align, crop, warp, rescale or colour-normalise the renders before scoring. Generate review images separately from the final renders.

| View | Pixel rectangle (left, top)–(right, bottom) | Inspect at 100% |
|---|---|---|
| W | (35,175)–(625,970) | West cases, portraits, statue, aperture silhouette and warm pools |
| W | (630,0)–(1920,985) | Repeated piers, gallery depth, rail rhythm, eye reliefs, landing, stair and crop |
| W | (490,610)–(1685,1245) | Exactly eight desks, runner gaps, chair backs and surface clutter |
| W | (150,860)–(1920,1494) | Three cases, both seating areas, exposed slab edge and cut-off right circle |
| D | (0,365)–(933,1060) | Sofa folds, globe details, console thickness, loose sheet and book |
| D | (660,0)–(1430,440) | Lamp, spindles, book run, wood highlights, rug pattern and paper |
| D | (1050,525)–(1820,1430) | Manuscript, claw feet, case joinery and glazing |
| P | (145,135)–(1260,750) | Portrait crops, statue, eye geometry, colour and recess |
| P | (0,445)–(1395,1385) | Globe against shelving, sofa silhouette, console corners, open book and pedestal |
| P | (1280,170)–(1852,1110) | Balcony depth, lamp glow, desk reflections and visible chair silhouettes |

For `compare.py`, implement this sequence with an image reader and numeric arrays in an isolated Python environment. Pin the dependencies used in the delivery.

```text
for each reference and render pair:
    assert RGB image dimensions equal the recorded native dimensions
    decode to sRGB, convert to signed or floating values before subtraction
    save overlay = round((reference + render) / 2)
    save heatmap = clamp(3 * abs(render - reference), 0, 255)
    mark boundary-connected near-black pixels (each channel <= 3)
    compare void outlines, excluding isolated interior shadows
    for each non-null landmark:
        project the corresponding evaluated model feature with the active camera
        report reference_uv, actual_uv, signed_delta_uv and Euclidean error
        flag invisible or missing features even if their coordinates match
    evaluate every colour patch in section 7 and save the signed deltas
    export the review rectangles, a per-view summary and all failed checks
```

Use the model's actual named vertices, socket empties constrained to the relevant parts, or evaluated bounding features. Verify visible edges in the rendered image. A free-floating duplicate of the JSON markers cannot certify a model. Inspect the whole frame at thumbnail size, then the listed regions at 100% and 200%. A low average difference over a large dark background can hide a missing object.

### Final acceptance checklist

- [ ] **Framing** — W, D and P match native sizes. No additional border or watermark. W's floor edge and P's upper wall line are within 6 px at three evenly spaced visible points each. Preserve the reference crops.
- [ ] **Placement** — Aim for median/max error ≤3/8 px W, ≤5/12 px D and ≤10/25 px P across measured visible features. Reduce the known P console error before sign-off. A miss is an open deviation with evidence, even when the other views pass.
- [ ] **Content** — All counts in checkpoints 3 and 4 and all six textile footprints verified. Review images show actual finished artwork, detailed furniture and the characteristic lighting. No placeholders, random extra clutter or missing visible pieces.
- [ ] **Physical consistency** — One scene across cameras. Orbit an additional 30° and render a clay view from the opposite side. Inspect genuine volume, backing, supports and the stair connection. No floating legs, books penetrating shelves, coincident faces, broken normals, paper intersecting glass or visible light rigs. Check floor/foot contact within 3 mm, allowing designed gaps.
- [ ] **Look** — Pass the colour checks and compare the listed crops side by side. Retain dark corners, legible bindings, small specular glints, warm sconce pools and restrained receding haze. Log any differences in artwork, texture motifs and hidden geometry.
- [ ] **Repeatability** — Regenerate in a clean process. Verify stable item counts and transforms. Pack external resources, save and reopen the final file in a separate background process. Check for missing images, linked libraries, fonts and caches. Temporarily move a copy to a clean directory and render W, D and P from it. Confirm that no reference JPEG is needed for rendering.
- [ ] **Delivery** — Include `library.blend`, the complete generator and working layout, assets and source manifest, `W.png`, `D.png`, `P.png`, linear EXRs, a build command log, the comparison report, review sheets and a short list of remaining differences. State which checks ran and which failed. Leave failed items open. Never claim 100% reproduction on the strength of landmark checks alone.

### Correction order

| Symptom | First action |
|---|---|
| All W edges drift in the same direction | Check sensor fit, image aspect, camera aim and XY origin |
| W matches but D drifts | Restore D orientation and scale from the W-to-D fit |
| Only P foreground drifts | Check object height and P camera distance/lens together. Use the console test in §3 |
| Correct position but wrong apparent size | Check full extents versus half extents and accidental double scaling |
| Window looks flat or circular in W | Verify the disc lies on YZ, the reveal occludes its edge and the camera is orthographic |
| Repeated stripes across the library | Vary binding series and shelf offsets. Check grain direction, UV scale and antialiasing |
| Objects disappear into black | Inspect raw linear image, normals and indirect fill before increasing global exposure |
| Camera checks pass but the room feels different | Compare negative spaces and silhouettes first, then shadow shapes, material response, pattern scale and finally microdetail |

## Appendix A Camera check

This command only validates the **proposed coordinates and cameras**. It uses an isolated factory-startup process, creates no scene file and does not touch a live Blender session. Run from the repository root in Bash.

```bash
blender --background --factory-startup --python-exit-code 1 --python-expr "$(cat <<'PY'
import bpy, hashlib, json, math, statistics
from pathlib import Path
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

m = json.loads(Path('blender-library/layout.json').read_text())
s = bpy.context.scene
for i, name in enumerate(('W', 'D', 'P')):
    cam = m['cameras'][name]
    ref = m['references'][name]
    source = Path('3d Library Inspiration') / ref['file']
    assert hashlib.sha256(source.read_bytes()).hexdigest() == ref['sha256'], source
    w, h = ref['size']
    s.render.resolution_x, s.render.resolution_y = w, h
    s.render.resolution_percentage = 100
    o = s.camera
    o.data.type = cam['type']
    o.data.sensor_fit = 'HORIZONTAL'
    o.data.sensor_width = 36
    if name == 'P':
        o.data.lens = cam['lens_mm']
    else:
        o.data.ortho_scale = cam['ortho_scale']
    o.location = Vector(cam['location'])
    o.rotation_euler = (Vector(cam['target']) - o.location).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.view_layer.update()
    errors = []
    for label, xyz, *targets in m['anchors']:
        if targets[i] is None:
            continue
        u, v, depth = world_to_camera_view(s, o, Vector(xyz))
        assert depth > 0
        error = math.dist((u * w, (1 - v) * h), targets[i])
        print(name, label, round(error, 2))
        errors.append(error)
    print('RESULT', name, len(errors), f'{statistics.median(errors):.2f}', f'{max(errors):.2f}')
PY
)"
```

Observed on this workspace with Blender 5.3.1. Columns are view, point count, median error and maximum error in pixels.

```text
RESULT W 23 0.88 5.79
RESULT D 11 2.28 3.71
RESULT P 14 13.70 37.59
```

These are reprojection errors for starting estimates fitted to the supplied JPEGs. They measure internal calibration only. They do not measure the appearance of a finished scene.
