"""Detailed desk props, banker lamps, antique globe assembly, carved lecterns, illuminated manuscript, and vitrine contents."""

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
    link_obj,
    make_anchor_socket,
    make_box,
    make_cylinder,
    make_lathe,
    make_root,
    make_tube_along_points,
)


def _m(mats: dict[str, bpy.types.Material], key: str, fallback: bpy.types.Material) -> bpy.types.Material:
    return mats.get(key, fallback)


def build_blockout_props(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    clay_mat: bpy.types.Material,
) -> None:
    """Create blockout proxies for desk props, globe, and open manuscripts."""
    c_props = cols["70_Props"]
    c_rev = cols["90_Review"]
    fc = layout["fixed_centers"]

    for desk in layout["desks"]:
        did = desk["id"]
        desk_root = bpy.data.objects.get(did)
        top_z = 0.74 - 0.012
        for idx, (kind, lx, ly, lyaw) in enumerate(desk["props"]):
            if kind == "lamp":
                lroot = make_root(f"{did}.lamp", c_props, location=(lx, ly, top_z), yaw_deg=lyaw, parent=desk_root)
                make_cylinder(f"{did}.lamp.base", radius=0.075, height=0.03, col=c_props, segments=16, parent=lroot, mat=clay_mat)
                make_cylinder(f"{did}.lamp.stem", radius=0.01, height=0.24, col=c_props, segments=10, parent=lroot, mat=clay_mat)
                make_box(f"{did}.lamp.shade", (0.12, 0.24, 0.075), c_props, parent=lroot, location=(0.0, 0.0, 0.22), mat=clay_mat)
                if did == "R4":
                    make_anchor_socket("R4.lampBase", lroot, (0.0, 0.0, 0.01), c_rev)
            elif kind == "books":
                broot = make_root(f"{did}.books_{idx}", c_props, location=(lx, ly, top_z), yaw_deg=lyaw, parent=desk_root)
                make_box(f"{did}.books_{idx}.block", (0.55, 0.20, 0.24), c_props, parent=broot, mat=clay_mat)
            elif kind == "closed":
                broot = make_root(f"{did}.closed_{idx}", c_props, location=(lx, ly, top_z), yaw_deg=lyaw, parent=desk_root)
                make_box(f"{did}.closed_{idx}.vol", (0.19, 0.26, 0.038), c_props, parent=broot, mat=clay_mat)
            elif kind == "paper":
                proot = make_root(f"{did}.paper_{idx}", c_props, location=(lx, ly, top_z), yaw_deg=lyaw, parent=desk_root)
                make_box(f"{did}.paper_{idx}.sheet", (0.20, 0.27, 0.003), c_props, parent=proot, mat=clay_mat)

    gc = fc["globe_sphere"]
    g_item = next(f for f in layout["furniture"] if f["id"] == "G")
    g_top_z = float(g_item["size"][2])
    globe_root = make_root("Globe", c_props, location=(gc[0], gc[1], g_top_z))
    make_cylinder("Globe.plinth", radius=0.38, height=0.19, col=c_props, segments=8, parent=globe_root, mat=clay_mat)
    sphere_z = gc[2] - g_top_z
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20, radius=0.29, location=(0.0, 0.0, sphere_z))
    sph = bpy.context.active_object
    sph.name = "Globe.sphere"
    sph.parent = globe_root
    link_obj(sph, c_props)
    sph.data.materials.append(clay_mat)
    make_anchor_socket("globe.center", globe_root, (0.0, 0.0, sphere_z), c_rev)

    ob = fc["open_book_L2"]
    l2_item = next(f for f in layout["furniture"] if f["id"] == "L2")
    book_root = make_root("L2.open_book", c_props, location=ob, yaw_deg=float(l2_item["yaw"]))
    make_box("L2.open_book.spread", (0.49, 0.36, 0.03), c_props, parent=book_root, rotation_euler=(math.radians(58.0), 0.0, 0.0), origin="CENTER", mat=clay_mat)
    make_anchor_socket("L2.spread", book_root, (0.0, 0.0, 0.0), c_rev)


# ==============================================================================
# DETAILED PROPS (§5.1, §5.2, §5.3)
# ==============================================================================

def _build_banker_lamp(
    name: str,
    location: tuple[float, float, float],
    yaw_deg: float,
    parent: bpy.types.Object,
    col: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> bpy.types.Object:
    """Build detailed brass & glossy curved bottle-green banker's lamp (§5.1)."""
    root = make_root(name, col, location=location, yaw_deg=yaw_deg, parent=parent)
    brass = _m(mats, "brass", clay_mat)
    green = _m(mats, "banker_green", clay_mat)
    inner = _m(mats, "banker_inner", clay_mat)

    # 1. Stepped turned brass base + slender stem with decorative collar bulb (total stem ~0.275m, overall ~0.33m)
    base_prof = [
        (0.075, 0.000),
        (0.075, 0.010),
        (0.068, 0.016),
        (0.056, 0.024),
        (0.036, 0.032),
        (0.020, 0.044),
        (0.010, 0.062),
        (0.009, 0.135),
        (0.017, 0.152),  # turned stem bead
        (0.009, 0.168),
        (0.0085, 0.258),
        (0.015, 0.272),  # yoke hub
        (0.008, 0.282),
    ]
    make_lathe(f"{name}.base_stem", base_prof, col, segments=24, parent=root, mat=brass)

    # 2. Pivot yoke arms along local Y (±0.125m)
    yoke_pts = [
        (0.0, -0.128, 0.296),
        (0.0, -0.118, 0.274),
        (0.0, 0.0, 0.268),
        (0.0, 0.118, 0.274),
        (0.0, 0.128, 0.296),
    ]
    make_tube_along_points(f"{name}.yoke", yoke_pts, radius=0.0045, col=col, radial_segments=8, parent=root, mat=brass)

    # Tiny pull chain hanging on one side
    make_tube_along_points(f"{name}.chain", [(0.025, 0.03, 0.268), (0.030, 0.03, 0.190)], radius=0.0022, col=col, radial_segments=6, parent=root, mat=brass)
    make_cylinder(f"{name}.chain_fob", radius=0.005, height=0.014, col=col, segments=8, parent=root, location=(0.030, 0.03, 0.178), mat=brass)

    # 3. Glossy bottle-green curved glass hood shade (0.25m along local Y, radius ~0.068m)
    shade_len = 0.25
    r_out = 0.068
    r_in = 0.063
    arc_segs = 18
    a_start = math.radians(-20.0)
    a_end = math.radians(175.0)
    bm_g = bmesh.new()
    bm_w = bmesh.new()
    # Outer green shell
    v_s = []
    v_n = []
    for k in range(arc_segs + 1):
        a = a_start + (a_end - a_start) * (k / arc_segs)
        cx = r_out * math.cos(a)
        cz = 0.285 + r_out * math.sin(a) * 0.88
        v_s.append(bm_g.verts.new((cx, -shade_len * 0.5, cz)))
        v_n.append(bm_g.verts.new((cx, shade_len * 0.5, cz)))
    for k in range(arc_segs):
        bm_g.faces.new((v_s[k], v_n[k], v_n[k + 1], v_s[k + 1]))
    c_s = bm_g.verts.new((0.0, -shade_len * 0.5, 0.285))
    c_n = bm_g.verts.new((0.0, shade_len * 0.5, 0.285))
    for k in range(arc_segs):
        bm_g.faces.new((c_s, v_s[k + 1], v_s[k]))
        bm_g.faces.new((c_n, v_n[k], v_n[k + 1]))
    finalize_bmesh(bm_g, f"{name}.shade", col, parent=root, mat=green, smooth=True, uv_scale=2.0)

    # Pale reflective inner liner
    w_s, w_n = [], []
    for k in range(arc_segs + 1):
        a = a_start + (a_end - a_start) * (k / arc_segs)
        cx = r_in * math.cos(a)
        cz = 0.285 + r_in * math.sin(a) * 0.88
        w_s.append(bm_w.verts.new((cx, -shade_len * 0.49, cz)))
        w_n.append(bm_w.verts.new((cx, shade_len * 0.49, cz)))
    for k in range(arc_segs):
        bm_w.faces.new((w_s[k + 1], w_n[k + 1], w_n[k], w_s[k]))
    finalize_bmesh(bm_w, f"{name}.inner_liner", col, parent=root, mat=inner, smooth=True, uv_scale=2.0)

    return root


def _build_loose_paper(
    name: str,
    location: tuple[float, float, float],
    yaw_deg: float,
    parent: bpy.types.Object | None,
    col: bpy.types.Collection,
    mat: bpy.types.Material,
) -> None:
    """Create a 0.20 x 0.27 m loose cream page with a subtly lifted corner."""
    bm = bmesh.new()
    nx, ny = 6, 8
    sx, sy = 0.20, 0.27
    grid = []
    for iy in range(ny + 1):
        fy = iy / ny
        row = []
        for ix in range(nx + 1):
            fx = ix / nx
            px = (fx - 0.5) * sx
            py = (fy - 0.5) * sy
            # Subtle curl on one corner (fx>0.6, fy>0.6)
            curl = 0.007 * (max(0.0, fx - 0.55) ** 2 + max(0.0, fy - 0.55) ** 2)
            row.append(bm.verts.new((px, py, 0.0015 + curl)))
        grid.append(row)
    for iy in range(ny):
        for ix in range(nx):
            bm.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))
    apply_planar_uv(bm, -sx * 0.5, sx * 0.5, -sy * 0.5, sy * 0.5, axis="Z")
    finalize_bmesh(bm, name, col, parent=parent, location=location, rotation_euler=(0, 0, math.radians(yaw_deg)), mat=mat, smooth=True, uv_scale=None)


def _build_closed_book(
    name: str,
    location: tuple[float, float, float],
    yaw_deg: float,
    parent: bpy.types.Object | None,
    col: bpy.types.Collection,
    cover_mat: bpy.types.Material,
    paper_mat: bpy.types.Material,
) -> None:
    """Create a detailed closed lying book with overhanging covers, spine & cream page block."""
    root = make_root(name, col, location=location, yaw_deg=yaw_deg, parent=parent)
    make_box(f"{name}.bot_cover", (0.19, 0.26, 0.005), col, parent=root, bevel=0.001, mat=cover_mat)
    make_box(f"{name}.pages", (0.178, 0.248, 0.028), col, parent=root, location=(0.004, 0, 0.005), mat=paper_mat)
    make_box(f"{name}.top_cover", (0.19, 0.26, 0.005), col, parent=root, location=(0, 0, 0.033), bevel=0.001, mat=cover_mat)
    make_box(f"{name}.spine", (0.012, 0.26, 0.038), col, parent=root, location=(-0.091, 0, 0.0), bevel=0.003, mat=cover_mat)


def _build_desk_book_run(
    name: str,
    location: tuple[float, float, float],
    yaw_deg: float,
    parent: bpy.types.Object,
    col: bpy.types.Collection,
    seed: int,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Create an upright run of 12 distinct books with cream page tops & thin end bookends."""
    rng = asset_rng(seed, name)
    root = make_root(name, col, location=location, yaw_deg=yaw_deg, parent=parent)
    paper = _m(mats, "paper_cream", clay_mat)
    iron = _m(mats, "wrought_iron", clay_mat)
    book_mats = [_m(mats, f"book_{k}", clay_mat) for k in range(10)]

    total_w = 0.54
    x = -total_w * 0.5
    # Left & right thin metal bookends
    make_box(f"{name}.end_L", (0.006, 0.16, 0.18), col, parent=root, location=(x - 0.004, 0, 0), mat=iron)
    idx = 0
    while x < total_w * 0.5 - 0.025:
        thick = min(rng.uniform(0.032, 0.052), total_w * 0.5 - x)
        bh = rng.uniform(0.19, 0.26)
        bd = rng.uniform(0.16, 0.21)
        bmat = rng.choice(book_mats)
        cx = x + thick * 0.5
        # Covers + spine
        make_box(f"{name}.vol_{idx:02d}_cov", (thick, bd, bh), col, parent=root, location=(cx, 0, 0), bevel=0.002, mat=bmat)
        # Distinct pale cream page block visible from above in D!
        make_box(f"{name}.vol_{idx:02d}_pg", (thick - 0.008, bd - 0.012, bh - 0.004), col, parent=root, location=(cx, 0.002, 0.005), mat=paper)
        x += thick + 0.002
        idx += 1
    make_box(f"{name}.end_R", (0.006, 0.16, 0.18), col, parent=root, location=(x + 0.004, 0, 0), mat=iron)


def _build_globe_assembly(
    layout: dict[str, Any],
    col: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build antique terrestrial globe on carved octagonal wheel-panel plinth & 4 S-curved legs (§5.2)."""
    fc = layout["fixed_centers"]
    gc = fc["globe_sphere"]  # [7.56, -8.26, 1.54]
    g_item = next(f for f in layout["furniture"] if f["id"] == "G")
    g_top_z = float(g_item["size"][2])  # 0.72

    root = make_root("Globe", col, location=(gc[0], gc[1], g_top_z))
    sphere_z = gc[2] - g_top_z  # ~0.82 above console top
    make_anchor_socket("globe.center", root, (0.0, 0.0, sphere_z), c_rev)

    wood = _m(mats, "console_walnut", clay_mat)
    wood_dark = _m(mats, "walnut_dark", clay_mat)
    brass = _m(mats, "brass", clay_mat)
    globe_mat = _m(mats, "globe_map", clay_mat)

    # 1. Carved octagonal plinth sitting on console G (height 0.19m, diameter ~0.76m => r=0.38m)
    plinth_h = 0.19
    r_p = 0.38
    make_cylinder("Globe.plinth_bot", radius=r_p + 0.018, height=0.028, col=col, segments=8, parent=root, smooth=False, mat=wood_dark)
    make_cylinder("Globe.plinth_core", radius=r_p - 0.010, height=plinth_h - 0.052, col=col, segments=8, parent=root, location=(0, 0, 0.026), smooth=False, mat=wood_dark)
    make_cylinder("Globe.plinth_top", radius=r_p + 0.020, height=0.028, col=col, segments=8, parent=root, location=(0, 0, plinth_h - 0.028), smooth=False, mat=wood)

    # Recessed framed side panels with 8-spoke radial carved wheel inserts on every octagonal face!
    face_dist = (r_p - 0.010) * math.cos(math.pi / 8.0)
    face_w = 2.0 * (r_p - 0.010) * math.sin(math.pi / 8.0)
    for k in range(8):
        ang = (k + 0.5) * (math.pi / 4.0)
        ca, sa = math.cos(ang), math.sin(ang)
        pr = make_root(f"Globe.panel_{k}", col, location=(face_dist * ca, face_dist * sa, plinth_h * 0.5), yaw_deg=math.degrees(ang), parent=root)
        # Outer frame rails
        make_box(f"Globe.panel_{k}.frame_t", (0.016, face_w - 0.02, 0.016), col, parent=pr, location=(0.005, 0, 0.058), origin="CENTER", mat=wood)
        make_box(f"Globe.panel_{k}.frame_b", (0.016, face_w - 0.02, 0.016), col, parent=pr, location=(0.005, 0, -0.058), origin="CENTER", mat=wood)
        make_box(f"Globe.panel_{k}.frame_l", (0.016, 0.018, 0.13), col, parent=pr, location=(0.005, -(face_w * 0.5 - 0.016), 0), origin="CENTER", mat=wood)
        make_box(f"Globe.panel_{k}.frame_r", (0.016, 0.018, 0.13), col, parent=pr, location=(0.005, (face_w * 0.5 - 0.016), 0), origin="CENTER", mat=wood)
        # Carved circular wheel rim + 8 radial spokes!
        r_wh = 0.050
        ring_pts = [(0.009, r_wh * math.cos(2 * math.pi * s / 20), r_wh * math.sin(2 * math.pi * s / 20)) for s in range(20)]
        make_tube_along_points(f"Globe.panel_{k}.wheel_rim", ring_pts, radius=0.005, col=col, radial_segments=6, closed=True, parent=pr, mat=wood)
        for sp in range(4):
            sa_sp = sp * math.pi / 4.0
            make_tube_along_points(
                f"Globe.panel_{k}.spoke_{sp}",
                [(0.009, -r_wh * math.cos(sa_sp), -r_wh * math.sin(sa_sp)), (0.009, r_wh * math.cos(sa_sp), r_wh * math.sin(sa_sp))],
                radius=0.0038,
                col=col,
                radial_segments=5,
                parent=pr,
                mat=wood,
            )

    # 2. Horizontal dark wood horizon ring (outer radius 0.395m, inner 0.315m, at Z = sphere_z)
    bm_h = bmesh.new()
    segs = 64
    r_in, r_out = 0.315, 0.395
    hz0, hz1 = sphere_z - 0.018, sphere_z + 0.018
    in_b = [bm_h.verts.new((r_in * math.cos(2 * math.pi * s / segs), r_in * math.sin(2 * math.pi * s / segs), hz0)) for s in range(segs)]
    in_t = [bm_h.verts.new((r_in * math.cos(2 * math.pi * s / segs), r_in * math.sin(2 * math.pi * s / segs), hz1)) for s in range(segs)]
    out_b = [bm_h.verts.new((r_out * math.cos(2 * math.pi * s / segs), r_out * math.sin(2 * math.pi * s / segs), hz0)) for s in range(segs)]
    out_t = [bm_h.verts.new((r_out * math.cos(2 * math.pi * s / segs), r_out * math.sin(2 * math.pi * s / segs), hz1)) for s in range(segs)]
    for s in range(segs):
        sn = (s + 1) % segs
        bm_h.faces.new((in_t[s], out_t[s], out_t[sn], in_t[sn]))
        bm_h.faces.new((out_b[s], in_b[s], in_b[sn], out_b[sn]))
        bm_h.faces.new((out_b[s], out_b[sn], out_t[sn], out_t[s]))
        bm_h.faces.new((in_t[s], in_t[sn], in_b[sn], in_b[s]))
    finalize_bmesh(bm_h, "Globe.horizon_ring", col, parent=root, mat=wood, smooth=True, uv_scale=1.5)

    # 3. Four graceful S-curved cabriole wood supports from plinth top (Z=0.19) up to horizon ring (Z=sphere_z - 0.015)
    for k in range(4):
        ang = math.radians(45.0 + k * 90.0)
        ca, sa = math.cos(ang), math.sin(ang)
        s_pts = []
        radii = []
        for i in range(17):
            t = i / 16.0
            # Graceful S-curve leaving wide open air underneath the sphere
            rad = 0.28 + 0.095 * math.sin(t * math.pi * 1.15 - 0.25) + 0.065 * t
            z = plinth_h + t * (sphere_z - 0.015 - plinth_h)
            s_pts.append((rad * ca, rad * sa, z))
            radii.append(0.015 + 0.008 * math.sin(t * math.pi))
        make_tube_along_points(f"Globe.leg_{k}", s_pts, radius=0.018, radii=radii, col=col, radial_segments=10, parent=root, mat=wood)

    # 4. Slim tilted brass meridian ring (r=0.305m) + north/south pole pivot pins
    tilt = math.radians(22.0)
    rot_m = Matrix.Rotation(tilt, 3, "X") @ Matrix.Rotation(math.radians(-35.0), 3, "Z")
    m_pts = []
    for k in range(48):
        a = 2.0 * math.pi * k / 48
        p = rot_m @ Vector((0.0, 0.306 * math.cos(a), 0.306 * math.sin(a)))
        m_pts.append((p.x, p.y, sphere_z + p.z))
    make_tube_along_points("Globe.meridian_ring", m_pts, radius=0.008, col=col, radial_segments=8, closed=True, parent=root, mat=brass)
    # Pole axis pin passing through sphere
    p_n = rot_m @ Vector((0.0, 0.0, 0.335))
    p_s = rot_m @ Vector((0.0, 0.0, -0.315))
    make_tube_along_points("Globe.axis_pin", [(p_s.x, p_s.y, sphere_z + p_s.z), (p_n.x, p_n.y, sphere_z + p_n.z)], radius=0.006, col=col, radial_segments=8, parent=root, mat=brass)

    # 5. UV Sphere (radius 0.29m, 64x32, seam facing away from P!)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=0.29, location=(0.0, 0.0, sphere_z))
    sph = bpy.context.active_object
    sph.name = "Globe.sphere"
    sph.parent = root
    sph.rotation_euler = Euler((tilt, 0.0, math.radians(125.0)), "XYZ")
    link_obj(sph, col)
    for poly in sph.data.polygons:
        poly.use_smooth = True
    sph.data.materials.append(globe_mat)


def _build_lectern_and_manuscript(
    item: dict[str, Any],
    book_world_center: tuple[float, float, float] | None,
    col: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build ornate Baroque carved pedestal lectern (L1 or L2) + curled open illuminated manuscript (§5.2)."""
    fid = item["id"]
    xyz = Vector(item["xyz"])
    yaw = float(item["yaw"])
    sz = float(item["size"][2])
    root = make_root(fid, col, location=xyz, yaw_deg=yaw)

    wood = _m(mats, "lectern_wood", clay_mat)
    wood_dark = _m(mats, "walnut_dark", clay_mat)
    page_mat = _m(mats, "manuscript_pages", clay_mat)
    paper_edge = _m(mats, "paper_cream", clay_mat)
    cover_mat = _m(mats, "book_0", clay_mat)

    # 1. Turned scalloped base mound + bulbous carved Baroque urn + beaded collars + slender shaft + tiered fluted flaring capital!
    # Match P_lectern.jpg proportions (pedestal reaches Z=1.18m right under cradle)
    ped_prof = [
        (0.085, 0.000),  # central base foot
        (0.095, 0.045),
        (0.215, 0.095),  # wide scalloped dome base
        (0.190, 0.145),
        (0.115, 0.195),
        (0.175, 0.275),  # bulbous carved Baroque urn belly
        (0.165, 0.345),
        (0.110, 0.410),
        (0.068, 0.445),
        (0.105, 0.475),  # lower lobed collar ring
        (0.072, 0.505),
        (0.085, 0.525),  # upper beaded ring
        (0.042, 0.555),  # shaft start
        (0.038, 0.720),
        (0.044, 0.760),  # subtle mid-shaft swell
        (0.036, 0.915),  # shaft top
        (0.055, 0.940),
        (0.105, 0.975),  # lower fluted crown flare
        (0.098, 1.015),
        (0.070, 1.035),
        (0.072, 1.065),
        (0.082, 1.155),  # upper fluted flaring capital
        (0.110, 1.185),
        (0.095, 1.200),
    ]
    make_lathe(
        f"{fid}.pedestal",
        ped_prof,
        col,
        segments=48,
        parent=root,
        mat=wood,
        flutes=16,
        flute_depth=0.011,
        flute_z_range=(0.94, 1.185),
    )

    # 2. Three curved claw/tentacle outrigger legs at 120° arching from urn belly (Z=0.25) cleanly to floor (Z=0.0)!
    for k in range(3):
        ang = math.radians(30.0 + k * 120.0)
        ca, sa = math.cos(ang), math.sin(ang)
        leg_pts = []
        leg_r = []
        for i in range(15):
            t = i / 14.0
            # Arch outward then sweep down to resting claw foot at r=0.31, z=0.008
            r = 0.145 + 0.165 * (t ** 0.85) + 0.045 * math.sin(t * math.pi)
            z = 0.255 * (1.0 - t) ** 1.25 + 0.055 * math.sin(t * math.pi) + 0.008
            leg_pts.append((r * ca, r * sa, z))
            leg_r.append(0.024 * (1.0 - 0.45 * t))
        make_tube_along_points(f"{fid}.claw_{k}", leg_pts, radius=0.020, radii=leg_r, col=col, radial_segments=10, parent=root, mat=wood)

    # 3. Tilted wood cradle + real curled open illuminated manuscript!
    # If book_world_center is provided (L2), position cradle & book at exact fixed world center and join seamlessly to stem!
    if book_world_center is not None:
        bwc = Vector(book_world_center)
        # Convert world center into lectern root local space
        rot_inv = Matrix.Rotation(math.radians(-yaw), 3, "Z")
        local_book = rot_inv @ (bwc - xyz)
    else:
        local_book = Vector((0.0, 0.0, 1.33))

    # Support neck bracket linking pedestal top (0, 0, 1.19) to back of cradle board (well clear of manuscript gutter!)
    make_tube_along_points(
        f"{fid}.cradle_neck",
        [(0.0, 0.0, 1.15), (local_book.x * 0.5, local_book.y * 0.5 + 0.08, local_book.z - 0.14), (local_book.x, local_book.y + 0.11, local_book.z - 0.11)],
        radius=0.030,
        col=col,
        radial_segments=12,
        parent=root,
        mat=wood_dark,
    )

    # Cradle + Book sub-root at local_book, tilted 58 deg above horizontal (high edge away from reader at +Y, low edge facing -Y!)
    # Wait: verify facing direction of L2 (yaw=62°)!
    # With yaw=+62° around Z: local -Y rotated by +62° points toward (+sin 62°, -cos 62°) = (+0.88, -0.47),
    # which points directly toward camera P at (13.51, -9.73) AND camera W at (19.42, -21.91)!
    # Tilting around local +X by +58° tilts the top normal (0,0,1) toward (0, -sin 58°, +cos 58°) = (0, -0.85, +0.53) —
    # facing RIGHT AT BOTH P AND W! Let's verify: Ry(0) * Rx(+58°) * (0,0,1) = (0, -sin 58°, cos 58°)! YES!!
    book_root = make_root(f"{fid}.open_book", col, location=local_book, parent=root)
    book_root.rotation_euler = Euler((math.radians(58.0), 0.0, 0.0), "XYZ")
    if fid == "L2":
        make_anchor_socket("L2.spread", book_root, (0.0, 0.0, 0.0), c_rev)

    # Wooden cradle board behind book + bottom lip ledge
    make_box(f"{fid}.cradle_board", (0.50, 0.37, 0.022), col, parent=book_root, location=(0, 0, -0.040), origin="CENTER", bevel=0.004, mat=wood_dark)
    make_box(f"{fid}.cradle_lip", (0.52, 0.032, 0.068), col, parent=book_root, location=(0, -0.185, -0.008), origin="CENTER", bevel=0.004, mat=wood_dark)

    # Thick leather cover boards + stacked cream page blocks
    bw, bh = 0.46, 0.34
    make_box(f"{fid}.book_cover_L", (bw * 0.50, bh, 0.007), col, parent=book_root, location=(-bw * 0.255, 0, -0.024), origin="CENTER", mat=cover_mat)
    make_box(f"{fid}.book_cover_R", (bw * 0.50, bh, 0.007), col, parent=book_root, location=(bw * 0.255, 0, -0.024), origin="CENTER", mat=cover_mat)
    make_box(f"{fid}.page_block_L", (bw * 0.47, bh - 0.018, 0.022), col, parent=book_root, location=(-bw * 0.245, 0, -0.009), origin="CENTER", mat=paper_edge)
    make_box(f"{fid}.page_block_R", (bw * 0.47, bh - 0.018, 0.022), col, parent=book_root, location=(bw * 0.245, 0, -0.009), origin="CENTER", mat=paper_edge)

    # Real 3D smoothly curled open parchment spread with recessed center gutter!
    bm_p = bmesh.new()
    nx_p, ny_p = 28, 12
    grid = []
    for iy in range(ny_p + 1):
        fy = iy / ny_p  # 0 (bottom) -> 1 (top)
        py = (fy - 0.5) * (bh - 0.020)
        row = []
        for ix in range(nx_p + 1):
            fx = ix / nx_p  # 0 (left edge) -> 0.5 (gutter) -> 1 (right edge)
            px = (fx - 0.5) * (bw - 0.020)
            # Distance from center gutter in [0, 1]
            d_gut = abs(fx - 0.5) * 2.0
            # Classic open-book page arch: dips at gutter (z=-0.002), arches up nicely (+0.022), relaxes toward outer margin (+0.008)
            arch = 0.024 * math.sin(math.pi * (d_gut ** 0.72)) + 0.007 * d_gut
            # Gentle page tip ripple at upper corners
            tip = 0.005 * (d_gut ** 2) * (fy ** 2)
            row.append(bm_p.verts.new((px, py, 0.002 + arch + tip)))
        grid.append(row)
    for iy in range(ny_p):
        for ix in range(nx_p):
            bm_p.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))

    uv_layer = bm_p.loops.layers.uv.verify()
    for iy in range(ny_p):
        for ix in range(nx_p):
            pass
    for face in bm_p.faces:
        for loop in face.loops:
            co = loop.vert.co
            u = (co.x / (bw - 0.020)) + 0.5
            v = (co.y / (bh - 0.020)) + 0.5
            loop[uv_layer].uv = (u, v)

    finalize_bmesh(bm_p, f"{fid}.manuscript_spread", col, parent=book_root, mat=page_mat, smooth=True, uv_scale=None)


def _build_vitrine_contents(
    col: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Populate V1, V2, V3 velvet beds with distinct antique instruments, books, documents & coins (§5.3)."""
    brass = _m(mats, "brass", clay_mat)
    iron = _m(mats, "wrought_iron", clay_mat)
    paper = _m(mats, "paper_cream", clay_mat)
    book_a = _m(mats, "book_0", clay_mat)
    book_b = _m(mats, "book_2", clay_mat)

    # Sloped velvet bed height on +X side: at local x in [0.05..0.35], z(x) = 0.955 - (x / 0.383) * 0.15
    slope_ang = math.atan2(0.15, 0.383)

    def place_on_bed(v_root: bpy.types.Object, side: float, lx: float, ly: float) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
        z = 0.955 - (abs(lx) / 0.383) * 0.15 + 0.005
        return ((side * abs(lx), ly, z), (0.0, side * slope_ang, 0.0))

    # V1: two small volumes, pale card, slim black-and-gold instrument
    v1 = bpy.data.objects.get("V1")
    if v1 is not None:
        p, r = place_on_bed(v1, 1.0, 0.17, -0.42)
        make_box("V1.item_book1", (0.12, 0.17, 0.026), col, parent=v1, location=p, rotation_euler=r, mat=book_a)
        p, r = place_on_bed(v1, 1.0, 0.17, -0.14)
        make_box("V1.item_card", (0.14, 0.19, 0.004), col, parent=v1, location=p, rotation_euler=r, mat=paper)
        p, r = place_on_bed(v1, 1.0, 0.18, 0.25)
        make_cylinder("V1.item_inst", radius=0.013, height=0.38, col=col, segments=12, parent=v1, location=p, rotation_euler=(math.pi * 0.5, 0, 0), origin="CENTER", mat=iron)
        make_cylinder("V1.item_inst_band", radius=0.015, height=0.05, col=col, segments=12, parent=v1, location=(p[0], p[1] + 0.12, p[2]), rotation_euler=(math.pi * 0.5, 0, 0), origin="CENTER", mat=brass)

    # V2: pale document, T-tool, round brass dish/compass, small book
    v2 = bpy.data.objects.get("V2")
    if v2 is not None:
        p, r = place_on_bed(v2, 1.0, 0.17, -0.46)
        make_box("V2.item_doc", (0.15, 0.22, 0.004), col, parent=v2, location=p, rotation_euler=r, mat=paper)
        p, r = place_on_bed(v2, 1.0, 0.17, -0.14)
        make_box("V2.item_tool_shaft", (0.025, 0.20, 0.016), col, parent=v2, location=p, rotation_euler=r, mat=iron)
        make_box("V2.item_tool_head", (0.12, 0.028, 0.018), col, parent=v2, location=(p[0], p[1] + 0.08, p[2]), rotation_euler=r, mat=iron)
        p, r = place_on_bed(v2, 1.0, 0.16, 0.14)
        make_cylinder("V2.item_brass_dish", radius=0.048, height=0.016, col=col, segments=20, parent=v2, location=p, rotation_euler=r, mat=brass)
        p, r = place_on_bed(v2, 1.0, 0.17, 0.44)
        make_box("V2.item_book", (0.13, 0.18, 0.026), col, parent=v2, location=p, rotation_euler=r, mat=book_b)

    # V3 (Hero in D_lectern_vitrine.jpg!): long black-and-gold spyglass/telescope, mallet, leather book & gold coins!
    v3 = bpy.data.objects.get("V3")
    if v3 is not None:
        # Long black-and-gold telescope/spyglass on right (+Y) side of +X slope
        p, r = place_on_bed(v3, 1.0, 0.17, 0.24)
        make_cylinder("V3.spyglass_body", radius=0.019, radius_top=0.013, height=0.48, col=col, segments=18, parent=v3, location=p, rotation_euler=(math.pi * 0.5, 0, 0.06), origin="CENTER", mat=iron)
        for off_y, rad in ((-0.20, 0.021), (-0.04, 0.019), (0.11, 0.016), (0.23, 0.014)):
            make_cylinder(f"V3.spyglass_ring_{off_y:+.2f}", radius=rad, height=0.024, col=col, segments=18, parent=v3, location=(p[0], p[1] + off_y, p[2]), rotation_euler=(math.pi * 0.5, 0, 0.06), origin="CENTER", mat=brass)
        # Gold coin/medallion beside spyglass
        p, r = place_on_bed(v3, 1.0, 0.24, 0.34)
        make_cylinder("V3.coin", radius=0.024, height=0.005, col=col, segments=16, parent=v3, location=p, rotation_euler=r, mat=brass)
        # Small dark leather notebook in middle
        p, r = place_on_bed(v3, 1.0, 0.18, -0.18)
        make_box("V3.book", (0.13, 0.17, 0.026), col, parent=v3, location=p, rotation_euler=r, mat=book_a)
        # Dark antique mallet/hammer on left (-Y) side
        p, r = place_on_bed(v3, 1.0, 0.18, -0.45)
        make_cylinder("V3.mallet_handle", radius=0.010, height=0.22, col=col, segments=10, parent=v3, location=p, rotation_euler=(0, math.pi * 0.5 + slope_ang, 0), origin="CENTER", mat=iron)
        make_cylinder("V3.mallet_head", radius=0.020, height=0.095, col=col, segments=12, parent=v3, location=(p[0] - 0.09, p[1], p[2] + 0.035), rotation_euler=(math.pi * 0.5, 0, 0), origin="CENTER", mat=iron)


def build_props(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build all detailed §5 props: banker lamps, desk books/pages, console props, globe, lecterns & vitrine items."""
    seed = int(layout["seed"])
    c_props = cols["70_Props"]
    c_read = cols["50_Reading"]
    c_rev = cols["90_Review"]
    fc = layout["fixed_centers"]

    paper_mat = _m(mats, "paper_cream", clay_mat)
    closed_mat = _m(mats, "book_0", clay_mat)

    # 1. Desk props (5 banker lamps, 2 upright book runs, 3 closed books, 2 loose pages)
    for desk in layout["desks"]:
        did = desk["id"]
        desk_root = bpy.data.objects.get(did)
        top_z = 0.74 - 0.012
        for idx, (kind, lx, ly, lyaw) in enumerate(desk["props"]):
            if kind == "lamp":
                lroot = _build_banker_lamp(f"{did}.lamp", (lx, ly, top_z), lyaw, desk_root, c_props, mats, clay_mat)
                if did == "R4":
                    make_anchor_socket("R4.lampBase", lroot, (0.0, 0.0, 0.01), c_rev)
            elif kind == "books":
                _build_desk_book_run(f"{did}.books_{idx}", (lx, ly, top_z), lyaw, desk_root, c_props, seed + idx * 17, mats, clay_mat)
            elif kind == "closed":
                _build_closed_book(f"{did}.closed_{idx}", (lx, ly, top_z), lyaw, desk_root, c_props, closed_mat, paper_mat)
            elif kind == "paper":
                _build_loose_paper(f"{did}.paper_{idx}", (lx, ly, top_z), lyaw, desk_root, c_props, paper_mat)

    # 2. Console G loose sheet near (8.18, -7.92) & closed brown book near (8.60, -8.20)
    g_item = next(f for f in layout["furniture"] if f["id"] == "G")
    g_top_z = float(g_item["size"][2])
    _build_loose_paper("G.loose_sheet", (8.18, -7.92, g_top_z), -18.0, None, c_props, paper_mat)
    _build_closed_book("G.closed_book", (8.60, -8.20, g_top_z), 12.0, None, c_props, closed_mat, paper_mat)

    # 3. Antique Terrestrial Globe assembly
    _build_globe_assembly(layout, c_props, c_rev, mats, clay_mat)

    # 4. Ornate Lecterns L1 & L2 with illuminated open manuscripts
    for item in layout["furniture"]:
        if item["kind"] == "lectern":
            bwc = tuple(fc["open_book_L2"]) if item["id"] == "L2" else None
            _build_lectern_and_manuscript(item, bwc, c_read, c_rev, mats, clay_mat)

    # 5. Vitrine display artifacts
    _build_vitrine_contents(c_props, mats, clay_mat)
