"""Camera creation, view configuration, and evaluated landmark projection report."""

from __future__ import annotations

import math
import statistics
from typing import Any

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

from .primitives import link_obj


VIEW_ORDER = ("W", "D", "P")


def create_cameras(layout: dict[str, Any], col: bpy.types.Collection) -> dict[str, bpy.types.Object]:
    """Create W, D, P cameras in 00_Cameras strictly from scene JSON."""
    cams: dict[str, bpy.types.Object] = {}
    for view in VIEW_ORDER:
        cfg = layout["cameras"][view]
        cam_data = bpy.data.cameras.new(f"Cam_{view}")
        cam_data.type = cfg["type"]
        cam_data.sensor_fit = "HORIZONTAL"
        cam_data.sensor_width = float(cfg.get("sensor_width_mm", 36.0))
        cam_data.shift_x = 0.0
        cam_data.shift_y = 0.0
        cam_data.clip_start = 0.01
        cam_data.clip_end = 100.0
        cam_data.dof.use_dof = False

        if cfg["type"] == "PERSP":
            cam_data.lens = float(cfg["lens_mm"])
        else:
            cam_data.ortho_scale = float(cfg["ortho_scale"])

        cam_obj = bpy.data.objects.new(f"Cam_{view}", cam_data)
        loc = Vector(cfg["location"])
        tgt = Vector(cfg["target"])
        cam_obj.location = loc
        cam_obj.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
        link_obj(cam_obj, col)
        cams[view] = cam_obj
    return cams


def activate_view(layout: dict[str, Any], view: str) -> bpy.types.Object:
    """Set active camera and native resolution for a view; disable crop/border/scaling."""
    scene = bpy.context.scene
    cam_obj = bpy.data.objects.get(f"Cam_{view}")
    if cam_obj is None:
        raise RuntimeError(f"Camera Cam_{view} not found")
    w, h = layout["references"][view]["size"]
    scene.camera = cam_obj
    scene.render.resolution_x = int(w)
    scene.render.resolution_y = int(h)
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = 1.0
    scene.render.pixel_aspect_y = 1.0
    scene.render.use_border = False
    scene.render.use_crop_to_border = False
    scene.render.use_compositing = False
    bpy.context.view_layer.update()
    return cam_obj


def project_landmarks(layout: dict[str, Any], views: tuple[str, ...] = VIEW_ORDER) -> dict[str, Any]:
    """Project evaluated ANCHOR::<id> sockets attached to real generated geometry.

    Never falls back silently to raw JSON coordinates; missing sockets are flagged.
    """
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    report: dict[str, Any] = {"views": {}, "missing_sockets": []}

    view_index = {"W": 0, "D": 1, "P": 2}
    anchor_rows = layout["anchors"]

    missing_set: set[str] = set()
    for view in views:
        cam_obj = activate_view(layout, view)
        w, h = layout["references"][view]["size"]
        idx = view_index[view]
        pts = []
        errors = []
        for row in anchor_rows:
            anchor_id, _ref_xyz, *targets = row
            target_uv = targets[idx]
            if target_uv is None:
                continue
            sock = bpy.data.objects.get(f"ANCHOR::{anchor_id}")
            if sock is None:
                missing_set.add(anchor_id)
                pts.append(
                    {
                        "id": anchor_id,
                        "status": "MISSING_SOCKET",
                        "reference_uv": target_uv,
                        "actual_uv": None,
                        "delta_uv": None,
                        "error_px": None,
                    }
                )
                continue

            eval_sock = sock.evaluated_get(depsgraph)
            world_pt = eval_sock.matrix_world.translation.copy()
            u_norm, v_norm, depth = world_to_camera_view(scene, cam_obj, world_pt)
            actual_u = u_norm * w
            actual_v = (1.0 - v_norm) * h
            du = actual_u - float(target_uv[0])
            dv = actual_v - float(target_uv[1])
            err = math.hypot(du, dv)
            in_front = depth > 0.0
            in_frame = 0.0 <= actual_u <= w and 0.0 <= actual_v <= h
            pts.append(
                {
                    "id": anchor_id,
                    "status": "OK" if (in_front and in_frame) else "OUT_OF_VIEW",
                    "world_xyz": [round(world_pt.x, 4), round(world_pt.y, 4), round(world_pt.z, 4)],
                    "reference_uv": [float(target_uv[0]), float(target_uv[1])],
                    "actual_uv": [round(actual_u, 2), round(actual_v, 2)],
                    "delta_uv": [round(du, 2), round(dv, 2)],
                    "error_px": round(err, 2),
                    "depth": round(float(depth), 4),
                }
            )
            errors.append(err)

        report["views"][view] = {
            "count": len(errors),
            "median_px": round(statistics.median(errors), 2) if errors else None,
            "max_px": round(max(errors), 2) if errors else None,
            "mean_px": round(statistics.mean(errors), 2) if errors else None,
            "points": pts,
        }

    report["missing_sockets"] = sorted(missing_set)
    return report
