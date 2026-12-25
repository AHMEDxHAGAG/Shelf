"""Detailed rugs, desks, Windsor chairs, console, diamond-tufted Chesterfield sofa, wing chairs, tables, vitrines, and step stools."""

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
    build_lathe_mesh,
    finalize_bmesh,
    link_instance,
    make_anchor_socket,
    make_box,
    make_cylinder,
    make_lathe,
    make_root,
    make_tube_along_points,
)


def _m(mats: dict[str, bpy.types.Material], key: str, fallback: bpy.types.Material) -> bpy.types.Material:
    return mats.get(key, fallback)


def build_blockout_textiles(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    clay_mat: bpy.types.Material,
) -> None:
    """Create thin slab proxies for all six rugs/runners with corner anchors."""
    c_tex = cols["40_Textiles"]
    c_rev = cols["90_Review"]

    for rug in layout["rugs"]:
        rid = rug["id"]
        x, y = rug["xy"]
        sx, sy = rug["size"]
        yaw = float(rug["yaw"])
        root = make_root(rid, c_tex, location=(x, y, 0.001), yaw_deg=yaw)
        if rug["design"] == "round":
            make_cylinder(f"{rid}.slab", radius=sx * 0.5, height=0.011, col=c_tex, segments=64, parent=root, mat=clay_mat)
        else:
            make_box(f"{rid}.slab", (sx, sy, 0.011), c_tex, parent=root, origin="BOTTOM", mat=clay_mat)

        if rid == "A":
            make_anchor_socket("A.SE", root, (sx * 0.5, -sy * 0.5, 0.011), c_rev)
        elif rid == "B":
            make_anchor_socket("B.SW", root, (-sx * 0.5, -sy * 0.5, 0.011), c_rev)
        elif rid == "C":
            make_anchor_socket("C.NE", root, (sx * 0.5, sy * 0.5, 0.011), c_rev)


def build_blockout_furniture(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    clay_mat: bpy.types.Material,
) -> None:
    """Create accurate bounding envelopes for desks, chairs, and all lounge/display furniture."""
    c_read = cols["50_Reading"]
    c_lounge = cols["60_Lounge"]
    c_rev = cols["90_Review"]

    for desk in layout["desks"]:
        did = desk["id"]
        x, y = desk["xy"]
        yaw = float(desk["yaw"])
        root = make_root(did, c_read, location=(x, y, 0.012), yaw_deg=yaw)
        desk_h = 0.74 - 0.012
        make_box(f"{did}.top", (0.73, 1.43, 0.032), c_read, parent=root, location=(0.0, 0.0, desk_h - 0.032), mat=clay_mat)
        for lx in (-0.29, 0.29):
            for ly in (-0.64, 0.64):
                make_box(f"{did}.leg_{lx:+.2f}_{ly:+.2f}", (0.045, 0.045, desk_h - 0.032), c_read, parent=root, location=(lx, ly, 0.0), mat=clay_mat)
        for side, cx, cyaw in (("L", -0.52, 90.0), ("R", 0.52, -90.0)):
            ch_root = make_root(f"{did}.chair_{side}", c_read, location=(cx, 0.0, 0.0), yaw_deg=cyaw, parent=root)
            make_box(f"{did}.chair_{side}.seat", (0.41, 0.40, 0.43), c_read, parent=ch_root, mat=clay_mat)
            make_box(f"{did}.chair_{side}.back", (0.41, 0.05, 0.43), c_read, parent=ch_root, location=(0.0, 0.18, 0.43), mat=clay_mat)

    for item in layout["furniture"]:
        fid = item["id"]
        kind = item["kind"]
        xyz = item["xyz"]
        sx, sy, sz = item["size"]
        yaw = float(item["yaw"])
        col = c_read if kind in ("lectern", "steps") else c_lounge
        root = make_root(fid, col, location=xyz, yaw_deg=yaw)

        if kind == "console":
            make_box(f"{fid}.top", (sx, sy, 0.045), col, parent=root, location=(0.0, 0.0, sz - 0.045), mat=clay_mat)
            for lx in (-sx * 0.45, sx * 0.45):
                for ly in (-sy * 0.43, sy * 0.43):
                    make_box(f"{fid}.leg_{lx:+.2f}_{ly:+.2f}", (0.055, 0.055, sz - 0.045), col, parent=root, location=(lx, ly, 0.0), mat=clay_mat)
            make_anchor_socket("G.SE", root, (sx * 0.5, -sy * 0.5, sz), c_rev)
            make_anchor_socket("G.NE", root, (sx * 0.5, sy * 0.5, sz), c_rev)
            make_anchor_socket("G.SW", root, (-sx * 0.5, -sy * 0.5, sz), c_rev)
        elif kind == "sofa":
            make_box(f"{fid}.envelope", (sx, sy, sz), col, parent=root, mat=clay_mat)
            make_anchor_socket("S.rightFoot", root, (1.04, -sy * 0.5, 0.0), c_rev)
        elif kind == "vitrine":
            make_box(f"{fid}.base", (sx, sy, 0.80), col, parent=root, mat=clay_mat)
            make_box(f"{fid}.hood", (sx * 0.96, sy * 0.96, sz - 0.80), col, parent=root, location=(0.0, 0.0, 0.80), mat=clay_mat)
            if fid == "V3":
                make_anchor_socket("V3.SE", root, (sx * 0.5, -sy * 0.5, 0.0), c_rev)
        elif kind == "lectern":
            make_cylinder(f"{fid}.pedestal", radius=0.08, height=sz - 0.25, col=col, segments=16, parent=root, mat=clay_mat)
            make_cylinder(f"{fid}.base", radius=0.26, height=0.22, col=col, segments=16, parent=root, mat=clay_mat)
        else:
            make_box(f"{fid}.envelope", (sx, sy, sz), col, parent=root, mat=clay_mat)


# ==============================================================================
# DETAILED TEXTILES (§6)
# ==============================================================================

def build_textiles(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build detailed bevelled woven rugs A, B, C, D4 (with fringe) and runners W1, N1."""
    c_tex = cols["40_Textiles"]
    c_rev = cols["90_Review"]
    seed = int(layout["seed"])
    fringe_mat = _m(mats, "rug_fringe", clay_mat)

    for rug in layout["rugs"]:
        rid = rug["id"]
        x, y = rug["xy"]
        sx, sy = rug["size"]
        yaw = float(rug["yaw"])
        design = rug["design"]

        # Slight Z offset between N1 and W1 if they approach each other to prevent any z-fighting
        base_z = 0.0015 if rid == "N1" else 0.001
        thick = 0.0105 if rid != "N1" else 0.010
        root = make_root(rid, c_tex, location=(x, y, base_z), yaw_deg=yaw)

        mat_key = f"rug_{rid}" if rid in ("A", "B", "C", "D4") else "runner_burgundy"
        rmat = _m(mats, mat_key, clay_mat)
        rng = asset_rng(seed, f"rug_{rid}")

        if design == "round":
            # Circular rug D4 with softly bevelled edge + radial cream fringe!
            rad = sx * 0.5 - 0.14  # reserve 0.14m outer ring for radial fringe
            bm = bmesh.new()
            segs = 96
            rings_r = [0.001, rad * 0.35, rad * 0.70, rad - 0.025, rad]
            rings_z = [thick, thick, thick, thick, 0.002]
            ring_verts = []
            for rr, zz in zip(rings_r, rings_z):
                row = []
                for s in range(segs):
                    a = 2.0 * math.pi * s / segs
                    dz = rng.uniform(-0.0008, 0.0008) if rr < rad - 0.02 else 0.0
                    row.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), zz + dz)))
                ring_verts.append(row)
            for i in range(len(rings_r) - 1):
                r0, r1 = ring_verts[i], ring_verts[i + 1]
                for s in range(segs):
                    sn = (s + 1) % segs
                    bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            # Bottom ring
            bot = [bm.verts.new((rad * math.cos(2 * math.pi * s / segs), rad * math.sin(2 * math.pi * s / segs), 0.0)) for s in range(segs)]
            for s in range(segs):
                sn = (s + 1) % segs
                bm.faces.new((bot[s], bot[sn], ring_verts[-1][sn], ring_verts[-1][s]))
            apply_planar_uv(bm, -rad, rad, -rad, rad, axis="Z")
            finalize_bmesh(bm, f"{rid}.pile", c_tex, parent=root, mat=rmat, smooth=True, uv_scale=None)

            # Radial cream fringe tufts around full circumference
            bm_f = bmesh.new()
            n_tufts = 260
            for k in range(n_tufts):
                a = 2.0 * math.pi * k / n_tufts
                da = rng.uniform(-0.006, 0.006)
                fl = rng.uniform(0.11, 0.145)
                fw = 0.008
                ca, sa = math.cos(a + da), math.sin(a + da)
                ny, nx = ca, -sa
                p0 = (rad * ca, rad * sa, 0.003)
                p1 = ((rad + fl) * ca, (rad + fl) * sa, 0.0015)
                v0 = bm_f.verts.new((p0[0] + nx * fw, p0[1] + ny * fw, p0[2]))
                v1 = bm_f.verts.new((p0[0] - nx * fw, p0[1] - ny * fw, p0[2]))
                v2 = bm_f.verts.new((p1[0] - nx * fw * 0.7, p1[1] - ny * fw * 0.7, p1[2]))
                v3 = bm_f.verts.new((p1[0] + nx * fw * 0.7, p1[1] + ny * fw * 0.7, p1[2]))
                bm_f.faces.new((v0, v1, v2, v3))
            finalize_bmesh(bm_f, f"{rid}.fringe", c_tex, parent=root, mat=fringe_mat, uv_scale=2.0)
        else:
            # Rectangular bevelled rug with gentle pile variation
            bm = bmesh.new()
            nx_div = max(8, int(sx * 4))
            ny_div = max(8, int(sy * 4))
            hx, hy = sx * 0.5, sy * 0.5
            # Build top grid
            grid = []
            for iy in range(ny_div + 1):
                fy = iy / ny_div
                py = -hy + fy * sy
                row = []
                for ix in range(nx_div + 1):
                    fx = ix / nx_div
                    px = -hx + fx * sx
                    edge = (ix == 0 or ix == nx_div or iy == 0 or iy == ny_div)
                    zz = 0.003 if edge else (thick + rng.uniform(-0.0012, 0.0012))
                    row.append(bm.verts.new((px, py, zz)))
                grid.append(row)
            for iy in range(ny_div):
                for ix in range(nx_div):
                    bm.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))

            # Perimeter skirt down to Z=0
            perim_top = (
                [grid[0][ix] for ix in range(nx_div)]
                + [grid[iy][nx_div] for iy in range(ny_div)]
                + [grid[ny_div][ix] for ix in range(nx_div, 0, -1)]
                + [grid[iy][0] for iy in range(ny_div, 0, -1)]
            )
            perim_bot = [bm.verts.new((v.co.x, v.co.y, 0.0)) for v in perim_top]
            m = len(perim_top)
            for k in range(m):
                kn = (k + 1) % m
                bm.faces.new((perim_bot[k], perim_bot[kn], perim_top[kn], perim_top[k]))

            apply_planar_uv(bm, -hx, hx, -hy, hy, axis="Z")
            finalize_bmesh(bm, f"{rid}.pile", c_tex, parent=root, mat=rmat, smooth=True, uv_scale=None)

            # Fine pale fringe along the short ends of Rug C (visible in D_sofa_globe.jpg!)
            if rid == "C":
                bm_f = bmesh.new()
                n_t = 130
                for side in (-1.0, 1.0):
                    for k in range(n_t):
                        fy = -hy + (k + 0.5) * (sy / n_t)
                        fl = rng.uniform(0.055, 0.075)
                        fw = 0.008
                        x0 = side * hx
                        x1 = side * (hx + fl)
                        v0 = bm_f.verts.new((x0, fy - fw, 0.003))
                        v1 = bm_f.verts.new((x0, fy + fw, 0.003))
                        v2 = bm_f.verts.new((x1, fy + fw * 0.7, 0.001))
                        v3 = bm_f.verts.new((x1, fy - fw * 0.7, 0.001))
                        if side > 0:
                            bm_f.faces.new((v0, v1, v2, v3))
                        else:
                            bm_f.faces.new((v3, v2, v1, v0))
                finalize_bmesh(bm_f, f"{rid}.fringe", c_tex, parent=root, mat=fringe_mat, uv_scale=2.0)

        if rid == "A":
            make_anchor_socket("A.SE", root, (sx * 0.5, -sy * 0.5, thick), c_rev)
        elif rid == "B":
            make_anchor_socket("B.SW", root, (-sx * 0.5, -sy * 0.5, thick), c_rev)
        elif rid == "C":
            make_anchor_socket("C.NE", root, (sx * 0.5, sy * 0.5, thick), c_rev)


# ==============================================================================
# DETAILED FURNITURE (§5.1, §5.2, §5.3)
# ==============================================================================

def _build_desk_leg_mesh(height: float) -> bpy.types.Mesh:
    """Turned writing table leg with two bulbs, narrow rings, and lower taper."""
    h = height
    profile = [
        (0.015, 0.0),
        (0.018, 0.025),
        (0.014, 0.040),
        (0.023, 0.24),
        (0.029, 0.30),  # lower bulb
        (0.022, 0.35),
        (0.026, 0.37),  # narrow ring
        (0.020, 0.39),
        (0.031, 0.47),  # upper bulb
        (0.024, 0.54),
        (0.028, 0.56),  # collar ring
        (0.028, h),     # square-ish top block
    ]
    return build_lathe_mesh("Mesh_DeskLeg", profile, segments=20, uv_scale=2.0)


def _build_windsor_chair_mesh() -> bpy.types.Mesh:
    """Build one detailed dark Windsor-style chair mesh (scooped seat, splayed legs, H-stretchers, 7 curved spindles, bowed top rail)."""
    bm = bmesh.new()

    def add_seg_tube(pts: list[Vector], r: float, segs: int = 8) -> None:
        for i in range(len(pts) - 1):
            p0, p1 = pts[i], pts[i + 1]
            v = p1 - p0
            if v.length < 1e-6:
                continue
            t = v.normalized()
            ref = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
            n = t.cross(ref).normalized()
            b = t.cross(n).normalized()
            r0 = [bm.verts.new(p0 + (n * math.cos(2 * math.pi * k / segs) + b * math.sin(2 * math.pi * k / segs)) * r) for k in range(segs)]
            r1 = [bm.verts.new(p1 + (n * math.cos(2 * math.pi * k / segs) + b * math.sin(2 * math.pi * k / segs)) * r) for k in range(segs)]
            for k in range(segs):
                kn = (k + 1) % segs
                bm.faces.new((r0[k], r0[kn], r1[kn], r1[k]))

    # 1. Scooped wooden saddle seat (0.41 x 0.40 m, top at Z=0.43)
    seat_h = 0.43
    res = bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.transform(bm, matrix=Matrix.Translation((0.0, 0.0, seat_h - 0.016)) @ Matrix.Diagonal((0.41, 0.40, 0.032, 1.0)), verts=res["verts"])
    bmesh.ops.bevel(bm, geom=list({e for v in res["verts"] for e in v.link_edges}), offset=0.012, segments=2, affect="EDGES", clamp_overlap=True)

    # 2. Four splayed turned legs (front legs at -Y, back legs at +Y; chair faces -Y)
    legs = [
        (Vector((-0.155, -0.145, seat_h - 0.025)), Vector((-0.195, -0.185, 0.0))),
        (Vector((0.155, -0.145, seat_h - 0.025)), Vector((0.195, -0.185, 0.0))),
        (Vector((-0.155, 0.145, seat_h - 0.025)), Vector((-0.190, 0.190, 0.0))),
        (Vector((0.155, 0.145, seat_h - 0.025)), Vector((0.190, 0.190, 0.0))),
    ]
    for p_top, p_bot in legs:
        add_seg_tube([p_bot, p_top], 0.014, segs=8)

    # Low H-stretchers at Z=0.14
    def lerp(a: Vector, b: Vector, t: float) -> Vector:
        return a.lerp(b, t)

    t_st = 0.34
    fl = lerp(legs[0][1], legs[0][0], t_st)
    fr = lerp(legs[1][1], legs[1][0], t_st)
    bl = lerp(legs[2][1], legs[2][0], t_st)
    br = lerp(legs[3][1], legs[3][0], t_st)
    add_seg_tube([fl, bl], 0.009, segs=6)
    add_seg_tube([fr, br], 0.009, segs=6)
    add_seg_tube([fl.lerp(bl, 0.5), fr.lerp(br, 0.5)], 0.009, segs=6)

    # 3. Bowed steam-bent continuous hoop top rail reaching Z=0.86
    hoop_pts = []
    n_hoop = 25
    for k in range(n_hoop):
        u = k / (n_hoop - 1)  # 0 (left side of seat) -> 0.5 (top center) -> 1 (right side of seat)
        ang = math.pi * (1.0 - u)  # pi -> 0
        hx = 0.205 * math.cos(ang) * (1.0 + 0.08 * math.sin(ang))
        hz = seat_h + 0.43 * (math.sin(ang) ** 0.72)
        # Recline slightly backward (+Y) toward the top
        hy = 0.10 + 0.125 * math.sin(ang) + 0.03 * (1.0 - math.cos(2 * ang)) * 0.5
        hoop_pts.append(Vector((hx, hy, hz)))
    add_seg_tube(hoop_pts, 0.0125, segs=8)

    # 4. Seven fine curved vertical spindles fanning from seat rear to hoop
    for s_idx in range(7):
        frac = (s_idx + 1) / 8.0
        # Corresponding point on hoop
        u = 0.15 + 0.70 * frac
        ang = math.pi * (1.0 - u)
        tx = 0.205 * math.cos(ang) * (1.0 + 0.08 * math.sin(ang))
        tz = seat_h + 0.43 * (math.sin(ang) ** 0.72)
        ty = 0.10 + 0.125 * math.sin(ang) + 0.03 * (1.0 - math.cos(2 * ang)) * 0.5

        bx = -0.14 + 0.28 * frac
        by = 0.145 + 0.03 * math.sin(math.pi * frac)
        bz = seat_h

        mid = Vector((0.5 * (bx + tx), 0.5 * (by + ty) + 0.015, 0.5 * (bz + tz)))
        add_seg_tube([Vector((bx, by, bz)), mid, Vector((tx, ty, tz))], 0.0055, segs=6)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    apply_box_uv(bm, scale=2.0)
    mesh = bpy.data.meshes.new("Mesh_WindsorChair")
    bm.to_mesh(mesh)
    bm.free()
    vals = [True] * len(mesh.polygons)
    if vals:
        mesh.polygons.foreach_set("use_smooth", vals)
    mesh.update()
    return mesh


def _build_chesterfield_sofa(
    item: dict[str, Any],
    col: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build deeply diamond-tufted 3-cushion cognac Chesterfield sofa S (§5.3)."""
    fid = item["id"]
    sx, sy, sz = item["size"]  # 2.37, 1.05, 0.93
    root = make_root(fid, col, location=item["xyz"], yaw_deg=float(item["yaw"]))
    make_anchor_socket("S.rightFoot", root, (1.04, -sy * 0.5, 0.0), c_rev)

    leather = _m(mats, "sofa_leather", clay_mat)
    seat_leather = _m(mats, "sofa_seat_leather", leather)
    leather_dark = _m(mats, "sofa_leather_dark", clay_mat)
    wood = _m(mats, "walnut_dark", clay_mat)
    brass = _m(mats, "brass", clay_mat)

    # 1. Four short turned wooden feet with brass casters (Z=0..0.075)
    for fx in (-1.04, 1.04):
        for fy in (-0.42, 0.40):
            make_cylinder(f"{fid}.foot_{fx:+.2f}_{fy:+.2f}", radius=0.022, radius_top=0.036, height=0.065, col=col, segments=12, parent=root, location=(fx, fy, 0.015), mat=wood)
            make_cylinder(f"{fid}.caster_{fx:+.2f}_{fy:+.2f}", radius=0.016, height=0.018, col=col, segments=10, parent=root, location=(fx, fy, 0.0), mat=brass)

    # 2. Recessed front apron & solid base deck (Z=0.075..0.28), tucked cleanly inside U-arms
    make_box(f"{fid}.base_box", (sx - 0.34, sy - 0.22, 0.21), col, parent=root, location=(0.0, -0.02, 0.075), bevel=0.018, bevel_segments=3, mat=leather, smooth=True)
    # Front apron piping rails + recessed button row (10 buttons along front apron)
    make_box(f"{fid}.apron_pipe_top", (sx - 0.34, 0.022, 0.018), col, parent=root, location=(0.0, -sy * 0.47, 0.275), bevel=0.007, mat=leather_dark, smooth=True)
    make_box(f"{fid}.apron_pipe_bot", (sx - 0.34, 0.022, 0.018), col, parent=root, location=(0.0, -sy * 0.47, 0.085), bevel=0.007, mat=leather_dark, smooth=True)
    for k in range(10):
        bx = -0.82 + k * (1.64 / 9.0)
        make_cylinder(f"{fid}.apron_btn_{k}", radius=0.012, height=0.012, col=col, segments=10, parent=root, location=(bx, -sy * 0.465, 0.18), rotation_euler=(math.pi * 0.5, 0, 0), origin="CENTER", mat=leather_dark)

    # 3. Three separate smooth seat cushions (distinct narrow seams between them!)
    inner_w = sx - 0.54  # ~1.83m inside rolled arms
    cush_w = (inner_w - 0.024) / 3.0  # 3 cushions with 12mm seam gaps
    cush_d = 0.66
    cush_h = 0.155
    for idx in range(3):
        cx = (idx - 1) * (cush_w + 0.012)
        bm_c = bmesh.new()
        nx_c, ny_c, nz_c = 14, 14, 6
        # Build crowned rounded cushion box
        bmesh.ops.create_cube(bm_c, size=1.0)
        bmesh.ops.subdivide_edges(bm_c, edges=list(bm_c.edges), cuts=6, use_grid_fill=True)
        for v in bm_c.verts:
            ux, uy, uz = v.co.x * 2.0, v.co.y * 2.0, v.co.z * 2.0  # in [-1, 1]
            # Round corners softly and crown top
            r_xy = math.sqrt(min(1.0, (ux ** 2 + uy ** 2) * 0.5))
            crown = 0.022 * max(0.0, 1.0 - (ux * ux * 0.7 + uy * uy * 0.7)) if uz > 0 else 0.0
            pinch = 1.0 - 0.06 * (uz * uz)
            v.co.x = ux * (cush_w * 0.5) * pinch
            v.co.y = uy * (cush_d * 0.5) * pinch
            v.co.z = (uz * 0.5 + 0.5) * cush_h + crown
        apply_box_uv(bm_c, scale=1.2)
        finalize_bmesh(bm_c, f"{fid}.cushion_{idx + 1}", col, parent=root, location=(cx, -0.14, 0.285), mat=seat_leather, smooth=True, uv_scale=None)

    # 4. Continuous U-shaped deeply diamond-tufted back & rolled arms!
    # Build smooth U centerline path in XY: left front tip -> rear-left arc -> rear straight -> rear-right arc -> right front tip
    u_pts_2d: list[tuple[float, float]] = []
    # Path center of the scroll tube: X in [-0.97, +0.97], Y in [-0.46, +0.34], corner radius R_c = 0.26
    x_arm = sx * 0.5 - 0.205  # ~0.98
    y_front = -sy * 0.5 + 0.055  # ~-0.47
    y_back = sy * 0.5 - 0.185   # ~+0.34
    rc = 0.24

    def add_line(p0, p1, n):
        for k in range(n):
            t = k / n
            u_pts_2d.append((p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])))

    def add_arc(cx, cy, r, a0, a1, n):
        for k in range(n):
            t = k / n
            a = a0 + t * (a1 - a0)
            u_pts_2d.append((cx + r * math.cos(a), cy + r * math.sin(a)))

    # Left arm front -> rear-left curve -> back straight -> rear-right curve -> right arm front
    add_line((-x_arm, y_front), (-x_arm, y_back - rc), 26)
    add_arc(-x_arm + rc, y_back - rc, rc, math.pi, math.pi * 0.5, 22)
    add_line((-x_arm + rc, y_back), (x_arm - rc, y_back), 58)
    add_arc(x_arm - rc, y_back - rc, rc, math.pi * 0.5, 0.0, 22)
    add_line((x_arm, y_back - rc), (x_arm, y_front), 26)
    u_pts_2d.append((x_arm, y_front))

    # Cumulative arc length s along U
    s_vals = [0.0]
    for i in range(1, len(u_pts_2d)):
        ds = math.hypot(u_pts_2d[i][0] - u_pts_2d[i - 1][0], u_pts_2d[i][1] - u_pts_2d[i - 1][1])
        s_vals.append(s_vals[-1] + ds)
    total_s = s_vals[-1]

    # Cross-section profile (d_in, z) where d_in > 0 points INWARD toward seat, d_in < 0 points OUTWARD!
    # Smooth C1 continuous plump Chesterfield scroll:
    # Inner sloped face (z=0.30..0.77, d_in=+0.12 -> +0.065), smooth circular crest roll (center d_in=-0.065, z=0.77, R=0.13),
    # descending smoothly down the flat outer back (d_in=-0.195, z=0.77 -> 0.085).
    prof_pts: list[tuple[float, float]] = []
    n_inner = 16
    for k in range(n_inner):
        f = k / (n_inner - 1)
        z = 0.30 + f * 0.47
        d_in = 0.12 - 0.055 * f
        prof_pts.append((d_in, z))
    # Smooth 180-deg circular roll over top crest from inner tangent (angle 0 -> d_in=+0.065, z=0.77)
    # over top (angle 90 -> d_in=-0.065, z=0.90) to outer tangent (angle 180 -> d_in=-0.195, z=0.77)
    n_roll = 16
    roll_c_d, roll_c_z, roll_r = -0.065, 0.77, 0.130
    for k in range(1, n_roll + 1):
        ang = math.pi * (k / n_roll)  # 0 -> pi
        d_in = roll_c_d + roll_r * math.cos(ang)
        z = roll_c_z + roll_r * math.sin(ang)
        prof_pts.append((d_in, z))
    # Smooth outer vertical back wall down to base
    prof_pts.append((-0.195, 0.52))
    prof_pts.append((-0.195, 0.28))
    prof_pts.append((-0.185, 0.085))
    prof_pts.append((0.05, 0.085))

    # Cumulative arc length t along profile (for vertical tufting coordinates)
    t_vals = [0.0]
    for j in range(1, len(prof_pts)):
        dt = math.hypot(prof_pts[j][0] - prof_pts[j - 1][0], prof_pts[j][1] - prof_pts[j - 1][1])
        t_vals.append(t_vals[-1] + dt)

    # Diamond tufting parameters (§5.3: horizontal pitch ~0.18m, vertical ~0.12m)
    pitch_s = 0.175
    pitch_t = 0.118
    tuft_t_min = 0.05
    # Stop tufting cleanly just past the top crest (angle ~115 deg) so outer back/sides stay 100% smooth leather!
    tuft_t_max = t_vals[n_inner + int(n_roll * 0.62)]

    # Collect button positions for real 3D recessed leather buttons
    button_centers_st: list[tuple[float, float]] = []
    n_rows = int((tuft_t_max - tuft_t_min) / pitch_t)
    for row in range(n_rows + 1):
        bt = tuft_t_min + 0.05 + row * pitch_t
        if bt > tuft_t_max - 0.02:
            continue
        s_off = (0.5 * pitch_s) if (row % 2 == 1) else 0.0
        s_cur = 0.10 + s_off
        while s_cur < total_s - 0.10:
            button_centers_st.append((s_cur, bt))
            s_cur += pitch_s

    def tuft_displacement(s: float, t: float) -> float:
        if t < tuft_t_min or t > tuft_t_max:
            return 0.0
        # Fade smoothly at ends of the U arms and top/bottom of tufted region
        fade_s = min(1.0, min(s, total_s - s) / 0.11)
        fade_t = min(1.0, min(t - tuft_t_min, tuft_t_max - t) / 0.06)
        fade = fade_s * fade_t
        if fade <= 1e-4:
            return 0.0

        # Evaluate diamond pillow + recessed button wells + diagonal pleat channels
        # Normalize into staggered diamond cell coordinates
        u = s / pitch_s
        v = (t - (tuft_t_min + 0.05)) / pitch_t
        # Two overlapping checkerboard lattices (even rows at integer u,v; odd rows at u+0.5, v+0.5)
        # Signed distance in normalized diamond coords to nearest lattice node:
        # Transform to diagonal coordinates: a = u + v, b = u - v (nodes are where a,b are both even or both odd)
        # Simpler & exact: check nearest button in local 3x3 neighborhood
        row_near = round(v)
        min_d2 = 999.0
        pleat_val = 0.0
        for dr in (-1, 0, 1):
            r = row_near + dr
            u_shift = 0.5 if (r % 2 != 0) else 0.0
            c_near = round(u - u_shift)
            for dc in (-1, 0, 1):
                bu = c_near + dc + u_shift
                bv = float(r)
                du = (u - bu) * pitch_s
                dv = (v - bv) * pitch_t
                d2 = du * du + dv * dv
                if d2 < min_d2:
                    min_d2 = d2
                # Diagonal crease lines connecting (0,0) to (±0.5*pitch_s, ±0.5*pitch_t)
                if d2 < (0.14 ** 2):
                    # Distance to the two diagonals |du/pitch_s ± dv/pitch_t| = 0
                    d_diag1 = abs(du / pitch_s - dv / pitch_t)
                    d_diag2 = abs(du / pitch_s + dv / pitch_t)
                    d_diag = min(d_diag1, d_diag2)
                    # Sharp pleat crease close to diagonal line, fading smoothly near midpoint
                    w_dist = math.exp(-d2 / (0.065 ** 2))
                    pleat_val = max(pleat_val, w_dist * math.exp(-((d_diag / 0.095) ** 2)))

        d = math.sqrt(min_d2)
        # Button depression (-0.030m deep well), diamond pillow puff (+0.020m), diagonal fold (-0.010m)
        well = -0.032 * math.exp(-((d / 0.040) ** 2))
        puff = 0.020 * (1.0 - math.exp(-((d / 0.068) ** 2)))
        crease = -0.010 * pleat_val
        return fade * (well + puff + crease)

    bm_u = bmesh.new()
    uv_layer = bm_u.loops.layers.uv.verify()
    n_u = len(u_pts_2d)
    n_p = len(prof_pts)

    # Precompute inward unit normals along U
    in_normals: list[tuple[float, float]] = []
    for i in range(n_u):
        p_prev = u_pts_2d[max(0, i - 1)]
        p_next = u_pts_2d[min(n_u - 1, i + 1)]
        tx, ty = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
        L = math.hypot(tx, ty) or 1.0
        tx, ty = tx / L, ty / L
        # Path runs: left arm (+Y) -> back (+X) -> right arm (-Y)
        # Inward normal is RIGHT of tangent = (ty, -tx)! Let's verify:
        # On left arm (tx=0, ty=+1) -> (1, 0) = +X (INWARD! Yes!)
        # On back (tx=+1, ty=0) -> (0, -1) = -Y (INWARD! Yes!)
        # On right arm (tx=0, ty=-1) -> (-1, 0) = -X (INWARD! Yes!)
        in_normals.append((ty, -tx))

    # Precompute profile outward-normal directions (pointing toward seat/upward for tufting puff)
    prof_normals: list[tuple[float, float]] = []
    for j in range(n_p):
        p0 = prof_pts[max(0, j - 1)]
        p1 = prof_pts[min(n_p - 1, j + 1)]
        dd, dz = p1[0] - p0[0], p1[1] - p0[1]
        L = math.hypot(dd, dz) or 1.0
        # As profile goes up inner face (dz > 0, dd ~ 0), inward/upward normal is (+dz, -dd) = (+1, 0) (inward toward seat!)
        # Over crest (dd < 0, dz ~ 0) -> (0, +1) (upward!)
        prof_normals.append((dz / L, -dd / L))

    rings_u = []
    for i in range(n_u):
        ux, uy = u_pts_2d[i]
        inx, iny = in_normals[i]
        s = s_vals[i]
        ring = []
        for j in range(n_p):
            d_in, pz = prof_pts[j]
            nd, nz = prof_normals[j]
            disp = tuft_displacement(s, t_vals[j])
            d_final = d_in + disp * nd
            z_final = pz + disp * nz
            wx = ux + inx * d_final
            wy = uy + iny * d_final
            ring.append(bm_u.verts.new((wx, wy, z_final)))
        rings_u.append(ring)

    for i in range(n_u - 1):
        r0, r1 = rings_u[i], rings_u[i + 1]
        for j in range(n_p):
            jn = (j + 1) % n_p
            f = bm_u.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
            for loop in f.loops:
                # Smooth upholstery UV
                loop[uv_layer].uv = (s_vals[i] * 0.7, t_vals[j] * 0.7)

    # Cap both front scroll faces cleanly (start i=0 and end i=n_u-1)
    try:
        bm_u.faces.new(list(reversed(rings_u[0])))
        bm_u.faces.new(rings_u[-1])
    except ValueError:
        pass

    finalize_bmesh(bm_u, f"{fid}.tufted_body", col, parent=root, mat=leather, smooth=True, uv_scale=None)

    # 5. Actual 3D recessed leather buttons nestled inside every diamond well (never protruding!)
    bm_btns = bmesh.new()
    for bs, bt in button_centers_st:
        if bt > tuft_t_max - 0.06:
            continue
        i_u = 0
        while i_u < n_u - 2 and s_vals[i_u + 1] < bs:
            i_u += 1
        j_p = 0
        while j_p < n_p - 2 and t_vals[j_p + 1] < bt:
            j_p += 1
        ux, uy = u_pts_2d[i_u]
        inx, iny = in_normals[i_u]
        d_in, pz = prof_pts[j_p]
        nd, nz = prof_normals[j_p]
        disp = tuft_displacement(bs, bt) + 0.002
        bx = ux + inx * (d_in + disp * nd)
        by = uy + iny * (d_in + disp * nd)
        bz = pz + disp * nz
        res = bmesh.ops.create_icosphere(bm_btns, subdivisions=1, radius=0.011)
        bmesh.ops.translate(bm_btns, verts=res["verts"], vec=(bx, by, bz))
    finalize_bmesh(bm_btns, f"{fid}.buttons", col, parent=root, mat=leather_dark, smooth=True, uv_scale=2.0)

    # 6. Front scroll face spiral piping & brass nailhead studs on both rolled arms
    bm_studs = bmesh.new()
    for side_idx, sign_x in ((0, -1.0), (n_u - 1, 1.0)):
        ux, uy = u_pts_2d[side_idx]
        inx, iny = in_normals[side_idx]
        # Vertical line of brass studs down outer scroll front + around spiral curl
        for k in range(14):
            f = k / 13.0
            sz_p = 0.14 + f * 0.62
            sx_p = ux + sign_x * 0.165
            res = bmesh.ops.create_icosphere(bm_studs, subdivisions=1, radius=0.0065)
            bmesh.ops.translate(bm_studs, verts=res["verts"], vec=(sx_p, uy - 0.008, sz_p))
        for k in range(10):
            a = math.radians(-10.0 + k * 24.0)
            sx_p = ux + sign_x * (0.045 + 0.115 * math.cos(a))
            sz_p = 0.78 + 0.115 * math.sin(a)
            res = bmesh.ops.create_icosphere(bm_studs, subdivisions=1, radius=0.0065)
            bmesh.ops.translate(bm_studs, verts=res["verts"], vec=(sx_p, uy - 0.008, sz_p))
    finalize_bmesh(bm_studs, f"{fid}.studs", col, parent=root, mat=brass, smooth=True, uv_scale=2.0)


def _build_wing_chair(
    item: dict[str, Any],
    col: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build detailed dark oxblood leather wingback armchair H1-H4 (§5.3)."""
    fid = item["id"]
    sx, sy, sz = item["size"]  # 0.71, 0.74, 1.07
    root = make_root(fid, col, location=item["xyz"], yaw_deg=float(item["yaw"]))

    leather = _m(mats, "wing_leather", clay_mat)
    wood = _m(mats, "walnut_dark", clay_mat)

    # 1. Four turned/tapered wooden legs (Z=0..0.24)
    for lx in (-0.25, 0.25):
        for ly in (-0.25, 0.25):
            make_cylinder(f"{fid}.leg_{lx:+.2f}_{ly:+.2f}", radius=0.016, radius_top=0.026, height=0.24, col=col, segments=12, parent=root, location=(lx, ly, 0.0), mat=wood)

    # 2. Upholstered seat base deck & plump cushion (Z=0.24..0.46)
    make_box(f"{fid}.seat_base", (0.62, 0.62, 0.11), col, parent=root, location=(0.0, 0.0, 0.24), bevel=0.022, bevel_segments=3, mat=leather, smooth=True)
    make_box(f"{fid}.cushion", (0.50, 0.56, 0.12), col, parent=root, location=(0.0, -0.02, 0.345), bevel=0.032, bevel_segments=3, mat=leather, smooth=True)

    # 3. Tall tapered reclined back (Z=0.35..1.07)
    bm_b = bmesh.new()
    bmesh.ops.create_cube(bm_b, size=1.0)
    bmesh.ops.subdivide_edges(bm_b, edges=list(bm_b.edges), cuts=4, use_grid_fill=True)
    for v in bm_b.verts:
        ux, uy, uz = v.co.x * 2.0, v.co.y * 2.0, v.co.z + 0.5  # uz in [0, 1]
        # Slight upward taper & backward recline
        w = 0.66 - 0.06 * uz
        d = 0.15 - 0.03 * uz
        y_recline = 0.24 + 0.10 * uz
        crown_z = 0.025 * max(0.0, 1.0 - ux * ux) if uz > 0.85 else 0.0
        v.co.x = ux * (w * 0.5)
        v.co.y = y_recline + uy * (d * 0.5)
        v.co.z = 0.34 + uz * (sz - 0.34) + crown_z
    apply_box_uv(bm_b, scale=1.4)
    finalize_bmesh(bm_b, f"{fid}.back", col, parent=root, mat=leather, smooth=True, uv_scale=None)

    # 4. Left & right rolled arms (Z=0.32..0.64) + curved upper headrest wings (Z=0.62..1.04)
    for sgn, tag in ((-1.0, "L"), (1.0, "R")):
        # Lower arm wall
        make_box(f"{fid}.arm_wall_{tag}", (0.11, 0.58, 0.28), col, parent=root, location=(sgn * 0.295, -0.02, 0.32), bevel=0.025, bevel_segments=3, mat=leather, smooth=True)
        # Rolled top bolster of arm
        make_cylinder(
            f"{fid}.arm_roll_{tag}",
            radius=0.072,
            height=0.62,
            col=col,
            segments=16,
            parent=root,
            location=(sgn * 0.305, -0.03, 0.59),
            rotation_euler=(math.pi * 0.5, 0.0, 0.0),
            origin="CENTER",
            mat=leather,
        )
        # Curved upper wing cheek
        bm_w = bmesh.new()
        bmesh.ops.create_cube(bm_w, size=1.0)
        bmesh.ops.subdivide_edges(bm_w, edges=list(bm_w.edges), cuts=3, use_grid_fill=True)
        for v in bm_w.verts:
            ux, uy, uz = v.co.x * 2.0, v.co.y * 2.0, v.co.z + 0.5
            # Flare outward slightly and taper forward edge at top/bottom
            depth = 0.20 * math.sin(math.pi * (0.15 + 0.72 * uz))
            v.co.x = sgn * (0.31 + 0.03 * uz) + ux * 0.038
            v.co.y = 0.24 + 0.07 * uz - (0.5 - uy * 0.5) * depth
            v.co.z = 0.62 + uz * (sz - 0.65)
        apply_box_uv(bm_w, scale=1.5)
        finalize_bmesh(bm_w, f"{fid}.wing_{tag}", col, parent=root, mat=leather, smooth=True, uv_scale=None)


def _build_vitrine(
    item: dict[str, Any],
    col: bpy.types.Collection,
    c_rev: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build museum display vitrine V1-V3 with 4x5 drawer bank, brass pulls, pitched velvet bed & sloped glass hood (§5.3)."""
    fid = item["id"]
    sx, sy, sz = item["size"]  # 0.87, 1.54, 1.14
    root = make_root(fid, col, location=item["xyz"], yaw_deg=float(item["yaw"]))
    if fid == "V3":
        make_anchor_socket("V3.SE", root, (sx * 0.5, -sy * 0.5, 0.0), c_rev)

    walnut = _m(mats, "console_walnut", clay_mat)
    walnut_dark = _m(mats, "walnut_dark", clay_mat)
    brass = _m(mats, "brass", clay_mat)
    velvet = _m(mats, "vitrine_velvet", clay_mat)
    glass = _m(mats, "display_glass", clay_mat)

    base_h = 0.80
    # 1. Stepped plinth base & cornice top of cabinet
    make_box(f"{fid}.plinth", (sx + 0.04, sy + 0.04, 0.065), col, parent=root, bevel=0.005, mat=walnut_dark)
    make_box(f"{fid}.plinth2", (sx + 0.02, sy + 0.02, 0.03), col, parent=root, location=(0, 0, 0.065), bevel=0.003, mat=walnut)
    make_box(f"{fid}.carcass", (sx - 0.02, sy - 0.02, base_h - 0.125), col, parent=root, location=(0, 0, 0.095), bevel=0.004, mat=walnut)
    make_box(f"{fid}.deck_lip", (sx + 0.04, sy + 0.04, 0.042), col, parent=root, location=(0, 0, base_h - 0.032), bevel=0.005, mat=walnut_dark)

    # 2. Four columns x 5 rows of small drawers on the +X face with brass pulls!
    n_cols = 4
    n_rows = 5
    col_span = (sy - 0.14) / n_cols
    row_span = (base_h - 0.18) / n_rows
    fx = (sx - 0.02) * 0.5
    for c in range(n_cols):
        dy = -(sy - 0.14) * 0.5 + (c + 0.5) * col_span
        for r in range(n_rows):
            dz = 0.115 + r * row_span
            make_box(
                f"{fid}.drw_{c}_{r}",
                (0.018, col_span - 0.016, row_span - 0.014),
                col,
                parent=root,
                location=(fx + 0.006, dy, dz),
                bevel=0.002,
                mat=walnut,
            )
            # Tiny brass label/pull handle
            make_box(
                f"{fid}.pull_{c}_{r}",
                (0.012, 0.042, 0.014),
                col,
                parent=root,
                location=(fx + 0.018, dy, dz + (row_span - 0.014) * 0.45),
                bevel=0.001,
                mat=brass,
            )

    # 3. Pitched crimson velvet display bed inside hood (Z=0.81..0.955)
    bed_hw = sx * 0.44
    bed_hl = sy * 0.46
    bm_v = bmesh.new()
    # Triangular prism along Y: outer base Z=0.805, sloped sides rising to peak ridge at X=0, Z=0.955
    p_s = [
        bm_v.verts.new((-bed_hw, -bed_hl, 0.805)),
        bm_v.verts.new((bed_hw, -bed_hl, 0.805)),
        bm_v.verts.new((0.0, -bed_hl, 0.955)),
    ]
    p_n = [
        bm_v.verts.new((-bed_hw, bed_hl, 0.805)),
        bm_v.verts.new((bed_hw, bed_hl, 0.805)),
        bm_v.verts.new((0.0, bed_hl, 0.955)),
    ]
    bm_v.faces.new((p_s[0], p_s[2], p_n[2], p_n[0]))
    bm_v.faces.new((p_s[2], p_s[1], p_n[1], p_n[2]))
    bm_v.faces.new(list(reversed(p_s)))
    bm_v.faces.new(p_n)
    finalize_bmesh(bm_v, f"{fid}.velvet_bed", col, parent=root, mat=velvet, uv_scale=2.0)

    # 4. Raised wood ridge spine + end wood gable frames + outer side framing rails
    hood_hw = sx * 0.48
    hood_hl = sy * 0.485
    z_eave = base_h + 0.01
    z_ridge = sz
    make_box(f"{fid}.ridge_spine", (0.044, sy, 0.036), col, parent=root, location=(0.0, 0.0, z_ridge - 0.030), bevel=0.004, mat=walnut_dark)
    # Wood end gable frames (triangular perimeter bars at Y = ±hood_hl)
    for sgn, tag in ((-1.0, "S"), (1.0, "N")):
        ey = sgn * hood_hl
        # Bottom sill + two sloped rafters
        make_tube_along_points(
            f"{fid}.gable_{tag}",
            [(-hood_hw, ey, z_eave), (0.0, ey, z_ridge - 0.012), (hood_hw, ey, z_eave), (-hood_hw, ey, z_eave)],
            radius=0.017,
            col=col,
            radial_segments=8,
            parent=root,
            mat=walnut_dark,
        )
        # Thin end triangle glass pane
        bm_eg = bmesh.new()
        for dx_off in (-0.002, 0.002):
            pass
        v0 = bm_eg.verts.new((-hood_hw + 0.02, ey - 0.002, z_eave + 0.01))
        v1 = bm_eg.verts.new((hood_hw - 0.02, ey - 0.002, z_eave + 0.01))
        v2 = bm_eg.verts.new((0.0, ey - 0.002, z_ridge - 0.025))
        b0 = bm_eg.verts.new((-hood_hw + 0.02, ey + 0.002, z_eave + 0.01))
        b1 = bm_eg.verts.new((hood_hw - 0.02, ey + 0.002, z_eave + 0.01))
        b2 = bm_eg.verts.new((0.0, ey + 0.002, z_ridge - 0.025))
        bm_eg.faces.new((v0, v1, v2))
        bm_eg.faces.new((b2, b1, b0))
        finalize_bmesh(bm_eg, f"{fid}.end_glass_{tag}", col, parent=root, mat=glass, uv_scale=1.0)

    # 5. Two real 4mm thick sloping glass panels along -X and +X slopes
    slope_len = math.hypot(hood_hw - 0.015, z_ridge - 0.018 - z_eave)
    slope_ang = math.atan2(z_ridge - 0.018 - z_eave, hood_hw - 0.015)
    mid_z = 0.5 * (z_eave + z_ridge - 0.018)
    mid_x = 0.5 * (hood_hw - 0.015)
    for sgn, tag in ((-1.0, "W"), (1.0, "E")):
        make_box(
            f"{fid}.glass_{tag}",
            (slope_len, sy - 0.045, 0.004),
            col,
            parent=root,
            location=(sgn * mid_x, 0.0, mid_z),
            rotation_euler=(0.0, sgn * slope_ang, 0.0),
            origin="CENTER",
            mat=glass,
        )


def _build_step_stool(
    item: dict[str, Any],
    col: bpy.types.Collection,
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build wooden library step stool K1/K2 with 4 splayed legs, crossbars, low tread & upper platform."""
    fid = item["id"]
    sx, sy, sz = item["size"]  # 0.38, 0.47, 0.46
    root = make_root(fid, col, location=item["xyz"], yaw_deg=float(item["yaw"]))
    wood = _m(mats, "step_oak", clay_mat)

    # Top platform (Z=0.435..0.46)
    make_box(f"{fid}.top", (sx, sy * 0.58, 0.025), col, parent=root, location=(0.0, 0.06, sz - 0.025), bevel=0.003, mat=wood)
    # Lower front tread (Z=0.21..0.235)
    make_box(f"{fid}.step", (sx * 0.92, sy * 0.40, 0.024), col, parent=root, location=(0.0, -0.14, sz * 0.46), bevel=0.003, mat=wood)
    # Four splayed legs
    legs = [
        ((-sx * 0.44, -sy * 0.44, 0.0), (-sx * 0.38, -sy * 0.14, sz - 0.02)),
        ((sx * 0.44, -sy * 0.44, 0.0), (sx * 0.38, -sy * 0.14, sz - 0.02)),
        ((-sx * 0.44, sy * 0.44, 0.0), (-sx * 0.38, sy * 0.30, sz - 0.02)),
        ((sx * 0.44, sy * 0.44, 0.0), (sx * 0.38, sy * 0.30, sz - 0.02)),
    ]
    for i, (p0, p1) in enumerate(legs):
        make_tube_along_points(f"{fid}.leg_{i}", [p0, p1], radius=0.015, col=col, radial_segments=8, parent=root, mat=wood)
    # Side stretchers
    make_tube_along_points(f"{fid}.bar_L", [(-sx * 0.41, -sy * 0.30, 0.14), (-sx * 0.41, sy * 0.36, 0.14)], radius=0.010, col=col, radial_segments=6, parent=root, mat=wood)
    make_tube_along_points(f"{fid}.bar_R", [(sx * 0.41, -sy * 0.30, 0.14), (sx * 0.41, sy * 0.36, 0.14)], radius=0.010, col=col, radial_segments=6, parent=root, mat=wood)


def build_furniture(
    layout: dict[str, Any],
    cols: dict[str, bpy.types.Collection],
    mats: dict[str, bpy.types.Material],
    clay_mat: bpy.types.Material,
) -> None:
    """Build complete detailed §5 furniture: 8 desks, 16 Windsor chairs, console G, tufted sofa S, wing chairs, low tables, vitrines & stools."""
    seed = int(layout["seed"])
    c_read = cols["50_Reading"]
    c_lounge = cols["60_Lounge"]
    c_rev = cols["90_Review"]

    desk_top_mat = _m(mats, "desk_top", clay_mat)
    desk_rim_mat = _m(mats, "walnut_dark", clay_mat)
    chair_mat = _m(mats, "chair_windsor", clay_mat)
    console_mat = _m(mats, "console_walnut", clay_mat)

    # Shared linked meshes for desk legs & Windsor chairs
    desk_h = 0.74 - 0.012
    desk_leg_mesh = _build_desk_leg_mesh(desk_h - 0.032)
    chair_mesh = _build_windsor_chair_mesh()

    # 1. Eight reading desks + 16 Windsor chairs
    for desk in layout["desks"]:
        did = desk["id"]
        x, y = desk["xy"]
        yaw = float(desk["yaw"])
        rng = asset_rng(seed, f"desk_{did}")
        root = make_root(did, c_read, location=(x, y, 0.012), yaw_deg=yaw)

        # Moulded dark outer desk top + slightly proud worn olive-brown writing surface inset
        make_box(f"{did}.top_rim", (0.73, 1.43, 0.030), c_read, parent=root, location=(0.0, 0.0, desk_h - 0.032), bevel=0.005, mat=desk_rim_mat)
        make_box(f"{did}.top_surface", (0.65, 1.35, 0.004), c_read, parent=root, location=(0.0, 0.0, desk_h - 0.004), bevel=0.001, mat=desk_top_mat)
        # Thin apron frame under top
        make_box(f"{did}.apron", (0.60, 1.30, 0.068), c_read, parent=root, location=(0.0, 0.0, desk_h - 0.10), bevel=0.003, mat=desk_rim_mat)
        # 4 turned taper legs inset 0.075m from edges
        for lx in (-0.29, 0.29):
            for ly in (-0.64, 0.64):
                link_instance(f"{did}.leg_{lx:+.2f}_{ly:+.2f}", desk_leg_mesh, c_read, parent=root, location=(lx, ly, 0.0), mat=desk_rim_mat)

        # Paired Windsor chairs facing inward, tucked partly under top with natural jitter
        for side, base_cx, base_yaw in (("L", -0.47, 90.0), ("R", 0.47, -90.0)):
            cy_off = rng.uniform(-0.08, 0.08)
            cyaw = base_yaw + rng.uniform(-5.5, 5.5)
            ch_root = make_root(f"{did}.chair_{side}", c_read, location=(base_cx, cy_off, 0.0), yaw_deg=cyaw, parent=root)
            link_instance(f"{did}.chair_{side}.mesh", chair_mesh, c_read, parent=ch_root, mat=chair_mat)

    # 2. All other furniture items (lectern pedestals are built in props.py so cradle/book align seamlessly!)
    for item in layout["furniture"]:
        fid = item["id"]
        kind = item["kind"]
        if kind == "console":
            sx, sy, sz = item["size"]
            root = make_root(fid, c_lounge, location=item["xyz"], yaw_deg=float(item["yaw"]))
            # Thin figured-walnut moulded top + shallow apron + 4 long square-to-taper legs
            make_box(f"{fid}.top", (sx, sy, 0.042), c_lounge, parent=root, location=(0.0, 0.0, sz - 0.042), bevel=0.006, mat=console_mat)
            make_box(f"{fid}.apron", (sx - 0.16, sy - 0.14, 0.072), c_lounge, parent=root, location=(0.0, 0.0, sz - 0.112), bevel=0.003, mat=desk_rim_mat)
            for lx in (-sx * 0.455, sx * 0.455):
                for ly in (-sy * 0.425, sy * 0.425):
                    # Square-to-tapered leg (4-sided frustum rotated 45 deg)
                    make_cylinder(
                        f"{fid}.leg_{lx:+.2f}_{ly:+.2f}",
                        radius=0.022,
                        radius_top=0.042,
                        height=sz - 0.042,
                        col=c_lounge,
                        segments=4,
                        parent=root,
                        location=(lx, ly, 0.0),
                        rotation_euler=(0.0, 0.0, math.pi * 0.25),
                        smooth=False,
                        mat=console_mat,
                    )
            make_anchor_socket("G.SE", root, (sx * 0.5, -sy * 0.5, sz), c_rev)
            make_anchor_socket("G.NE", root, (sx * 0.5, sy * 0.5, sz), c_rev)
            make_anchor_socket("G.SW", root, (-sx * 0.5, -sy * 0.5, sz), c_rev)
        elif kind == "sofa":
            _build_chesterfield_sofa(item, c_lounge, c_rev, mats, clay_mat)
        elif kind == "wing":
            _build_wing_chair(item, c_lounge, mats, clay_mat)
        elif kind == "coffee":
            sx, sy, sz = item["size"]
            root = make_root(fid, c_lounge, location=item["xyz"], yaw_deg=float(item["yaw"]))
            make_box(f"{fid}.top", (sx, sy, 0.032), c_lounge, parent=root, location=(0.0, 0.0, sz - 0.032), bevel=0.004, mat=console_mat)
            make_box(f"{fid}.apron", (sx - 0.10, sy - 0.10, 0.050), c_lounge, parent=root, location=(0.0, 0.0, sz - 0.080), bevel=0.002, mat=desk_rim_mat)
            for lx in (-sx * 0.43, sx * 0.43):
                for ly in (-sy * 0.43, sy * 0.43):
                    make_cylinder(
                        f"{fid}.leg_{lx:+.2f}_{ly:+.2f}",
                        radius=0.016,
                        radius_top=0.028,
                        height=sz - 0.032,
                        col=c_lounge,
                        segments=4,
                        parent=root,
                        location=(lx, ly, 0.0),
                        rotation_euler=(0.0, 0.0, math.pi * 0.25),
                        smooth=False,
                        mat=console_mat,
                    )
        elif kind == "vitrine":
            _build_vitrine(item, c_lounge, c_rev, mats, clay_mat)
        elif kind == "steps":
            _build_step_stool(item, c_read, mats, clay_mat)
        elif kind == "lectern":
            # Built in props.build_props alongside open manuscript so stem & cradle connect seamlessly
            pass
