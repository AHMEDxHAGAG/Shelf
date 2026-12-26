# Twenty-reader library verification — 2026-12-26

All resources used for these checks were disposable and local. No deployment or push was performed by the worker. Raw measurements are in [library-20-readers.json](library-20-readers.json); the reproducible driver is [scripts/benchmark-library.mjs](../../scripts/benchmark-library.mjs).

## Changes verified

- Presence allows 180 requests per minute per verified member and space, plus a separate 6,000 requests per minute IP budget. Twenty members behind one address can poll and send heartbeats without sharing the member budget. Alternate tokens, IP changes, and UUID letter casing do not reset a member's budget.
- Migration `0019_room_slot_reassignment` repairs existing free slots, preserving existing assignments. Its departure triggers assign the lowest free slots to the longest-waiting active members, ordered by join time and user ID. Tests cover leave, owner removal, transfer with departure, and the account-deletion API. Waiting members beyond the twenty available slots remain unslotted. Assigned members receive a new membership version.
- Editing a title, author, cloth, ink, or foil invalidates its existing spine-label texture, updates the material, and disposes the old texture. Unchanged labels keep their textures.
- Book hover and book/reader clicks honor hidden ancestors and room occlusion. Intentionally invisible bay/landmark proxy materials still work, but their hit distances are bounded by the visible room surface.
- Wide orthographic views and distant perspective readers use shared, baked rest-pose geometry. Each reader costs one body mesh, one individual face mesh, and its contact decal. Morph vertices are evaluated before merging, and morph buffers are removed. Distant bodies skip dynamic shadow passes and acting updates. Close readers retain the full model and acting; perspective distance uses 2.7/3.3 metre hysteresis to avoid rapid switching.

## Measured performance

The real room and reader GLBs were loaded with 1,780 catalog books and twenty synthetic members: ten reading and ten browsing. The home comparison uses the same camera, lights, shadows, viewport, and roster; its baseline disables distance detail. The portrait case focuses member 0 and retains four readers at full detail. Each case has five warmup frames followed by thirty measured frames. Forced rendering measures frame cost even when the application could remain idle.

| Case | Draw calls | Triangles | Visible reader meshes | Median CPU submission | p95 CPU submission | Median frame interval | p95 frame interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home, no readers | 210 | 502,728 | 0 | 1.2 ms | 2.0 ms | 691.2 ms | 753.1 ms |
| Home, 20 full-detail readers | 1,978 | 932,320 | 900 | 9.3 ms | 13.6 ms | 974.3 ms | 1,111.6 ms |
| Home, 20 readers with distance detail | 258 | 716,680 | 60 | 1.7 ms | 2.5 ms | 921.7 ms | 1,067.8 ms |
| Portrait, 20 readers with distance detail | 392 | 566,594 | 228 | 2.5 ms | 3.9 ms | 696.8 ms | 778.3 ms |

Home-view draw calls fall by 87%, and median CPU submission falls by 82%. Reader mesh count falls from 900 to 60. Texture count stays at 68; geometry count rises from 168 to 172 because the two cached poses each contain a body and face geometry. Geometry counts do not measure allocated bytes.

During an additional fifteen simulated seconds at 60 update steps per second, full-detail home readers requested 304 render updates, while the distant home readers requested zero. Presence changes, camera movement, faces updating, and state transitions still invalidate rendering. The portrait case requested 315 updates because its nearby readers retain acting. This simulation counts invalidations; it is not an FPS measurement.

## Hardware and measurement limits

The machine reports an Intel Core i7-12650H, sixteen logical processors and 15.3 GiB of RAM. The browser is Linux HeadlessChrome 159 with a 1280 × 720 viewport and device pixel ratio 1. WebGL uses ANGLE/Vulkan **SwiftShader software rendering**, not a physical GPU. The raw report preserves the full renderer and browser strings.

These results demonstrate reduced draw calls and CPU submission work. They do **not** establish a 60 fps target: the measured home frame interval improves only from approximately 974 ms to 922 ms, and the software renderer remains the dominant limit. CPU submission timings and the diagnostic `gl.finish()` timings must not be interpreted as GPU execution time; browser command scheduling remains asynchronous. Frame intervals include browser scheduling, composition and software-rendering backpressure. This is one local run on a shared development machine, without dedicated CPU isolation or a physical mobile device.

The room itself still has approximately half a million rendered triangles before readers are added. Hardware-accelerated desktop and representative mobile measurements remain outstanding. Recheck visual fidelity, cold-load cost, memory bytes, and frame time on those devices before claiming a device performance budget.

## Reproduce locally

Start Vite in one terminal:

```sh
npm run dev -- --host 127.0.0.1 --port 5179
```

In another terminal, point the driver at an existing local Playwright installation and Chromium binary. These paths are examples; no packages or browsers are downloaded by the script.

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs \
CHROMIUM_PATH=/absolute/path/to/chromium \
node scripts/benchmark-library.mjs /tmp/library-20-readers.json
```

`BENCHMARK_ORIGIN` overrides the default local server URL; remote hosts are rejected. The benchmark loads an isolated HTML page and synthetic members without authentication, an API server, or production data.

## Regression verification

The worker ran these commands successfully:

```sh
npm run typecheck
npm test -- tests/live-library.test.tsx tests/library-medium.test.ts tests/library-assets.test.ts
SHELF_TEST_DATABASE_URL='postgres://shelf@127.0.0.1:56539/medium_test?sslmode=disable' \
go test -race ./internal/app \
  -run 'TestPresence|TestLegacySlot|TestSlotRepair|TestSpaceCapacity|TestTransferOwnership|TestSpaceDeletion|TestMigrations' \
  -count=1
```

The frontend run passes thirteen tests across three files. The real-asset tests compare full-model and distant-pose bounds within 2 mm in both reading and browsing states, verify twenty distinct face materials, verify distant member picking and return to close detail, and check hidden/occluded book, reader, and bay interactions. Backend tests exercise 1,200 requests from twenty members sharing one IP, independent budgets and aggregate protection, the repair migration, and every departure path. The account-deletion test uses a disposable local TLS auth stub.

AQE was initialized and used for test-generation and static-assessment checks. Its generator had no configured model provider, and its static assessment reported unmeasured coverage; no generated scaffolds, coverage percentage, or AQE quality-gate pass is claimed. The verification evidence is the executed regression suites and measured browser output above.
