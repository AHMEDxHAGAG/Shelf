# Animated reader batching (#258) · 2026-12-29

One full-detail reader now takes **20 draws instead of 38** in a single opaque pass (47.4% fewer). The 9,304 triangles are unchanged. The GLB grew from 457,000 to 461,332 bytes and uses one more shared texture.

[The Blender export](../../art/reader/build.py) keeps the editable source objects until after saving the blend file. This model animates parent transforms and limb morphs. Nine rigid coat pieces become one mesh, three shoe pieces become one per foot, and seven book details become one under the original animated book attachment. The portrait, both hands, joints, and reach targets stay separate. The batches use linear vertex colors, the original roughness and a two-texel metalness map for cloth and brass. Distant bodies preserve these colors in the existing shared pose cache.

## Visual comparison

Top row shows the prior model, bottom row the new one. Frames 0, 24, 84 and 127 show standing, reaching, seated reading and walking. With the same orthographic camera and lighting, no pixel differed by more than 9 levels in any 8-bit channel across these four 300 × 400 views. The WebGL renderer reported 38 and 20 draws respectively at every pose. The library asset tests cover the draw budget, portrait UVs, distant colors, reaching, reading, stride and Bonk. Desktop and mobile Chromium room checks cover seating and perspective switching.

![Two matching rows of the four reader poses](reader-batching/poses.png)

## Twenty-reader benchmark

The [library driver](../../scripts/benchmark-library.mjs) loaded 1,780 books with ten readers sitting and ten browsing. Each view used five warmup frames and 30 measured frames. Timings below are medians in milliseconds. See [before](reader-batching/full-before.json) and [after](reader-batching/full-after.json) for raw samples and hardware.

| View | Scene draws before → after | Visible reader meshes | CPU submission | Frame interval |
| --- | ---: | ---: | ---: | ---: |
| Empty home | 42 → 42 | 0 → 0 | 1.1 → 0.7 | 16.7 → 16.7 |
| Home, full detail | 202 → 130 | 780 → 420 | 2.2 → 1.3 | 16.7 → 16.7 |
| Home, distance detail | 55 → 55 | 60 → 60 | 1.3 → 0.8 | 16.7 → 16.7 |
| Portrait, distance detail | 181 → 181 | 60 → 60 | 1.7 → 1.6 | 16.7 → 16.7 |

The full-detail camera only submits readers in its view. The 20-reader scene includes contact decals and the room, so total scene draws dropped by 35.6%. With distance detail enabled, both camera positions used the existing two-mesh distant poses plus decals. The rendering interval stayed near 60 Hz. CPU submission also changed in the empty scene, so these timings cannot establish an FPS improvement.

## Third-person walking

The [room fixture](../../tests/fixtures/room-exploration.html) used `?mode=bench&books=120&members=8&tier=low&frames=90&warmup=30` and the same query with `members=20`. [Five paired runs](reader-batching/walking.json) alternated which avatar loaded first. Times are the medians of the per-run frame intervals in milliseconds. The third pair overlapped a Blender render and is included.

| Members | Scene draws before → after | p50 | p95 |
| --- | ---: | ---: | ---: |
| 8 | 138 → 120 | 16.7 → 16.7 | 24.5 → 17.6 |
| 20 | 167 → 149 | 16.7 → 16.7 | 17.4 → 17.4 |

Each run saved 18 calls for the local full-detail avatar. The other members used distant poses. Median frame time stayed close to the display refresh interval.

## Reproduction notes

Both benchmarks used headless Chromium 159 on Linux at 1280 × 720, device scale 1, Intel Mesa ADL GT2 and an i7-12650H. For these hardware runs the browser launch arguments were `--enable-gpu --use-angle=gl --ignore-gpu-blocklist` in place of the library driver's default SwiftShader flags. A Playwright route for `**/reader.glb*` selected the original or batched model on the same local Vite server. To obtain the baseline, extract `public/library/reader.glb` from the parent of the batching commit. The shared development machine ran other work during these tests. Treat timing differences as indicative. Draw counts were consistent across all walking runs.
