"""Stained-glass eye-and-crescent rose window, glazed portraits, small photos, and classical statuette."""

from __future__ import annotations

import math
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

from .primitives import (
    apply_box_uv,
    apply_planar_uv,
    asset_rng,
    finalize_bmesh,
    make_anchor_socket,
    make_box,
    make_cylinder,
    make_root,
    make_tube_along_points,
)


def _m(mats: dict[str, bpy.types.Material], key: str, fallback: bpy.types.Material) -> bpy.types.Material:
    return mats.get(key, fallback)


def build_blockout_ornament(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    clay_mat: bpy.types.Material,
) -> None:
    """Create blockout proxies for window rings, portraits, small photos, and statuette."""
    arch = layout["architecture"]
    fc = layout["fixed_centers"]
    c_art = cols["30_Window_Art"]
    c_rev = cols["90_Review"]

    wcy, wcz = arch["window_center_yz"]
    r_out, _r_open, r_glass = arch["window_radii_outer_opening_glass"]
    gx = arch["glass_x"]
    win_root = make_root("Window_Rose", c_art, location=(gx, wcy, wcz))
    make_cylinder("Window_Rose.glass_disc", radius=r_glass, height=0.02, col=c_art, segments=64, parent=win_root, rotation_euler=(0.0, math.pi * 0.5, 0.0), origin="CENTER", mat=clay_mat)
    make_cylinder("Window_Rose.surround_proxy", radius=r_out, height=0.14, col=c_art, segments=64, parent=win_root, location=(-gx, 0.0, 0.0), rotation_euler=(0.0, math.pi * 0.5, 0.0), origin="CENTER", cap_ends=False, mat=clay_mat)
    make_anchor_socket("window.eye", win_root, (0.0, 0.0, 0.0), c_rev)

    pu_root = make_root("Portrait_Uniform", c_art, location=fc["portrait_uniform"])
    make_box("Portrait_Uniform.frame", (0.05, 1.48, 1.62), c_art, parent=pu_root, origin="CENTER", mat=clay_mat)
    make_anchor_socket("uniform", pu_root, (0.0, 0.0, 0.0), c_rev)

    ps_root = make_root("Portrait_Sepia", c_art, location=fc["portrait_sepia"])
    make_box("Portrait_Sepia.frame", (0.05, 1.94, 1.50), c_art, parent=ps_root, origin="CENTER", mat=clay_mat)
    make_anchor_socket("sepia", ps_root, (0.0, 0.0, 0.0), c_rev)

    sizes = [(0.34, 0.42), (0.36, 0.38), (0.32, 0.40), (0.38, 0.31)]
    for i, (py, (sy, sz)) in enumerate(zip(arch["west_small_photo_y"], sizes), start=1):
        r = make_root(f"West_SmallPhoto_{i}", c_art, location=(0.10, py, 1.90))
        make_box(f"West_SmallPhoto_{i}.frame", (0.03, sy, sz), c_art, parent=r, origin="BOTTOM", mat=clay_mat)

    st_root = make_root("Statuette", c_art, location=(0.20, arch["west_pier_y"][1], 2.10))
    make_cylinder("Statuette.proxy", radius=0.11, height=0.62, col=c_art, segments=16, parent=st_root, mat=clay_mat)


def _add_yz_polygon_slab(bm: bmesh.types.BMesh, pts_yz: list[tuple[float, float]], x0: float, x1: float) -> None:
    """Extrude a 2D polygon on YZ plane between x0 and x1 into BMesh."""
    if len(pts_yz) < 3:
        return
    v_back = [bm.verts.new((x0, y, z)) for y, z in pts_yz]
    v_front = [bm.verts.new((x1, y, z)) for y, z in pts_yz]
    try:
        bm.faces.new(v_front)
        bm.faces.new(list(reversed(v_back)))
    except ValueError:
        return
    n = len(pts_yz)
    for i in range(n):
        j = (i + 1) % n
        try:
            bm.faces.new((v_back[i], v_back[j], v_front[j], v_front[i]))
        except ValueError:
            pass


def _add_yz_annulus_sector(
    bm: bmesh.types.BMesh,
    r0: float,
    r1: float,
    a0: float,
    a1: float,
    x0: float,
    x1: float,
    arc_steps: int = 8,
) -> None:
    pts = []
    for k in range(arc_steps + 1):
        a = a0 + (a1 - a0) * (k / arc_steps)
        pts.append((r0 * math.cos(a), r0 * math.sin(a)))
    for k in range(arc_steps, -1, -1):
        a = a0 + (a1 - a0) * (k / arc_steps)
        pts.append((r1 * math.cos(a), r1 * math.sin(a)))
    _add_yz_polygon_slab(bm, pts, x0, x1)


def _clip_poly_halfplane(poly: list[tuple[float, float]], px: float, py: float, nx: float, ny: float) -> list[tuple[float, float]]:
    """Clip 2D polygon to half-plane (v - p) . n <= 0."""
    if not poly:
        return []
    out: list[tuple[float, float]] = []
    m = len(poly)
    for i in range(m):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % m]
        da = (ax - px) * nx + (ay - py) * ny
        db = (bx - px) * nx + (by - py) * ny
        if da <= 0.0:
            out.append((ax, ay))
        if (da <= 0.0) != (db <= 0.0):
            t = da / (da - db)
            out.append((ax + t * (bx - ax), ay + t * (by - ay)))
    return out


def _build_stained_glass_window(
    arch: dict[str, Any],
    seed: int,
    c_art: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build detailed 3D recessed stained-glass eye-and-crescent rose window (§4.3)."""
    wcy, wcz = arch["window_center_yz"]
    r_out, r_open, r_glass = arch["window_radii_outer_opening_glass"]
    gx = arch["glass_x"]

    win_root = make_root("Window_Rose", c_art, location=(gx, wcy, wcz))
    make_anchor_socket("window.eye", win_root, (0.0, 0.0, 0.0), c_rev)

    surround_mat = _m(mats, "window_surround", clay_mat)
    reveal_mat = _m(mats, "window_reveal", clay_mat)
    brass_mat = _m(mats, "brass", clay_mat)
    lead_mat = _m(mats, "lead_came", clay_mat)

    # 1. Stepped honey-brown stone/wood outer surround & dark recessed reveal (128 segments)
    # Build as revolved profile around local X axis (so radius in YZ, x along wall thickness)
    # Local x=0 is glass plane (world X=-0.21), wall inner face is at local x = +0.21 (world X=0)
    wall_face_x = -gx  # +0.21
    ring_profile = [
        # (local_x, radius) closed loop around surround + reveal
        (wall_face_x + 0.065, r_out - 0.02),
        (wall_face_x + 0.065, r_out - 0.10),
        (wall_face_x + 0.045, r_out - 0.13),
        (wall_face_x + 0.030, r_open),
        (wall_face_x, r_open),
        (wall_face_x, r_out),
        (wall_face_x + 0.050, r_out),
    ]
    segs = 128
    bm_sur = bmesh.new()
    rings = []
    for lx, rr in ring_profile:
        ring = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            ring.append(bm_sur.verts.new((lx, rr * math.cos(a), rr * math.sin(a))))
        rings.append(ring)
    np = len(ring_profile)
    for i in range(np):
        r0, r1 = rings[i], rings[(i + 1) % np]
        for s in range(segs):
            sn = (s + 1) % segs
            bm_sur.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
    finalize_bmesh(bm_sur, "Window_Rose.surround", c_art, parent=win_root, mat=surround_mat, smooth=True, uv_scale=0.8)

    # Dark recessed reveal cylinder from wall inner face to behind glass plane
    bm_rev = bmesh.new()
    rev_prof = [
        (wall_face_x + 0.01, r_open),
        (-0.04, r_open),
        (-0.04, r_glass - 0.01),
        (0.02, r_glass - 0.01),
        (0.02, r_open - 0.035),
        (wall_face_x + 0.01, r_open - 0.025),
    ]
    rrings = []
    for lx, rr in rev_prof:
        rrings.append([bm_rev.verts.new((lx, rr * math.cos(2 * math.pi * s / segs), rr * math.sin(2 * math.pi * s / segs))) for s in range(segs)])
    for i in range(len(rev_prof)):
        r0, r1 = rrings[i], rrings[(i + 1) % len(rev_prof)]
        for s in range(segs):
            sn = (s + 1) % segs
            bm_rev.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
    finalize_bmesh(bm_rev, "Window_Rose.reveal", c_art, parent=win_root, mat=reveal_mat, smooth=True, uv_scale=1.0)

    # Narrow gilded inner bead at opening
    bead_pts = [(wall_face_x + 0.028, (r_open - 0.012) * math.cos(2 * math.pi * s / 96), (r_open - 0.012) * math.sin(2 * math.pi * s / 96)) for s in range(96)]
    make_tube_along_points("Window_Rose.gilded_bead", bead_pts, radius=0.014, col=c_art, radial_segments=8, closed=True, parent=win_root, mat=brass_mat)

    # 2. Lead/brass backing web behind all stained glass panes (creates clean crisp dark cames with zero double seams!)
    # Glass panes sit at x in [-0.004, +0.008]; dark lead web sits slightly recessed at [-0.006, +0.005]
    # Wait: if lead web is a thin disc with dark non-emissive lead, it would block the translucent panes unless
    # the panes protrude slightly in front (+0.008) AND behind (-0.008) OR we build lead cames ONLY along cell gaps!
    # Even better: panes sit at x in [-0.005, +0.005] and we build actual 3D lead cames around every cell boundary!
    # That way light passes cleanly through every pane!
    bm_lead = bmesh.new()
    bm_brass = bmesh.new()

    def add_came_ring(rad: float, tube_r: float, target_bm: bmesh.types.BMesh, n_seg: int = 72) -> None:
        pts = [Vector((0.004, rad * math.cos(2 * math.pi * k / n_seg), rad * math.sin(2 * math.pi * k / n_seg))) for k in range(n_seg)]
        for k in range(n_seg):
            p0, p1 = pts[k], pts[(k + 1) % n_seg]
            d = (p1 - p0).normalized()
            up = Vector((1.0, 0.0, 0.0))
            side = d.cross(up).normalized()
            v0 = target_bm.verts.new(p0 - side * tube_r + up * tube_r)
            v1 = target_bm.verts.new(p0 + side * tube_r + up * tube_r)
            v2 = target_bm.verts.new(p1 + side * tube_r + up * tube_r)
            v3 = target_bm.verts.new(p1 - side * tube_r + up * tube_r)
            target_bm.faces.new((v0, v1, v2, v3))

    def add_came_polyline(pts_yz: list[tuple[float, float]], half_w: float, target_bm: bmesh.types.BMesh, closed: bool = True, x_off: float = 0.007) -> None:
        n = len(pts_yz)
        count = n if closed else n - 1
        for k in range(count):
            y0, z0 = pts_yz[k]
            y1, z1 = pts_yz[(k + 1) % n]
            dy, dz = y1 - y0, z1 - z0
            L = math.hypot(dy, dz)
            if L < 1e-5:
                continue
            ny, nz = -dz / L * half_w, dy / L * half_w
            v0 = target_bm.verts.new((x_off, y0 - ny, z0 - nz))
            v1 = target_bm.verts.new((x_off, y0 + ny, z0 + nz))
            v2 = target_bm.verts.new((x_off, y1 + ny, z1 + nz))
            v3 = target_bm.verts.new((x_off, y1 - ny, z1 - nz))
            target_bm.faces.new((v0, v1, v2, v3))
            # Back face for opacity to backlight
            b0 = target_bm.verts.new((-x_off, y0 - ny, z0 - nz))
            b1 = target_bm.verts.new((-x_off, y0 + ny, z0 + nz))
            b2 = target_bm.verts.new((-x_off, y1 + ny, z1 + nz))
            b3 = target_bm.verts.new((-x_off, y1 - ny, z1 - nz))
            target_bm.faces.new((b3, b2, b1, b0))

    # Concentric brass inner rings (0.24, 0.46, 0.73) + outer lead rim (r_glass)
    for r_ring, rw in ((0.24, 0.011), (0.46, 0.012), (0.73, 0.015)):
        ring_pts = [(r_ring * math.cos(2 * math.pi * k / 72), r_ring * math.sin(2 * math.pi * k / 72)) for k in range(72)]
        add_came_polyline(ring_pts, rw, bm_brass, closed=True, x_off=0.009)
    outer_pts = [(r_glass * math.cos(2 * math.pi * k / 96), r_glass * math.sin(2 * math.pi * k / 96)) for k in range(96)]
    add_came_polyline(outer_pts, 0.018, bm_lead, closed=True, x_off=0.009)

    # Glass colour buckets
    glass_keys = [
        "glass_ivory",
        "glass_iris_blue",
        "glass_crescent",
        "glass_gold",
        "glass_amber",
        "glass_orange",
        "glass_hot_pink",
        "glass_crimson",
        "glass_violet",
        "glass_olive",
        "glass_emerald",
        "glass_lime",
        "glass_deep_brown",
    ]
    glass_bms = {k: bmesh.new() for k in glass_keys}

    # 3. Central Almond Eye (0.76m wide along Y, 0.35m tall along Z)
    # In P looking toward -X: +Y is RIGHT, -Y is LEFT, +Z is UP.
    eye_pts = []
    n_eye = 40
    for k in range(n_eye):
        t = k / n_eye
        ang = t * 2.0 * math.pi
        # Pointed vesica piscis almond
        ey = 0.38 * math.cos(ang)
        ez = 0.175 * (math.sin(ang) ** 1) * (1.0 - 0.18 * (math.cos(ang) ** 2))
        if abs(math.cos(ang)) > 0.99:
            ez = 0.0
        eye_pts.append((ey, ez))
    _add_yz_polygon_slab(glass_bms["glass_ivory"], eye_pts, 0.002, 0.010)
    add_came_polyline(eye_pts, 0.011, bm_brass, closed=True, x_off=0.012)

    # Blue-violet iris (r=0.115m) in front of almond
    iris_pts = [(0.115 * math.cos(2 * math.pi * k / 32), 0.115 * math.sin(2 * math.pi * k / 32)) for k in range(32)]
    _add_yz_polygon_slab(glass_bms["glass_iris_blue"], iris_pts, 0.006, 0.013)
    add_came_polyline(iris_pts, 0.006, bm_brass, closed=True, x_off=0.014)

    # Pale warm crescent moon inside the iris (matching P_window.jpg: crescent cupping toward upper-right)
    cresc_pts = []
    # Outer arc of crescent (radius 0.088)
    for k in range(15):
        a = math.radians(55.0 + k * (220.0 / 14.0))
        cresc_pts.append((0.085 * math.cos(a), 0.085 * math.sin(a)))
    # Inner concave arc shifted toward (+0.032, +0.022)
    for k in range(14, -1, -1):
        a = math.radians(65.0 + k * (200.0 / 14.0))
        cresc_pts.append((0.032 + 0.068 * math.cos(a), 0.020 + 0.068 * math.sin(a)))
    _add_yz_polygon_slab(glass_bms["glass_crescent"], cresc_pts, 0.009, 0.015)

    # 4. 12 Tapered Ivory-Gold Sunburst Spikes (4 long cardinal + 8 diagonal)
    for k in range(12):
        ang = math.radians(k * 30.0)
        is_cardinal = (k % 3 == 0)
        r_start = 0.38 if k in (0, 6) else (0.185 if k in (3, 9) else 0.25)
        r_end = 0.725 if is_cardinal else 0.565
        r_mid = r_start + 0.35 * (r_end - r_start)
        hw = 0.026 if is_cardinal else 0.021
        ca, sa = math.cos(ang), math.sin(ang)
        ny, nz = -sa, ca
        spike = [
            (r_start * ca, r_start * sa),
            (r_mid * ca + ny * hw, r_mid * sa + nz * hw),
            (r_end * ca, r_end * sa),
            (r_mid * ca - ny * hw, r_mid * sa - nz * hw),
        ]
        _add_yz_polygon_slab(glass_bms["glass_gold"], spike, 0.004, 0.011)
        add_came_polyline(spike, 0.0055, bm_brass, closed=True, x_off=0.012)

    # 5. Inner Amber Ring (r = 0.24..0.46) split into 12 warm glowing amber/orange wedges
    inner_palette = ["glass_amber", "glass_orange", "glass_gold", "glass_amber"]
    for k in range(12):
        a0 = math.radians(k * 30.0 + 1.5)
        a1 = math.radians((k + 1) * 30.0 - 1.5)
        _add_yz_annulus_sector(glass_bms[inner_palette[k % len(inner_palette)]], 0.245, 0.452, a0, a1, -0.004, 0.003, arc_steps=5)

    # 6. Middle 16 Radial Sectors (r = 0.46..0.73) matching P_window.jpg asymmetric violet-left / orange / olive-right!
    # Angle convention in YZ: 0° = +Y (right in P), 90° = +Z (top), 180° = -Y (left in P), 270° = -Z (bottom)
    mid_sectors = [
        "glass_amber",      # 0..22.5 (right)
        "glass_deep_brown", # 22.5..45
        "glass_deep_brown", # 45..67.5
        "glass_orange",     # 67.5..90 (top-right)
        "glass_orange",     # 90..112.5 (top-left)
        "glass_olive",      # 112.5..135
        "glass_violet",     # 135..157.5 (upper-left blue-violet!)
        "glass_violet",     # 157.5..180 (left blue-violet!)
        "glass_orange",     # 180..202.5 (lower-left orange-red)
        "glass_crimson",    # 202.5..225 (lower-left red)
        "glass_violet",     # 225..247.5 (bottom-left vivid blue-violet!)
        "glass_crimson",    # 247.5..270 (bottom magenta/red)
        "glass_emerald",    # 270..292.5 (bottom-right green)
        "glass_olive",      # 292.5..315 (lower-right olive)
        "glass_deep_brown", # 315..337.5
        "glass_amber",      # 337.5..360
    ]
    for k, gkey in enumerate(mid_sectors):
        a0 = math.radians(k * 22.5 + 1.0)
        a1 = math.radians((k + 1) * 22.5 - 1.0)
        _add_yz_annulus_sector(glass_bms[gkey], 0.468, 0.720, a0, a1, -0.004, 0.003, arc_steps=5)
        # Radial lead/brass spoke
        sa = math.radians(k * 22.5)
        add_came_polyline([(0.46 * math.cos(sa), 0.46 * math.sin(sa)), (0.73 * math.cos(sa), 0.73 * math.sin(sa))], 0.006, bm_brass, closed=False, x_off=0.008)

    # 7. Outer Annulus (r = 0.73..1.585): Organic Voronoi Jewel Pebble Cells + Dark Lead Cames!
    rng = asset_rng(seed, "stained_glass_voronoi")
    # Place deterministic jittered polar seeds across 3 concentric rings in the annulus
    sites: list[tuple[float, float]] = []
    ring_specs = [
        (0.87, 16, 0.055),
        (1.13, 22, 0.075),
        (1.41, 28, 0.080),
    ]
    for rad, count, jitter in ring_specs:
        phase = rng.uniform(0.0, 2.0 * math.pi)
        for k in range(count):
            a = phase + 2.0 * math.pi * (k + rng.uniform(-0.22, 0.22)) / count
            r = rad + rng.uniform(-jitter, jitter)
            sites.append((r * math.cos(a), r * math.sin(a)))

    # Hot pink/crimson focal positions matching P_window.jpg & W (especially lower-left W hot glass patch!)
    # W hot glass is lower-left of window -> negative Y, negative Z (around angle 215°..245° and 300°..330°)
    outer_palette = [
        "glass_crimson", "glass_orange", "glass_amber", "glass_olive",
        "glass_emerald", "glass_lime", "glass_violet", "glass_hot_pink", "glass_deep_brown",
    ]

    for idx, (sy, sz) in enumerate(sites):
        # Start with bounding square around site and clip against all nearby site bisectors
        poly = [
            (sy - 0.55, sz - 0.55),
            (sy + 0.55, sz - 0.55),
            (sy + 0.55, sz + 0.55),
            (sy - 0.55, sz + 0.55),
        ]
        for jdx, (oy, oz) in enumerate(sites):
            if jdx == idx:
                continue
            dy, dz = oy - sy, oz - sz
            if dy * dy + dz * dz > 0.72:
                continue
            my, mz = 0.5 * (sy + oy), 0.5 * (sz + oz)
            poly = _clip_poly_halfplane(poly, my, mz, dy, dz)
            if len(poly) < 3:
                break
        if len(poly) < 3:
            continue

        # Clip polygon smoothly to outer circle (r_glass - 0.015) and inner ring (0.735)
        rad_s = math.hypot(sy, sz)
        ang_s = math.atan2(sz, sy)
        # Clip against outer tangent planes near ang_s
        for da in (-0.30, -0.15, 0.0, 0.15, 0.30):
            ca, sa = math.cos(ang_s + da), math.sin(ang_s + da)
            poly = _clip_poly_halfplane(poly, (r_glass - 0.012) * ca, (r_glass - 0.012) * sa, ca, sa)
        # Clip against inner tangent plane at r = 0.735 (keep outside r = 0.735 -> -(v - p).u <= 0)
        ca, sa = math.cos(ang_s), math.sin(ang_s)
        poly = _clip_poly_halfplane(poly, 0.736 * ca, 0.736 * sa, -ca, -sa)
        if len(poly) < 3:
            continue

        # Compute centroid and shrink polygon slightly (leaving crisp lead came border) + bevel corners
        cy_p = sum(p[0] for p in poly) / len(poly)
        cz_p = sum(p[1] for p in poly) / len(poly)
        shrunk = []
        for py, pz in poly:
            dy, dz = py - cy_p, pz - cz_p
            L = math.hypot(dy, dz)
            scale = max(0.35, (L - 0.010) / max(L, 1e-5))
            shrunk.append((cy_p + dy * scale, cz_p + dz * scale))

        # Round corners (1 Chaikin pass) so cells read as organic jewel pebbles like P_window.jpg!
        rounded = []
        m = len(shrunk)
        for k in range(m):
            a = shrunk[k]
            b = shrunk[(k + 1) % m]
            rounded.append((0.78 * a[0] + 0.22 * b[0], 0.78 * a[1] + 0.22 * b[1]))
            rounded.append((0.22 * a[0] + 0.78 * b[0], 0.22 * a[1] + 0.78 * b[1]))

        # Assign colour matching P_window.jpg and W hot-red lower-left highlight
        deg = (math.degrees(ang_s) + 360.0) % 360.0
        if 205.0 <= deg <= 245.0 and rad_s > 1.05:
            gkey = "glass_hot_pink" if rng.random() < 0.72 else "glass_crimson"
        elif 295.0 <= deg <= 340.0 and rad_s > 1.02:
            gkey = "glass_hot_pink" if rng.random() < 0.55 else "glass_crimson"
        elif 175.0 <= deg <= 205.0 and rad_s > 1.05:
            gkey = "glass_orange" if rng.random() < 0.6 else "glass_lime"
        elif 115.0 <= deg <= 175.0:
            gkey = rng.choice(["glass_violet", "glass_emerald", "glass_lime", "glass_olive", "glass_amber"])
        elif 250.0 <= deg <= 295.0:
            gkey = rng.choice(["glass_emerald", "glass_crimson", "glass_amber", "glass_olive"])
        else:
            gkey = rng.choice(outer_palette)

        _add_yz_polygon_slab(glass_bms[gkey], rounded, -0.004, 0.004)
        add_came_polyline(poly, 0.008, bm_lead, closed=True, x_off=0.007)

    # Finalize glass pane meshes and lead/brass cames
    for gkey, gbm in glass_bms.items():
        if len(gbm.faces) > 0:
            finalize_bmesh(gbm, f"Window_Rose.{gkey}", c_art, parent=win_root, mat=_m(mats, gkey, clay_mat), uv_scale=0.6)
        else:
            gbm.free()

    finalize_bmesh(bm_lead, "Window_Rose.lead_cames", c_art, parent=win_root, mat=lead_mat, uv_scale=1.0)
    finalize_bmesh(bm_brass, "Window_Rose.brass_cames", c_art, parent=win_root, mat=brass_mat, uv_scale=1.0)


def _build_framed_portrait(
    name: str,
    location: tuple[float, float, float],
    size_yz: tuple[float, float],
    art_mat: bpy.types.Material,
    frame_mat: bpy.types.Material,
    mat_board: bpy.types.Material,
    glass_mat: bpy.types.Material,
    c_art: bpy.types.Collection,
    lean_deg: float = 0.0,
) -> bpy.types.Object:
    """Build a framed, matted, glazed portrait facing +X on the west wall."""
    sy, sz = size_yz
    frame_w = min(0.075, min(sy, sz) * 0.065)
    mat_w = min(0.14, min(sy, sz) * 0.11)
    frame_d = 0.048

    root = make_root(name, c_art, location=location)
    if abs(lean_deg) > 1e-3:
        root.rotation_euler = Euler((0.0, math.radians(-lean_deg), 0.0), "XYZ")

    # 4 frame rails around perimeter
    make_box(f"{name}.frame_top", (frame_d, sy, frame_w), c_art, parent=root, location=(0, 0, sz * 0.5 - frame_w * 0.5), origin="CENTER", bevel=0.005, mat=frame_mat)
    make_box(f"{name}.frame_bot", (frame_d, sy, frame_w), c_art, parent=root, location=(0, 0, -sz * 0.5 + frame_w * 0.5), origin="CENTER", bevel=0.005, mat=frame_mat)
    make_box(f"{name}.frame_L", (frame_d, frame_w, sz - 2 * frame_w), c_art, parent=root, location=(0, -sy * 0.5 + frame_w * 0.5, 0), origin="CENTER", bevel=0.005, mat=frame_mat)
    make_box(f"{name}.frame_R", (frame_d, frame_w, sz - 2 * frame_w), c_art, parent=root, location=(0, sy * 0.5 - frame_w * 0.5, 0), origin="CENTER", bevel=0.005, mat=frame_mat)

    # Cream mat board behind glass
    make_box(f"{name}.mat", (0.012, sy - 1.6 * frame_w, sz - 1.6 * frame_w), c_art, parent=root, location=(-0.006, 0, 0), origin="CENTER", mat=mat_board)

    # Artwork plane with exact [0,1]x[0,1] planar UVs facing +X (U along +Y so left=-Y -> u=0, right=+Y -> u=1, bottom -> v=0, top -> v=1)
    ay = max(0.05, sy - 2 * (frame_w + mat_w))
    az = max(0.05, sz - 2 * (frame_w + mat_w))
    bm = bmesh.new()
    v0 = bm.verts.new((0.003, -ay * 0.5, -az * 0.5))
    v1 = bm.verts.new((0.003, ay * 0.5, -az * 0.5))
    v2 = bm.verts.new((0.003, ay * 0.5, az * 0.5))
    v3 = bm.verts.new((0.003, -ay * 0.5, az * 0.5))
    bm.faces.new((v0, v1, v2, v3))
    apply_planar_uv(bm, -ay * 0.5, ay * 0.5, -az * 0.5, az * 0.5, axis="X")
    finalize_bmesh(bm, f"{name}.artwork", c_art, parent=root, mat=art_mat, uv_scale=None)

    # Thin protective glazing pane
    make_box(f"{name}.glass", (0.003, sy - 1.7 * frame_w, sz - 1.7 * frame_w), c_art, parent=root, location=(0.015, 0, 0), origin="CENTER", mat=glass_mat)
    return root


def _build_statuette(
    location: tuple[float, float, float],
    c_art: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build a sculpted classical draped standing female statuette on plinth (~0.62m tall)."""
    marble = _m(mats, "statue_marble", clay_mat)
    root = make_root("Statuette", c_art, location=location, yaw_deg=-12.0)

    # Small stepped marble plinth (0.00..0.055)
    make_box("Statuette.plinth", (0.16, 0.16, 0.045), c_art, parent=root, bevel=0.004, mat=marble)

    # Lofted draped classical figure (height 0.045..0.62) with gentle S-curve contrapposto & drapery folds
    # Slices: (z, cx, cy, rx, ry, fold_amp, fold_freq)
    slices = [
        (0.045, 0.000, 0.000, 0.072, 0.082, 0.007, 10),
        (0.110, 0.002, -0.004, 0.068, 0.078, 0.008, 10),
        (0.190, 0.005, -0.008, 0.064, 0.074, 0.007, 9),
        (0.270, 0.008, -0.010, 0.060, 0.072, 0.006, 8),
        (0.335, 0.006, -0.006, 0.052, 0.065, 0.004, 7),  # hips
        (0.385, 0.002, 0.004, 0.038, 0.046, 0.002, 5),   # waist
        (0.440, 0.005, 0.012, 0.046, 0.058, 0.001, 4),   # torso/chest
        (0.485, 0.003, 0.015, 0.042, 0.064, 0.000, 0),   # shoulders
        (0.515, 0.004, 0.016, 0.022, 0.024, 0.000, 0),   # neck
        (0.545, 0.008, 0.018, 0.030, 0.032, 0.000, 0),   # lower head
        (0.585, 0.006, 0.016, 0.034, 0.036, 0.000, 0),   # crown
        (0.615, 0.002, 0.014, 0.018, 0.020, 0.000, 0),   # hair chignon
    ]
    bm = bmesh.new()
    segs = 28
    rings = []
    for z, cx, cy, rx, ry, fa, ff in slices:
        ring = []
        for s in range(segs):
            a = 2.0 * math.pi * s / segs
            fold = fa * math.sin(ff * a + z * 12.0) if ff > 0 else 0.0
            px = cx + (rx + fold) * math.cos(a)
            py = cy + (ry + fold) * math.sin(a)
            ring.append(bm.verts.new((px, py, z)))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segs):
            sn = (s + 1) % segs
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    finalize_bmesh(bm, "Statuette.body", c_art, parent=root, mat=marble, smooth=True, uv_scale=2.0)

    # Bent left arm resting on hip & subtle right arm draping down (matching P_portraits_statue.jpg!)
    arm_l = [(0.005, 0.062, 0.475), (0.022, 0.088, 0.415), (0.028, 0.062, 0.355), (0.015, 0.048, 0.340)]
    make_tube_along_points("Statuette.arm_L", arm_l, radius=0.016, radii=[0.018, 0.015, 0.013, 0.011], col=c_art, radial_segments=10, parent=root, mat=marble)
    arm_r = [(0.004, -0.058, 0.470), (0.016, -0.072, 0.400), (0.018, -0.056, 0.320)]
    make_tube_along_points("Statuette.arm_R", arm_r, radius=0.015, radii=[0.017, 0.014, 0.011], col=c_art, radial_segments=10, parent=root, mat=marble)


def build_ornament(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build complete detailed §4.3 rose window, large portraits, small west photos & statuette."""
    arch = layout["architecture"]
    fc = layout["fixed_centers"]
    seed = int(layout["seed"])
    c_art = cols["30_Window_Art"]
    c_rev = cols["90_Review"]

    frame_mat = _m(mats, "frame_dark", clay_mat)
    mat_board = _m(mats, "mat_cream", clay_mat)
    glass_mat = _m(mats, "picture_glass", clay_mat)

    # 1. Stained-glass eye-and-crescent rose window
    _build_stained_glass_window(arch, seed, c_art, c_rev, mats, clay_mat)

    # 2. Two large glazed portraits
    pu = _build_framed_portrait(
        "Portrait_Uniform",
        tuple(fc["portrait_uniform"]),
        (1.48, 1.62),
        _m(mats, "portrait_uniform", clay_mat),
        frame_mat,
        mat_board,
        glass_mat,
        c_art,
    )
    make_anchor_socket("uniform", pu, (0.0, 0.0, 0.0), c_rev)

    ps = _build_framed_portrait(
        "Portrait_Sepia",
        tuple(fc["portrait_sepia"]),
        (1.94, 1.50),
        _m(mats, "portrait_sepia", clay_mat),
        frame_mat,
        mat_board,
        glass_mat,
        c_art,
    )
    make_anchor_socket("sepia", ps, (0.0, 0.0, 0.0), c_rev)

    # 3. Four small leaned framed photos on west bookcase cornice (Z=1.90)
    small_specs = [
        ((0.34, 0.42), "small_photo_1"),
        ((0.36, 0.38), "small_photo_2"),
        ((0.32, 0.40), "small_photo_3"),
        ((0.38, 0.31), "small_photo_4"),
    ]
    for i, (py, ((sy, sz), mkey)) in enumerate(zip(arch["west_small_photo_y"], small_specs), start=1):
        _build_framed_portrait(
            f"West_SmallPhoto_{i}",
            (0.11, py, 1.90 + sz * 0.5),
            (sy, sz),
            _m(mats, mkey, clay_mat),
            frame_mat,
            mat_board,
            glass_mat,
            c_art,
            lean_deg=6.0,
        )

    # 4. Classical standing statuette on central west pier (Z=2.10)
    _build_statuette((0.20, arch["west_pier_y"][1], 2.10), c_art, mats, clay_mat)
