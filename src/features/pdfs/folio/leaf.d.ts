export class Leaf {
  mesh: import("three").Mesh;
  P: Float32Array;
  side: number;
  resting: boolean;
  close: import("three").Texture | null;
  restMat: import("three").ShaderMaterial[];
  airMat: import("three").ShaderMaterial[];
  setClose(face: number, tex: import("three").Texture | null, at?: { x0: number; y0: number; x1: number; y1: number }): void;
  u: {
    readingRtl: { value: number };
    leafTint: { value: import("three").Color };
    paperSeed: { value: import("three").Vector2 };
    [key: string]: { value: unknown };
  };
  k: number | null;
  past: unknown;
  constructor(paper: unknown);
  become(k: number): void;
  setPages(
    front: import("three").Texture | null,
    back: import("three").Texture | null,
    inkFront: import("three").Texture | null,
    inkBack: import("three").Texture | null,
  ): void;
  setPast(past: unknown, cockle?: number): void;
  setInk(front: import("three").Texture | null, back: import("three").Texture | null): void;
  rest(rest: unknown, sd: number, H: number): void;
  stick(rest: unknown, sd: number, H: number, over: number): void;
  fly(chart: number, order: number): void;
  sample(out: unknown): unknown;
}
