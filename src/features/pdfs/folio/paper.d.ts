  export const PAPER_TYPES: Record<string, { gsm: number; surface: number; sheen: number; shade: number }>;
  export function reliefOf(type: string): unknown;
  export function resolvePaper(
    p?: unknown,
    opts?: { scanTone?: string | null; lived?: number; type?: boolean; strong?: boolean },
  ): {
    type: string;
    flex: number;
    phys: { sag: number; airy: number; ring: number };
    cockleK: number;
    skin: number[] | null;
    wear: number;
    settings: { age: number };
    [key: string]: unknown;
  };
  export function applyPaper(u: Record<string, { value: unknown }>, r: unknown, pageW: number, pageH: number): void;
