# Credits and third-party notices

Copyright © 2026 Shelf contributors. Shelf's original code and project-owned contributions, including the team's original ZIP submissions, are licensed under GNU GPL version 3 only (SPDX `GPL-3.0-only`). See [LICENSE](LICENSE). Separately credited work retains its own terms, including when delivered inside a ZIP.

## Animated reader

Shelf adapts [Folio by proclus381](https://github.com/proclus381/folio/tree/054826d0f6fa78e3c3275a3182390461da0bd276) under its [GNU GPL version 3 license](https://github.com/proclus381/folio/blob/054826d0f6fa78e3c3275a3182390461da0bd276/LICENSE). The Shelf contributors integrated and modified the reader on 25 December 2026, starting in commit `a8c2973`. That upstream tree identifies the initial provenance reference.

On 28 December 2026 Shelf updated the PDF reader from [Folio 1.0.3, commit d973579](https://github.com/proclus381/folio/tree/d973579d2fd72b6234d0f2ff2da7f64c4da2af53) (copyright © 2026 proclus381, GPL-3.0-only). Shelf adapted the handwriting and text selection code, page and lighting shaders, turning physics, leather material and zoom rendering for the Shelf PDF views, annotation API and live room. See [reader maintenance](docs/PDF-READER.md#updating-folio).

- `src/features/pdfs/folio/` contains the adapted JavaScript book geometry, materials, lighting and page-turn code. Shelf connects it to private PDF rendering, reading progress and the live room.
- `public/folio/assets/` contains upstream binding, paper, page edge, desk and lighting textures.

## Chapter suggestions

Shelf can look up tables of contents using book metadata from Open Library, Harvard Library, the Library of Congress and Crossref. The chapter editor shows the source of each suggestion. PDF outlines are read in the browser.

## Library and media

- Shelf's Blender source and character work live in `art/library/` and `art/reader/`. The web exporter produces the Winter Garden room in `public/library/`. The [asset ledger](art/library/assets/sources.csv) records generated illustrations, textures and edits.
- The room radio plays the project tracks Stillwater and After Hours from `public/library/radio/`. Book sounds have separate credits below.
- External mood boards and comparison sheets are excluded from the source distribution. The project license covers the rights the contributors hold. It does not grant rights to uploaded books, PDFs, provider covers, member avatars or other user content.
- The browser requests [Newsreader](https://fonts.google.com/specimen/Newsreader) and [Plus Jakarta Sans](https://fonts.google.com/specimen/Plus+Jakarta+Sans) from Google Fonts. Both families use the SIL Open Font License 1.1.

See [DEPENDENCIES.md](DEPENDENCIES.md) for the browser packages and Go modules, including Three.js, Motion, PDF.js, pdf-lib, pgx and the AWS SDK. The web build includes the license, credits and dependency notices in `/licenses.txt`.

---

## 1. beui-bookshelf

- **Origin:** `https://beui.dev/components/motion/bookshelf`
- **Author:** Saurabh
- **License:** MIT (per `bookshelf.md` frontmatter; the local reference snapshot did not include a standalone `LICENSE` file)
- **Adapted in:**
  - `src/lib/audio/bookSounds.ts` (adapted from `src/lib/book-sounds.ts` and `src/lib/audio-context.ts`, changed to default OFF with dynamic `prefers-reduced-motion` silencing and defensive autoplay error handling)
  - `src/features/shelf/Shelf3D.tsx` and `src/features/shelf/shelf3d.css` (book transforms and keyboard browsing)

```text
MIT License

Copyright (c) Saurabh (https://beui.dev/components/motion/bookshelf)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. vanilla-javascript-and-css-library (The Tiny Library)

- **Origin:** `https://github.com/shirinmanzari/the-tiny-library` · CodePen `https://codepen.io/editor/shirinmanzari/pen/01a0f8aa-9980-79b4-945b-0475e3ae7ed0`
- **Author:** Shirin Manzari
- **License:** MIT (`LICENSE.txt` in the reference snapshot)
- **Adapted in:** `src/features/shelf/shelf3d.css` (repeating-gradient page edges and shelf plank).

```text
The MIT License (MIT)

Copyright (c) 2026 Shirin Manzari (https://codepen.io/editor/shirinmanzari/pen/01a0f8aa-9980-79b4-945b-0475e3ae7ed0)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Visual references

The two MIT-licensed sketches credit [the original 3D Book Browsing CodePen by jkantner](https://codepen.io/jkantner/pen/xrRPRL).

- **[`3d-book-browsing`](https://codepen.io/Yii-Jen-Deng/pen/yybzjgr)** — Yii-Jen Deng (fork of `jkantner`), MIT License. Consulted for hinged cover-flip spread and repeating-gradient page-edge visuals.
- **[`3d-book-browsing v2`](https://codepen.io/Om-Gupta-the-vuer/pen/zxNLrEa)** — #Om Gupta (fork of `jkantner`), MIT License. Consulted for wooden bookcase framing and cover-peek visuals.

---

## 3. Whiteboards + (3D rolling whiteboard frame)

- **Origin:** `https://sketchfab.com/3d-models/whiteboards-7d8f4a0e7bfd4e44ad468b3a2075c4f8`
- **Author:** Michael V (`https://sketchfab.com/bossdeff`)
- **License:** Creative Commons Attribution 4.0 International (`CC-BY-4.0`, `http://creativecommons.org/licenses/by/4.0/`)
- **Adapted in:** `public/library/whiteboard.glb` (via `scripts/extract-whiteboard-glb.mjs`): extracted the `WBoard_V1` rolling whiteboard frame and `WBoard_V1_Markers` mesh; stripped baked texture maps; grounded at `y = 0`; added clean UV-mapped front/back writing surfaces and library-matched PBR materials.

## Whiteboard editor

The PDF label editor also uses the Virgil handwriting font bundled with Excalidraw.

The editor uses [Excalidraw 0.18.1](https://github.com/excalidraw/excalidraw/tree/v0.18.1) and [Radix Primitives](https://github.com/radix-ui/primitives). Their npm archives omit the standalone licenses. The notice generator uses copies of the upstream [Excalidraw license](https://github.com/excalidraw/excalidraw/blob/v0.18.1/LICENSE) and [Radix license](https://github.com/radix-ui/primitives/blob/main/LICENSE) in `scripts/licenses`. See [Dependency licenses](DEPENDENCIES.md) for the texts.

## Bundled frontend dependencies

### React, React DOM, and Scheduler

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lucide React and Feather artwork

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### clsx

```text
MIT License

Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### openapi-fetch

```text
MIT License

Copyright (c) 2023 Drew Powers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### tailwind-merge

```text
MIT License

Copyright (c) 2021 Dany Castillo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Tailwind CSS

```text
MIT License

Copyright (c) Tailwind Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
