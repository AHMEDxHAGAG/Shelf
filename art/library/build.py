"""Reproducible headless Blender build entry point for the 3D Library reconstruction."""

from __future__ import annotations

import argparse
import datetime
import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any

import bpy

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from lib import cameras, checks, furniture, lighting, ornament, primitives, props, shell, surfaces


STAGES = ("block", "architecture", "furniture", "surface", "light", "final")


def parse_args(argv: list[str]) -> argparse.Namespace:
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    ap = argparse.ArgumentParser(description="Build and render the reconstructed 3D Library.")
    ap.add_argument("--stage", choices=STAGES, default="block")
    ap.add_argument("--views", default="W,D,P")
    ap.add_argument("--quality", choices=("draft", "medium", "final"), default="draft")
    ap.add_argument("--layout", default=str(SCRIPT_DIR / "scene.json"))
    ap.add_argument("--skip-render", action="store_true")
    ap.add_argument("--orbit-clay", action="store_true", help="Also render 30-deg opposite-side clay check")
    return ap.parse_args(argv)


def archive_existing_stage_dir(stage_dir: Path) -> None:
    """Archive earlier stage outputs before replacing W.png/D.png/P.png."""
    if not stage_dir.exists():
        return
    has_files = any(p.is_file() for p in stage_dir.iterdir())
    if not has_files:
        return
    stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    archive_dir = stage_dir.parent / "_archive" / f"{stage_dir.name}_{stamp}"
    archive_dir.mkdir(parents=True, exist_ok=True)
    for item in list(stage_dir.iterdir()):
        if item.name == "compare":
            continue
        dst = archive_dir / item.name
        if item.is_dir():
            shutil.copytree(item, dst, dirs_exist_ok=True)
        else:
            shutil.copy2(item, dst)


def render_views(
    layout: dict[str, Any],
    views: list[str],
    out_dir: Path,
    save_exr: bool,
) -> dict[str, Any]:
    """Render each requested view at native resolution as sRGB PNG and optionally linear EXR."""
    scene = bpy.context.scene
    timings: dict[str, Any] = {}
    for view in views:
        cameras.activate_view(layout, view)
        t0 = time.time()

        # Display-referred sRGB PNG
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.color_depth = "8"
        png_path = out_dir / f"{view}.png"
        scene.render.filepath = str(png_path)
        bpy.ops.render.render(write_still=True)

        # Ungraded linear EXR (from the exact same render result or separate pass)
        exr_path = None
        if save_exr:
            exr_path = out_dir / f"{view}.exr"
            rr = bpy.data.images.get("Render Result")
            scene.render.image_settings.file_format = "OPEN_EXR"
            scene.render.image_settings.color_mode = "RGB"
            scene.render.image_settings.color_depth = "16"
            scene.render.image_settings.exr_codec = "ZIP"
            if rr is not None:
                rr.save_render(str(exr_path), scene=scene)

        dt = round(time.time() - t0, 2)
        timings[view] = {
            "seconds": dt,
            "png": str(png_path),
            "exr": str(exr_path) if exr_path else None,
            "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        }
        print(f"RENDERED {view} ({scene.render.resolution_x}x{scene.render.resolution_y}) in {dt}s -> {png_path}")
    return timings


def build_stage(stage: str, layout: dict[str, Any], quality: str) -> dict[str, Any]:
    """Build cumulative scene up to `stage` cleanly from factory startup."""
    primitives.clear_scene()
    cols = primitives.setup_collections()
    cameras.create_cameras(layout, cols["00_Cameras"])

    clay_mat = surfaces.make_clay_material()
    stage_idx = STAGES.index(stage)

    if stage_idx == 0:
        # Blockout stage
        shell.build_blockout_shell(layout, cols, clay_mat)
        ornament.build_blockout_ornament(layout, cols, clay_mat)
        furniture.build_blockout_textiles(layout, cols, clay_mat)
        furniture.build_blockout_furniture(layout, cols, clay_mat)
        props.build_blockout_props(layout, cols, clay_mat)
        lighting.setup_temporary_lights(cols["80_Lights"])
    elif stage_idx == 1:
        # Architecture stage (detailed shell/stacks/window/art + blockout furniture)
        mats: dict[str, bpy.types.Material] = {}
        shell.build_architecture(layout, cols, mats, clay_mat)
        ornament.build_ornament(layout, cols, mats, clay_mat)
        furniture.build_blockout_textiles(layout, cols, clay_mat)
        furniture.build_blockout_furniture(layout, cols, clay_mat)
        props.build_blockout_props(layout, cols, clay_mat)
        lighting.setup_temporary_lights(cols["80_Lights"])
    elif stage_idx == 2:
        # Furniture stage (full geometry in neutral clay)
        mats = {}
        shell.build_architecture(layout, cols, mats, clay_mat)
        ornament.build_ornament(layout, cols, mats, clay_mat)
        furniture.build_textiles(layout, cols, mats, clay_mat)
        furniture.build_furniture(layout, cols, mats, clay_mat)
        props.build_props(layout, cols, mats, clay_mat)
        lighting.setup_temporary_lights(cols["80_Lights"])
    elif stage_idx == 3:
        # Surface stage (full geometry + full PBR materials & artwork under neutral broad lights)
        mats = surfaces.build_materials(lit_mode=False)
        shell.build_architecture(layout, cols, mats, clay_mat)
        ornament.build_ornament(layout, cols, mats, clay_mat)
        furniture.build_textiles(layout, cols, mats, clay_mat)
        furniture.build_furniture(layout, cols, mats, clay_mat)
        props.build_props(layout, cols, mats, clay_mat)
        lighting.setup_temporary_lights(cols["80_Lights"])
    else:
        # Light & Final stages (full geometry + full PBR materials + calibrated Cycles lighting & haze)
        mats = surfaces.build_materials(lit_mode=True)
        shell.build_architecture(layout, cols, mats, clay_mat)
        ornament.build_ornament(layout, cols, mats, clay_mat)
        furniture.build_textiles(layout, cols, mats, clay_mat)
        furniture.build_furniture(layout, cols, mats, clay_mat)
        props.build_props(layout, cols, mats, clay_mat)
        lighting.setup_library_lighting(layout, cols["80_Lights"], enable_haze=True)

    exposure = float(layout.get("lighting", {}).get("exposure", 0.0)) if stage_idx >= 4 else 0.0
    lighting.configure_render_engine(quality=quality, seed=int(layout["seed"]), exposure=exposure)
    cameras.activate_view(layout, "W")
    return cols


def main() -> None:
    args = parse_args(sys.argv)
    layout_path = Path(args.layout).resolve()
    layout = json.loads(layout_path.read_text())

    # 1. Validate inputs strictly
    ref_check = checks.validate_references(REPO_ROOT, layout)
    views = [v.strip() for v in args.views.split(",") if v.strip()]
    for v in views:
        if v not in ("W", "D", "P"):
            raise ValueError(f"Unknown view: {v}")

    # 2. Build scene
    t_build = time.time()
    build_stage(args.stage, layout, args.quality)
    build_sec = round(time.time() - t_build, 2)

    # 3. Validate scene & project evaluated anchor sockets
    scene_report = checks.run_scene_checks(layout, args.stage)
    if not scene_report["ok"]:
        raise RuntimeError(f"Scene checks failed: {scene_report['errors']}")

    landmark_report = cameras.project_landmarks(layout, tuple(views))

    # 4. Prepare output directory
    out_dir = SCRIPT_DIR / "out" / args.stage
    archive_existing_stage_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Write reports
    (out_dir / "landmarks.json").write_text(json.dumps(landmark_report, indent=2))
    (out_dir / "scene_checks.json").write_text(json.dumps(scene_report, indent=2))

    for v, info in landmark_report["views"].items():
        print(f"LANDMARK {v}: count={info['count']} median={info['median_px']}px max={info['max_px']}px")
    if landmark_report["missing_sockets"]:
        print(f"WARNING missing sockets: {landmark_report['missing_sockets']}")

    # 5. Render views
    render_info: dict[str, Any] = {}
    if not args.skip_render:
        save_exr = args.stage == "final" or args.quality == "final"
        render_info = render_views(layout, views, out_dir, save_exr=save_exr)

    # Optional physical consistency orbit clay check (+30 deg & opposite side, §8)
    if args.orbit_clay:
        from mathutils import Matrix, Vector
        clay_override = surfaces.make_clay_material("mat_clay_orbit_check")
        haze_obj = bpy.data.objects.get("Atmosphere.HazeVolume")
        if haze_obj is not None:
            haze_obj.hide_render = True
        view_layer = bpy.context.view_layer
        view_layer.material_override = clay_override
        w_cfg = layout["cameras"]["W"]
        tgt = Vector(w_cfg["target"])
        offset = Vector(w_cfg["location"]) - tgt
        cam_w = bpy.data.objects["Cam_W"]
        orig_loc, orig_rot = cam_w.location.copy(), cam_w.rotation_euler.copy()
        scene = bpy.context.scene
        scene.cycles.samples = 32
        scene.render.resolution_x, scene.render.resolution_y = 1280, 996
        scene.render.image_settings.file_format = "PNG"
        for tag, deg in (("orbit_plus30", 30.0), ("orbit_opposite", 155.0)):
            rot = Matrix.Rotation(deg * 0.0174532925, 3, "Z")
            cam_w.location = tgt + rot @ offset
            cam_w.rotation_euler = (tgt - cam_w.location).to_track_quat("-Z", "Y").to_euler()
            scene.camera = cam_w
            scene.render.filepath = str(out_dir / f"{tag}_clay.png")
            bpy.ops.render.render(write_still=True)
        cam_w.location, cam_w.rotation_euler = orig_loc, orig_rot
        view_layer.material_override = None
        if haze_obj is not None:
            haze_obj.hide_render = False
        lighting.configure_render_engine(quality=args.quality, seed=int(layout["seed"]))

    # 6. Restore W camera at W resolution before saving checkpoint .blend
    cameras.activate_view(layout, "W")
    blend_name = "library.blend" if args.stage == "final" else f"library_{args.stage}.blend"
    blend_path = out_dir / blend_name
    if args.stage == "final":
        bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    # 7. Save run metadata
    meta = {
        "timestamp": datetime.datetime.now().isoformat(),
        "blender_version": bpy.app.version_string,
        "stage": args.stage,
        "quality": args.quality,
        "views": views,
        "seed": layout["seed"],
        "layout_path": str(layout_path),
        "build_seconds": build_sec,
        "blend_path": str(blend_path),
        "references": ref_check,
        "renders": render_info,
    }
    (out_dir / "run_meta.json").write_text(json.dumps(meta, indent=2))
    print(f"SAVED {blend_path} (build={build_sec}s)")


if __name__ == "__main__":
    main()
