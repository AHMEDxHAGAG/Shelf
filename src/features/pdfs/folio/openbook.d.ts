export class OpenBook {
    dispose(): void;
  mats: Record<string, import("three").ShaderMaterial>;
  group: import("three").Group;
  rest: { key: string };
  shape: {
    hL: number;
    hR: number;
    foot: [number, number];
    side: Array<{ h: number }>;
    at(sd: number, v: number, s: number, out: { x: number; z: number; a: number }): void;
  };
  job: unknown;
  open: number;
  hurt: { wear: number; seed: number };
  rig: unknown;
  glow: unknown;
  constructor(mats: Record<string, import("three").ShaderMaterial>);
  use(d: unknown, art?: unknown): void;
  set(hL: number, hR: number, open?: number): boolean;
  cross(a: unknown, b: unknown, dir: number, T: number, e: number): void;
  setRig(rig: unknown, glow?: unknown): void;
  relight(sync?: boolean): void;
  lightPages(lit?: unknown): void;
  work(ms: number): boolean;
  fly(renderer: import("three").WebGLRenderer, sheets: unknown[]): void;
  flatEnd(sd: number): number;
  static reach(d: unknown): number;
}
