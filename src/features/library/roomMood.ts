import * as THREE from "three";

export const moods = [
  "Golden hour",
  "Conservatory morning",
  "Rainy evening",
  "Candlelit midnight",
] as const;
export type Mood = (typeof moods)[number];
export function moodPalette(name: Mood, high: boolean) {
  const base = [
    high ? 0xffeddc : 0xffe7ce,
    high ? 0xffddb0 : 0xffeace,
    high ? 0xd5e4ff : 0xeee3dd,
    0xffcb8c,
    1,
    1,
    1,
  ];
  switch (name) {
    case "Conservatory morning":
      return [0xe4f7ff, 0xfff3d7, 0xcbeaff, 0xffe9b2, 1.19, 1.22, 1.14];
    case "Rainy evening":
      return [0xb6cbee, 0xc8dcff, 0xb6c9f9, 0x92b4ee, 0.76, 0.76, 0.73];
    case "Candlelit midnight":
      return [0xb49acd, 0xffaf6b, 0x8e94c9, 0x7768ad, 0.58, 0.42, 0.5];
    default:
      return base;
  }
}

// Reuse the scene's light rig. No extra light/shader permutations or per-frame PMREM bake.
export function transitionMood(
  scene: THREE.Scene,
  hemi: THREE.HemisphereLight,
  key: THREE.DirectionalLight,
  fill: THREE.DirectionalLight,
  window: THREE.PointLight,
  name: Mood,
  high: boolean,
) {
  const p = moodPalette(name, high);
  const lights = [hemi, key, fill, window];
  const colors = lights.map((l) => l.color.clone()),
    targets = lights.map((_, i) => new THREE.Color(p[i]!));
  const start = [key.intensity, scene.environmentIntensity, window.intensity];
  const end = [
    (high ? 2.15 : 1.72) * p[4]!,
    (high ? 0.28 : 0.65) * p[5]!,
    (high ? 9 : 5) * p[6]!,
  ];
  let t = 0;
  return (dt: number) => {
    t = Math.min(1, t + dt / 0.75);
    const u = t * t * (3 - 2 * t);
    lights.forEach((l, i) => l.color.lerpColors(colors[i]!, targets[i]!, u));
    key.intensity = THREE.MathUtils.lerp(start[0]!, end[0]!, u);
    scene.environmentIntensity = THREE.MathUtils.lerp(start[1]!, end[1]!, u);
    window.intensity = THREE.MathUtils.lerp(start[2]!, end[2]!, u);
    return t < 1;
  };
}
