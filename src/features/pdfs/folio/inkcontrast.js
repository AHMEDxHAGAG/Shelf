// Ink lives in a separate texture: adapt only its displayed color, never saved RGB.
// The 0.36 floor is in linear light, before the page lighting/tone mapping pass.
export const NIGHT_INK_GLSL = /* glsl */ `
vec3 nightInk(vec3 color) {
  float peak = max(color.r, max(color.g, color.b));
  return max(color * (0.72 / max(0.2, peak)), vec3(0.36));
}

vec3 inkOnDarkPage(vec3 night, vec4 ink) {
  float dye = smoothstep(0.2, 0.38, dot(ink.rgb, vec3(0.2126, 0.7152, 0.0722)));
  vec3 glow = night + 0.55 * nightInk(ink.rgb);
  vec3 pen = nightInk(min(ink.rgb, vec3(1.0)));
  return mix(night, mix(pen, glow, dye), ink.a);
}
`;
