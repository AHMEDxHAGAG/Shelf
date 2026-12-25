#!/usr/bin/env python3
"""External image comparison, void mask, colour patch checks, and review crops (§7 & §8)."""

from __future__ import annotations

import argparse
import json
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw


# Measured colour patches from IMPLEMENTATION-PLAN.md §7
COLOR_PATCHES = [
    ("W", "W void", 72, 70, 40, (0, 0, 0), 0),
    ("W", "W lower-left boards", 139, 1199, 28, (0x81, 0x66, 0x4F), 106),
    ("W", "W mid-floor", 457, 868, 32, (0x46, 0x35, 0x22), 55),
    ("W", "W rear runner", 1460, 835, 14, (0x37, 0x1A, 0x13), 32),
    ("W", "W rear books", 1292, 190, 31, (0x23, 0x19, 0x12), 27),
    ("W", "W stair", 1740, 866, 23, (0x12, 0x0D, 0x08), 14),
    ("W", "W lower shade", 765, 389, 6, (0xD0, 0x9D, 0x39), 161),
    ("W", "W hot glass", 424, 501, 5, (0xED, 0x41, 0x39), 104),
    ("D", "D seat leather", 234, 850, 24, (0x47, 0x2A, 0x13), 46),
    ("D", "D upper sofa roll", 438, 730, 18, (0x62, 0x3C, 0x23), 66),
    ("D", "D green shade", 820, 129, 5, (0x04, 0x1B, 0x01), 20),
    ("D", "D open spread", 1154, 613, 23, (0x64, 0x5D, 0x4F), 93),
    ("P", "P manuscript", 1199, 677, 40, (0x6C, 0x57, 0x38), 89),
    ("P", "P plaster", 1344, 314, 20, (0x2A, 0x20, 0x14), 33),
]

# Review crop rectangles from IMPLEMENTATION-PLAN.md §8
REVIEW_CROPS = {
    "W": [
        ("W_west_wall", (35, 175, 625, 970)),
        ("W_gallery_stair", (630, 0, 1920, 985)),
        ("W_reading_desks", (490, 610, 1685, 1245)),
        ("W_foreground_lounge", (150, 860, 1920, 1494)),
    ],
    "D": [
        ("D_sofa_globe", (0, 365, 933, 1060)),
        ("D_lamp_books_rug", (660, 0, 1430, 440)),
        ("D_lectern_vitrine", (1050, 525, 1820, 1430)),
    ],
    "P": [
        ("P_portraits_window", (145, 135, 1260, 750)),
        ("P_globe_sofa_lectern", (0, 445, 1395, 1385)),
        ("P_gallery_desks", (1280, 170, 1852, 1110)),
    ],
}


def boundary_void_mask(arr: np.ndarray, thresh: int = 3) -> np.ndarray:
    """Return boolean mask of boundary-connected pixels where all RGB <= thresh."""
    h, w, _ = arr.shape
    near_black = (arr[:, :, 0] <= thresh) & (arr[:, :, 1] <= thresh) & (arr[:, :, 2] <= thresh)
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()

    for x in range(w):
        if near_black[0, x] and not visited[0, x]:
            visited[0, x] = True
            q.append((0, x))
        if near_black[h - 1, x] and not visited[h - 1, x]:
            visited[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if near_black[y, 0] and not visited[y, 0]:
            visited[y, 0] = True
            q.append((y, 0))
        if near_black[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True
            q.append((y, w - 1))

    while q:
        cy, cx = q.popleft()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and near_black[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    return visited


def mask_outline(mask: np.ndarray) -> np.ndarray:
    """Return 1-pixel inner/outer edge of a boolean mask."""
    up = np.pad(mask[:-1, :], ((1, 0), (0, 0)), constant_values=False)
    dn = np.pad(mask[1:, :], ((0, 1), (0, 0)), constant_values=False)
    lt = np.pad(mask[:, :-1], ((0, 0), (1, 0)), constant_values=False)
    rt = np.pad(mask[:, 1:], ((0, 0), (0, 1)), constant_values=False)
    return mask & ~(up & dn & lt & rt)


def measure_patch(arr: np.ndarray, u: int, v: int, r: int) -> tuple[list[int], int]:
    """Per-channel median and encoded brightness median on inclusive square."""
    h, w, _ = arr.shape
    x0, x1 = max(0, u - r), min(w, u + r + 1)
    y0, y1 = max(0, v - r), min(h, v + r + 1)
    patch = arr[y0:y1, x0:x1, :].astype(np.float64)
    rgb_med = [int(round(float(np.median(patch[:, :, c])))) for c in range(3)]
    luma = 0.2126 * patch[:, :, 0] + 0.7152 * patch[:, :, 1] + 0.0722 * patch[:, :, 2]
    b_med = int(round(float(np.median(luma))))
    return rgb_med, b_med


def save_side_by_side(ref_im: Image.Image, ren_im: Image.Image, out_path: Path) -> None:
    w, h = ref_im.size
    canvas = Image.new("RGB", (w * 2, h))
    canvas.paste(ref_im, (0, 0))
    canvas.paste(ren_im, (w, 0))
    canvas.save(out_path, quality=92)


def build_contact_sheet(pairs: list[tuple[str, Image.Image, Image.Image]], out_path: Path) -> None:
    """Stack labeled (ref | render) crop pairs vertically into a review sheet."""
    if not pairs:
        return
    max_w = max(a.width + b.width + 16 for _, a, b in pairs)
    total_h = sum(max(a.height, b.height) + 32 for _, a, b in pairs)
    sheet = Image.new("RGB", (max_w, total_h), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    y = 0
    for label, a, b in pairs:
        draw.text((8, y + 6), f"{label}  |  LEFT: Reference   RIGHT: Render", fill=(235, 220, 180))
        y += 24
        sheet.paste(a, (0, y))
        sheet.paste(b, (a.width + 16, y))
        y += max(a.height, b.height) + 8
    sheet.save(out_path, quality=92)


def main() -> None:
    ap = argparse.ArgumentParser(description="Compare Blender renders against reference JPEGs.")
    ap.add_argument("--references", required=True, help="Directory with source reference JPEGs")
    ap.add_argument("--renders", required=True, help="Directory with W.png, D.png, P.png")
    ap.add_argument("--layout", required=True, help="Path to scene.json")
    ap.add_argument("--out", default=None, help="Output directory for review artifacts")
    ap.add_argument("--views", default="W,D,P", help="Comma-separated views to compare")
    args = ap.parse_args()

    ref_dir = Path(args.references)
    ren_dir = Path(args.renders)
    layout = json.loads(Path(args.layout).read_text())
    out_dir = Path(args.out) if args.out else (ren_dir / "compare")
    out_dir.mkdir(parents=True, exist_ok=True)

    views = [v.strip() for v in args.views.split(",") if v.strip()]
    summary: dict[str, Any] = {"views": {}, "patches": [], "failed_checks": []}

    # Load landmark report if present alongside renders
    lm_path = ren_dir / "landmarks.json"
    landmarks = json.loads(lm_path.read_text()) if lm_path.is_file() else None
    if landmarks:
        summary["landmarks"] = landmarks
        if landmarks.get("missing_sockets"):
            summary["failed_checks"].append(f"Missing anchor sockets: {landmarks['missing_sockets']}")

    arrays: dict[str, tuple[np.ndarray, np.ndarray]] = {}

    for view in views:
        spec = layout["references"][view]
        ref_path = ref_dir / spec["file"]
        ren_path = ren_dir / f"{view}.png"
        if not ren_path.is_file():
            raise FileNotFoundError(f"Missing render: {ren_path}")

        ref_im = Image.open(ref_path).convert("RGB")
        ren_im = Image.open(ren_path).convert("RGB")
        expected_size = tuple(spec["size"])
        assert ref_im.size == expected_size, f"{view} ref size {ref_im.size} != {expected_size}"
        assert ren_im.size == expected_size, f"{view} render size {ren_im.size} != {expected_size}"

        ref_arr = np.asarray(ref_im, dtype=np.int16)
        ren_arr = np.asarray(ren_im, dtype=np.int16)
        arrays[view] = (ref_arr, ren_arr)

        # 50% overlay
        overlay = np.clip(np.rint((ref_arr + ren_arr) * 0.5), 0, 255).astype(np.uint8)
        Image.fromarray(overlay).save(out_dir / f"{view}_overlay.jpg", quality=90)

        # 3x abs diff heatmap
        diff = np.abs(ren_arr - ref_arr)
        heat = np.clip(3 * diff, 0, 255).astype(np.uint8)
        Image.fromarray(heat).save(out_dir / f"{view}_diff3x.jpg", quality=90)

        # Side by side
        save_side_by_side(ref_im, ren_im, out_dir / f"{view}_pair.jpg")

        # Boundary-connected void silhouette comparison
        ref_void = boundary_void_mask(ref_arr, thresh=3)
        ren_void = boundary_void_mask(ren_arr, thresh=3)
        union = int(np.sum(ref_void | ren_void))
        inter = int(np.sum(ref_void & ren_void))
        void_iou = round(inter / union, 4) if union > 0 else 1.0

        sil = overlay.copy()
        sil[mask_outline(ref_void)] = (0, 255, 120)   # green = reference void edge
        sil[mask_outline(ren_void)] = (255, 60, 60)   # red = render void edge
        Image.fromarray(sil).save(out_dir / f"{view}_silhouette.jpg", quality=90)

        # Contact sheet of §8 crops
        crop_pairs = []
        for cname, box in REVIEW_CROPS.get(view, []):
            crop_pairs.append((cname, ref_im.crop(box), ren_im.crop(box)))
        build_contact_sheet(crop_pairs, out_dir / f"{view}_crops.jpg")

        mae = float(np.mean(diff))
        rmse = float(np.sqrt(np.mean(diff.astype(np.float64) ** 2)))
        summary["views"][view] = {
            "size": list(expected_size),
            "mae_rgb": round(mae, 2),
            "rmse_rgb": round(rmse, 2),
            "void_iou": void_iou,
            "ref_void_frac": round(float(np.mean(ref_void)), 4),
            "ren_void_frac": round(float(np.mean(ren_void)), 4),
        }

    # Evaluate colour patches (§7)
    for view, name, u, v, r, target_rgb, target_b in COLOR_PATCHES:
        if view not in arrays:
            continue
        ref_arr, ren_arr = arrays[view]
        ren_rgb, ren_b = measure_patch(ren_arr, u, v, r)
        ref_rgb, ref_b = measure_patch(ref_arr, u, v, r)
        delta_rgb = [ren_rgb[c] - target_rgb[c] for c in range(3)]
        delta_b = ren_b - target_b

        if name == "W void":
            passed = all(c <= 2 for c in ren_rgb)
        elif r <= 6:
            passed = all(abs(d) <= 25 for d in delta_rgb) and abs(delta_b) <= 25
        else:
            passed = all(abs(d) <= 15 for d in delta_rgb) and abs(delta_b) <= 10

        row = {
            "view": view,
            "name": name,
            "uvr": [u, v, r],
            "target_rgb": list(target_rgb),
            "ref_measured_rgb": ref_rgb,
            "render_rgb": ren_rgb,
            "delta_rgb": delta_rgb,
            "target_brightness": target_b,
            "render_brightness": ren_b,
            "delta_brightness": delta_b,
            "pass": passed,
        }
        summary["patches"].append(row)
        if not passed:
            summary["failed_checks"].append(
                f"Color patch '{name}' failed: render={ren_rgb} (B={ren_b}) vs target={list(target_rgb)} (B={target_b})"
            )

    # Check brightness ordering: floor > mid-floor > runner > books > stair
    by_name = {p["name"]: p["render_brightness"] for p in summary["patches"]}
    order_keys = ["W lower-left boards", "W mid-floor", "W rear runner", "W rear books", "W stair"]
    if all(k in by_name for k in order_keys):
        vals = [by_name[k] for k in order_keys]
        if not all(vals[i] >= vals[i + 1] for i in range(len(vals) - 1)):
            summary["failed_checks"].append(f"Brightness ordering violated: {dict(zip(order_keys, vals))}")

    (out_dir / "report.json").write_text(json.dumps(summary, indent=2))

    # Write human-readable markdown report
    lines = ["# Comparison Report", "", "## Per-View Summary", ""]
    lines.append("| View | Size | MAE (RGB) | RMSE (RGB) | Void IoU |")
    lines.append("|---|---|---:|---:|---:|")
    for view, info in summary["views"].items():
        lines.append(
            f"| {view} | {info['size'][0]}x{info['size'][1]} | {info['mae_rgb']} | {info['rmse_rgb']} | {info['void_iou']} |"
        )

    if landmarks:
        lines += ["", "## Landmark Reprojection", "", "| View | Count | Median (px) | Max (px) |", "|---|---:|---:|---:|"]
        for view, info in landmarks.get("views", {}).items():
            lines.append(f"| {view} | {info['count']} | {info['median_px']} | {info['max_px']} |")

    lines += ["", "## Measured Colour Patches (§7)", "", "| Patch | Target RGB | Render RGB | dRGB | Target B | Render B | dB | Status |", "|---|---|---|---|---:|---:|---:|---|"]
    for p in summary["patches"]:
        st = "PASS" if p["pass"] else "FAIL"
        lines.append(
            f"| {p['name']} | {p['target_rgb']} | {p['render_rgb']} | {p['delta_rgb']} | {p['target_brightness']} | {p['render_brightness']} | {p['delta_brightness']:+d} | {st} |"
        )

    lines += ["", "## Failed Checks", ""]
    if summary["failed_checks"]:
        for fc in summary["failed_checks"]:
            lines.append(f"- {fc}")
    else:
        lines.append("- None")

    (out_dir / "report.md").write_text("\n".join(lines) + "\n")
    print(f"Comparison report written to {out_dir / 'report.md'}")
    for view, info in summary["views"].items():
        print(f"VIEW {view}: MAE={info['mae_rgb']} RMSE={info['rmse_rgb']} VoidIoU={info['void_iou']}")
    passed_n = sum(1 for p in summary["patches"] if p["pass"])
    print(f"PATCHES: {passed_n}/{len(summary['patches'])} passed")


if __name__ == "__main__":
    main()
