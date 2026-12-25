"""Full Principled BSDF PBR material library, procedural woods/leathers/glass, and image texture loader (§6)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import bpy

from .primitives import hex_to_linear_rgba


TEX_DIR = Path(__file__).resolve().parent.parent / "assets" / "textures"


def _load_image(filename: str, colorspace: str = "sRGB") -> bpy.types.Image:
    path = TEX_DIR / filename
    if not path.is_file():
        raise FileNotFoundError(f"Missing texture file: {path}")
    img = bpy.data.images.get(filename)
    if img is None:
        img = bpy.data.images.load(str(path), check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def _new_mat(name: str) -> tuple[bpy.types.Material, bpy.types.NodeTree, bpy.types.Node, bpy.types.Node]:
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
    if mat.node_tree is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, nt, bsdf, out


def make_clay_material(name: str = "mat_clay") -> bpy.types.Material:
    mat, _nt, bsdf, _out = _new_mat(name)
    bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba("#9A958E")
    bsdf.inputs["Roughness"].default_value = 0.82
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    return mat


def _make_wood_mat(
    name: str,
    hex_dark: str,
    hex_light: str,
    rough_lo: float,
    rough_hi: float,
    grain_scale: tuple[float, float, float] = (2.0, 22.0, 4.0),
    distortion: float = 0.8,
    bump_strength: float = 0.12,
    coat: float = 0.0,
    coat_rough: float = 0.22,
    ao_dark: float = 0.25,
) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = grain_scale
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 3.5
    noise.inputs["Detail"].default_value = 8.0
    noise.inputs["Roughness"].default_value = 0.62
    noise.inputs["Distortion"].default_value = distortion
    nt.links.new(mp.outputs["Vector"], noise.inputs["Vector"])

    # Color mix between dark and light grain
    mix_col = nt.nodes.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    mix_col.inputs["A"].default_value = hex_to_linear_rgba(hex_dark)
    mix_col.inputs["B"].default_value = hex_to_linear_rgba(hex_light)
    nt.links.new(noise.outputs["Fac"], mix_col.inputs["Factor"])

    if ao_dark > 0.0:
        ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao.samples = 8
        ao.inputs["Distance"].default_value = 0.14
        nt.links.new(mix_col.outputs["Result"], ao.inputs["Color"])
        ao_mix = nt.nodes.new("ShaderNodeMix")
        ao_mix.data_type = "RGBA"
        ao_mix.blend_type = "MULTIPLY"
        ao_mix.inputs["Factor"].default_value = ao_dark
        nt.links.new(mix_col.outputs["Result"], ao_mix.inputs["A"])
        nt.links.new(ao.outputs["AO"], ao_mix.inputs["B"])
        nt.links.new(ao_mix.outputs["Result"], bsdf.inputs["Base Color"])
    else:
        nt.links.new(mix_col.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness variation
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.25
    mr.inputs["From Max"].default_value = 0.78
    mr.inputs["To Min"].default_value = rough_lo
    mr.inputs["To Max"].default_value = rough_hi
    nt.links.new(noise.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough

    if bump_strength > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = 0.004
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def _make_leather_mat(
    name: str,
    hex_base: str,
    hex_crevice: str,
    rough_lo: float,
    rough_hi: float,
    ao_dist: float = 0.085,
    ao_strength: float = 0.65,
) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")

    # Fine leather grain
    pore = nt.nodes.new("ShaderNodeTexNoise")
    pore.inputs["Scale"].default_value = 180.0
    pore.inputs["Detail"].default_value = 8.0
    pore.inputs["Roughness"].default_value = 0.7
    nt.links.new(tc.outputs["Object"], pore.inputs["Vector"])

    # Broad subtle wear mottling
    wear = nt.nodes.new("ShaderNodeTexNoise")
    wear.inputs["Scale"].default_value = 4.5
    wear.inputs["Detail"].default_value = 4.0
    nt.links.new(tc.outputs["Object"], wear.inputs["Vector"])

    # AO darkening in tufted button wells & deep folds!
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 12
    ao.inputs["Distance"].default_value = ao_dist

    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0.25
    ramp.inputs["From Max"].default_value = 0.92
    ramp.inputs["To Min"].default_value = 0.0
    ramp.inputs["To Max"].default_value = 1.0
    nt.links.new(ao.outputs["AO"], ramp.inputs["Value"])

    mix_col = nt.nodes.new("ShaderNodeMix")
    mix_col.data_type = "RGBA"
    mix_col.inputs["A"].default_value = hex_to_linear_rgba(hex_crevice)
    mix_col.inputs["B"].default_value = hex_to_linear_rgba(hex_base)
    nt.links.new(ramp.outputs["Result"], mix_col.inputs["Factor"])

    # Subtle color modulation from wear
    mix_wear = nt.nodes.new("ShaderNodeMix")
    mix_wear.data_type = "RGBA"
    mix_wear.blend_type = "MULTIPLY"
    mix_wear.inputs["Factor"].default_value = 0.14
    nt.links.new(mix_col.outputs["Result"], mix_wear.inputs["A"])
    nt.links.new(wear.outputs["Color"], mix_wear.inputs["B"])
    nt.links.new(mix_wear.outputs["Result"], bsdf.inputs["Base Color"])

    # Roughness: polished crests (high AO -> low rough), duller recesses (low AO -> high rough)
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.0
    mr.inputs["From Max"].default_value = 1.0
    mr.inputs["To Min"].default_value = rough_hi
    mr.inputs["To Max"].default_value = rough_lo
    nt.links.new(ramp.outputs["Result"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    bsdf.inputs["Coat Weight"].default_value = 0.14
    bsdf.inputs["Coat Roughness"].default_value = 0.30

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.075
    bump.inputs["Distance"].default_value = 0.002
    nt.links.new(pore.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def _make_metal_mat(
    name: str,
    hex_col: str,
    metallic: float,
    rough_lo: float,
    rough_hi: float,
    bump_strength: float = 0.05,
) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 16.0
    noise.inputs["Detail"].default_value = 6.0
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])

    bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(hex_col)
    bsdf.inputs["Metallic"].default_value = metallic

    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.25
    mr.inputs["From Max"].default_value = 0.78
    mr.inputs["To Min"].default_value = rough_lo
    mr.inputs["To Max"].default_value = rough_hi
    nt.links.new(noise.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

    if bump_strength > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = 0.002
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def _make_rug_mat(
    name: str,
    tex_filename: str,
    weave_norm_img: bpy.types.Image,
    weave_scale: tuple[float, float] = (24.0, 16.0),
    tint_mult: float = 0.92,
    sat_mult: float = 1.15,
    spec_level: float = 0.06,
    sheen: float = 0.12,
) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")

    img = _load_image(tex_filename, "sRGB")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tc.outputs["UV"], tex.inputs["Vector"])

    # Gentle wear/fade multiplier
    hsv = nt.nodes.new("ShaderNodeHueSaturation")
    hsv.inputs["Value"].default_value = tint_mult
    hsv.inputs["Saturation"].default_value = sat_mult
    nt.links.new(tex.outputs["Color"], hsv.inputs["Color"])
    nt.links.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])

    bsdf.inputs["Roughness"].default_value = 0.92
    bsdf.inputs["Specular IOR Level"].default_value = spec_level
    bsdf.inputs["Sheen Weight"].default_value = sheen
    bsdf.inputs["Sheen Roughness"].default_value = 0.72

    # Fine woven thread normal map
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (weave_scale[0], weave_scale[1], 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    ntex = nt.nodes.new("ShaderNodeTexImage")
    ntex.image = weave_norm_img
    nt.links.new(mp.outputs["Vector"], ntex.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.35
    nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def _make_image_mat(
    name: str,
    tex_filename: str,
    roughness: float = 0.72,
    coat: float = 0.0,
    coat_rough: float = 0.15,
    val_mult: float = 1.0,
) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = _load_image(tex_filename, "sRGB")
    nt.links.new(tc.outputs["UV"], tex.inputs["Vector"])

    if abs(val_mult - 1.0) > 1e-3:
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Value"].default_value = val_mult
        nt.links.new(tex.outputs["Color"], hsv.inputs["Color"])
        nt.links.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    return mat


def _make_clear_glass_mat(name: str, roughness: float = 0.04, reflection_boost: float = 0.08) -> bpy.types.Material:
    """Thin architectural glass (Transparent + subtle Fresnel Glossy) so vitrines & portraits stay crisp and clear."""
    mat, nt, _bsdf, out = _new_mat(name)
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")

    transp = nt.nodes.new("ShaderNodeBsdfTransparent")
    transp.inputs["Color"].default_value = (0.97, 0.97, 0.97, 1.0)

    glossy = nt.nodes.new("ShaderNodeBsdfGlossy")
    glossy.inputs["Color"].default_value = (0.95, 0.93, 0.90, 1.0)
    glossy.inputs["Roughness"].default_value = roughness

    lw = nt.nodes.new("ShaderNodeLayerWeight")
    lw.inputs["Blend"].default_value = reflection_boost

    # Keep glass reflection subtle (3%..22%) so crimson velvet & portraits are never washed out by glare
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.0
    mr.inputs["From Max"].default_value = 1.0
    mr.inputs["To Min"].default_value = 0.03
    mr.inputs["To Max"].default_value = 0.24
    nt.links.new(lw.outputs["Fresnel"], mr.inputs["Value"])

    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(mr.outputs["Result"], mix.inputs["Fac"])
    nt.links.new(transp.outputs["BSDF"], mix.inputs[1])
    nt.links.new(glossy.outputs["BSDF"], mix.inputs[2])

    # Shadow rays pass straight through glass cleanly
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix_sh = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Shadow Ray"], mix_sh.inputs["Fac"])
    nt.links.new(mix.outputs["Shader"], mix_sh.inputs[1])
    nt.links.new(transp.outputs["BSDF"], mix_sh.inputs[2])
    nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])
    return mat


def _make_stained_glass_mat(
    name: str,
    hex_col: str,
    emit_strength: float,
    lit_mode: bool,
) -> bpy.types.Material:
    """Mottled iridescent stained glass with angle-dependent vibrancy (brighter face-on in P, recessed in W)."""
    mat, nt, bsdf, out = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")

    # Fine cloudy glass noise + tiny bright flecks
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 18.0
    noise.inputs["Detail"].default_value = 7.0
    noise.inputs["Roughness"].default_value = 0.68
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])

    vor = nt.nodes.new("ShaderNodeTexVoronoi")
    vor.inputs["Scale"].default_value = 55.0
    nt.links.new(tc.outputs["Object"], vor.inputs["Vector"])

    base_rgba = hex_to_linear_rgba(hex_col)
    dark_rgba = (base_rgba[0] * 0.42, base_rgba[1] * 0.42, base_rgba[2] * 0.42, 1.0)

    mix_c = nt.nodes.new("ShaderNodeMix")
    mix_c.data_type = "RGBA"
    mix_c.inputs["A"].default_value = dark_rgba
    mix_c.inputs["B"].default_value = base_rgba
    nt.links.new(noise.outputs["Fac"], mix_c.inputs["Factor"])

    # Sparkle highlight flecks
    fleck = nt.nodes.new("ShaderNodeMapRange")
    fleck.inputs["From Min"].default_value = 0.0
    fleck.inputs["From Max"].default_value = 0.16
    fleck.inputs["To Min"].default_value = 1.6
    fleck.inputs["To Max"].default_value = 0.85
    fleck.clamp = True
    nt.links.new(vor.outputs["Distance"], fleck.inputs["Value"])

    bsdf.inputs["Roughness"].default_value = 0.18
    bsdf.inputs["IOR"].default_value = 1.52
    bsdf.inputs["Transmission Weight"].default_value = 0.65
    nt.links.new(mix_c.outputs["Result"], bsdf.inputs["Base Color"])

    if lit_mode:
        # Angle-dependent glow: Layer Weight (Facing) is higher face-on in P than at oblique angle in W!
        lw = nt.nodes.new("ShaderNodeLayerWeight")
        lw.inputs["Blend"].default_value = 0.35
        inv_f = nt.nodes.new("ShaderNodeMath")
        inv_f.operation = "SUBTRACT"
        inv_f.inputs[0].default_value = 1.15
        nt.links.new(lw.outputs["Facing"], inv_f.inputs[1])

        mul1 = nt.nodes.new("ShaderNodeMath")
        mul1.operation = "MULTIPLY"
        nt.links.new(inv_f.outputs["Value"], mul1.inputs[0])
        nt.links.new(fleck.outputs["Result"], mul1.inputs[1])

        mul2 = nt.nodes.new("ShaderNodeMath")
        mul2.operation = "MULTIPLY"
        mul2.inputs[1].default_value = emit_strength
        nt.links.new(mul1.outputs["Value"], mul2.inputs[0])

        nt.links.new(mix_c.outputs["Result"], bsdf.inputs["Emission Color"])
        nt.links.new(mul2.outputs["Value"], bsdf.inputs["Emission Strength"])
    else:
        bsdf.inputs["Emission Strength"].default_value = 0.0

    # Let tinted light transmit cleanly through glass on shadow rays
    lp = nt.nodes.new("ShaderNodeLightPath")
    transp = nt.nodes.new("ShaderNodeBsdfTransparent")
    nt.links.new(mix_c.outputs["Result"], transp.inputs["Color"])
    mix_sh = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Shadow Ray"], mix_sh.inputs["Fac"])
    nt.links.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])
    nt.links.new(transp.outputs["BSDF"], mix_sh.inputs[2])
    nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])
    return mat


def _make_book_mat(name: str, hex_tint: str, atlas_img: bpy.types.Image) -> bpy.types.Material:
    mat, nt, bsdf, _ = _new_mat(name)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = atlas_img
    nt.links.new(tc.outputs["UV"], tex.inputs["Vector"])

    mul = nt.nodes.new("ShaderNodeMix")
    mul.data_type = "RGBA"
    mul.blend_type = "MULTIPLY"
    mul.inputs["Factor"].default_value = 0.85
    nt.links.new(tex.outputs["Color"], mul.inputs["A"])
    mul.inputs["B"].default_value = hex_to_linear_rgba(hex_tint)
    nt.links.new(mul.outputs["Result"], bsdf.inputs["Base Color"])

    bsdf.inputs["Roughness"].default_value = 0.62
    bsdf.inputs["Specular IOR Level"].default_value = 0.25
    return mat


def build_materials(lit_mode: bool = True) -> dict[str, bpy.types.Material]:
    """Build the complete PBR shader library matching §6 starting values and artwork manifests."""
    mats: dict[str, bpy.types.Material] = {}

    weave_norm = _load_image("rug_weave_normal.png", "Non-Color")
    book_atlas = _load_image("book_spines_atlas.png", "sRGB")

    # 1. Architectural wood planks (weathered neutral-warm walnut/oak + subtle pale honey repairs)
    mats["plank_mid"] = _make_wood_mat("mat_plank_mid", "#3F3124", "#66523E", 0.42, 0.62, grain_scale=(0.8, 18.0, 2.0), distortion=1.1, bump_strength=0.24, ao_dark=0.35)
    mats["plank_dark"] = _make_wood_mat("mat_plank_dark", "#2B2118", "#4B3B2B", 0.40, 0.60, grain_scale=(0.8, 20.0, 2.0), distortion=1.2, bump_strength=0.24, ao_dark=0.35)
    mats["plank_warm"] = _make_wood_mat("mat_plank_warm", "#4A3A2A", "#735B44", 0.44, 0.62, grain_scale=(0.9, 16.0, 2.0), distortion=1.0, bump_strength=0.22, ao_dark=0.30)
    mats["plank_honey"] = _make_wood_mat("mat_plank_honey", "#7F6A4A", "#A89068", 0.44, 0.60, grain_scale=(0.9, 17.0, 2.0), distortion=0.9, bump_strength=0.20, ao_dark=0.25)

    sub, _, b_sub, _ = _new_mat("mat_subfloor_dark")
    b_sub.inputs["Base Color"].default_value = hex_to_linear_rgba("#1A110B")
    b_sub.inputs["Roughness"].default_value = 0.85
    mats["subfloor_dark"] = sub

    baf, _, b_baf, _ = _new_mat("mat_baffle_black")
    b_baf.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1.0)
    b_baf.inputs["Roughness"].default_value = 1.0
    b_baf.inputs["Specular IOR Level"].default_value = 0.0
    mats["baffle_black"] = baf

    # 2. Walls, trim, window surround
    mats["wall_plaster"] = _make_wood_mat("mat_wall_plaster", "#2B2017", "#3A2C20", 0.78, 0.90, grain_scale=(4.0, 4.0, 4.0), distortion=0.35, bump_strength=0.05, ao_dark=0.30)
    mats["wall_cap"] = _make_wood_mat("mat_wall_cap", "#705D4A", "#8B755E", 0.48, 0.64, grain_scale=(2.0, 12.0, 2.0), bump_strength=0.08)
    mats["window_surround"] = _make_wood_mat("mat_window_surround", "#745D46", "#947A5E", 0.45, 0.65, grain_scale=(3.0, 12.0, 3.0), bump_strength=0.12)
    mats["window_reveal"] = _make_wood_mat("mat_window_reveal", "#27201A", "#382E25", 0.65, 0.80, grain_scale=(3.0, 6.0, 3.0), bump_strength=0.08)

    # 3. Bookcases, furniture woods, lecterns, step stools
    mats["walnut_stack"] = _make_wood_mat("mat_walnut_stack", "#3A2014", "#553321", 0.35, 0.51, grain_scale=(2.0, 14.0, 4.0), distortion=1.1, bump_strength=0.10, ao_dark=0.35)
    mats["walnut_dark"] = _make_wood_mat("mat_walnut_dark", "#2A160D", "#3F2316", 0.33, 0.49, grain_scale=(2.0, 14.0, 4.0), distortion=1.0, bump_strength=0.09, ao_dark=0.35)
    mats["eye_relief"] = _make_wood_mat("mat_eye_relief", "#745431", "#9C774B", 0.36, 0.52, grain_scale=(4.0, 8.0, 4.0), bump_strength=0.14, ao_dark=0.45)
    mats["console_walnut"] = _make_wood_mat("mat_console_walnut", "#3E2113", "#643A24", 0.27, 0.41, grain_scale=(1.5, 10.0, 2.5), distortion=2.1, bump_strength=0.07, coat=0.22, coat_rough=0.20)
    mats["desk_top"] = _make_wood_mat("mat_desk_top", "#4C422D", "#726445", 0.30, 0.52, grain_scale=(2.5, 4.5, 3.0), distortion=1.9, bump_strength=0.08, coat=0.04, coat_rough=0.35)
    mats["chair_windsor"] = _make_wood_mat("mat_chair_windsor", "#212516", "#353A22", 0.32, 0.48, grain_scale=(3.0, 12.0, 3.0), bump_strength=0.07)
    mats["lectern_wood"] = _make_wood_mat("mat_lectern_wood", "#472C1C", "#6C462E", 0.34, 0.50, grain_scale=(3.0, 12.0, 3.0), distortion=1.4, bump_strength=0.12, ao_dark=0.45)
    mats["step_oak"] = _make_wood_mat("mat_step_oak", "#7C5B3A", "#9E7850", 0.42, 0.58, grain_scale=(2.0, 14.0, 2.0), bump_strength=0.10)

    # 4. Leathers (Chesterfield vintage cognac: calibrated to D seat [71,42,19] & upper roll [98,60,35])
    mats["sofa_leather"] = _make_leather_mat("mat_sofa_leather", "#6C4A33", "#27170D", 0.30, 0.46, ao_dist=0.09, ao_strength=0.68)
    mats["sofa_seat_leather"] = _make_leather_mat("mat_sofa_seat_leather", "#4B3320", "#1D1109", 0.38, 0.54, ao_dist=0.08, ao_strength=0.65)
    mats["sofa_leather_dark"] = _make_leather_mat("mat_sofa_leather_dark", "#3A2212", "#160A04", 0.40, 0.56, ao_dist=0.06)
    mats["wing_leather"] = _make_leather_mat("mat_wing_leather", "#421F17", "#1A0A07", 0.30, 0.48, ao_dist=0.10)

    # 5. Metals & Banker's shade
    mats["wrought_iron"] = _make_metal_mat("mat_wrought_iron", "#27211B", 0.75, 0.37, 0.58, bump_strength=0.08)
    mats["lead_came"] = _make_metal_mat("mat_lead_came", "#1E1B18", 0.65, 0.48, 0.65, bump_strength=0.06)
    mats["brass"] = _make_metal_mat("mat_brass", "#C39249", 1.0, 0.18, 0.34, bump_strength=0.03)

    bg, _, b_bg, _ = _new_mat("mat_banker_green")
    b_bg.inputs["Base Color"].default_value = hex_to_linear_rgba("#04240B")
    b_bg.inputs["Roughness"].default_value = 0.16
    b_bg.inputs["Coat Weight"].default_value = 0.55
    b_bg.inputs["Coat Roughness"].default_value = 0.08
    mats["banker_green"] = bg

    bi, _, b_bi, _ = _new_mat("mat_banker_inner")
    b_bi.inputs["Base Color"].default_value = hex_to_linear_rgba("#EFE6CF")
    b_bi.inputs["Roughness"].default_value = 0.42
    if lit_mode:
        b_bi.inputs["Emission Color"].default_value = hex_to_linear_rgba("#FFD996")
        b_bi.inputs["Emission Strength"].default_value = 0.25
    mats["banker_inner"] = bi

    # 6. Wall sconce cream shade (calibrated rich amber gold -> W lower shade #D09D39 B=161)
    sc, _, b_sc, _ = _new_mat("mat_sconce_shade")
    b_sc.inputs["Base Color"].default_value = hex_to_linear_rgba("#D8A230")
    b_sc.inputs["Roughness"].default_value = 0.65
    if lit_mode:
        b_sc.inputs["Emission Color"].default_value = hex_to_linear_rgba("#E69400")
        b_sc.inputs["Emission Strength"].default_value = 0.96
    mats["sconce_shade"] = sc

    # 7. Paper, mat board, frames, marble statuette, crimson velvet
    mats["paper_cream"] = _make_wood_mat("mat_paper_cream", "#CBB184", "#DFC89E", 0.68, 0.86, grain_scale=(12.0, 12.0, 12.0), distortion=0.2, bump_strength=0.03, ao_dark=0.10)
    mc, _, b_mc, _ = _new_mat("mat_mat_cream")
    b_mc.inputs["Base Color"].default_value = hex_to_linear_rgba("#D6CEBE")
    b_mc.inputs["Roughness"].default_value = 0.85
    mats["mat_cream"] = mc

    fd, _, b_fd, _ = _new_mat("mat_frame_dark")
    b_fd.inputs["Base Color"].default_value = hex_to_linear_rgba("#1A1613")
    b_fd.inputs["Roughness"].default_value = 0.36
    mats["frame_dark"] = fd

    sm, _, b_sm, _ = _new_mat("mat_statue_marble")
    b_sm.inputs["Base Color"].default_value = hex_to_linear_rgba("#DDD5C5")
    b_sm.inputs["Roughness"].default_value = 0.44
    b_sm.inputs["Subsurface Weight"].default_value = 0.15
    b_sm.inputs["Subsurface Scale"].default_value = 0.015
    mats["statue_marble"] = sm

    vv, _, b_vv, _ = _new_mat("mat_vitrine_velvet")
    b_vv.inputs["Base Color"].default_value = hex_to_linear_rgba("#641217")
    b_vv.inputs["Roughness"].default_value = 0.90
    b_vv.inputs["Sheen Weight"].default_value = 0.70
    b_vv.inputs["Sheen Roughness"].default_value = 0.50
    mats["vitrine_velvet"] = vv

    rf, _, b_rf, _ = _new_mat("mat_rug_fringe")
    b_rf.inputs["Base Color"].default_value = hex_to_linear_rgba("#B5AAA0")
    b_rf.inputs["Roughness"].default_value = 0.92
    mats["rug_fringe"] = rf

    # 8. Clear display glass & picture glazing
    mats["display_glass"] = _make_clear_glass_mat("mat_display_glass", roughness=0.04, reflection_boost=0.10)
    mats["picture_glass"] = _make_clear_glass_mat("mat_picture_glass", roughness=0.05, reflection_boost=0.05)

    # 9. Four distinct Persian rugs + deep matte burgundy runners
    mats["rug_A"] = _make_rug_mat("mat_rug_A", "rug_A.png", weave_norm, (30.0, 20.0), tint_mult=0.58)
    mats["rug_B"] = _make_rug_mat("mat_rug_B", "rug_B.png", weave_norm, (16.0, 24.0), tint_mult=0.56)
    mats["rug_C"] = _make_rug_mat("mat_rug_C", "rug_C.png", weave_norm, (26.0, 18.0), tint_mult=0.68)
    mats["rug_D4"] = _make_rug_mat("mat_rug_D4", "rug_D4.png", weave_norm, (22.0, 22.0), tint_mult=0.64)
    mats["runner_burgundy"] = _make_rug_mat("mat_runner_burgundy", "runner_burgundy.png", weave_norm, (18.0, 10.0), tint_mult=2.25, sat_mult=0.72, spec_level=0.02, sheen=0.04)

    # 10. Hero & secondary artwork image textures
    mats["portrait_uniform"] = _make_image_mat("mat_portrait_uniform", "portrait_uniform.png", roughness=0.55, val_mult=0.92)
    mats["portrait_sepia"] = _make_image_mat("mat_portrait_sepia", "portrait_sepia.png", roughness=0.62, val_mult=0.92)
    mats["globe_map"] = _make_image_mat("mat_globe_map", "globe_map.png", roughness=0.32, coat=0.52, coat_rough=0.12, val_mult=0.62)
    mats["manuscript_pages"] = _make_image_mat("mat_manuscript_pages", "manuscript_spread.png", roughness=0.88, val_mult=0.23)
    for k in range(1, 5):
        mats[f"small_photo_{k}"] = _make_image_mat(f"mat_small_photo_{k}", f"small_photo_{k}.png", roughness=0.68)
    for k in range(1, 3):
        mats[f"pier_photo_{k}"] = _make_image_mat(f"mat_pier_photo_{k}", f"pier_photo_{k}.png", roughness=0.68)

    # 11. Ten varied antique book leather spine materials
    book_palette = [
        "#4E2B1E",  # deep umber
        "#253D29",  # forest green
        "#6D2421",  # faded crimson
        "#55532A",  # muted olive
        "#222C42",  # dark navy
        "#B59E78",  # old vellum
        "#5C2122",  # oxblood
        "#3A281E",  # dark espresso
        "#7D5533",  # warm calfskin
        "#3E3B33",  # slate cloth
    ]
    for idx, hx in enumerate(book_palette):
        mats[f"book_{idx}"] = _make_book_mat(f"mat_book_{idx}", hx, book_atlas)

    # 12. Thirteen rich jewel stained-glass shaders (calibrated so AgX keeps deep saturation, not pastel white!)
    glass_specs = {
        "glass_ivory": ("#EADCB8", 0.58),
        "glass_iris_blue": ("#2E44E0", 0.68),
        "glass_crescent": ("#FFF2CE", 0.85),
        "glass_gold": ("#E8B848", 0.56),
        "glass_amber": ("#D47C12", 0.38),
        "glass_orange": ("#E64A0E", 0.48),
        "glass_hot_pink": ("#FF141C", 1.18),   # Saturated crimson targeting W hot glass #ED4139 B=104
        "glass_crimson": ("#B5161A", 0.42),
        "glass_violet": ("#4B24CC", 0.54),
        "glass_olive": ("#595C14", 0.24),
        "glass_emerald": ("#1D8A1A", 0.36),
        "glass_lime": ("#5CB516", 0.42),
        "glass_deep_brown": ("#542B0C", 0.18),
    }
    for gkey, (hx, em) in glass_specs.items():
        mats[gkey] = _make_stained_glass_mat(f"mat_{gkey}", hx, em, lit_mode=lit_mode)

    return mats
