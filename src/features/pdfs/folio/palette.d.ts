  export class Palette {
    bg: import("three").Color;
    paint: import("three").Color;
    constructor();
    set(theme: string, look?: { cloth: string } | null, now?: boolean): void;
    under(u: Record<string, { value: unknown }>): void;
    update(dt: number, evening: import("three").Color): boolean;
  }
