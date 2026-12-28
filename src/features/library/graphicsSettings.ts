export type GraphicsTier = "standard" | "high";

export const HIGH_GRAPHICS_STORAGE_KEY = "shelf.highGraphics";

export interface GraphicsHardwareHints {
  hardwareConcurrency?: number;
  deviceMemory?: number;
  viewportWidth?: number;
  coarsePointer?: boolean;
  reducedMotion?: boolean;
  rendererString?: string | null;
}

export interface GraphicsProfile {
  highGraphics: boolean;
  tier: GraphicsTier;
  movingPixelBudget: number;
  restingPixelBudget: number;
  maxDprMovingDesktop: number;
  maxDprMovingMobile: number;
  maxDprRestingDesktop: number;
  maxDprRestingMobile: number;
  shadowMapSize: number;
  maxAnisotropy: number;
  dynamicPointLights: number;
  dedicatedWindowLight: boolean;
  hemiIntensity: number;
  fillIntensity: number;
  spineAtlasHeight: number;
  maxSpineOverlays: number;
  nearbySpineBays: number;
  nearbySpineRange: number;
  spineReceiveShadow: boolean;
  readerLodEnterM: number;
  readerLodExitM: number;
}

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|mesa\s*offscreen|microsoft basic render|warpsoftware/i;

export function isSoftwareWebGLRenderer(rendererString?: string | null): boolean {
  return Boolean(rendererString && SOFTWARE_RENDERER_RE.test(rendererString));
}

export function detectHardwareHints(rendererString?: string | null): GraphicsHardwareHints {
  const nav = typeof navigator !== "undefined"
    ? (navigator as Navigator & { deviceMemory?: number })
    : undefined;
  const win = typeof window !== "undefined" ? window : undefined;
  const matchMedia = win?.matchMedia?.bind(win);
  return {
    hardwareConcurrency: nav?.hardwareConcurrency,
    deviceMemory: nav?.deviceMemory,
    viewportWidth: win?.innerWidth,
    coarsePointer: Boolean(matchMedia?.("(pointer: coarse)").matches),
    reducedMotion: Boolean(matchMedia?.("(prefers-reduced-motion: reduce)").matches),
    rendererString: rendererString ?? null,
  };
}

/**
 * Performant default for lower-end hardware: defaults High Graphics OFF on
 * mobile, touch-primary, reduced-motion, software WebGL, low-memory (<= 4 GB),
 * or <= 6-core devices; enables High Graphics by default only on higher-end
 * multi-core desktop hardware.
 */
export function detectDefaultHighGraphics(hints: GraphicsHardwareHints = detectHardwareHints()): boolean {
  if (hints.reducedMotion) return false;
  if (hints.coarsePointer) return false;
  if (typeof hints.viewportWidth === "number" && hints.viewportWidth < 900) return false;
  if (isSoftwareWebGLRenderer(hints.rendererString)) return false;
  if (typeof hints.deviceMemory === "number" && hints.deviceMemory <= 4) return false;
  if (typeof hints.hardwareConcurrency !== "number" || hints.hardwareConcurrency < 8) return false;
  if (typeof hints.deviceMemory === "number" && hints.deviceMemory < 8) return false;
  return true;
}

export function loadSavedHighGraphics(hints?: GraphicsHardwareHints): boolean {
  try {
    const raw = localStorage.getItem(HIGH_GRAPHICS_STORAGE_KEY);
    if (raw === "on" || raw === "true") return true;
    if (raw === "off" || raw === "false") return false;
  } catch {
    // Storage unavailable (private mode or tests) — fall through to hardware default.
  }
  return detectDefaultHighGraphics(hints);
}

export function saveHighGraphics(enabled: boolean): void {
  try {
    localStorage.setItem(HIGH_GRAPHICS_STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // Session-only preference when storage is blocked.
  }
}

export function getGraphicsProfile(highGraphics: boolean): GraphicsProfile {
  if (highGraphics) {
    return {
      highGraphics: true,
      tier: "high",
      movingPixelBudget: 1_000_000,
      restingPixelBudget: 2_100_000,
      maxDprMovingDesktop: 2.0,
      maxDprMovingMobile: 1.5,
      maxDprRestingDesktop: 2.0,
      maxDprRestingMobile: 1.5,
      shadowMapSize: 2048,
      maxAnisotropy: 8,
      dynamicPointLights: 3,
      dedicatedWindowLight: true,
      hemiIntensity: 0.85,
      fillIntensity: 0.45,
      spineAtlasHeight: 4096,
      maxSpineOverlays: 96,
      nearbySpineBays: 4,
      nearbySpineRange: 4.5,
      spineReceiveShadow: true,
      readerLodEnterM: 3.3,
      readerLodExitM: 2.7,
    };
  }
  return {
    highGraphics: false,
    tier: "standard",
    movingPixelBudget: 520_000,
    restingPixelBudget: 1_150_000,
    maxDprMovingDesktop: 1.15,
    maxDprMovingMobile: 1.0,
    maxDprRestingDesktop: 1.5,
    maxDprRestingMobile: 1.25,
    shadowMapSize: 1024,
    maxAnisotropy: 4,
    dynamicPointLights: 1,
    dedicatedWindowLight: false,
    hemiIntensity: 0.96,
    fillIntensity: 0.52,
    spineAtlasHeight: 2048,
    maxSpineOverlays: 64,
    nearbySpineBays: 2,
    nearbySpineRange: 3.8,
    spineReceiveShadow: false,
    readerLodEnterM: 2.1,
    readerLodExitM: 1.75,
  };
}

export function computeRoomPixelRatio(
  width: number,
  height: number,
  dpr: number,
  moving: boolean,
  highGraphics = true,
  deviceMemory?: number,
): number {
  const profile = getGraphicsProfile(highGraphics);
  const mobile = width < 768;
  let effectiveDpr = dpr || 1;
  if (moving && typeof deviceMemory === "number" && deviceMemory <= 4) {
    effectiveDpr = Math.min(effectiveDpr, 1);
  }
  const dprCap = moving
    ? (mobile ? profile.maxDprMovingMobile : profile.maxDprMovingDesktop)
    : (mobile ? profile.maxDprRestingMobile : profile.maxDprRestingDesktop);
  const budget = moving ? profile.movingPixelBudget : profile.restingPixelBudget;
  return Math.max(
    0.5,
    Math.min(effectiveDpr, dprCap, Math.sqrt(budget / Math.max(1, width * height))),
  );
}
