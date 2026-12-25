"""Core geometry primitives, deterministic RNG, collections, and UV helpers."""

from __future__ import annotations

import hashlib
import math
import random
from typing import Iterable, Sequence

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


COLLECTIONS = (
    "00_Cameras",
    "10_Shell",
    "20_Stacks",
    "30_Window_Art",
    "40_Textiles",
    "50_Reading",
    "60_Lounge",
    "70_Props",
    "80_Lights",
    "90_Review",
)


def asset_rng(base_seed: int, key: str) -> random.Random:
    """Return a deterministic Random stream keyed by asset name (never Python hash())."""
    digest = hashlib.sha256(f"{base_seed}:{key}".encode("utf-8")).digest()
    seed_int = int.from_bytes(digest[:8], "big")
    return random.Random(seed_int)


def clear_scene() -> None:
    """Remove startup objects, meshes, lights, cameras, materials, and collections."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.pixel_aspect_x = 1.0
    scene.render.pixel_aspect_y = 1.0
    scene.render.resolution_percentage = 100
    scene.render.use_border = False
    scene.render.use_crop_to_border = False
    scene.frame_set(1)


def setup_collections() -> dict[str, bpy.types.Collection]:
    """Create standard scene collections and hide 90_Review in renders."""
    scene_root = bpy.context.scene.collection
    cols: dict[str, bpy.types.Collection] = {}
    for name in COLLECTIONS:
        col = bpy.data.collections.get(name)
        if col is None:
            col = bpy.data.collections.new(name)
            scene_root.children.link(col)
        if name == "90_Review":
            col.hide_render = True
        cols[name] = col
    return cols


def link_obj(obj: bpy.types.Object, col: bpy.types.Collection) -> bpy.types.Object:
    """Link object exclusively to the specified collection."""
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)
    return obj


def make_root(
    name: str,
    col: bpy.types.Collection,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    yaw_deg: float = 0.0,
    parent: bpy.types.Object | None = None,
) -> bpy.types.Object:
    """Create an Empty root object named by layout ID."""
    empty = bpy.data.objects.new(name, None)
    empty.empty_display_type = "PLAIN_AXES"
    empty.empty_display_size = 0.15
    empty.location = Vector(location)
    empty.rotation_euler = Euler((0.0, 0.0, math.radians(yaw_deg)), "XYZ")
    if parent is not None:
        empty.parent = parent
    link_obj(empty, col)
    return empty


def make_anchor_socket(
    anchor_id: str,
    parent: bpy.types.Object,
    local_pos: Sequence[float],
    review_col: bpy.types.Collection,
) -> bpy.types.Object:
    """Create a non-renderable anchor socket empty parented to a real generated asset."""
    name = f"ANCHOR::{anchor_id}"
    existing = bpy.data.objects.get(name)
    if existing is not None:
        bpy.data.objects.remove(existing, do_unlink=True)
    empty = bpy.data.objects.new(name, None)
    empty.empty_display_type = "SPHERE"
    empty.empty_display_size = 0.03
    empty.hide_render = True
    empty.parent = parent
    empty.location = Vector(local_pos)
    link_obj(empty, review_col)
    return empty


def assign_mat(obj: bpy.types.Object, mat: bpy.types.Material | None) -> None:
    if mat is None or obj.data is None:
        return
    if hasattr(obj.data, "materials"):
        if len(obj.data.materials) == 0:
            obj.data.materials.append(mat)
        else:
            obj.data.materials[0] = mat


def set_smooth(obj: bpy.types.Object, smooth: bool = True) -> None:
    if obj.type != "MESH" or obj.data is None:
        return
    mesh = obj.data
    vals = [smooth] * len(mesh.polygons)
    if vals:
        mesh.polygons.foreach_set("use_smooth", vals)
    mesh.update()


def apply_box_uv(bm: bmesh.types.BMesh, scale: float = 1.0, offset: tuple[float, float] = (0.0, 0.0)) -> None:
    """Project clean tri-planar world/local box UVs directly onto a BMesh."""
    uv_layer = bm.loops.layers.uv.verify()
    ox, oy = offset
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * scale + ox, co.y * scale + oy
            elif ax >= ay and ax >= az:
                u, v = co.y * scale + ox, co.z * scale + oy
            else:
                u, v = co.x * scale + ox, co.z * scale + oy
            loop[uv_layer].uv = (u, v)


def apply_planar_uv(
    bm: bmesh.types.BMesh,
    xmin: float,
    xmax: float,
    ymin: float,
    ymax: float,
    axis: str = "Z",
) -> None:
    """Map [0,1]x[0,1] planar UVs onto BMesh vertices."""
    uv_layer = bm.loops.layers.uv.verify()
    dx = max(xmax - xmin, 1e-6)
    dy = max(ymax - ymin, 1e-6)
    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            if axis == "Z":
                u = (co.x - xmin) / dx
                v = (co.y - ymin) / dy
            elif axis == "X":
                u = (co.y - xmin) / dx
                v = (co.z - ymin) / dy
            else:
                u = (co.x - xmin) / dx
                v = (co.z - ymin) / dy
            loop[uv_layer].uv = (u, v)


def finalize_bmesh(
    bm: bmesh.types.BMesh,
    name: str,
    col: bpy.types.Collection,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    mat: bpy.types.Material | None = None,
    smooth: bool = False,
    uv_scale: float | None = 1.0,
    uv_offset: tuple[float, float] = (0.0, 0.0),
) -> bpy.types.Object:
    """Convert BMesh to Object, recalc normals outward, optionally apply box UVs."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if uv_scale is not None and not bm.loops.layers.uv:
        apply_box_uv(bm, scale=uv_scale, offset=uv_offset)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    obj.rotation_euler = Euler(rotation_euler, "XYZ")
    if parent is not None:
        obj.parent = parent
    link_obj(obj, col)
    if smooth:
        set_smooth(obj, True)
    assign_mat(obj, mat)
    return obj


def make_box(
    name: str,
    size: Sequence[float],
    col: bpy.types.Collection,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    origin: str = "BOTTOM",  # "BOTTOM" or "CENTER"
    bevel: float = 0.0,
    bevel_segments: int = 2,
    mat: bpy.types.Material | None = None,
    smooth: bool = False,
    uv_scale: float = 1.0,
    uv_offset: tuple[float, float] = (0.0, 0.0),
) -> bpy.types.Object:
    """Create a box of full extents (sx, sy, sz) with optional bevel."""
    sx, sy, sz = float(size[0]), float(size[1]), float(size[2])
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    z_shift = sz * 0.5 if origin == "BOTTOM" else 0.0
    mat_xf = Matrix.Translation((0.0, 0.0, z_shift)) @ Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.transform(bm, matrix=mat_xf, verts=bm.verts)
    if bevel > 0.0:
        max_b = min(sx, sy, sz) * 0.45
        b = min(bevel, max_b)
        if b > 1e-5:
            bmesh.ops.bevel(
                bm,
                geom=list(bm.edges),
                offset=b,
                segments=bevel_segments,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
    apply_box_uv(bm, scale=uv_scale, offset=uv_offset)
    return finalize_bmesh(
        bm,
        name,
        col,
        parent=parent,
        location=location,
        rotation_euler=rotation_euler,
        mat=mat,
        smooth=smooth,
        uv_scale=None,
    )


def make_bounds_box(
    name: str,
    bounds: Sequence[float],
    col: bpy.types.Collection,
    parent: bpy.types.Object | None = None,
    bevel: float = 0.0,
    mat: bpy.types.Material | None = None,
    uv_scale: float = 1.0,
) -> bpy.types.Object:
    """Create an axis-aligned box from [xmin, xmax, ymin, ymax, zmin, zmax]."""
    x0, x1, y0, y1, z0, z1 = bounds
    cx = 0.5 * (x0 + x1)
    cy = 0.5 * (y0 + y1)
    cz = z0
    return make_box(
        name,
        (x1 - x0, y1 - y0, z1 - z0),
        col,
        parent=parent,
        location=(cx, cy, cz),
        origin="BOTTOM",
        bevel=bevel,
        mat=mat,
        uv_scale=uv_scale,
    )


def make_cylinder(
    name: str,
    radius: float,
    height: float,
    col: bpy.types.Collection,
    segments: int = 32,
    radius_top: float | None = None,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    origin: str = "BOTTOM",
    cap_ends: bool = True,
    mat: bpy.types.Material | None = None,
    smooth: bool = True,
    uv_scale: float = 1.0,
) -> bpy.types.Object:
    """Create a cylinder/cone frustum along local Z."""
    r1 = float(radius)
    r2 = float(radius if radius_top is None else radius_top)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=segments,
        radius1=r1,
        radius2=r2,
        depth=height,
    )
    if origin == "BOTTOM":
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0.0, 0.0, height * 0.5))
    apply_box_uv(bm, scale=uv_scale)
    return finalize_bmesh(
        bm,
        name,
        col,
        parent=parent,
        location=location,
        rotation_euler=rotation_euler,
        mat=mat,
        smooth=smooth,
        uv_scale=None,
    )


def build_lathe_mesh(
    name: str,
    profile_rz: Sequence[tuple[float, float]],
    segments: int = 32,
    cap_bottom: bool = True,
    cap_top: bool = True,
    flutes: int = 0,
    flute_depth: float = 0.0,
    flute_z_range: tuple[float, float] | None = None,
    uv_scale: float = 1.0,
) -> bpy.types.Mesh:
    """Build a reusable lathe mesh revolved about local Z from [(r, z), ...]."""
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    for r, z in profile_rz:
        ring = []
        in_flute = (
            flutes > 0
            and flute_z_range is not None
            and flute_z_range[0] <= z <= flute_z_range[1]
        )
        for s in range(segments):
            ang = 2.0 * math.pi * s / segments
            rr = r
            if in_flute and r > 1e-4:
                rr = max(1e-4, r - flute_depth * (0.5 - 0.5 * math.cos(flutes * ang)))
            v = bm.verts.new((rr * math.cos(ang), rr * math.sin(ang), z))
            ring.append(v)
        rings.append(ring)

    bm.verts.ensure_lookup_table()
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            try:
                bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            except ValueError:
                pass

    if cap_bottom and profile_rz[0][0] > 1e-4:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
    if cap_top and profile_rz[-1][0] > 1e-4:
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    apply_box_uv(bm, scale=uv_scale)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    vals = [True] * len(mesh.polygons)
    if vals:
        mesh.polygons.foreach_set("use_smooth", vals)
    mesh.update()
    return mesh


def make_lathe(
    name: str,
    profile_rz: Sequence[tuple[float, float]],
    col: bpy.types.Collection,
    segments: int = 32,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    mat: bpy.types.Material | None = None,
    flutes: int = 0,
    flute_depth: float = 0.0,
    flute_z_range: tuple[float, float] | None = None,
) -> bpy.types.Object:
    mesh = build_lathe_mesh(
        name,
        profile_rz,
        segments=segments,
        flutes=flutes,
        flute_depth=flute_depth,
        flute_z_range=flute_z_range,
    )
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    obj.rotation_euler = Euler(rotation_euler, "XYZ")
    if parent is not None:
        obj.parent = parent
    link_obj(obj, col)
    assign_mat(obj, mat)
    return obj


def make_tube_along_points(
    name: str,
    points: Sequence[Sequence[float]],
    radius: float,
    col: bpy.types.Collection,
    radial_segments: int = 10,
    radii: Sequence[float] | None = None,
    closed: bool = False,
    cap_ends: bool = True,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    mat: bpy.types.Material | None = None,
    smooth: bool = True,
) -> bpy.types.Object:
    """Sweep a circular cross-section along a 3D polyline using parallel transport."""
    pts = [Vector(p) for p in points]
    n = len(pts)
    assert n >= 2, f"Tube {name} requires at least 2 points"

    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []

    tangents: list[Vector] = []
    for i in range(n):
        if closed:
            t = pts[(i + 1) % n] - pts[(i - 1) % n]
        elif i == 0:
            t = pts[1] - pts[0]
        elif i == n - 1:
            t = pts[-1] - pts[-2]
        else:
            t = pts[i + 1] - pts[i - 1]
        if t.length < 1e-7:
            t = Vector((0.0, 0.0, 1.0))
        else:
            t.normalize()
        tangents.append(t)

    # Initial normal perpendicular to first tangent
    t0 = tangents[0]
    ref = Vector((0.0, 0.0, 1.0)) if abs(t0.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    normal = t0.cross(ref).normalized()
    binormal = t0.cross(normal).normalized()

    for i in range(n):
        t = tangents[i]
        if i > 0:
            # Parallel transport
            prev_t = tangents[i - 1]
            axis = prev_t.cross(t)
            if axis.length > 1e-6:
                angle = math.acos(max(-1.0, min(1.0, prev_t.dot(t))))
                rot = Matrix.Rotation(angle, 3, axis.normalized())
                normal = (rot @ normal).normalized()
            normal = (normal - t * normal.dot(t)).normalized()
            binormal = t.cross(normal).normalized()

        r = float(radii[i]) if radii is not None else float(radius)
        ring = []
        for s in range(radial_segments):
            ang = 2.0 * math.pi * s / radial_segments
            offset = (normal * math.cos(ang) + binormal * math.sin(ang)) * r
            ring.append(bm.verts.new(pts[i] + offset))
        rings.append(ring)

    seg_count = n if closed else n - 1
    for i in range(seg_count):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for s in range(radial_segments):
            sn = (s + 1) % radial_segments
            try:
                bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            except ValueError:
                pass

    if not closed and cap_ends:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass

    apply_box_uv(bm, scale=2.0)
    return finalize_bmesh(
        bm,
        name,
        col,
        parent=parent,
        location=location,
        rotation_euler=rotation_euler,
        mat=mat,
        smooth=smooth,
        uv_scale=None,
    )


def link_instance(
    name: str,
    mesh: bpy.types.Mesh,
    col: bpy.types.Collection,
    parent: bpy.types.Object | None = None,
    location: Sequence[float] = (0.0, 0.0, 0.0),
    rotation_euler: Sequence[float] = (0.0, 0.0, 0.0),
    scale: Sequence[float] = (1.0, 1.0, 1.0),
    mat: bpy.types.Material | None = None,
) -> bpy.types.Object:
    """Create a linked mesh instance with its own object transform."""
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(location)
    obj.rotation_euler = Euler(rotation_euler, "XYZ")
    obj.scale = Vector(scale)
    if parent is not None:
        obj.parent = parent
    link_obj(obj, col)
    if mat is not None:
        # Per-object material slot override if mesh has slot
        if len(obj.material_slots) == 0:
            obj.data.materials.append(mat)
        obj.material_slots[0].link = "OBJECT"
        obj.material_slots[0].material = mat
    return obj


def srgb_to_linear_channel(c: float) -> float:
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    """Convert '#RRGGBB' sRGB hex string to linear RGBA for Principled BSDF sockets."""
    h = hex_str.lstrip("#")
    r = srgb_to_linear_channel(int(h[0:2], 16) / 255.0)
    g = srgb_to_linear_channel(int(h[2:4], 16) / 255.0)
    b = srgb_to_linear_channel(int(h[4:6], 16) / 255.0)
    return (r, g, b, alpha)
