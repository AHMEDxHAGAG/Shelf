  export class PaperMaps {
    dispose(): void;
    u: Record<string, { value: unknown }>;
    years: {
      scuff(): void;
      take(k: number | null, book: unknown, paper: unknown, soil: number, quick: boolean): unknown;
      release(past: unknown): void;
      work?(): boolean;
    };
    near: import("three").WebGLRenderTarget;
    far: import("three").WebGLRenderTarget;
    cockle: import("three").WebGLRenderTarget;
    constructor(
      renderer: import("three").WebGLRenderer,
      opts: { aniso?: number; changed?: () => void; relief: (type: string) => unknown },
    );
    use(type?: string): Promise<void>;
    prepare(type?: string): void;
  }
