export function clamp(x: number, a: number, b: number): number;
export function lerp(a: number, b: number, t: number): number;
export function smoothstep(edge0: number, edge1: number, x: number): number;
export function smoothDamp(
  current: number,
  target: number,
  state: { v: number },
  smoothTime: number,
  dt: number,
): number;
