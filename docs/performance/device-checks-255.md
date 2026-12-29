# Room and reader device checks · 29 December 2026

## Desktop GPU

Chromium 159.0.8154.6 ran headless with ANGLE reporting Intel Mesa ADL GT2, OpenGL ES 3.2. At 1280 × 720, the walking benchmark used 120 books and eight mock participants. Each tier ran for 30 warm-up frames and 360 measured frames. FPS is 1000 divided by mean frame interval.

| Quality | Mean frame interval | 95th percentile | Approximate FPS | CPU package samples |
| --- | ---: | ---: | ---: | ---: |
| Low | 16.71 ms | 17.7 ms | 59.8 | 90–95 °C |
| Medium | 16.66 ms | 17.3 ms | 60.0 | 91–100 °C |
| High | 20.22 ms | 23.6 ms | 49.5 | 81–97 °C |

Reproduce with the Vite server and `/tests/fixtures/room-exploration.html?mode=bench&tier=high&books=120&members=8&frames=360&warmup=30`. Repeat with low and medium. Verify the WebGL renderer before recording numbers. The x86 package sensor was sampled once a second during load and rendering. Other local jobs were active. These short observations cannot establish sustained thermal performance or GPU temperature.

## Browser coverage and remaining hardware

Chromium exercised exploration, camera collision, seating, perspective changes, zoom, private ink, a private EPUB, narrow reader headers and the login layout. The automated mobile cases use simulated viewports. Database integration tests exercise multiple identities, permissions and capacity.

| Remaining check | Evidence needed |
| --- | --- |
| iOS Safari and Android Chrome, phones and tablets | Portrait and landscape, keyboard and dock clearance, touch controls, seating, pinch gestures, stylus latency and sustained frame pacing |
| VoiceOver and NVDA | Navigation, focus order and announced controls on supported devices |
| Two simultaneous Google accounts | Sign-in, gallery and sofa occupancy, voice, radio, handoff and isolation of notes and ink in a real shared room |

No physical mobile device or paired test accounts were available for this run. Keep #255 open.
