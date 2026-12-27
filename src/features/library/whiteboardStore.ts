export type PressureCurve = "soft" | "natural" | "firm";

export interface WhiteboardPlacementConfig {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Y rotation in radians; front face (+Z local) points along (sin(yaw), 0, cos(yaw)). */
  readonly yaw: number;
  readonly scale: number;
  /** Physical width and depth of the extracted WBoard_V1 frame in metres at scale 1. */
  readonly baseWidth: number;
  readonly baseDepth: number;
  readonly baseHeight: number;
  /** Distance from board center to the standing spot directly in front of the board. */
  readonly standOffset: number;
  /** Maximum distance from the board center where the "Use whiteboard" action activates. */
  readonly interactRange: number;
}

/**
 * Shared Winter Garden placement for the rolling whiteboard (public/library/whiteboard.glb).
 * Placed on the open parquet floor between the reading desks (x <= 11.7),
 * stair landing (z <= 3.04), circular salon (x >= 15.8), and south vitrine (z >= 7.99).
 * Facing north (yaw = Math.PI) greets readers walking down either staircase head-on.
 */
export const WHITEBOARD_PLACEMENT: WhiteboardPlacementConfig = {
  x: 13.85,
  y: 0.012,
  z: 5.4,
  yaw: Math.PI,
  scale: 1.15,
  baseWidth: 1.457,
  baseDepth: 0.5089,
  baseHeight: 1.8769,
  standOffset: 1.45,
  interactRange: 2.8,
};

/** Axis-aligned collision footprint matching RoomWalk [cx, cz, fullWidth, fullDepth]. */
export function whiteboardFootprint(
  cfg: WhiteboardPlacementConfig = WHITEBOARD_PLACEMENT,
): [number, number, number, number] {
  const w = cfg.baseWidth * cfg.scale;
  const d = cfg.baseDepth * cfg.scale;
  const absCos = Math.abs(Math.cos(cfg.yaw));
  const absSin = Math.abs(Math.sin(cfg.yaw));
  return [cfg.x, cfg.z, absCos * w + absSin * d, absSin * w + absCos * d];
}

export function whiteboardStandPoint(
  cfg: WhiteboardPlacementConfig = WHITEBOARD_PLACEMENT,
): { x: number; z: number; yaw: number } {
  const nx = Math.sin(cfg.yaw);
  const nz = Math.cos(cfg.yaw);
  return {
    x: cfg.x + nx * cfg.standOffset,
    z: cfg.z + nz * cfg.standOffset,
    // Look directly back toward the board center.
    yaw: Math.atan2(-nx, -nz),
  };
}

export const WHITEBOARD_BOARD_COLOR = "#fcfaf5";
export const WHITEBOARD_CANVAS_WIDTH = 1280;
export const WHITEBOARD_CANVAS_HEIGHT = 792; // Matches 1.616:1 surface aspect of WBoard_V1.

export const PRESSURE_CURVE_GAMMA: Record<PressureCurve, number> = {
  soft: 0.62,
  natural: 1.0,
  firm: 1.55,
};

export const PRESSURE_CURVE_LABEL: Record<PressureCurve, string> = {
  soft: "Soft",
  natural: "Natural",
  firm: "Firm",
};

export function clampPressure(raw: number): number {
  if (!Number.isFinite(raw)) return 0.5;
  return Math.max(0.01, Math.min(1, raw));
}

/**
 * Applies a graphic-tablet pressure sensitivity curve.
 * - "soft" (< 1) boosts light strokes so low-pressure Wacom/Huion pens feel thick sooner.
 * - "natural" (= 1) preserves raw hardware pressure verbatim.
 * - "firm" (> 1) requires heavier force to hit maximum line width.
 */
export function applyPressureCurve(pressure: number, curve: PressureCurve): number {
  const clamped = clampPressure(pressure);
  const gamma = PRESSURE_CURVE_GAMMA[curve];
  if (gamma === 1) return clamped;
  return Math.max(0.01, Math.min(1, clamped ** gamma));
}

/**
 * Resamples recorded stylus pressure samples to align 1-to-1 with an Excalidraw
 * freedraw element's deduplicated point array.
 */
export function resamplePressures(samples: readonly number[], targetLength: number): number[] {
  if (targetLength <= 0) return [];
  if (samples.length === 0) return new Array<number>(targetLength).fill(0.5);
  if (samples.length === targetLength) return samples.map(clampPressure);
  if (targetLength === 1) return [clampPressure(samples[0]!)];
  if (samples.length === 1) return new Array<number>(targetLength).fill(clampPressure(samples[0]!));

  const out: number[] = new Array(targetLength);
  const lastSrc = samples.length - 1;
  const lastDst = targetLength - 1;
  for (let i = 0; i < targetLength; i += 1) {
    const pos = (i / lastDst) * lastSrc;
    const lo = Math.floor(pos);
    const hi = Math.min(lastSrc, lo + 1);
    const t = pos - lo;
    const p = samples[lo]! * (1 - t) + samples[hi]! * t;
    out[i] = clampPressure(p);
  }
  return out;
}

/**
 * Detects whether a recorded pointer sequence exhibits real hardware pressure variation
 * (as opposed to a mouse or non-pressure stylus sending a constant 0.5).
 */
export function hasVariablePressure(samples: readonly number[]): boolean {
  if (samples.length < 2) return false;
  let min = Infinity;
  let max = -Infinity;
  for (const s of samples) {
    if (!Number.isFinite(s)) continue;
    if (s < min) min = s;
    if (s > max) max = s;
  }
  return Number.isFinite(min) && max - min > 0.015;
}

export interface PersistedWhiteboardState {
  version: 1;
  updatedAt: string;
  backgroundColor: string;
  elements: unknown[];
  files: Record<string, unknown>;
}

export interface WhiteboardPreferences {
  penMode: boolean;
  pressureCurve: PressureCurve;
}

const DEFAULT_PREFS: WhiteboardPreferences = {
  penMode: false,
  pressureCurve: "natural",
};

const boardKey = (spaceId: string) => `shelf.whiteboard.v1.${spaceId}`;
const PREFS_KEY = "shelf.whiteboard.prefs.v1";

export function loadWhiteboardState(spaceId: string): PersistedWhiteboardState | null {
  try {
    const raw = localStorage.getItem(boardKey(spaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedWhiteboardState> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.elements)) return null;
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      backgroundColor:
        typeof parsed.backgroundColor === "string" ? parsed.backgroundColor : WHITEBOARD_BOARD_COLOR,
      elements: parsed.elements,
      files:
        parsed.files && typeof parsed.files === "object" && !Array.isArray(parsed.files)
          ? (parsed.files as Record<string, unknown>)
          : {},
    };
  } catch {
    return null;
  }
}

export function saveWhiteboardState(
  spaceId: string,
  state: Omit<PersistedWhiteboardState, "version" | "updatedAt">,
): boolean {
  try {
    const payload: PersistedWhiteboardState = {
      version: 1,
      updatedAt: new Date().toISOString(),
      backgroundColor: state.backgroundColor || WHITEBOARD_BOARD_COLOR,
      elements: state.elements,
      files: state.files ?? {},
    };
    localStorage.setItem(boardKey(spaceId), JSON.stringify(payload));
    return true;
  } catch {
    // Storage quota exceeded or disabled — keep working in memory.
    return false;
  }
}

export function clearWhiteboardState(spaceId: string): void {
  try {
    localStorage.removeItem(boardKey(spaceId));
  } catch {
    // Ignore storage failures.
  }
}

export function loadWhiteboardPreferences(): WhiteboardPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<WhiteboardPreferences> | null;
    const curve = parsed?.pressureCurve;
    return {
      penMode: parsed?.penMode === true,
      pressureCurve:
        curve === "soft" || curve === "natural" || curve === "firm" ? curve : "natural",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function saveWhiteboardPreferences(prefs: WhiteboardPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage failures.
  }
}

/** Draws an inviting clean board texture when a space has no sketches yet. */
export function drawWelcomeBoard(canvas: HTMLCanvasElement): void {
  canvas.width = WHITEBOARD_CANVAS_WIDTH;
  canvas.height = WHITEBOARD_CANVAS_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = WHITEBOARD_BOARD_COLOR;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle architectural dot grid matching Excalidraw feel.
  ctx.fillStyle = "rgba(44, 34, 24, 0.10)";
  const step = 44;
  for (let y = 32; y < canvas.height - 20; y += step) {
    for (let x = 32; x < canvas.width - 20; x += step) {
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Gentle brass corner border.
  ctx.strokeStyle = "rgba(138, 102, 54, 0.28)";
  ctx.lineWidth = 4;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);

  // Hand-drawn style header underline.
  ctx.strokeStyle = "#1f5f56";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(390, 392);
  ctx.quadraticCurveTo(640, 382, 890, 394);
  ctx.stroke();

  ctx.fillStyle = "#241d17";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "600 66px Georgia, serif";
  ctx.fillText("Reading Room Whiteboard", canvas.width / 2, 326);

  ctx.fillStyle = "#5c4d3e";
  ctx.font = "500 32px system-ui, -apple-system, sans-serif";
  ctx.fillText("Sketch diagrams, notes & explanations together", canvas.width / 2, 466);

  ctx.fillStyle = "#1f5f56";
  ctx.font = "600 26px system-ui, -apple-system, sans-serif";
  ctx.fillText("Click board or press E to draw · Tablet pressure supported", canvas.width / 2, 544);
}
