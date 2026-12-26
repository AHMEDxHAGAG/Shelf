"""Build the playable Winter Garden from the packed joinery and furniture library.

Coordinates in the shared floor plan are glTF x,z. Model in Blender x,-z,height.
The packed source remains intact. No external models, artwork or textures are read.
"""

import json
import random
from math import atan2, cos, pi, sin
from pathlib import Path

import bpy
from lib.primitives import (
    hex_to_linear_rgba,
    make_box,
    make_cylinder,
    make_lathe,
    make_tube_along_points,
)
from mathutils import Vector

PLAN = json.loads((Path(__file__).resolve().parents[3] / "src/features/library/garden.json").read_text())
DECK = PLAN["galleryHeight"]
WOOD, DARK, OAK = "mat_walnut_stack", "mat_walnut_dark", "mat_step_oak"
GOLD, INK, MILK = "brushed_gold", "ink", "opal"
MOSS, JADE, SAGE, CLAY, SUN = "cypress", "jade", "sage", "coral", "saffron"
rng = random.Random(839)


def section(name):
    global col
    col = bpy.data.collections.new("Garden · " + name)
    bpy.context.scene.collection.children.link(col)


def finishes():
    for name, hue in {
        GOLD: "#D7A060",
        INK: "#102C32",
        MILK: "#FFE2AA",
        MOSS: "#154738",
        JADE: "#298574",
        SAGE: "#87B971",
        CLAY: "#E76950",
        SUN: "#FFB03F",
        "porcelain": "#F4E6CD",
        "lagoon": "#387E88",
        "dusk": "#C97F58",
        "dawn": "#F9C992",
        "tapestry": "#1C5255",
        "velvet": "#285D58",
    }.items():
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = hex_to_linear_rgba(hue)
        mat.use_nodes = True
        bs = mat.node_tree.nodes.get("Principled BSDF")
        bs.inputs["Base Color"].default_value = mat.diffuse_color
        bs.inputs["Roughness"].default_value = 0.34 if name == GOLD else 0.73
        if name == GOLD:
            bs.inputs["Metallic"].default_value = 0.48
        if name in (MILK, SUN, "dawn", "lagoon"):
            bs.inputs["Emission Color"].default_value = mat.diffuse_color
            bs.inputs["Emission Strength"].default_value = {MILK: 1.45, SUN: 0.38}.get(name, 0.18)


def box(name, pos, dims, material, bevel=0, yaw=0):
    return make_box(
        name,
        dims,
        col,
        location=pos,
        rotation_euler=(0, 0, yaw),
        bevel=bevel,
        mat=bpy.data.materials[material],
    )


def roundel(name, pos, r, height, material, top=None, segments=24):
    return make_cylinder(
        name,
        r,
        height,
        col,
        segments=segments,
        location=pos,
        radius_top=top,
        mat=bpy.data.materials[material],
    )


def rod(name, points, radius, material, closed=False):
    return make_tube_along_points(
        name, points, radius, col, radial_segments=6, closed=closed, mat=bpy.data.materials[material]
    )


def relief(name, verts, faces, material):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(bpy.data.materials[material])
    obj = objects.new(name, mesh)
    col.objects.link(obj)
    return obj


def oval(name, center, u, v, material, segments=20):
    pts = [center + u * cos(i * 2 * pi / segments) + v * sin(i * 2 * pi / segments) for i in range(segments)]
    relief(name, pts, [list(range(segments))], material)


def renovate(layout, book_re):
    # Retain the detailed front cases and their catalog identifiers. Take out
    # both redundant carcass runs, the landing obstruction and the old motifs.
    removed = []
    for obj in list(objects):
        n = obj.name
        if (
            n.startswith(
                (
                    "Stacks.upper_r2_",
                    "Stacks.upper_r3_",
                    "Stacks.rear_east_ext",
                    "Shell.gallery_aisle",
                    "Shell.stair",
                    "Shell.rail",
                    "Shell.deck_east",
                    "Shell.deck_north_notch",
                    "Shell.fascia_east",
                    "K2",
                    "Window_Rose",
                    "Portrait_",
                    "West_SmallPhoto",
                    "Stacks.lower_photo",
                    "Atmosphere.",
                    "Shell.fpan_east",
                )
            )
            or any(x in n for x in (".eye_", ".ray_", ".rosette"))
            or book_re.match(n)
            or obj.type == "LIGHT"
        ):
            removed.append(obj)
    bpy.data.batch_remove(ids=removed)
    arch = layout["architecture"]
    delta = PLAN["shelfCenter"] - arch["upper_row_center_y"][0]
    arch["upper_row_center_y"] = [PLAN["shelfCenter"]]
    for obj in objects:
        if obj.name.startswith("Stacks.upper_r1_") and obj.parent == objects["Stacks"]:
            obj.location.y += delta
    for key in ("sconce_upper_left", "sconce_upper_right"):
        objects[key].location.y += delta
        layout["fixed_centers"][key][1] += delta
    for name in ("T2", "H3", "H4"):
        objects[name].location.x += 0.96
        objects[name].location.y -= 0.94
    objects["D4"].location.y -= 0.94
    # Keep the stair foot unobstructed where the old carpet met the aisle.
    for name in ("mat_wing_leather", "mat_chair_windsor"):
        bpy.data.materials[name].diffuse_color = bpy.data.materials["velvet"].diffuse_color


def gallery():
    section("Stair hall")
    stair = PLAN["stairs"]
    left, right = stair["axes"]
    a, b = stair["width"] / 2, -stair["top"]
    west, east = left - a, right + a
    box("West closure", (0.62, 0.17, 0), (1.24, 0.16, 1.96), WOOD)
    box("West frieze", (-0.055, -3.425, 4.35), (0.19, 19.55, 0.3), DARK)
    box("Archive frieze", (9.4, 6.36, 4.29), (18.8, 0.18, 0.36), DARK)
    box("East closure", (17.58, 0.27, 0), (2.44, 0.15, 1.96), WOOD)
    landscape(17.56, 0.17, 0.53, 0, 1.34, 0.87, 4)
    box("Landing", ((12.26 + 18.8) / 2, (6.38 + b) / 2, 1.96), (6.54, 6.38 - b, 0.26), WOOD)
    for x0, x1 in [(12.26, west), (east, 18.8)]:
        box("Apron", ((x0 + x1) / 2, (b - 0.2) / 2, 1.96), (x1 - x0, b + 0.2, 0.26), DARK)
    n = stair["steps"]
    run = (b + stair["bottom"]) / n
    rise = DECK / n
    for x in (left, right):
        for i in range(n):
            y = -stair["bottom"] + run * (i + 0.5)
            h = rise * (i + 1)
            box("Riser", (x, y, 0), (2 * a, run, h - 0.04), WOOD)
            box("Bullnose", (x, y - 0.012, h - 0.04), (2 * a, 0.024 + run, 0.04), OAK, 0.007)
            box("Runner", (x, y - 0.012, h - 0.039), (1.12, run + 0.025, 0.044), "tapestry", 0.003)
            box("Runner drop", (x, y - run / 2 - 0.002, h - rise), (1.12, 0.008, rise - 0.034), "tapestry")
            for side in [-1, 1]:
                box(
                    "Stair inlay", (x + side * 0.516, y - 0.012, h + 0.005), (0.018, run + 0.024, 0.002), GOLD
                )
    mid = (left + right) / 2
    # Sloped balustrades with globe newels frame the entry from either floor.
    for x in [west + 0.025, mid, east - 0.025]:
        for i in range(n + 1):
            y = -stair["bottom"] + run * i
            h = rise * i
            end = i in (0, n)
            box(
                "Baluster",
                (x, y, h),
                ((0.105 if end else 0.032),) * 2 + (0.99 if end else 0.89,),
                DARK if end else GOLD,
                0.005,
            )
            if end:
                roundel("Collar", (x, y, h + 0.97), 0.092, 0.045, GOLD)
                lamp(x, y, h + 1.015, 0.115)
        for offset, r, m in [(0.89, 0.043, WOOD), (0.82, 0.014, GOLD), (0.26, 0.019, GOLD)]:
            rod("Handrail", [(x, -stair["bottom"], offset), (x, b, DECK + offset)], r, m)
    for i in range(n):
        box(
            "Central stair web",
            (mid, -stair["bottom"] + run * (i + 0.5), 0),
            (right - left - 2 * a, run, rise * (i + 1)),
            DARK,
        )
    section("Promenade")
    for start, end in [(0, west), (east, 18.8)]:
        count = round((end - start) / 0.83)
        pitch = (end - start) / count
        for k in range(count + 1):
            x = start + pitch * k
            box("Gallery post", (x, -0.14, DECK), (0.056, 0.07, 0.87), INK, 0.005)
            if k == count:
                continue
            cx = x + pitch / 2
            for radius, mat in [(0.335, INK), (0.276, GOLD)]:
                p = [
                    (cx + radius * cos(j * pi / 14), -0.14, DECK + 0.4 + radius * sin(j * pi / 14))
                    for j in range(15)
                ]
                rod(
                    "Arcade",
                    [(cx + radius, -0.14, DECK + 0.06), *p, (cx - radius, -0.14, DECK + 0.06)],
                    0.016,
                    mat,
                )
            rod("Finial", [(cx, -0.14, DECK + 0.06), (cx, -0.14, DECK + 0.42)], 0.012, GOLD)
            oval("Leaf", Vector((cx, -0.14, DECK + 0.46)), Vector((0.067, 0, 0)), Vector((0, 0, 0.116)), GOLD)
        for h, w, m in [(0.03, 0.065, INK), (0.78, 0.035, GOLD), (0.825, 0.08, WOOD)]:
            box("Parapet", ((start + end) / 2, -0.14, DECK + h), (end - start, 0.115, w), m, 0.008)
    for x in (west, east):
        box("Landing return", (x, 0.27, DECK + 0.83), (0.09, 0.82, 0.08), WOOD, 0.012)
        for y in (0.09, 0.27, 0.45):
            box("Return spindle", (x, y, DECK), (0.024, 0.024, 0.83), GOLD)


def lamp(x, y, z, r):
    make_lathe(
        "Opal",
        [(r * sin(i * pi / 12), r * (1 - cos(i * pi / 12))) for i in range(13)],
        col,
        segments=16,
        location=(x, y, z),
        mat=bpy.data.materials[MILK],
    )
    roundel("Socket", (x, y, z + 1.91 * r), r * 0.42, 0.034, GOLD)


def planter(x, y, z, w, d):
    box("Glazed planter", (x, y, z), (w, d, 0.44), INK, 0.045)
    for h in [0.08, 0.407]:
        box("Gold band", (x, y, z + h), (w + 0.01, d + 0.01, 0.023), GOLD, 0.009)
    box("Soil", (x, y, z + 0.436), (w - 0.08, d - 0.08, 0.01), DARK)
    k = max(1, round(d / 0.6))
    for i in range(k):
        foliage(x, y - d / 2 + (i + 0.5) * d / k, z + 0.44, 0.83 if k > 1 else 1.09)


def foliage(x, y, z, s):
    # Fold each blade along a central vein, with a separate drooping tip.
    for m in (JADE, MOSS, SAGE):
        verts, faces = [], []
        for i in range(7):
            t = rng.random() * 2 * pi
            out = Vector((cos(t), sin(t), 0))
            side = Vector((-sin(t), cos(t), 0))
            up = Vector((0, 0, 1))
            base = Vector((x, y, z))
            length = rng.uniform(0.22, 0.56)
            height = 1.26 - 1.55 * length + rng.uniform(-0.1, 0.13)
            for j in range(6):
                u = j / 5
                c = base + s * (out * length * u + up * (height * u + 0.22 * sin(pi * u)))
                b = 0.083 * s * (sin(u * pi) ** 0.72)
                a = len(verts)
                verts.extend([c - side * b, c + up * b * 0.4, c + side * b])
                if j:
                    for v in (a, a + 1):
                        faces.append((v - 3, v - 2, v + 1, v))
        relief("Fern", verts, faces, m)


def bouquet(x, y, z):
    make_lathe(
        "Porcelain vase",
        [
            (0, 0),
            (0.06, 0),
            (0.092, 0.075),
            (0.088, 0.121),
            (0.043, 0.178),
            (0.043, 0.21),
            (0.028, 0.21),
            (0.028, 0.17),
        ],
        col,
        segments=16,
        location=(x, y, z),
        mat=bpy.data.materials["porcelain"],
    )
    roundel("Vase lip", (x, y, z + 0.2), 0.046, 0.012, GOLD)
    for i in range(7):
        angle = i * 2.4
        c = Vector((x + 0.14 * cos(angle), y + 0.14 * sin(angle), z + 0.33 + 0.075 * sin(i * 4.1)))
        base = Vector((x, y, z + 0.18))
        rod("Stem", [base, c], 0.005, MOSS)
        u = Vector((-sin(angle), cos(angle), 0))
        v = Vector((-0.72 * cos(angle), -0.72 * sin(angle), 0.69))
        for j in range(5):
            t = 2 * pi * j / 5
            a, b = cos(t) * u + sin(t) * v, cos(t) * v - sin(t) * u
            oval("Blossom", c + 0.031 * a, 0.037 * a, 0.024 * b, [CLAY, MILK, SUN][i % 3], 8)
        roundel("Pollen", c, 0.021, 0.023, SUN, segments=8)
        oval("Sprig", base.lerp(c, 0.53) + u * 0.05, u * 0.067, v * 0.019, SAGE, 8)


def landscape(x, y, z, yaw, w, h, variant):
    """Layered miniature landscape cut from curved bands, viewed along local +Y."""
    u = Vector((cos(yaw), sin(yaw), 0))
    v = Vector((0, 0, 1))
    normal = u.cross(v)
    p = Vector((x, y, z))
    for pad, depth, m in [
        (0.12, 0, DARK),
        (0.085, 0.035, GOLD),
        (0.056, 0.05, "porcelain"),
        (0, 0.06, "dawn"),
    ]:
        box("Frame", p + normal * depth - v * (pad / 2), (w + pad, 0.036, h + pad), m, 0.006, yaw)
    if variant % 3 == 1:
        # Pressed fern studies alternate with the topographic prints.
        for sign in (-1, 1):
            q = p + normal * 0.093 + u * w * 0.14 * sign
            stem = v * h * 0.69 + u * w * 0.12 * sign
            rod("Twig", [q + v * 0.12 * h, q + v * h * 0.12 + stem], 0.007, MOSS)
            for j in range(9):
                k = 1 if j % 2 else -1
                direction = (k * u * 0.075 * w + v * 0.072 * h) * (1 - j * 0.03)
                c = q + v * h * 0.12 + stem * (j / 10) + direction
                oval(
                    "Pressed leaf",
                    c,
                    direction * 1.15,
                    (v * 0.024 * h - k * u * 0.036 * w),
                    JADE if j % 2 else MOSS,
                    12,
                )
            oval("Bloom", q + v * h * 0.12 + stem, v * 0.071 * h, -u * 0.057 * w, CLAY if sign == 1 else SUN)
        return
    oval(
        "Setting sun",
        p + u * w * (0.21 if variant % 2 else -0.2) + v * h * 0.73 + normal * 0.08,
        v * h * 0.135,
        -u * h * 0.135,
        SUN,
        32,
    )
    for i, m in enumerate(["dusk", "lagoon", JADE, INK] if variant % 2 else [SUN, CLAY, "dusk", MOSS]):
        verts, faces = [], []
        for j in range(31):
            t = j / 30
            peak = 0.54 - i * 0.109 + 0.088 * sin(6 * t + i * 2 + variant * 3) + 0.034 * cos(11 * t + 3 * i)
            b = p + normal * (0.082 + 0.003 * i) + u * w * (t - 0.5)
            verts.extend((b, b + v * peak * h))
            a = j * 2
            if j:
                faces.append((a - 2, a, a + 1, a - 1))
        relief("Fells", verts, faces, m)


def sun_window():
    section("Botanical glass")
    # A radiating leaf canopy around a warm opal sun in the existing masonry opening.
    center = Vector((-0.115, -2.395, 2.09))
    u, v = Vector((0, 1, 0)), Vector((0, 0, 1))
    normal = u.cross(v)
    oval("Skylight", center, u * 1.73, v * 1.73, "lagoon", 72)
    for r, width, mat in [
        (1.67, 0.093, DARK),
        (1.55, 0.025, GOLD),
        (1.4, 0.017, INK),
        (0.58, 0.022, GOLD),
        (0.46, 0.024, INK),
    ]:
        rod(
            "Mullion",
            [center + normal * 0.09 + r * (u * cos(t * pi / 36) + v * sin(t * pi / 36)) for t in range(72)],
            width,
            mat,
            True,
        )
    oval("Sun", center + normal * 0.055, u * 0.49, v * 0.49, MILK, 48)
    for i in range(24):
        a = i * pi / 12
        axis = u * cos(a) + v * sin(a)
        side = v * cos(a) - u * sin(a)
        c = center + normal * 0.039 + axis * 0.99
        oval("Lead", c, axis * 0.419, side * 0.109, INK)
        oval("Petal", c + normal * 0.012, axis * 0.391, side * 0.09, ("dawn", SAGE, MILK, JADE)[i % 4])
        rod("Ray", [center + normal * 0.08 + axis * 1.39, center + normal * 0.08 + axis * 1.58], 0.012, GOLD)
    for height, py in [(0, -0.15), (DECK, PLAN["shelfCenter"] - 0.24)]:
        for x in [1.55, 4.14, 6.73, 9.32, 11.91]:
            # Vertical enamel inlays and paired brass leaves replace the eye insignia.
            y = py if height else -0.091
            box("Enamel", (x, y, height + 0.29), (0.378, 0.026, 1.31), "tapestry", 0.012)
            for sign in (-1, 1):
                box("Inlay", (x + 0.171 * sign, y - 0.015, height + 0.305), (0.008, 0.008, 1.28), GOLD)
            box("Filament", (x, y - 0.02, height + 0.41), (0.01, 0.009, 0.47), GOLD)
            for j in range(3):
                for sign in (-1, 1):
                    oval(
                        "Leaf",
                        Vector((x + sign * 0.059, y - 0.028, height + 0.53 + 0.13 * j)),
                        Vector((0.064 * sign, 0, 0.076)),
                        Vector((-0.028, 0, 0.025 * sign)),
                        GOLD,
                        12,
                    )


def textile():
    """Pack one UV-mapped, woven floral repeat with drawn borders, shared by all four rugs."""
    import numpy as np

    n = 768
    y, x = (np.indices((n, n), dtype=float) + 0.5) / n
    edge = np.minimum(np.minimum(x, 1 - x), np.minimum(y, 1 - y))
    u, v = x * 10, y * 8
    dx, dy = (u % 1) - 0.5, (v % 1) - 0.5
    a = np.arctan2(dy, dx)
    r = np.hypot(dx, dy)
    ink = np.zeros_like(x, dtype=int)
    ink[(abs(dx) + abs(dy) > 0.45) & (abs(dx) + abs(dy) < 0.55)] = 1
    ink[(abs(dx) + abs(dy) > 0.494) & (abs(dx) + abs(dy) < 0.506)] = 3
    ink[r < 0.26 + 0.078 * np.cos(8 * a)] = 2
    ink[r < 0.215 + 0.078 * np.cos(8 * a)] = 1
    ink[r < 0.14 + 0.045 * np.cos(4 * a)] = 4
    ink[r < 0.07] = 3
    ink[edge < 0.092] = 5
    ink[edge < 0.079] = 2
    ink[edge < 0.074] = 0
    ink[edge < 0.065] = 4
    along = np.where(np.minimum(x, 1 - x) < np.minimum(y, 1 - y), v, u)
    diamonds = abs((along * 2) % 1 - 0.5) + np.abs((edge - 0.043) * 18)
    ink[(edge < 0.065) & (diamonds < 0.34)] = 3
    ink[(edge < 0.065) & (diamonds < 0.21)] = 0
    ink[edge < 0.022] = 5
    ink[edge < 0.016] = 3
    ink[edge < 0.01] = 0
    # Alternating warp and weft threads keep the pattern legible from a seat.
    palette = (
        np.array([[21, 57, 60], [44, 99, 92], [135, 163, 131], [241, 185, 102], [171, 76, 45], [36, 37, 38]])
        / 255
    )
    weave = (
        np.random.default_rng(58).normal(1, 0.078, x.shape)
        + 0.078 * np.cos(y * n * 2.8)
        + 0.04 * np.sin(x * n * 2.92)
    )
    pixels = np.ones((n, n, 4), dtype=np.float32)
    pixels[:, :, :3] = np.clip(palette[ink] * weave[:, :, None], 0, 1)
    image = bpy.data.images.new("Garden kilim", n, n, alpha=False)
    image.pixels.foreach_set(pixels.ravel())
    image.pack()
    mat = bpy.data.materials.new("mat_rug_Garden")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = image
    mat.node_tree.links.new(tex.outputs["Color"], nodes.get("Principled BSDF").inputs["Base Color"])


def rug(x, y, z, w, d):
    obj = box("Kilim", (x, y, z + 0.001), (w, d, 0.006), "mat_rug_Garden")
    uv = obj.data.uv_layers.active
    for loop in obj.data.loops:
        p = obj.data.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = (p.x / w + 0.5, p.y / d + 0.5)


def reading_table(x, y, w, d, start):
    rug(x, y, DECK, w + 0.86, 3.3)
    box("Library table", (x, y, DECK + 0.68), (w, d, 0.064), WOOD, 0.022)
    box("Brass edge", (x, y, DECK + 0.7), (w + 0.003, d + 0.003, 0.012), GOLD, 0.005)
    box("Leather", (x, y, DECK + 0.744), (w - 0.16, d - 0.088, 0.004), MOSS)
    for side in (-1, 1):
        xx = x + side * (w / 2 - 0.18)
        box("Trestle", (xx, y, DECK), (0.13, 0.63, 0.68), DARK, 0.021)
        box("Shoe", (xx, y, DECK + 0.026), (0.18, 0.71, 0.072), GOLD, 0.009)
        roundel("Lamp", (xx, y, DECK + 0.748), 0.096, 0.035, GOLD)
        roundel("Lamp", (xx, y, DECK + 0.78), 0.018, 0.23, GOLD)
        lamp(xx, y, DECK + 1.01, 0.114)
    bouquet(x, y, DECK + 0.748)
    for i in range(4):
        side = 1 if i < 2 else -1
        px = x + (0.66 if i % 2 else -0.66)
        name = f"GardenChair{start + i}"
        obj = objects.new(name, None)
        chair = objects["R1.chair_L.mesh"].copy()
        chair.parent = obj
        chair.name = name + ".mesh"
        col.objects.link(chair)
        obj.location = (px, y + side * (d * 0.5 + 0.21), DECK + 0.008)
        obj.rotation_euler = (0, 0, 0 if side == 1 else pi)
        obj["table"] = "ReadingTable" + str(start)
        col.objects.link(obj)
        box("Blotter", (px, y + 0.25 * side, DECK + 0.749), (0.77, 0.375, 0.003), "tapestry", 0.001)
        # Leave an empty zone for the reader's private book on each blotter.
    pendant(x, y, 0.37)


def pendant(x, y, length):
    for dx, dz in [(-0.38, 0), (0, -0.15), (0.38, 0)]:
        h = 4.58 - length - dz
        roundel("Suspension", (x + dx, y, h), 0.009, 4.62 - h, INK, segments=8)
        lamp(x + dx, y, h - 0.26, 0.14)
        roundel("Pendant hood", (x + dx, y, h - 0.08), 0.208, 0.113, INK, 0.07)
        roundel("Bead", (x + dx, y, h - 0.086), 0.212, 0.014, GOLD)


def salon(x, y, z, first):
    rug(x, y, z, 4.46, 3.74)
    for i in range(4):
        sx = 1 if i % 2 else -1
        sy = 1 if i < 2 else -1
        seat = objects["H1"].copy()
        seat.name = f"Club{first + i}"
        seat.location = (x + sx * 1.29, y + sy * 0.8, z + (0.008 if z else 0.012))
        seat.rotation_euler.z = atan2(-sx * 1.29, sy * 0.8)
        col.objects.link(seat)
        for child in objects["H1"].children:
            copy = child.copy()
            copy.name = seat.name + child.name[2:]
            copy.parent = seat
            col.objects.link(copy)
            if "leg_" not in child.name:
                copy.material_slots[0].link = "OBJECT"
                copy.material_slots[0].material = bpy.data.materials["velvet"]
                copy.data = copy.data.copy()
                copy.data.materials[0] = bpy.data.materials["velvet"]
    roundel("Coffee table", (x, y, z + 0.012), 0.31, 0.05, GOLD)
    roundel("Drum", (x, y, z + 0.062), 0.24, 0.38, WOOD, 0.17)
    roundel("Coffee table", (x, y, z + 0.442), 0.551, 0.052, DARK, segments=48)
    roundel("Inlay", (x, y, z + 0.494), 0.537, 0.011, GOLD, segments=48)
    roundel("Inlay", (x, y, z + 0.505), 0.512, 0.008, WOOD, segments=48)
    bouquet(x, y, z + 0.513)
    for k, m in enumerate([INK, "porcelain", CLAY]):
        box("Journal", (x + 0.305, y - 0.08, z + 0.513 + 0.03 * k), (0.19, 0.248, 0.03), m, 0.006, 0.15 * k)
    pendant(x, y, 0.37 if z else 1.74)


def studio():
    # The browser replaces this collection with its batched, vertex-lit enclosure.
    section("Preview shell")
    box("Ceiling", (9.4, -3.375, 4.62), (19, 19.7, 0.12), WOOD)
    box("East", (18.88, -3.375, 0), (0.16, 19.7, 4.62), WOOD)
    box("South", (9.4, -13.28, 0), (19, 0.16, 4.62), WOOD)
    for x, y, yaw, upper in (
        [(x, -13.1, pi, False) for x in (3.52, 5.87, 12.92, 15.27)]
        + [(18.7, -z, -pi / 2, False) for z in (2.88, 5.17, 9.75)]
        + [(x, 6.24, 0, True) for x in (14.9, 17.36)]
        + [(18.7, z, -pi / 2, True) for z in (4.8, 2.34)]
    ):
        w, h = (0.62, 1.04) if upper else (0.68, 1.84)
        p = Vector((x, y, 3.75 if upper else 3.27))
        u, v = Vector((cos(yaw), sin(yaw), 0)), Vector((0, 0, 1))
        normal = u.cross(v)
        pts = [p - w * u - h * v, p + w * u - h * v] + [
            p + w * (cos(i * pi / 24) * u + sin(i * pi / 24) * v) for i in range(25)
        ]
        relief("Glass", pts, [list(range(len(pts)))], MILK)
        rod("Reveal", pts, 0.056, DARK, True)
        for j in range(1, 6):
            rod(
                "Fan",
                [p + normal * 0.02, p + normal * 0.02 + w * (cos(j * pi / 6) * u + sin(j * pi / 6) * v)],
                0.018,
                DARK,
            )
        for j in (-1, 0, 1):
            a = p + u * w * j + normal * 0.02
            rod("Bar", [a, a - v * h], 0.024, DARK)
        for j in (0, 0.5, 1):
            a = p - v * h * j + normal * 0.02
            rod("Bar", [a - u * w, a + u * w], 0.035, DARK)
    for name, eye, at in [
        ("Stair hall", (13.22, -6.24, 1.62), (14.34, 0, 1.59)),
        ("South salon", (12.17, -10.69, 1.63), (16.24, -10.72, 1.08)),
        ("Winter Garden", (12.9, 3.27, 3.84), (5.45, 2.82, 3.21)),
    ]:
        lens = bpy.data.cameras.new(name)
        lens.lens = 21
        cam = bpy.data.objects.new(name, lens)
        col.objects.link(cam)
        cam.location = eye
        cam.rotation_euler = (Vector(at) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.scene.camera = cam
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            area.spaces.active.region_3d.view_perspective = "CAMERA"
            area.spaces.active.overlay.show_overlays = False
            area.spaces.active.shading.color_type = "MATERIAL"


def build(layout, book_re):
    global objects
    rng.seed(839)
    objects = bpy.data.objects
    finishes()
    renovate(layout, book_re)
    textile()
    gallery()
    sun_window()
    section("Seminar tables")
    for i, (x, z, w, d) in enumerate(PLAN["desks"]):
        reading_table(x, -z, w, d, 20 + 4 * i)
    for i, (x, z, floor) in enumerate(PLAN["salons"]):
        section("Window salon" if floor else "South salon")
        salon(x, -z, floor, 28 + 4 * i)
    section("Planting and prints")
    for x, z, w, d in PLAN["planters"]:
        planter(x, -z, DECK if z < 0 else 0, w, d)
    for i, (x, y, z, yaw, w, h) in enumerate(
        [
            (0.06, 2.12, 2.96, pi / 2, 1.55, 1.05),
            (0.06, 4.39, 2.96, pi / 2, 1.55, 1.05),
            (12.96, 6.28, 2.89, 0, 1.13, 1.12),
            (16.13, 6.28, 2.96, 0, 0.83, 0.94),
            (18.67, 3.55, 2.97, -pi / 2, 0.82, 1.03),
            (18.67, -11.86, 1.48, -pi / 2, 1.75, 1.24),
            (9.42, -13.02, 1.57, pi, 2.11, 1.39),
            (17.54, -13.02, 1.62, pi, 1.25, 1.28),
            (0.09, -10.5, 1.67, pi / 2, 1.38, 1.14),
            (0.09, -12.15, 1.67, pi / 2, 1.38, 1.14),
            (0.08, -5.6, 2.42, pi / 2, 1.11, 1.21),
            (0.08, -8.2, 2.42, pi / 2, 1.11, 1.21),
        ]
    ):
        landscape(x, y, z, yaw, w, h, i)
    # Inset timber beams and pendant lights break up the cutaway's blank ceiling.
    for x in [1.05, 5.58, 10.13, 14.38, 18.48]:
        box("Rafter", (x, -3.39, 4.47), (0.15, 19.54, 0.14), DARK, 0.013)
        box("Rafter reveal", (x, -3.39, 4.463), (0.038, 19.54, 0.008), GOLD)
    for x, y in [(4.45, -3.87), (8.82, -3.87), (7.57, -10.82), (16.63, -5.23)]:
        pendant(x, y, 1.4)
    # Preview lights are stripped for WebGL, where the game pools nearby lights.
    section("Preview")
    for x, y, height in [
        (4, -3, 4),
        (10, -3, 4),
        (16, -9, 4),
        (5, -10, 4),
        (3, 3, 4.42),
        (9, 3, 4.42),
        (16, 3, 4.42),
    ]:
        data = bpy.data.lights.new("Warm skylight", "AREA")
        data.energy = 155 if y > 0 else 350
        data.color = (1, 0.82, 0.61)
        data.shape = "DISK"
        data.size = 4
        light = objects.new("Warm skylight", data)
        col.objects.link(light)
        light.location = (x, y, height)
    studio()
    bpy.context.view_layer.update()
