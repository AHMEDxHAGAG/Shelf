"""Shell, planked floor, gallery, wrought-iron railing, spiral stair, bookcases, books, and sconces."""

from __future__ import annotations

import math
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

from .primitives import (
    apply_box_uv,
    asset_rng,
    assign_mat,
    finalize_bmesh,
    link_instance,
    link_obj,
    make_anchor_socket,
    make_bounds_box,
    make_box,
    make_cylinder,
    make_lathe,
    make_root,
    make_tube_along_points,
)


def _m(mats: dict[str, bpy.types.Material], key: str, fallback: bpy.types.Material) -> bpy.types.Material:
    return mats.get(key, fallback)


def _cut_circular_window(wall: bpy.types.Object, wx0: float, wx1: float, wcy: float, wcz: float, r_open: float, tmp_col: bpy.types.Collection) -> None:
    cutter = make_cylinder(
        "tmp_window_cutter",
        radius=r_open,
        height=1.2,
        col=tmp_col,
        segments=96,
        location=(0.5 * (wx0 + wx1), wcy, wcz),
        rotation_euler=(0.0, math.pi * 0.5, 0.0),
        origin="CENTER",
    )
    mod = wall.modifiers.new("WindowCut", "BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.object = cutter
    mod.solver = "EXACT"
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = wall.evaluated_get(deps)
    new_mesh = bpy.data.meshes.new_from_object(eval_obj)
    wall.modifiers.clear()
    old_mesh = wall.data
    wall.data = new_mesh
    bpy.data.meshes.remove(old_mesh)
    bpy.data.objects.remove(cutter, do_unlink=True)


def build_blockout_shell(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    clay_mat: bpy.types.Material,
) -> None:
    """Create clean geometric blockout for floor, west wall with aperture, gallery, stair, stacks."""
    arch = layout["architecture"]
    c_shell = cols["10_Shell"]
    c_stacks = cols["20_Stacks"]
    c_rev = cols["90_Review"]

    shell_root = make_root("Shell", c_shell)
    stacks_root = make_root("Stacks", c_stacks)

    fx0, fx1, fy0, fy1 = arch["floor_xy_bounds"]
    make_bounds_box("Shell.floor", [fx0, fx1, fy0, fy1, -0.08, 0.0], c_shell, parent=shell_root, mat=clay_mat)

    wx0, wx1, wy0, wy1, wz0, wz1 = arch["west_wall_xyz_bounds"]
    wall = make_bounds_box("Shell.west_wall", [wx0, wx1, wy0, wy1, wz0, wz1], c_shell, parent=shell_root, mat=clay_mat)
    wcy, wcz = arch["window_center_yz"]
    r_open = arch["window_radii_outer_opening_glass"][1]
    _cut_circular_window(wall, wx0, wx1, wcy, wcz, r_open, c_rev)
    make_anchor_socket("wall.cap", shell_root, (0.0, 0.0, wz1), c_rev)

    dx0, dx1, dy0, dy1 = arch["deck_xy_bounds"]
    nx0, nx1, ny0, ny1 = arch["deck_notch_xy_bounds"]
    dz0, dz1 = arch["deck_bottom"], arch["deck_top"]
    make_bounds_box("Shell.deck_west", [dx0, nx0, dy0, dy1, dz0, dz1], c_shell, parent=shell_root, mat=clay_mat)
    make_bounds_box("Shell.deck_north_notch", [nx0, nx1, ny1, dy1, dz0, dz1], c_shell, parent=shell_root, mat=clay_mat)
    make_bounds_box("Shell.deck_east", [nx1, dx1, dy0, dy1, dz0, dz1], c_shell, parent=shell_root, mat=clay_mat)

    rx0, rx1 = arch["rail_main_x"]
    ry = arch["rail_y"]
    rtop = arch["rail_top"]
    make_bounds_box("Shell.rail_main", [rx0, rx1, ry - 0.03, ry + 0.03, dz1, rtop], c_shell, parent=shell_root, mat=clay_mat)
    make_anchor_socket("rail.start", shell_root, (rx0, ry, rtop), c_rev)
    make_anchor_socket("rail.end", shell_root, (rx1, ry, rtop), c_rev)

    sx, sy = arch["spiral_axis_xy"]
    sr = arch["spiral_radius"]
    make_cylinder("Shell.stair_proxy", radius=sr, height=dz1 + 0.70, col=c_shell, segments=32, parent=shell_root, location=(sx, sy, 0.0), mat=clay_mat)

    w_front_x = arch["west_shelf_front_x"]
    for i, (y0, y1) in enumerate(arch["west_shelf_y_intervals"], start=1):
        make_bounds_box(f"Stacks.west_bay_{i}", [0.0, w_front_x, y0, y1, 0.0, 1.90], c_stacks, parent=stacks_root, mat=clay_mat)
    pw = arch["west_pier_width"]
    for i, py in enumerate(arch["west_pier_y"], start=1):
        make_bounds_box(f"Stacks.west_pier_{i}", [0.0, w_front_x + 0.08, py - pw * 0.5, py + pw * 0.5, 0.0, 2.10], c_stacks, parent=stacks_root, mat=clay_mat)

    r_piers = arch["rear_pier_x"]
    r_pw = arch["rear_pier_width"]
    for i, px in enumerate(r_piers, start=1):
        make_bounds_box(f"Stacks.rear_pier_{i}", [px - r_pw * 0.5, px + r_pw * 0.5, -0.06, 0.36, 0.0, dz0], c_stacks, parent=stacks_root, mat=clay_mat)
    for i in range(len(r_piers) - 1):
        x0 = r_piers[i] + r_pw * 0.5
        x1 = r_piers[i + 1] - r_pw * 0.5
        make_bounds_box(f"Stacks.rear_span_{i + 1}", [x0, x1, 0.0, 0.34, 0.0, dz0], c_stacks, parent=stacks_root, mat=clay_mat)

    for r_idx, yc in enumerate(arch["upper_row_center_y"], start=1):
        for i, px in enumerate(r_piers, start=1):
            make_bounds_box(f"Stacks.upper_r{r_idx}_pier_{i}", [px - r_pw * 0.5, px + r_pw * 0.5, yc - 0.22, yc + 0.22, dz1, 4.26], c_stacks, parent=stacks_root, mat=clay_mat)
        for i in range(len(r_piers) - 1):
            x0 = r_piers[i] + r_pw * 0.5
            x1 = r_piers[i + 1] - r_pw * 0.5
            make_bounds_box(f"Stacks.upper_r{r_idx}_span_{i + 1}", [x0, x1, yc - 0.18, yc + 0.18, dz1, 4.18], c_stacks, parent=stacks_root, mat=clay_mat)

    fc = layout["fixed_centers"]
    for fc_key, anchor_id in [
        ("sconce_west", "shade.west"),
        ("sconce_lower_left", "shade.lowerL"),
        ("sconce_lower_right", "shade.lowerR"),
        ("sconce_upper_left", "shade.upperL"),
        ("sconce_upper_right", "shade.upperR"),
    ]:
        sr_empty = make_root(fc_key, c_stacks, location=fc[fc_key])
        make_cylinder(f"{fc_key}.shade", radius=0.10, radius_top=0.055, height=0.21, col=c_stacks, segments=20, parent=sr_empty, origin="CENTER", mat=clay_mat)
        make_anchor_socket(anchor_id, sr_empty, (0.0, 0.0, 0.0), c_rev)

    make_anchor_socket("lower.photo1", stacks_root, (4.16, -0.05, 1.22), c_rev)


def _build_planked_floor(
    arch: dict[str, Any],
    seed: int,
    c_shell: bpy.types.Collection,
    shell_root: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build realistic staggered hardwood planks along X with dark subfloor and honey repair boards."""
    fx0, fx1, fy0, fy1 = arch["floor_xy_bounds"]
    # Dark structural subfloor slab below Z = -0.012
    make_bounds_box(
        "Shell.subfloor",
        [fx0, fx1, fy0 + 0.01, fy1, -0.08, -0.011],
        c_shell,
        parent=shell_root,
        mat=_m(mats, "subfloor_dark", clay_mat),
    )

    rng = asset_rng(seed, "floor_planks")
    # Build 4 BMesh buckets for subtle wood tone variety + distinct pale honey repair planks
    buckets = [bmesh.new() for _ in range(4)]  # 0=mid, 1=dark, 2=warm, 3=honey_repair
    bucket_uvs = [bm.loops.layers.uv.verify() for bm in buckets]
    plank_mats = [
        _m(mats, "plank_mid", clay_mat),
        _m(mats, "plank_dark", clay_mat),
        _m(mats, "plank_warm", clay_mat),
        _m(mats, "plank_honey", clay_mat),
    ]

    # Targeted honey repair board zones matching D_lectern_vitrine.jpg and W
    honey_spots = [
        (11.6, -8.5), (12.4, -9.2), (5.5, -7.8),
    ]

    gap = 0.0018
    plank_h = 0.012
    bevel_h = 0.0014
    bevel_w = 0.0016

    y = fy0
    prev_start_offset = 0.0
    row_idx = 0
    while y < fy1 - 0.02:
        row_w = rng.uniform(0.20, 0.26)
        y_next = min(fy1, y + row_w)
        actual_w = y_next - y
        if actual_w < 0.05:
            break

        # Offset starting joint at least 0.32m from previous row
        for _ in range(12):
            start_off = rng.uniform(0.35, 2.6)
            if abs(start_off - prev_start_offset) >= 0.34:
                break
        prev_start_offset = start_off

        x = fx0 - start_off
        while x < fx1:
            plen = rng.uniform(1.45, 3.45)
            px0 = max(fx0, x)
            px1 = min(fx1, x + plen - gap)
            x += plen
            if px1 - px0 < 0.14:
                continue

            # Slight stagger along front cutaway edge
            py0 = y + (rng.uniform(-0.025, 0.035) if row_idx == 0 else gap * 0.5)
            py1 = y_next - gap * 0.5
            cx = 0.5 * (px0 + px1)
            cy = 0.5 * (py0 + py1)

            # Choose tone bucket
            near_honey = any(abs(cx - hx) < 0.85 and abs(cy - hy) < 0.22 for hx, hy in honey_spots)
            if near_honey and rng.random() < 0.48:
                b_idx = 3
            else:
                r = rng.random()
                if r < 0.028:
                    b_idx = 3
                elif r < 0.42:
                    b_idx = 0
                elif r < 0.78:
                    b_idx = 1
                else:
                    b_idx = 2

            bm = buckets[b_idx]
            uv_layer = bucket_uvs[b_idx]
            # Slight Z micro-variation (0.0 to -0.0007m) for crisp grazing seams
            z_top = -rng.uniform(0.0, 0.0006)
            z_bot = -plank_h
            z_bev = z_top - bevel_h

            # Create a clean beveled top plank prism (8 bottom/mid verts + 4 inset top verts)
            # Bottom ring
            v0 = bm.verts.new((px0, py0, z_bot))
            v1 = bm.verts.new((px1, py0, z_bot))
            v2 = bm.verts.new((px1, py1, z_bot))
            v3 = bm.verts.new((px0, py1, z_bot))
            # Shoulder ring
            m0 = bm.verts.new((px0, py0, z_bev))
            m1 = bm.verts.new((px1, py0, z_bev))
            m2 = bm.verts.new((px1, py1, z_bev))
            m3 = bm.verts.new((px0, py1, z_bev))
            # Inset top ring
            t0 = bm.verts.new((px0 + bevel_w, py0 + bevel_w, z_top))
            t1 = bm.verts.new((px1 - bevel_w, py0 + bevel_w, z_top))
            t2 = bm.verts.new((px1 - bevel_w, py1 - bevel_w, z_top))
            t3 = bm.verts.new((px0 + bevel_w, py1 - bevel_w, z_top))

            u_off = rng.uniform(0.0, 10.0)
            v_off = rng.uniform(0.0, 10.0)
            faces = [
                (t0, t1, t2, t3),  # top
                (m0, m1, t1, t0),  # front bevel
                (m1, m2, t2, t1),  # east bevel
                (m2, m3, t3, t2),  # north bevel
                (m3, m0, t0, t3),  # west bevel
                (v0, v1, m1, m0),  # front side
                (v1, v2, m2, m1),  # east side
                (v2, v3, m3, m2),  # north side
                (v3, v0, m0, m3),  # west side
            ]
            for fverts in faces:
                f = bm.faces.new(fverts)
                for loop in f.loops:
                    co = loop.vert.co
                    # Long wood fibre runs along X -> U = X * 0.45, V = Y * 2.4
                    loop[uv_layer].uv = (co.x * 0.45 + u_off, co.y * 2.4 + v_off)

        y = y_next
        row_idx += 1

    names = ("Shell.planks_mid", "Shell.planks_dark", "Shell.planks_warm", "Shell.planks_honey")
    for bm, name, pmat in zip(buckets, names, plank_mats):
        finalize_bmesh(bm, name, c_shell, parent=shell_root, mat=pmat, smooth=False, uv_scale=None)


def _build_railing_panel_mesh(panel_w: float, panel_h: float) -> bpy.types.Mesh:
    """Build one ornate wrought-iron filigree panel with paired C-scrolls and central diamond."""
    bm = bmesh.new()

    def add_bar(p0: Vector, p1: Vector, r: float, segs: int = 6) -> None:
        v = p1 - p0
        length = v.length
        if length < 1e-5:
            return
        t = v / length
        ref = Vector((0.0, 1.0, 0.0)) if abs(t.y) < 0.9 else Vector((1.0, 0.0, 0.0))
        n = t.cross(ref).normalized()
        b = t.cross(n).normalized()
        r0 = []
        r1 = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            off = (n * math.cos(a) + b * math.sin(a)) * r
            r0.append(bm.verts.new(p0 + off))
            r1.append(bm.verts.new(p1 + off))
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    def add_poly(pts: list[Vector], r: float) -> None:
        for i in range(len(pts) - 1):
            add_bar(pts[i], pts[i + 1], r, segs=6)

    hw = panel_w * 0.5
    z0, z1 = 0.04, panel_h - 0.05
    zm = 0.5 * (z0 + z1)
    hr = 0.5 * (z1 - z0)

    # Outer frame bars (top, bottom, left/right stiles)
    add_bar(Vector((-hw, 0, z0)), Vector((hw, 0, z0)), 0.011)
    add_bar(Vector((-hw, 0, z1)), Vector((hw, 0, z1)), 0.011)
    add_bar(Vector((-hw, 0, 0.0)), Vector((-hw, 0, panel_h)), 0.014)
    add_bar(Vector((hw, 0, 0.0)), Vector((hw, 0, panel_h)), 0.014)

    # Secondary inner horizontal rails
    add_bar(Vector((-hw, 0, z0 + 0.045)), Vector((hw, 0, z0 + 0.045)), 0.0065)
    add_bar(Vector((-hw, 0, z1 - 0.045)), Vector((hw, 0, z1 - 0.045)), 0.0065)

    # Central diamond / leaf rosette
    d_w, d_h = min(0.14, hw * 0.34), hr * 0.58
    diamond = [
        Vector((0, 0, zm + d_h)),
        Vector((d_w, 0, zm)),
        Vector((0, 0, zm - d_h)),
        Vector((-d_w, 0, zm)),
        Vector((0, 0, zm + d_h)),
    ]
    add_poly(diamond, 0.0085)
    # Inner circle ring inside diamond
    ring_pts = [
        Vector((0.055 * math.cos(2 * math.pi * k / 12), 0, zm + 0.055 * math.sin(2 * math.pi * k / 12)))
        for k in range(13)
    ]
    add_poly(ring_pts, 0.007)

    # Paired mirrored C-scrolls & S-scrolls left and right
    for sx in (-1.0, 1.0):
        # Upper and lower C-scrolls
        for sz in (-1.0, 1.0):
            pts = []
            for k in range(13):
                t = k / 12.0
                ang = -0.35 * math.pi + t * 1.65 * math.pi
                cx = sx * (hw * 0.52)
                cz = zm + sz * (hr * 0.42)
                rx = hw * 0.28 * (1.0 - 0.25 * t)
                rz = hr * 0.34 * (1.0 - 0.25 * t)
                pts.append(Vector((cx + sx * rx * math.cos(ang), 0.0, cz + sz * rz * math.sin(ang))))
            add_poly(pts, 0.0072)

        # Sweeping vertical S-scroll linking upper/lower near outer third
        s_pts = []
        for k in range(15):
            t = k / 14.0
            zz = (z0 + 0.05) + t * (z1 - z0 - 0.10)
            xx = sx * (hw * 0.78 + 0.065 * math.sin(t * 2.0 * math.pi))
            s_pts.append(Vector((xx, 0.0, zz)))
        add_poly(s_pts, 0.0075)

        # Inner accent picket
        add_bar(Vector((sx * hw * 0.34, 0, z0 + 0.045)), Vector((sx * hw * 0.34, 0, z1 - 0.045)), 0.006)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    apply_box_uv(bm, scale=2.0)
    mesh = bpy.data.meshes.new("Mesh_RailingPanel")
    bm.to_mesh(mesh)
    bm.free()
    return mesh


def _build_spiral_stair(
    name_prefix: str,
    axis_xy: tuple[float, float],
    radius: float,
    risers: int,
    deck_top: float,
    start_deg: float,
    end_deg: float,
    c_shell: bpy.types.Collection,
    parent: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build a complete spiral stair with central post, triangular treads, curved stringer, handrail & balusters."""
    sx, sy = axis_xy
    stair_root = make_root(name_prefix, c_shell, location=(sx, sy, 0.0), parent=parent)
    wood_mat = _m(mats, "walnut_stack", clay_mat)
    iron_mat = _m(mats, "wrought_iron", clay_mat)
    rail_wood_mat = _m(mats, "console_walnut", clay_mat)

    r_in = 0.10
    r_out = radius
    rise = deck_top / risers
    total_deg = end_deg - start_deg
    step_deg = total_deg / risers

    # Central dark newel post
    make_cylinder(f"{name_prefix}.newel", radius=r_in, height=deck_top + 0.75, col=c_shell, segments=24, parent=stair_root, mat=wood_mat)

    # Treads
    tread_thick = 0.045
    stringer_pts = []
    handrail_pts = []
    midrail_pts = []

    for i in range(risers):
        a0 = math.radians(start_deg + i * step_deg)
        a1 = math.radians(start_deg + (i + 1) * step_deg + (2.5 if step_deg > 0 else -2.5))
        zt = (i + 1) * rise
        zb = zt - tread_thick

        bm = bmesh.new()
        arc_segs = 5
        top_verts = []
        bot_verts = []
        # Inner arc (2 points) + outer arc (arc_segs+1 points)
        inner0 = (r_in * math.cos(a0), r_in * math.sin(a0))
        inner1 = (r_in * math.cos(a1), r_in * math.sin(a1))
        outer_pts = []
        for k in range(arc_segs + 1):
            a = a0 + (a1 - a0) * (k / arc_segs)
            outer_pts.append((r_out * math.cos(a), r_out * math.sin(a)))

        poly2d = [inner0] + outer_pts + [inner1]
        for px, py in poly2d:
            top_verts.append(bm.verts.new((px, py, zt)))
            bot_verts.append(bm.verts.new((px, py, zb)))
        bm.faces.new(top_verts)
        bm.faces.new(list(reversed(bot_verts)))
        n = len(poly2d)
        for k in range(n):
            kn = (k + 1) % n
            bm.faces.new((bot_verts[k], bot_verts[kn], top_verts[kn], top_verts[k]))
        finalize_bmesh(bm, f"{name_prefix}.tread_{i:02d}", c_shell, parent=stair_root, mat=wood_mat, uv_scale=1.5)

        # Sample points along outer edge for stringer, rail, and 3 slender balusters per step
        for sub in range(3):
            frac = (sub + 0.35) / 3.0
            ang = math.radians(start_deg + (i + frac) * step_deg)
            bx = (r_out - 0.03) * math.cos(ang)
            by = (r_out - 0.03) * math.sin(ang)
            bz_top = zt + 0.70 + (frac - 0.5) * rise * 0.5
            # Trim final balusters slightly if at landing exit
            if i == risers - 1 and sub == 2:
                continue
            make_cylinder(
                f"{name_prefix}.bal_{i:02d}_{sub}",
                radius=0.0085,
                height=bz_top - (zt - 0.03),
                col=c_shell,
                segments=8,
                parent=stair_root,
                location=(bx, by, zt - 0.03),
                mat=iron_mat,
            )

        for sub in range(3):
            ang = math.radians(start_deg + (i + sub / 3.0) * step_deg)
            z_cur = (i + 1 + sub / 3.0) * rise
            stringer_pts.append((r_out * math.cos(ang), r_out * math.sin(ang), z_cur - 0.055))
            handrail_pts.append(((r_out - 0.025) * math.cos(ang), (r_out - 0.025) * math.sin(ang), z_cur + 0.70))
            midrail_pts.append(((r_out - 0.025) * math.cos(ang), (r_out - 0.025) * math.sin(ang), z_cur + 0.14))

    # Final point
    a_end = math.radians(end_deg)
    stringer_pts.append((r_out * math.cos(a_end), r_out * math.sin(a_end), deck_top - 0.055))
    handrail_pts.append(((r_out - 0.025) * math.cos(a_end), (r_out - 0.025) * math.sin(a_end), deck_top + 0.70))
    midrail_pts.append(((r_out - 0.025) * math.cos(a_end), (r_out - 0.025) * math.sin(a_end), deck_top + 0.14))

    # Curved stringer band (swept rectangular-ish thick tube), dark polished handrail, and lower iron band
    make_tube_along_points(f"{name_prefix}.stringer", stringer_pts, radius=0.055, col=c_shell, radial_segments=10, parent=stair_root, mat=wood_mat)
    make_tube_along_points(f"{name_prefix}.handrail", handrail_pts, radius=0.026, col=c_shell, radial_segments=12, parent=stair_root, mat=rail_wood_mat)
    make_tube_along_points(f"{name_prefix}.lower_band", midrail_pts, radius=0.011, col=c_shell, radial_segments=8, parent=stair_root, mat=iron_mat)

    # Decorative start/end posts
    for tag, pt in (("start_post", handrail_pts[0]), ("end_post", handrail_pts[-1])):
        make_cylinder(f"{name_prefix}.{tag}", radius=0.024, height=0.82, col=c_shell, segments=12, parent=stair_root, location=(pt[0], pt[1], max(0.0, pt[2] - 0.76)), mat=iron_mat)


def _create_book_variants(seed: int) -> list[bpy.types.Mesh]:
    """Create 12 linked book meshes (page block + thin covers + rounded spine + raised binding bands).

    Local convention:
      - Origin at center of bottom edge, front spine facing -Y (so Y in [-depth/2, +depth/2], spine at -Y).
      - Normalized unit dimensions (width=1 along X, depth=1 along Y, height=1 along Z) so object scale
        sets exact physical thickness, depth, and height cleanly!
    """
    rng = asset_rng(seed, "book_variants")
    meshes: list[bpy.types.Mesh] = []
    for idx in range(12):
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.verify()
        # Slightly varied cover overhang & spine curvature
        cov_t = 0.085
        page_inset = 0.04
        # Main cover + page block body: X in [-0.5, 0.5], Y in [-0.46, 0.50], Z in [0, 1]
        res = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.transform(
            bm,
            matrix=Matrix.Translation((0.0, 0.03, 0.5)) @ Matrix.Diagonal((1.0, 0.94, 1.0, 1.0)),
            verts=res["verts"],
        )
        # Rounded spine bulge at Y = -0.44..-0.50
        spine_segs = 5
        z_slices = 2
        s_verts = []
        for zs in range(z_slices):
            z = float(zs)
            row = []
            for k in range(spine_segs):
                u = k / (spine_segs - 1)
                x = -0.5 + u
                y = -0.44 - 0.075 * math.sin(math.pi * u)
                row.append(bm.verts.new((x, y, z)))
            s_verts.append(row)
        for k in range(spine_segs - 1):
            bm.faces.new((s_verts[0][k], s_verts[0][k + 1], s_verts[1][k + 1], s_verts[1][k]))

        # Raised binding bands across spine (3 to 6 bands)
        n_bands = rng.choice([3, 4, 5, 5, 6])
        for b in range(n_bands):
            bz = 0.12 + 0.76 * (b / max(1, n_bands - 1))
            band = bmesh.ops.create_cube(bm, size=1.0)
            bmesh.ops.transform(
                bm,
                matrix=Matrix.Translation((0.0, -0.495, bz)) @ Matrix.Diagonal((1.02, 0.045, 0.022, 1.0)),
                verts=band["verts"],
            )

        # Recessed pale page-edge block protruding subtly at top/back
        pages = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.transform(
            bm,
            matrix=Matrix.Translation((0.0, 0.05, 0.5)) @ Matrix.Diagonal((1.0 - 2 * cov_t, 0.90, 1.0 - 2 * page_inset, 1.0)),
            verts=pages["verts"],
        )

        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        # Map spine UVs cleanly to a strip index [idx/12 .. (idx+1)/12]
        u0 = idx / 12.0
        u1 = (idx + 1) / 12.0
        for face in bm.faces:
            for loop in face.loops:
                co = loop.vert.co
                u = u0 + (co.x + 0.5) * (u1 - u0)
                v = co.z
                loop[uv_layer].uv = (u, v)

        mesh = bpy.data.meshes.new(f"Mesh_BookVariant_{idx:02d}")
        bm.to_mesh(mesh)
        bm.free()
        meshes.append(mesh)
    return meshes


def _populate_shelf_books(
    bay_id: str,
    x0: float,
    x1: float,
    y_front: float,
    z_shelf: float,
    clear_h: float,
    axis: str,  # "X" (facing -Y) or "Y" (facing +X)
    book_meshes: list[bpy.types.Mesh],
    book_mats: list[bpy.types.Material],
    seed: int,
    c_stacks: bpy.types.Collection,
    parent: bpy.types.Object,
    reduced_detail: bool = False,
) -> None:
    """Populate one shelf opening with grouped antique bindings facing the aisle."""
    rng = asset_rng(seed, f"books_{bay_id}")
    span = (x1 - x0) - 0.030  # reserve 0.015m at both ends
    if span <= 0.08:
        return
    fill_target = span * rng.uniform(0.91, 0.975)

    cursor = 0.015
    idx = 0
    while cursor < fill_target:
        # Group of 3-9 related bindings
        group_n = rng.randint(3, 9)
        group_mat = rng.choice(book_mats)
        group_h_base = clear_h * rng.uniform(0.70, 0.92)
        group_d_base = rng.uniform(0.18, 0.26)
        group_mesh = rng.choice(book_meshes)

        for g in range(group_n):
            thick = rng.uniform(0.025, 0.060)
            if reduced_detail:
                thick *= 1.35  # slightly fewer instances for far upper back rows
            if cursor + thick > span + 0.015:
                break
            bh = min(clear_h * 0.96, max(clear_h * 0.66, group_h_base * rng.uniform(0.92, 1.06)))
            bd = min(0.28, max(0.17, group_d_base * rng.uniform(0.92, 1.06)))
            front_jitter = rng.uniform(0.0, 0.024)

            # Occasional gentle lean (<7 deg) only at end of group if room permits
            lean = 0.0
            if g == group_n - 1 and rng.random() < 0.14 and (cursor + thick + 0.04) < fill_target:
                lean = math.radians(rng.uniform(3.0, 7.0))
                cursor += 0.018

            mat_use = group_mat if rng.random() < 0.78 else rng.choice(book_mats)
            mesh_use = group_mesh if rng.random() < 0.65 else rng.choice(book_meshes)

            if axis == "X":
                # Shelf spans X in [x0, x1], spines face -Y at y_front
                bx = x0 + cursor + thick * 0.5
                by = y_front + bd * 0.5 + front_jitter
                rot = (0.0, lean, 0.0)
            else:
                # West shelf spans Y in [x0, x1], spines face +X at y_front (actually x_front)
                bx = y_front - bd * 0.5 - front_jitter
                by = x0 + cursor + thick * 0.5
                rot = (0.0, lean, math.pi * 0.5)

            link_instance(
                f"{bay_id}.b{idx:02d}",
                mesh_use,
                c_stacks,
                parent=parent,
                location=(bx, by, z_shelf),
                rotation_euler=rot,
                scale=(thick, bd, bh),
                mat=mat_use,
            )
            cursor += thick + 0.0015
            if lean > 0.0:
                cursor += 0.025
            idx += 1


def _build_pier_detail(
    name: str,
    x_center: float,
    y_center: float,
    width_x: float,
    depth_y: float,
    z0: float,
    z1: float,
    face_dir: str,  # "-Y" or "+X"
    add_eye_relief: bool,
    add_top_rosette: bool,
    c_stacks: bpy.types.Collection,
    parent: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build detailed library bookcase pier with plinth, inset panel, cap plates, eye relief & top rosette."""
    walnut = _m(mats, "walnut_stack", clay_mat)
    dark_trim = _m(mats, "walnut_dark", clay_mat)
    relief_mat = _m(mats, "eye_relief", clay_mat)

    h = z1 - z0
    p_root = make_root(name, c_stacks, location=(x_center, y_center, z0), parent=parent)
    # Core shaft
    make_box(f"{name}.core", (width_x, depth_y, h - 0.14), c_stacks, parent=p_root, location=(0, 0, 0.065), bevel=0.005, mat=walnut)
    # Stepped plinth base
    make_box(f"{name}.plinth", (width_x + 0.04, depth_y + 0.04, 0.075), c_stacks, parent=p_root, bevel=0.004, mat=dark_trim)
    # Stacked cap plates
    make_box(f"{name}.cap_neck", (width_x + 0.03, depth_y + 0.03, 0.04), c_stacks, parent=p_root, location=(0, 0, h - 0.095), bevel=0.004, mat=dark_trim)
    make_box(f"{name}.cap_top", (width_x + 0.065, depth_y + 0.065, 0.055), c_stacks, parent=p_root, location=(0, 0, h - 0.055), bevel=0.006, mat=walnut)

    # Inset framed front panel + embossed almond eye relief
    if face_dir == "-Y":
        fy = -depth_y * 0.5
        # Recessed panel frame strips
        make_box(f"{name}.panel_in", (width_x - 0.12, 0.014, h * 0.62), c_stacks, parent=p_root, location=(0, fy - 0.004, 0.14), bevel=0.003, mat=dark_trim)
        if add_eye_relief:
            ez = h - 0.26
            # Square carved medallion block
            make_box(f"{name}.eye_plaque", (width_x * 0.78, 0.022, 0.24), c_stacks, parent=p_root, location=(0, fy - 0.008, ez - 0.12), bevel=0.004, mat=relief_mat)
            # Raised almond eye ring + pupil
            eye_pts = []
            for k in range(17):
                t = k / 16.0
                ang = t * 2.0 * math.pi
                ex = 0.13 * math.cos(ang)
                dz = 0.052 * math.sin(ang) * (1.0 - 0.25 * abs(math.cos(ang)))
                eye_pts.append((ex, fy - 0.022, ez + dz))
            make_tube_along_points(f"{name}.eye_rim", eye_pts, radius=0.007, col=c_stacks, radial_segments=6, closed=True, parent=p_root, mat=dark_trim)
            make_cylinder(f"{name}.eye_iris", radius=0.034, height=0.012, col=c_stacks, segments=16, parent=p_root, location=(0, fy - 0.020, ez), rotation_euler=(math.pi * 0.5, 0, 0), origin="CENTER", mat=dark_trim)
            # Short radiating carved rays
            for r_ang in range(-75, 90, 25):
                ra = math.radians(r_ang)
                p0 = (0.08 * math.sin(ra), fy - 0.021, ez + 0.055 * math.cos(ra))
                p1 = (0.14 * math.sin(ra), fy - 0.021, ez + 0.095 * math.cos(ra))
                make_tube_along_points(f"{name}.ray_{r_ang}", [p0, p1], radius=0.004, col=c_stacks, radial_segments=5, parent=p_root, mat=dark_trim)
    else:
        fx = width_x * 0.5
        make_box(f"{name}.panel_in", (0.014, depth_y - 0.12, h * 0.65), c_stacks, parent=p_root, location=(fx + 0.004, 0, 0.14), bevel=0.003, mat=dark_trim)

    # Top radial rosette visible in W on upper piers
    if add_top_rosette:
        make_box(f"{name}.top_frame", (width_x * 0.80, depth_y * 0.80, 0.012), c_stacks, parent=p_root, location=(0, 0, h), bevel=0.003, mat=relief_mat)
        make_cylinder(f"{name}.top_boss", radius=min(width_x, depth_y) * 0.24, height=0.018, col=c_stacks, segments=12, parent=p_root, location=(0, 0, h), mat=relief_mat)


def _build_bookcase_bay(
    bay_id: str,
    span_0: float,
    span_1: float,
    front_coord: float,
    depth: float,
    z0: float,
    z1: float,
    axis: str,  # "X" (facing -Y) or "Y" (facing +X)
    book_meshes: list[bpy.types.Mesh],
    book_mats: list[bpy.types.Material],
    seed: int,
    c_stacks: bpy.types.Collection,
    parent: bpy.types.Object,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
    reduced_detail: bool = False,
) -> None:
    """Build one detailed bookcase carcass with 5 shelves, side boards, recessed back, plinth & books."""
    walnut = _m(mats, "walnut_stack", clay_mat)
    dark_back = _m(mats, "walnut_dark", clay_mat)

    side_t = 0.032
    shelf_t = 0.025
    plinth_h = 0.065
    top_h = 0.055
    span = span_1 - span_0
    mid_s = 0.5 * (span_0 + span_1)
    h = z1 - z0

    if axis == "X":
        # Front at y = front_coord, extends toward +Y by depth
        cy = front_coord + depth * 0.5
        # Recessed back panel
        make_box(f"{bay_id}.back", (span, 0.02, h), c_stacks, parent=parent, location=(mid_s, front_coord + depth - 0.01, z0), mat=dark_back)
        # Side boards
        make_box(f"{bay_id}.sideL", (side_t, depth, h), c_stacks, parent=parent, location=(span_0 + side_t * 0.5, cy, z0), bevel=0.003, mat=walnut)
        make_box(f"{bay_id}.sideR", (side_t, depth, h), c_stacks, parent=parent, location=(span_1 - side_t * 0.5, cy, z0), bevel=0.003, mat=walnut)
        # Plinth & cornice top
        make_box(f"{bay_id}.plinth", (span, depth + 0.02, plinth_h), c_stacks, parent=parent, location=(mid_s, cy - 0.01, z0), bevel=0.003, mat=dark_back)
        make_box(f"{bay_id}.top", (span + 0.01, depth + 0.03, top_h), c_stacks, parent=parent, location=(mid_s, cy - 0.015, z1 - top_h), bevel=0.004, mat=walnut)
    else:
        # West wall: front at x = front_coord, extends toward -X to 0
        cx = front_coord - depth * 0.5
        make_box(f"{bay_id}.back", (0.02, span, h), c_stacks, parent=parent, location=(front_coord - depth + 0.01, mid_s, z0), mat=dark_back)
        make_box(f"{bay_id}.sideL", (depth, side_t, h), c_stacks, parent=parent, location=(cx, span_0 + side_t * 0.5, z0), bevel=0.003, mat=walnut)
        make_box(f"{bay_id}.sideR", (depth, side_t, h), c_stacks, parent=parent, location=(cx, span_1 - side_t * 0.5, z0), bevel=0.003, mat=walnut)
        make_box(f"{bay_id}.plinth", (depth + 0.02, span, plinth_h), c_stacks, parent=parent, location=(cx + 0.01, mid_s, z0), bevel=0.003, mat=dark_back)
        make_box(f"{bay_id}.top", (depth + 0.03, span + 0.01, top_h), c_stacks, parent=parent, location=(cx + 0.015, mid_s, z1 - top_h), bevel=0.004, mat=walnut)

    # Divide remaining clear height into 5 shelves
    inner_z0 = z0 + plinth_h
    inner_z1 = z1 - top_h
    n_rows = 5
    step_z = (inner_z1 - inner_z0) / n_rows
    clear_h = step_z - shelf_t
    in_s0 = span_0 + side_t
    in_s1 = span_1 - side_t

    for r in range(n_rows):
        sz = inner_z0 + r * step_z
        if r > 0:
            if axis == "X":
                make_box(f"{bay_id}.sh_{r}", (in_s1 - in_s0, depth - 0.025, shelf_t), c_stacks, parent=parent, location=(mid_s, front_coord + (depth - 0.01) * 0.5, sz - shelf_t), bevel=0.002, mat=walnut)
            else:
                make_box(f"{bay_id}.sh_{r}", (depth - 0.025, in_s1 - in_s0, shelf_t), c_stacks, parent=parent, location=(front_coord - (depth - 0.01) * 0.5, mid_s, sz - shelf_t), bevel=0.002, mat=walnut)

        _populate_shelf_books(
            f"{bay_id}_r{r}",
            in_s0,
            in_s1,
            front_coord + (0.025 if axis == "X" else -0.025),
            sz,
            clear_h,
            axis,
            book_meshes,
            book_mats,
            seed,
            c_stacks,
            parent,
            reduced_detail=reduced_detail,
        )


def _build_sconces(
    layout: dict[str, Any],
    c_stacks: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build 5 ornate wall sconces with brass backplates, hooked arms, sockets & tapered cream shades."""
    fc = layout["fixed_centers"]
    brass = _m(mats, "brass", clay_mat)
    shade_mat = _m(mats, "sconce_shade", clay_mat)

    sconce_defs = [
        ("sconce_west", "shade.west", (-1.0, 0.0)),         # wall is toward -X
        ("sconce_lower_left", "shade.lowerL", (0.0, 1.0)),  # pier is toward +Y
        ("sconce_lower_right", "shade.lowerR", (0.0, 1.0)),
        ("sconce_upper_left", "shade.upperL", (0.0, 1.0)),
        ("sconce_upper_right", "shade.upperR", (0.0, 1.0)),
    ]

    for key, anchor_id, wall_dir in sconce_defs:
        pos = fc[key]
        root = make_root(key, c_stacks, location=pos)
        wx, wy = wall_dir
        # Tapered cream shade centered at root (0,0,0)
        make_cylinder(
            f"{key}.shade",
            radius=0.10,
            radius_top=0.052,
            height=0.21,
            col=c_stacks,
            segments=24,
            parent=root,
            origin="CENTER",
            cap_ends=False,
            mat=shade_mat,
        )
        # Thin brass top/bottom trim rings on shade
        make_cylinder(f"{key}.rim_top", radius=0.054, height=0.008, col=c_stacks, segments=24, parent=root, location=(0, 0, 0.102), origin="CENTER", mat=brass)
        make_cylinder(f"{key}.rim_bot", radius=0.101, height=0.008, col=c_stacks, segments=24, parent=root, location=(0, 0, -0.102), origin="CENTER", mat=brass)
        # Brass bulb socket cup
        make_cylinder(f"{key}.socket", radius=0.022, height=0.06, col=c_stacks, segments=14, parent=root, location=(0, 0, -0.11), origin="CENTER", mat=brass)
        # Hooked curved brass arm back to pier/wall
        arm_pts = [
            (0.0, 0.0, -0.12),
            (wx * 0.04, wy * 0.04, -0.18),
            (wx * 0.12, wy * 0.12, -0.16),
            (wx * 0.19, wy * 0.19, -0.06),
        ]
        make_tube_along_points(f"{key}.arm", arm_pts, radius=0.009, col=c_stacks, radial_segments=8, parent=root, mat=brass)
        # Ornate circular brass wall backplate
        rot_bp = (0.0, math.pi * 0.5, 0.0) if wx != 0 else (math.pi * 0.5, 0.0, 0.0)
        make_cylinder(
            f"{key}.plate",
            radius=0.065,
            height=0.018,
            col=c_stacks,
            segments=20,
            parent=root,
            location=(wx * 0.20, wy * 0.20, -0.06),
            rotation_euler=rot_bp,
            origin="CENTER",
            mat=brass,
        )
        make_anchor_socket(anchor_id, root, (0.0, 0.0, 0.0), c_rev)


def build_architecture(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build complete detailed §4.1 & §4.2 architecture: planked floor, wall, gallery, ironwork, stair, stacks, books & sconces."""
    arch = layout["architecture"]
    seed = int(layout["seed"])
    c_shell = cols["10_Shell"]
    c_stacks = cols["20_Stacks"]
    c_rev = cols["90_Review"]

    shell_root = make_root("Shell", c_shell)
    stacks_root = make_root("Stacks", c_stacks)

    wall_mat = _m(mats, "wall_plaster", clay_mat)
    walnut_mat = _m(mats, "walnut_stack", clay_mat)
    walnut_dark = _m(mats, "walnut_dark", clay_mat)
    wall_cap_mat = _m(mats, "wall_cap", clay_mat)
    gold_trim = _m(mats, "brass", clay_mat)
    iron_mat = _m(mats, "wrought_iron", clay_mat)
    aisle_mat = _m(mats, "runner_burgundy", clay_mat)
    void_black = _m(mats, "baffle_black", clay_mat)

    # 1. Planked hardwood floor
    _build_planked_floor(arch, seed, c_shell, shell_root, mats, clay_mat)

    # 2. West wall with circular window opening, skirting, top cap, and dark exterior baffle
    wx0, wx1, wy0, wy1, wz0, wz1 = arch["west_wall_xyz_bounds"]
    cap_h = 0.065
    wall = make_bounds_box(
        "Shell.west_wall",
        [wx0, wx1, wy0, wy1, wz0, wz1 - cap_h],
        c_shell,
        parent=shell_root,
        mat=wall_mat,
        uv_scale=0.35,
    )
    wcy, wcz = arch["window_center_yz"]
    r_open = arch["window_radii_outer_opening_glass"][1]
    _cut_circular_window(wall, wx0, wx1, wcy, wcz, r_open, c_rev)
    # Skirting board (offset 2–3mm off floor, wall plane & cutaway ends to prevent z-fighting)
    make_bounds_box(
        "Shell.west_skirting",
        [wx1 + 0.002, wx1 + 0.026, wy0 + 0.003, wy1 - 0.003, 0.002, 0.092],
        c_shell,
        parent=shell_root,
        bevel=0.004,
        mat=walnut_dark,
    )
    # Top cap moulding sitting cleanly atop Shell.west_wall ending at Z=4.36 with slight overhang
    make_bounds_box(
        "Shell.west_cap",
        [wx0 - 0.012, wx1 + 0.036, wy0 - 0.004, wy1 + 0.004, wz1 - cap_h, wz1],
        c_shell,
        parent=shell_root,
        bevel=0.004,
        mat=wall_cap_mat,
    )
    make_anchor_socket("wall.cap", shell_root, (0.0, 0.0, wz1), c_rev)

    # Exterior black baffle box behind the stained glass window (hidden from camera so void stays pure black)
    for bname, bbounds in [
        ("Shell.window_baffle_back", [-1.05, -0.98, wcy - 2.0, wcy + 2.0, max(0.0, wcz - 2.0), min(4.25, wcz + 2.0)]),
        ("Shell.window_baffle_top", [-1.05, wx0, wcy - 2.0, wcy + 2.0, min(4.15, wcz + 1.90), min(4.25, wcz + 2.0)]),
        ("Shell.window_baffle_bot", [-1.05, wx0, wcy - 2.0, wcy + 2.0, 0.0, 0.15]),
        ("Shell.window_baffle_n", [-1.05, wx0, wcy + 1.90, wcy + 2.0, max(0.0, wcz - 2.0), min(4.25, wcz + 2.0)]),
        ("Shell.window_baffle_s", [-1.05, wx0, wcy - 2.0, wcy - 1.90, max(0.0, wcz - 2.0), min(4.25, wcz + 2.0)]),
    ]:
        bobj = make_bounds_box(bname, bbounds, c_shell, parent=shell_root, mat=void_black)
        bobj.visible_camera = False

    # 3. Gallery deck slab minus stair notch, panelled fascia, gold edging, oxblood aisle strip
    dx0, dx1, dy0, dy1 = arch["deck_xy_bounds"]
    nx0, nx1, ny0, ny1 = arch["deck_notch_xy_bounds"]
    dz0, dz1 = arch["deck_bottom"], arch["deck_top"]

    make_bounds_box("Shell.deck_west", [dx0, nx0, dy0, dy1, dz0, dz1], c_shell, parent=shell_root, mat=walnut_dark)
    make_bounds_box("Shell.deck_north_notch", [nx0, nx1, ny1, dy1, dz0, dz1], c_shell, parent=shell_root, mat=walnut_dark)
    make_bounds_box("Shell.deck_east", [nx1, dx1, dy0, dy1, dz0, dz1], c_shell, parent=shell_root, mat=walnut_dark)

    # Fascia moulding strips & thin gold edging along main front (0..nx0) and east front (nx1..dx1)
    # Offset proud of the deck slab by 2–4mm so no faces are coplanar in WebGL depth buffers.
    for tag, x_a, x_b in (("main", dx0, nx0), ("east", nx1, dx1)):
        make_bounds_box(f"Shell.fascia_{tag}_top", [x_a + 0.003, x_b - 0.003, dy0 - 0.034, dy0 - 0.002, dz1 - 0.032, dz1 + 0.004], c_shell, parent=shell_root, bevel=0.004, mat=walnut_mat)
        make_bounds_box(f"Shell.fascia_{tag}_bot", [x_a + 0.003, x_b - 0.003, dy0 - 0.030, dy0 - 0.002, dz0 - 0.004, dz0 + 0.032], c_shell, parent=shell_root, bevel=0.004, mat=walnut_mat)
        make_bounds_box(f"Shell.fascia_{tag}_gold1", [x_a + 0.003, x_b - 0.003, dy0 - 0.036, dy0 - 0.025, dz1 - 0.044, dz1 - 0.033], c_shell, parent=shell_root, mat=gold_trim)
        make_bounds_box(f"Shell.fascia_{tag}_gold2", [x_a + 0.003, x_b - 0.003, dy0 - 0.032, dy0 - 0.022, dz0 + 0.033, dz0 + 0.042], c_shell, parent=shell_root, mat=gold_trim)
        # Decorative recessed fascia panels
        n_pan = max(1, int(round((x_b - x_a) / 1.02)))
        pw_pan = (x_b - x_a) / n_pan
        for k in range(n_pan):
            px0 = x_a + k * pw_pan + 0.06
            px1 = x_a + (k + 1) * pw_pan - 0.06
            make_bounds_box(f"Shell.fpan_{tag}_{k}", [px0, px1, dy0 - 0.016, dy0 - 0.002, dz0 + 0.065, dz1 - 0.065], c_shell, parent=shell_root, bevel=0.003, mat=walnut_mat)

    # Burgundy aisle carpet strips along upper gallery front & aisles (lifted 2mm off deck top)
    make_bounds_box("Shell.gallery_aisle_front", [0.10, nx0 - 0.05, dy0 + 0.08, 0.72, dz1 + 0.002, dz1 + 0.010], c_shell, parent=shell_root, mat=aisle_mat)
    make_bounds_box("Shell.gallery_aisle_mid", [0.10, nx0 - 0.05, 1.30, 3.10, dz1 + 0.002, dz1 + 0.010], c_shell, parent=shell_root, mat=aisle_mat)
    make_bounds_box("Shell.gallery_aisle_rear", [0.10, nx0 - 0.05, 3.80, 5.60, dz1 + 0.002, dz1 + 0.010], c_shell, parent=shell_root, mat=aisle_mat)

    # Dark back closure behind lower rear shelves and upper far rear wall so void never bleeds through
    make_bounds_box("Shell.lower_rear_backing", [1.20, 12.26, 0.34, 0.44, 0.0, dz0], c_shell, parent=shell_root, mat=walnut_dark)
    make_bounds_box("Shell.far_north_wall", [0.0, 18.8, dy1 - 0.06, dy1 + 0.12, 0.0, 4.30], c_shell, parent=shell_root, mat=walnut_dark)

    # 4. Ornate wrought-iron gallery railing (12 panels across main span + notch + east return)
    rx0, rx1 = arch["rail_main_x"]
    ry = arch["rail_y"]
    rtop = arch["rail_top"]
    rh = rtop - dz1
    n_panels = 12
    panel_w = (rx1 - rx0) / n_panels
    panel_mesh = _build_railing_panel_mesh(panel_w, rh - 0.04)

    for k in range(n_panels):
        cx = rx0 + (k + 0.5) * panel_w
        link_instance(
            f"Shell.rail_panel_{k:02d}",
            panel_mesh,
            c_shell,
            parent=shell_root,
            location=(cx, ry, dz1),
            mat=iron_mat,
        )
    # Continuous dark polished wood top cap along main rail
    make_bounds_box("Shell.rail_cap_main", [rx0, rx1 + 0.03, ry - 0.04, ry + 0.04, rtop - 0.042, rtop], c_shell, parent=shell_root, bevel=0.006, mat=walnut_mat)
    make_anchor_socket("rail.start", shell_root, (rx0, ry, rtop), c_rev)
    make_anchor_socket("rail.end", shell_root, (rx1, ry, rtop), c_rev)

    # Notch west side return (X=12.26, Y=-0.20..0.68) & east gallery front return (X=14.45..18.8, Y=-0.20)
    ret_mesh = _build_railing_panel_mesh(0.88, rh - 0.04)
    link_instance("Shell.rail_notch_W", ret_mesh, c_shell, parent=shell_root, location=(nx0, 0.24, dz1), rotation_euler=(0, 0, math.pi * 0.5), mat=iron_mat)
    make_bounds_box("Shell.rail_cap_notch_W", [nx0 - 0.04, nx0 + 0.04, ry + 0.042, ny1, rtop - 0.042, rtop], c_shell, parent=shell_root, bevel=0.006, mat=walnut_mat)

    east_len = dx1 - nx1
    n_east = 4
    east_pw = east_len / n_east
    east_mesh = _build_railing_panel_mesh(east_pw, rh - 0.04)
    for k in range(n_east):
        cx = nx1 + (k + 0.5) * east_pw
        link_instance(f"Shell.rail_east_{k}", east_mesh, c_shell, parent=shell_root, location=(cx, ry, dz1), mat=iron_mat)
    make_bounds_box("Shell.rail_cap_east", [nx1 - 0.03, dx1, ry - 0.04, ry + 0.04, rtop - 0.042, rtop], c_shell, parent=shell_root, bevel=0.006, mat=walnut_mat)

    # 5. Spiral staircase + flush landing bridge + secondary far-right sweeping stair arc visible in W
    sx, sy = arch["spiral_axis_xy"]
    sr = arch["spiral_radius"]
    risers = int(arch["spiral_risers"])
    a_start, a_end = arch["spiral_angles_deg"]
    _build_spiral_stair("Shell.stair_main", (sx, sy), sr, risers, dz1, a_start, a_end, c_shell, shell_root, mats, clay_mat)
    # Landing bridge joining top tread cleanly to +Y landing without coplanar overlap with Shell.deck_north_notch
    make_bounds_box("Shell.stair_bridge", [sx - 0.50, sx + 0.50, sy + sr - 0.20, ny1 - 0.003, dz1 - 0.06, dz1], c_shell, parent=shell_root, mat=walnut_mat)
    # Secondary adjacent sweeping spiral stair on far right (matching double-sweep arcs in W 1630..1920)
    _build_spiral_stair("Shell.stair_east_arc", (15.42, -0.48), 1.08, risers, dz1, -180.0, 180.0, c_shell, shell_root, mats, clay_mat)

    # 6. Book variants & materials for all bookcases
    book_meshes = _create_book_variants(seed)
    book_mat_keys = [f"book_{k}" for k in range(10)]
    book_mats = [_m(mats, k, clay_mat) for k in book_mat_keys]

    # 7. West bookcases (4 bays, 2 piers)
    w_front_x = arch["west_shelf_front_x"]
    for i, (y0, y1) in enumerate(arch["west_shelf_y_intervals"], start=1):
        _build_bookcase_bay(
            f"Stacks.west_bay_{i}",
            y0,
            y1,
            w_front_x,
            w_front_x,
            0.0,
            1.90,
            "Y",
            book_meshes,
            book_mats,
            seed + i * 31,
            c_stacks,
            stacks_root,
            mats,
            clay_mat,
        )
    pw = arch["west_pier_width"]
    for i, py in enumerate(arch["west_pier_y"], start=1):
        _build_pier_detail(
            f"Stacks.west_pier_{i}",
            0.5 * (w_front_x + 0.08),
            py,
            w_front_x + 0.08,
            pw,
            0.0,
            2.10,
            "+X",
            add_eye_relief=False,
            add_top_rosette=False,
            c_stacks=c_stacks,
            parent=stacks_root,
            mats=mats,
            clay_mat=clay_mat,
        )

    # 8. Lower rear bookcases (5 piers, 8 bays) + far-right dark continuation case
    r_piers = arch["rear_pier_x"]
    r_pw = arch["rear_pier_width"]
    for i, px in enumerate(r_piers, start=1):
        _build_pier_detail(
            f"Stacks.rear_pier_{i}",
            px,
            0.15,
            r_pw,
            0.42,
            0.0,
            dz0,
            "-Y",
            add_eye_relief=True,
            add_top_rosette=False,
            c_stacks=c_stacks,
            parent=stacks_root,
            mats=mats,
            clay_mat=clay_mat,
        )
    for i in range(len(r_piers) - 1):
        x0 = r_piers[i] + r_pw * 0.5
        x1 = r_piers[i + 1] - r_pw * 0.5
        xm = 0.5 * (x0 + x1)
        for sub, (bx0, bx1) in enumerate(((x0, xm), (xm, x1)), start=1):
            _build_bookcase_bay(
                f"Stacks.rear_bay_{i * 2 + sub}",
                bx0,
                bx1,
                0.0,
                0.34,
                0.0,
                dz0,
                "X",
                book_meshes,
                book_mats,
                seed + 200 + (i * 2 + sub) * 19,
                c_stacks,
                stacks_root,
                mats,
                clay_mat,
            )

    # Short dark continuation case beyond the stair (visible at far right edge in W)
    _build_bookcase_bay(
        "Stacks.rear_east_ext",
        16.80,
        18.60,
        0.0,
        0.34,
        0.0,
        dz0,
        "X",
        book_meshes,
        book_mats,
        seed + 999,
        c_stacks,
        stacks_root,
        mats,
        clay_mat,
        reduced_detail=True,
    )

    # 9. Upper gallery bookcases (3 receding rows, 5 piers + 8 bays each)
    for r_idx, yc in enumerate(arch["upper_row_center_y"], start=1):
        for i, px in enumerate(r_piers, start=1):
            _build_pier_detail(
                f"Stacks.upper_r{r_idx}_pier_{i}",
                px,
                yc,
                r_pw,
                0.44,
                dz1,
                4.26,
                "-Y",
                add_eye_relief=(r_idx == 1),
                add_top_rosette=True,
                c_stacks=c_stacks,
                parent=stacks_root,
                mats=mats,
                clay_mat=clay_mat,
            )
        for i in range(len(r_piers) - 1):
            x0 = r_piers[i] + r_pw * 0.5
            x1 = r_piers[i + 1] - r_pw * 0.5
            xm = 0.5 * (x0 + x1)
            for sub, (bx0, bx1) in enumerate(((x0, xm), (xm, x1)), start=1):
                _build_bookcase_bay(
                    f"Stacks.upper_r{r_idx}_bay_{i * 2 + sub}",
                    bx0,
                    bx1,
                    yc - 0.18,
                    0.36,
                    dz1,
                    4.18,
                    "X",
                    book_meshes,
                    book_mats,
                    seed + r_idx * 500 + (i * 2 + sub) * 23,
                    c_stacks,
                    stacks_root,
                    mats,
                    clay_mat,
                    reduced_detail=(r_idx > 1),
                )

    # 10. Five wall sconces
    _build_sconces(layout, c_stacks, c_rev, mats, clay_mat)

    # 11. Two small matted monochrome framed photos on lower piers 2 & 3
    frame_mat = _m(mats, "frame_dark", clay_mat)
    mat_board = _m(mats, "mat_cream", clay_mat)
    for idx, (px, pmat_key) in enumerate(((4.16, "pier_photo_1"), (6.73, "pier_photo_2")), start=1):
        proot = make_root(f"Stacks.lower_photo_{idx}", c_stacks, location=(px, -0.06, 1.22), parent=stacks_root)
        make_box(f"Stacks.lower_photo_{idx}.frame", (0.24, 0.02, 0.30), c_stacks, parent=proot, origin="CENTER", mat=frame_mat)
        make_box(f"Stacks.lower_photo_{idx}.mat", (0.20, 0.008, 0.26), c_stacks, parent=proot, location=(0, -0.009, 0), origin="CENTER", mat=mat_board)
        make_box(f"Stacks.lower_photo_{idx}.img", (0.14, 0.004, 0.19), c_stacks, parent=proot, location=(0, -0.013, 0), origin="CENTER", mat=_m(mats, pmat_key, clay_mat))
        if idx == 1:
            make_anchor_socket("lower.photo1", proot, (0.0, 0.01, 0.0), c_rev)
