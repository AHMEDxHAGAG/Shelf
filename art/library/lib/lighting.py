"""Temporary clay lighting, calibrated Cycles lighting rig, volumetric haze, and render configuration (§7)."""

from __future__ import annotations

import math
from typing import Any

import bpy
from mathutils import Vector

from .primitives import link_obj, make_bounds_box


def kelvin_to_rgb(kelvin: float) -> tuple[float, float, float]:
    """Approximate blackbody RGB color (linearized gently for warm library lights)."""
    t = max(1000.0, min(12000.0, kelvin)) / 100.0
    if t <= 66.0:
        r = 1.0
        g = max(0.0, min(1.0, (99.4708 * math.log(t) - 161.1196) / 255.0))
        b = 0.0 if t <= 19.0 else max(0.0, min(1.0, (138.5177 * math.log(t - 10.0) - 305.0448) / 255.0))
    else:
        r = max(0.0, min(1.0, (329.6987 * ((t - 60.0) ** -0.1332)) / 255.0))
        g = max(0.0, min(1.0, (288.1222 * ((t - 60.0) ** -0.0755)) / 255.0))
        b = 1.0
    return (r ** 2.2, g ** 2.2, b ** 2.2)


def configure_render_engine(quality: str = "draft", seed: int = 4317, exposure: float = 0.0) -> None:
    """Configure Cycles with GPU (OptiX -> CUDA -> CPU fallback), AgX, black world, opaque film."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.render.film_transparent = False
    scene.render.use_compositing = False
    scene.render.use_sequencer = False

    # Color management: AgX neutral look, exposure 0, gamma 1 (§7.1)
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "None"
    except Exception:
        pass
    scene.view_settings.exposure = float(exposure)
    scene.view_settings.gamma = 1.0

    # Pure black world
    world = bpy.data.worlds.get("LibraryWorld") or bpy.data.worlds.new("LibraryWorld")
    scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    wout = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.0, 0.0, 0.0, 1.0)
    bg.inputs["Strength"].default_value = 0.0
    nt.links.new(bg.outputs["Background"], wout.inputs["Surface"])

    # GPU selection (OptiX preferred on RTX 3050)
    prefs = bpy.context.preferences.addons["cycles"].preferences
    device_set = False
    for dev_type in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = dev_type
            prefs.get_devices()
            devs = [d for d in prefs.devices if d.type == dev_type]
            if devs:
                for d in prefs.devices:
                    d.use = (d.type == dev_type)
                scene.cycles.device = "GPU"
                device_set = True
                break
        except Exception:
            continue
    if not device_set:
        scene.cycles.device = "CPU"

    scene.cycles.seed = int(seed)
    scene.cycles.use_animated_seed = False
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass

    if quality == "draft":
        scene.cycles.samples = 32
        scene.cycles.adaptive_threshold = 0.03
        scene.cycles.max_bounces = 6
        scene.cycles.diffuse_bounces = 3
        scene.cycles.glossy_bounces = 3
        scene.cycles.transmission_bounces = 6
        scene.cycles.volume_bounces = 1
    elif quality == "medium":
        scene.cycles.samples = 128
        scene.cycles.adaptive_threshold = 0.012
        scene.cycles.max_bounces = 8
        scene.cycles.diffuse_bounces = 4
        scene.cycles.glossy_bounces = 4
        scene.cycles.transmission_bounces = 8
        scene.cycles.volume_bounces = 2
    else:  # final (§7.7)
        scene.cycles.samples = 512
        scene.cycles.adaptive_threshold = 0.005
        scene.cycles.max_bounces = 10
        scene.cycles.diffuse_bounces = 4
        scene.cycles.glossy_bounces = 4
        scene.cycles.transmission_bounces = 8
        scene.cycles.volume_bounces = 2


def add_area_light(
    name: str,
    location: tuple[float, float, float],
    target: tuple[float, float, float],
    size_x: float,
    size_y: float,
    energy: float,
    color_rgb: tuple[float, float, float],
    col: bpy.types.Collection,
    shape: str = "RECTANGLE",
    spread_deg: float = 180.0,
    visible_camera: bool = False,
) -> bpy.types.Object:
    ldata = bpy.data.lights.new(name, type="AREA")
    ldata.shape = shape
    ldata.size = size_x
    if shape == "RECTANGLE":
        ldata.size_y = size_y
    ldata.energy = energy
    ldata.color = color_rgb
    if hasattr(ldata, "spread"):
        ldata.spread = math.radians(spread_deg)
    lobj = bpy.data.objects.new(name, ldata)
    loc = Vector(location)
    tgt = Vector(target)
    lobj.location = loc
    lobj.rotation_euler = (tgt - loc).to_track_quat("-Z", "Y").to_euler()
    lobj.visible_camera = visible_camera
    link_obj(lobj, col)
    return lobj


def add_point_light(
    name: str,
    location: tuple[float, float, float],
    energy: float,
    radius: float,
    color_rgb: tuple[float, float, float],
    col: bpy.types.Collection,
) -> bpy.types.Object:
    ldata = bpy.data.lights.new(name, type="POINT")
    ldata.energy = energy
    ldata.shadow_soft_size = radius
    ldata.color = color_rgb
    lobj = bpy.data.objects.new(name, ldata)
    lobj.location = Vector(location)
    lobj.visible_camera = False
    link_obj(lobj, col)
    return lobj


def setup_temporary_lights(col: bpy.types.Collection) -> None:
    """Broad neutral temporary lights for blockout / geometry / surface review stages."""
    add_area_light("Tmp_Key", (6.0, -14.0, 9.0), (7.0, -5.0, 0.5), 8.0, 6.0, 2600.0, (1.0, 0.96, 0.90), col)
    add_area_light("Tmp_Fill", (16.0, -4.0, 8.0), (6.0, -6.0, 1.0), 8.0, 6.0, 1100.0, (0.90, 0.94, 1.0), col)
    add_area_light("Tmp_Rim", (1.0, -2.0, 4.0), (8.0, -7.0, 1.0), 4.0, 4.0, 600.0, (1.0, 0.92, 0.80), col)


def setup_library_lighting(
    layout: dict[str, Any],
    col: bpy.types.Collection,
    enable_haze: bool = True,
) -> None:
    """Calibrated warm moody library Cycles lighting rig + bounded rear/window haze (§7)."""
    fc = layout["fixed_centers"]
    cfg = layout.get("lighting", {})

    # 1. Soft neutral-warm Key Area light centered over lower-left boards (bright lower-left #81664F, fading smoothly across room)
    key_energy = float(cfg.get("key_energy", 365.0))
    add_area_light(
        "Light_Key",
        tuple(cfg.get("key_loc", (1.2, -13.6, 5.2))),
        tuple(cfg.get("key_tgt", (3.6, -10.4, 0.0))),
        4.6,
        3.2,
        key_energy,
        kelvin_to_rgb(5200.0),
        col,
        spread_deg=86.0,
    )

    # 2. Gentle neutral-warm Fill Area light giving balanced exposure to manuscript, sofa roll, reading desks & mid-floor
    fill_energy = float(cfg.get("fill_energy", 130.0))
    add_area_light(
        "Light_Fill",
        tuple(cfg.get("fill_loc", (10.8, -7.2, 5.4))),
        tuple(cfg.get("fill_tgt", (8.2, -7.5, 0.6))),
        4.6,
        3.6,
        fill_energy,
        kelvin_to_rgb(4900.0),
        col,
        spread_deg=96.0,
    )

    # 2b. Subtle dim east fill lifting spiral stair (#120D08 B=14), V3 display vitrine & round rug lounge
    add_area_light(
        "Light_EastDim",
        (16.0, -5.2, 5.2),
        (14.5, -3.5, 0.4),
        4.5,
        3.5,
        78.0,
        kelvin_to_rgb(4600.0),
        col,
        spread_deg=95.0,
    )

    # 3. Tight upper-gallery overhead fill keeping rear books rich dark brown (#231912) while leaving stair dark (#120D08)
    stack_energy = float(cfg.get("stack_fill_energy", 85.0))
    add_area_light(
        "Light_StackFill",
        (6.0, -1.6, 5.4),
        (6.4, 2.2, 2.6),
        8.5,
        2.2,
        stack_energy,
        kelvin_to_rgb(4400.0),
        col,
        spread_deg=72.0,
    )

    # 4. Stained-glass Window light source (§7.3): warm exterior disc + soft interior directional bounce
    win_ext_energy = float(cfg.get("window_ext_energy", 140.0))
    add_area_light(
        "Light_Window_Ext",
        (-0.55, -2.395, 2.09),
        (5.5, -4.2, 0.8),
        2.8,
        2.8,
        win_ext_energy,
        kelvin_to_rgb(4200.0),
        col,
        shape="DISK",
        spread_deg=72.0,
    )
    win_int_energy = float(cfg.get("window_int_energy", 75.0))
    add_area_light(
        "Light_Window_Int",
        (0.18, -2.395, 2.09),
        (7.5, -5.2, 0.5),
        2.2,
        2.2,
        win_int_energy,
        kelvin_to_rgb(4000.0),
        col,
        shape="DISK",
        spread_deg=64.0,
    )

    # 5. Subtle specular highlight kicker for reading desks & globe glint (positioned in reflection direction)
    desk_kicker_energy = float(cfg.get("desk_kicker_energy", 55.0))
    add_area_light(
        "Light_DeskKicker",
        (2.0, -2.0, 3.6),
        (7.6, -5.4, 0.74),
        2.4,
        1.4,
        desk_kicker_energy,
        kelvin_to_rgb(4800.0),
        col,
        spread_deg=68.0,
    )

    # 6. Five warm Wall Sconce local point lights (§7.4: warm localized pools on piers, wood & statuette)
    sconce_energy = float(cfg.get("sconce_energy", 11.0))
    sconce_offsets = {
        "sconce_west": (0.12, 0.0, 0.06),
        "sconce_lower_left": (0.0, -0.10, -0.02),
        "sconce_lower_right": (0.0, -0.10, -0.02),
        "sconce_upper_left": (0.0, -0.10, -0.02),
        "sconce_upper_right": (0.0, -0.10, -0.02),
    }
    warm_2600 = kelvin_to_rgb(2600.0)
    for skey, off in sconce_offsets.items():
        p = fc[skey]
        en = sconce_energy * (1.45 if skey == "sconce_west" else 1.0)
        add_point_light(
            f"Light_{skey}",
            (p[0] + off[0], p[1] + off[1], p[2] + off[2]),
            energy=en,
            radius=0.05,
            color_rgb=warm_2600,
            col=col,
        )

    # 7. Bounded subtle atmospheric haze strictly BELOW wall cap & roof so exterior sky void stays pure #000000 (§7.6)
    if enable_haze:
        haze_density = float(cfg.get("haze_density", 0.0026))
        haze_mat = bpy.data.materials.new("mat_haze_volume")
        if haze_mat.node_tree is None:
            haze_mat.use_nodes = True
        nt = haze_mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        vol = nt.nodes.new("ShaderNodeVolumeScatter")
        vol.inputs["Color"].default_value = (1.0, 0.88, 0.72, 1.0)
        vol.inputs["Density"].default_value = haze_density
        vol.inputs["Anisotropy"].default_value = 0.30
        nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])

        haze_box = make_bounds_box(
            "Atmosphere.HazeVolume",
            [0.05, 13.0, -3.9, 5.8, 0.25, 3.80],
            col,
            mat=haze_mat,
        )
        haze_box.display_type = "WIRE"
