#!/usr/bin/env python3
"""Generate procedural secondary textures (burgundy runner, weave normal, small monochrome photos, book spines atlas)."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


OUT_DIR = Path(__file__).resolve().parent / "textures"


def gen_runner_burgundy() -> None:
    """Faded oxblood/burgundy ribbed runner with thin darker piping and subtle wool weave."""
    w, h = 1024, 512
    rng = np.random.default_rng(4317)
    y = np.linspace(0, 1, h)[:, None]
    x = np.linspace(0, 1, w)[None, :]

    # Subtle ribbed weave along length + cross-thread micro grain
    ribs = 0.5 + 0.5 * np.sin(2.0 * math.pi * y * 96.0)
    warp = 0.5 + 0.5 * np.sin(2.0 * math.pi * x * 180.0)
    noise = rng.normal(0.0, 0.035, (h, w))
    fade = 1.0 - 0.08 * np.exp(-(((y - 0.5) / 0.28) ** 2))  # gentle footpath fade

    base = np.zeros((h, w, 3), dtype=np.float32)
    base[:, :, 0] = (0.31 + 0.03 * ribs + 0.015 * warp + noise) * fade
    base[:, :, 1] = (0.105 + 0.012 * ribs + 0.008 * warp + noise * 0.5) * fade
    base[:, :, 2] = (0.095 + 0.010 * ribs + 0.007 * warp + noise * 0.5) * fade

    # Thin darker border piping near edges
    border = (y < 0.055) | (y > 0.945) | (x < 0.025) | (x > 0.975)
    inner_line = np.broadcast_to(((y > 0.065) & (y < 0.082)) | ((y < 0.935) & (y > 0.918)), (h, w))
    base[border] *= 0.62
    base[inner_line] *= 0.78

    img = Image.fromarray(np.clip(base * 255.0, 0, 255).astype(np.uint8), "RGB")
    img.save(OUT_DIR / "runner_burgundy.png")


def gen_weave_normal() -> None:
    """Tileable woven carpet thread normal map (non-color data)."""
    n = 512
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    # Orthogonal warp/weft thread heightfield
    u = xx / n * 2.0 * math.pi * 64.0
    v = yy / n * 2.0 * math.pi * 64.0
    h = 0.5 * np.sin(u) * np.cos(v * 0.5) + 0.5 * np.sin(v) * np.cos(u * 0.5)
    gx = np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)
    gy = np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)
    strength = 0.65
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(h)
    norm = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([(nx / norm * 0.5 + 0.5), (ny / norm * 0.5 + 0.5), (nz / norm * 0.5 + 0.5)], axis=-1)
    Image.fromarray(np.clip(rgb * 255.0, 0, 255).astype(np.uint8), "RGB").save(OUT_DIR / "rug_weave_normal.png")


def gen_small_monochrome_photos() -> None:
    """Create 6 distinct antique monochrome portrait vignette studies for west cornice & lower piers."""
    specs = [
        ("small_photo_1.png", (384, 480), "woman_gown", (215, 206, 190)),
        ("small_photo_2.png", (400, 420), "profile", (205, 198, 186)),
        ("small_photo_3.png", (360, 450), "officer", (212, 204, 188)),
        ("small_photo_4.png", (440, 360), "elder_head", (220, 212, 196)),
        ("pier_photo_1.png", (360, 450), "scholar", (206, 198, 182)),
        ("pier_photo_2.png", (360, 450), "archivist", (200, 192, 178)),
    ]
    rng = np.random.default_rng(4317)
    for fname, (w, h), kind, bg in specs:
        im = Image.new("RGB", (w, h), bg)
        draw = ImageDraw.Draw(im)
        cx, cy = w // 2, h // 2

        # Soft studio backdrop gradient
        if kind == "woman_gown":
            draw.polygon([(cx - 18, cy - 10), (cx + 18, cy - 10), (cx + 92, h - 18), (cx - 72, h - 18)], fill=(68, 63, 56))
            draw.ellipse([cx - 32, cy - 110, cx + 26, cy - 42], fill=(95, 88, 78))
            draw.ellipse([cx - 24, cy - 102, cx + 18, cy - 52], fill=(175, 165, 148))
        elif kind == "profile":
            draw.rectangle([0, 0, w, h], fill=(125, 120, 112))
            draw.ellipse([cx - 88, cy + 5, cx + 88, h + 40], fill=(42, 39, 36))
            draw.ellipse([cx - 46, cy - 105, cx + 38, cy - 10], fill=(60, 56, 50))
            draw.ellipse([cx - 22, cy - 88, cx + 32, cy - 18], fill=(165, 156, 142))
        elif kind == "officer":
            draw.rectangle([0, 0, w, h], fill=(168, 162, 150))
            draw.pieslice([cx - 110, cy + 12, cx + 110, h + 110], 180, 360, fill=(46, 44, 40))
            draw.ellipse([cx - 34, cy - 95, cx + 34, cy - 5], fill=(158, 150, 136))
            draw.rectangle([cx - 40, cy - 112, cx + 40, cy - 84], fill=(55, 52, 48))
        elif kind == "elder_head":
            draw.pieslice([cx - 95, cy + 30, cx + 95, h + 90], 180, 360, fill=(48, 45, 42))
            draw.ellipse([cx - 44, cy - 82, cx + 44, cy + 28], fill=(168, 160, 146))
            draw.ellipse([cx - 36, cy - 12, cx + 36, cy + 32], fill=(95, 90, 82))
        else:
            draw.rectangle([0, 0, w, h], fill=(145, 138, 126))
            draw.pieslice([cx - 105, cy + 20, cx + 105, h + 100], 180, 360, fill=(40, 37, 34))
            draw.ellipse([cx - 38, cy - 92, cx + 38, cy + 8], fill=(162, 153, 138))

        im = im.filter(ImageFilter.GaussianBlur(radius=2.2))
        arr = np.asarray(im, dtype=np.float32)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        vig = 1.0 - 0.35 * (((xx - cx) / (w * 0.55)) ** 2 + ((yy - cy) / (h * 0.55)) ** 2)
        grain = rng.normal(0.0, 5.5, (h, w, 1))
        arr = np.clip(arr * np.clip(vig[:, :, None], 0.45, 1.0) + grain, 0, 255).astype(np.uint8)
        Image.fromarray(arr, "RGB").save(OUT_DIR / fname)


def gen_book_spines_atlas() -> None:
    """Create 12-column antique book spine texture with gold rules, title panels & worn labels."""
    w, h = 1536, 512
    im = Image.new("RGB", (w, h), (180, 165, 140))
    draw = ImageDraw.Draw(im)
    rng = np.random.default_rng(4317)
    col_w = w // 12
    for c in range(12):
        x0 = c * col_w
        x1 = x0 + col_w
        # Neutral warm grey base so shader multiplies cleanly with per-material leather tint!
        shade = int(rng.integers(185, 225))
        draw.rectangle([x0, 0, x1, h], fill=(shade, shade - 5, shade - 12))
        # Subtle spine curvature darkening on left/right edges
        for dx in range(12):
            f = 0.68 + 0.32 * (dx / 12.0)
            col = (int(shade * f), int((shade - 5) * f), int((shade - 12) * f))
            draw.line([(x0 + dx, 0), (x0 + dx, h)], fill=col)
            draw.line([(x1 - 1 - dx, 0), (x1 - 1 - dx, h)], fill=col)
        # Gold horizontal ruling bands
        n_bands = int(rng.choice([3, 4, 5, 6]))
        for b in range(n_bands):
            by = int(h * (0.12 + 0.76 * b / max(1, n_bands - 1)))
            draw.rectangle([x0 + 6, by - 4, x1 - 6, by + 4], fill=(235, 200, 110))
        # Faded title label plate in upper third
        ly0 = int(h * rng.uniform(0.18, 0.30))
        ly1 = ly0 + int(h * rng.uniform(0.12, 0.20))
        draw.rectangle([x0 + 14, ly0, x1 - 14, ly1], fill=(115, 95, 78), outline=(230, 195, 105), width=2)
        # Faint calligraphic title lines inside plate
        for ty in range(ly0 + 10, ly1 - 8, 12):
            draw.line([(x0 + 24, ty), (x1 - 24, ty)], fill=(225, 198, 130), width=2)
        # Small pale library call label near bottom on half the volumes
        if c % 2 == 0:
            draw.rectangle([x0 + 26, h - 72, x1 - 26, h - 34], fill=(225, 212, 182), outline=(140, 125, 102))

    arr = np.asarray(im, dtype=np.float32) + rng.normal(0, 6.0, (h, w, 3))
    Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").save(OUT_DIR / "book_spines_atlas.png")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    gen_runner_burgundy()
    gen_weave_normal()
    gen_small_monochrome_photos()
    gen_book_spines_atlas()
    print("Generated procedural secondary textures in", OUT_DIR)


if __name__ == "__main__":
    main()
