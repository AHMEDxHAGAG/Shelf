export type GraphicsTier = "low" | "medium" | "high";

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

// Suggest Medium only on capable desktops. High is always an explicit choice.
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

export function suggestedTier(hints?: GraphicsHardwareHints): GraphicsTier {
  try {
    const old = localStorage.getItem(HIGH_GRAPHICS_STORAGE_KEY);
    if (old === "on" || old === "true") return "medium";
    if (old === "off" || old === "false") return "low";
  } catch { /* Use hardware hints if storage is blocked. */ }
  return detectDefaultHighGraphics(hints) ? "medium" : "low";
}

export function getGraphicsProfile(tier: GraphicsTier): GraphicsProfile {
  if (tier === "high") {
    return {
      ...getGraphicsProfile("medium"), tier,
      movingPixelBudget: 5_000_000, restingPixelBudget: 8_300_000,
      maxDprMovingDesktop: 2.5, maxDprRestingDesktop: 2.5,
      maxDprMovingMobile: 2, maxDprRestingMobile: 2,
      shadowMapSize: 4096, maxAnisotropy: 16, dynamicPointLights: 6,
      hemiIntensity: .62, fillIntensity: .36,
      nearbySpineBays: 6, nearbySpineRange: 6,
      readerLodEnterM: 6, readerLodExitM: 5.5,
    };
  }
  if (tier === "medium") {
    return {
      tier,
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
    tier,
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
  tier: GraphicsTier = "medium",
  deviceMemory?: number,
): number {
  const profile = getGraphicsProfile(tier);
  const mobile = width < 768;
  let effectiveDpr = dpr || 1;
  // Supersample stair rails, book spines and brass edges on 1x displays.
  if (tier === "high") effectiveDpr = Math.max(1.5, effectiveDpr);
  if (tier !== "high" && moving && typeof deviceMemory === "number" && deviceMemory <= 4) {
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
