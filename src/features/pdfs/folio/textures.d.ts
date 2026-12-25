  export function canvasTexture(
    canvas: HTMLCanvasElement,
    opts?: { srgb?: boolean; repeat?: [number, number] | null; aniso?: number },
  ): import("three").CanvasTexture;
  export function standInPage(
    aspect?: number,
    opts?: { lines?: boolean; tone?: string | null },
  ): HTMLCanvasElement;
