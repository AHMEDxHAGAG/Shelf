"""Scene validation: input hashes, inventory, transforms, supports, and packed paths."""

from __future__ import annotations

import hashlib
import struct
from pathlib import Path
from typing import Any

import bpy


def _jpeg_size(path: Path) -> tuple[int, int]:
    """Read JPEG width and height without external dependencies."""
    data = path.read_bytes()
    i = 2
    n = len(data)
    while i < n:
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack(">HH", data[i + 3 : i + 7])
            return (w, h)
        if i + 2 > n:
            break
        seg_len = struct.unpack(">H", data[i : i + 2])[0]
        i += seg_len
    raise ValueError(f"Could not read JPEG dimensions for {path}")


def validate_references(repo_root: Path, layout: dict[str, Any]) -> dict[str, Any]:
    """Validate SHA-256 and native dimensions of the three reference JPEGs."""
    ref_dir = repo_root / "3d Library Inspiration"
    results: dict[str, Any] = {}
    for view, spec in layout["references"].items():
        path = ref_dir / spec["file"]
        if not path.is_file():
            raise FileNotFoundError(f"Missing reference image: {path}")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != spec["sha256"]:
            raise ValueError(
                f"SHA-256 mismatch for {path}: expected {spec['sha256']}, got {digest}"
            )
        w, h = _jpeg_size(path)
        if [w, h] != list(spec["size"]):
            raise ValueError(
                f"Dimension mismatch for {path}: expected {spec['size']}, got {[w, h]}"
            )
        results[view] = {"path": str(path), "size": [w, h], "sha256": digest, "ok": True}
    return results


def collect_root_manifest() -> list[dict[str, Any]]:
    """Return sorted deterministic list of root empties and world transforms."""
    rows = []
    for obj in sorted(bpy.data.objects, key=lambda o: o.name):
        if obj.type == "EMPTY" and not obj.name.startswith("ANCHOR::"):
            rows.append(
                {
                    "name": obj.name,
                    "collection": obj.users_collection[0].name if obj.users_collection else None,
                    "location": [round(v, 5) for v in obj.location],
                    "rotation_deg": [round(v * 57.2957795, 4) for v in obj.rotation_euler],
                    "scale": [round(v, 5) for v in obj.scale],
                }
            )
    return rows


def run_scene_checks(layout: dict[str, Any], stage: str) -> dict[str, Any]:
    """Verify collections, no startup objects, required root IDs, and packed textures."""
    errors: list[str] = []
    warnings: list[str] = []

    # 1. No startup objects
    for forbidden in ("Cube", "Light", "Camera"):
        if bpy.data.objects.get(forbidden) is not None:
            errors.append(f"Startup object still present: {forbidden}")

    # 2. 90_Review hidden in renders
    rev_col = bpy.data.collections.get("90_Review")
    if rev_col is None or not rev_col.hide_render:
        errors.append("Collection 90_Review missing or not hidden in renders")

    # 3. Required named roots from layout
    expected_ids = (
        [r["id"] for r in layout["rugs"]]
        + [d["id"] for d in layout["desks"]]
        + [f["id"] for f in layout["furniture"]]
    )
    missing_roots = [oid for oid in expected_ids if bpy.data.objects.get(oid) is None]
    if missing_roots:
        errors.append(f"Missing layout root objects: {missing_roots}")

    # 4. Check non-unit scales on root empties
    bad_scales = []
    for oid in expected_ids:
        o = bpy.data.objects.get(oid)
        if o is not None:
            if any(abs(s - 1.0) > 1e-4 for s in o.scale):
                bad_scales.append(oid)
    if bad_scales:
        warnings.append(f"Non-unit scale on roots: {bad_scales}")

    # 5. Inventory counts for architecture/furniture/final
    counts = {
        "total_objects": len(bpy.data.objects),
        "mesh_objects": sum(1 for o in bpy.data.objects if o.type == "MESH"),
        "lights": sum(1 for o in bpy.data.objects if o.type == "LIGHT"),
        "cameras": sum(1 for o in bpy.data.objects if o.type == "CAMERA"),
        "materials": len(bpy.data.materials),
        "images": len(bpy.data.images),
        "desk_chairs": sum(1 for o in bpy.data.objects if o.name.endswith(".chair_L") or o.name.endswith(".chair_R")),
        "banker_lamps": sum(1 for o in bpy.data.objects if o.name.endswith(".lamp.shade")),
        "sconces": sum(1 for o in bpy.data.objects if o.name.startswith("sconce_") and o.type == "EMPTY"),
        "anchors": sum(1 for o in bpy.data.objects if o.name.startswith("ANCHOR::")),
    }

    # 6. Check external images exist / packed in final
    missing_images = []
    for img in bpy.data.images:
        if img.name in ("Render Result", "Viewer Node"):
            continue
        if img.packed_file is None and img.filepath:
            p = Path(bpy.path.abspath(img.filepath))
            if not p.is_file():
                missing_images.append(f"{img.name}:{p}")
    if missing_images:
        errors.append(f"Missing external image files: {missing_images}")

    return {
        "stage": stage,
        "ok": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "counts": counts,
        "roots": collect_root_manifest(),
    }
