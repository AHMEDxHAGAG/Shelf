# Blender library reconstruction

Start with the **[full implementation plan](IMPLEMENTATION-PLAN.md)**. It covers a single editable Blender scene and three matching still renders. The plan includes the agent handoff, modelling instructions, camera calibration, materials, lighting and final review.

Use the [floor plan](floor-plan.svg) to identify the furniture and the [scene layout](layout.json) for positions, dimensions, camera settings and target pixels.

## Build checklist

Keep the three source JPEGs in `3d Library Inspiration/` at the repository root. The [camera check](IMPLEMENTATION-PLAN.md#appendix-a-camera-check) verifies their hashes and the starting camera projections before modelling.

- [ ] Set up the headless build and confirm repeatable output.
- [ ] Block out both levels and check all three views against the source landmarks.
- [ ] Build the shell, gallery, stair, bookcases, stained glass and wall art.
- [ ] Model the reading area, seating, display cases, globe and lecterns.
- [ ] Finish the textiles, artwork and materials. Inspect close-ups.
- [ ] Match the lighting and atmosphere against the measured colour samples.
- [ ] Compare final renders, record remaining differences and reopen the packed scene in a clean process.

![Ground floor and upper gallery](floor-plan.svg)
