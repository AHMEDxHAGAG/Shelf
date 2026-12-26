# /// script
# dependencies = ["numpy", "pillow", "trimesh>=4", "embreex", "scipy"]
# ///
"""Run with uv on the Blender export, before Meshopt encoding."""

from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageFilter
from trimesh.ray.ray_pyembree import RayMeshIntersector

assets = Path(__file__).resolve().parents[3] / "public/library"
room = trimesh.load_scene(assets / "room.glb", process=False)
# Only immovable furniture contributes. Sliding chairs still cast real-time shadows.
meshes = []
for name in room.graph.nodes_geometry:
    if not name.startswith("Static_"):
        continue
    transform, key = room.graph[name]
    mesh = room.geometry[key].copy().apply_transform(transform)
    if mesh.bounds[1, 1] > .02 and mesh.bounds[0, 1] < 1.95:
        meshes.append(mesh)
if not meshes:
    raise ValueError("Run on the uncompressed Blender room export")
rays = RayMeshIntersector(trimesh.util.concatenate(meshes))

# glTF +Z runs down the image. Sample the open hemisphere and a broad
# source above the west aisle. Jitter each pixel to break up banding.
width, height = 1152, 810
samples = 48
rng = np.random.default_rng(4317)
result = np.zeros((height, width), dtype=np.float32)
for row in range(0, height, 30):
    z, x = np.mgrid[row:row+30, :width]
    x = (x.ravel() + .5) * (18.8 / width)
    z = (z.ravel() + .5) * (13.22 / height)
    origins = np.column_stack([x, np.full_like(x, .017), z])
    rotation = rng.uniform(0, 2 * np.pi, len(x))
    blocked = np.zeros_like(x)
    for i in range(samples):
        a = rotation + i * 2.399963
        r = np.sqrt((i + rng.random(len(x))) / samples)
        if i % 2:
            direction = np.column_stack([r * np.cos(a), np.sqrt(1 - r*r), r * np.sin(a)])
        else:
            direction = np.column_stack([4.5 + 2.7 * r * np.cos(a) - x, np.full_like(x, 4.7),
                                         7.3 + 2.7 * r * np.sin(a) - z])
        blocked += rays.intersects_any(origins, direction)
    falloff = np.exp(-((x - 5.6) / 8.5)**2 - ((z - 6.6) / 6.2)**2)
    power = (.46 + .54 * falloff) * (1 - .88 * blocked / samples)
    result[row:row+30] = power.reshape(-1, width)
im = Image.fromarray(np.round(result * 255).astype(np.uint8))
im.filter(ImageFilter.GaussianBlur(1.05)).save(assets / "floor-light.webp", quality=93)
