  export class Lighting {
    dispose(): void;
    at: number;
    evening: import("three").Color;
    pagesRead: number;
    slots: Array<{
      id: string;
      active: boolean;
      far?: boolean;
      cone?: unknown;
      feet?: import("three").Vector3[];
      foot: number;
      there: number;
      placed?: boolean;
      [key: string]: unknown;
    } | null>;
    store: {
      choice: string;
      room: string | null;
      day: number;
      dark: boolean;
      settings: Record<string, Record<string, unknown>>;
    };
    active: unknown[];
    constructor(app: unknown);
    toggle(id: string, on?: boolean): void;
    lightCandle(minutes: number): void;
    snuffCandle(): void;
    gust(dir: number, strength: number): void;
    update(dt: number): number;
    beforeRender(renderer: import("three").WebGLRenderer): void;
    save(): void;
  }
