# Changelog

## 0.2.1

- Open private PDFs on browsers without native Map upsert methods. Empty accessible editions now return 204 for metadata.
- Join proximity voice muted by default. Keep the microphone state while reading or switching tabs and remember an explicit exit per space.

## 0.2.0

- Added visible seated controls, clearer walking prompts, touch zoom, and better chair navigation. Improved book lighting, the hand-to-desk transition and WebGL recovery.
- Made navigation history and titles consistent across library panels. Added explicit saves, deletion prompts, recoverable edit conflicts and better loading states.
- Fixed collection refreshes, public portfolio requests, book pagination, chapter bounds and note associations. Tightened space isolation, request handling and private PDF cleanup.
- Added contributor guidance, GPLv3 source and asset notices, reproducible dependency credits and the stage-to-production release process.

Self-hosters should check the [maintenance secrets](docs/RELEASING.md#scheduled-cleanup). This version adds no database migration.
