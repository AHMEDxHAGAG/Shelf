# Third-Party Notices

This project adapts selected code and interaction patterns from open-source projects under the MIT License. All referenced third-party directories remain outside this application's build and distribution.

---

## 1. beui-bookshelf

- **Origin:** `https://beui.dev/components/motion/bookshelf`
- **Author:** Saurabh
- **License:** MIT (per `bookshelf.md` frontmatter; the local reference snapshot did not include a standalone `LICENSE` file)
- **Adapted in:**
  - `src/lib/audio/bookSounds.ts` (adapted from `src/lib/book-sounds.ts` and `src/lib/audio-context.ts`, changed to default OFF with dynamic `prefers-reduced-motion` silencing and defensive autoplay error handling)
  - 3D shelf interaction and CSS transform patterns referenced in `docs/PLAN.md`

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
- **Adapted in:** Multi-row bookshelf layout, touch horizontal scrolling, RTL spine styling, leaning-book spacing, repeating-gradient page edges, and `<dialog>` preview patterns (see `docs/PLAN.md`).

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

## Visual Inspiration Only (No Code Copied)

The following MIT-licensed references were consulted strictly for visual inspiration during design; no source code or markup was copied into this repository:

- **`3d-book-browsing`** — Yii-Jen Deng (fork of `jkantner`), MIT License. Consulted for hinged cover-flip spread and repeating-gradient page-edge visuals.
- **`3d-book-browsing v2`** — #Om Gupta (fork of `jkantner`), MIT License. Consulted for wooden bookcase framing and cover-peek visuals.
