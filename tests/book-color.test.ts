import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bookAppearance,
  bookColor,
  contrastRatio,
  deriveSpinePaletteFromRgb,
  extractSpinePaletteFromImage,
  getCachedSpinePalette,
} from "../src/features/shelf/bookColor";

const HEX_PATTERN = /^#[0-9a-f]{6}$/;

function hexToHsl(hex: string): [number, number, number] {
  const clean = hex.slice(1);
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return Math.min(diff, 360 - diff);
}

function makeLoadedImage(src: string, currentSrc = src, width = 240, height = 360): HTMLImageElement {
  const img = document.createElement("img");
  Object.defineProperty(img, "src", { value: src, configurable: true });
  Object.defineProperty(img, "currentSrc", { value: currentSrc, configurable: true });
  Object.defineProperty(img, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: height, configurable: true });
  return img;
}

function makePixelBuffer(
  fill: [number, number, number, number],
  paint?: (x: number, y: number) => [number, number, number, number] | undefined,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(24 * 36 * 4);
  for (let y = 0; y < 36; y += 1) {
    for (let x = 0; x < 24; x += 1) {
      const [r, g, b, a] = paint?.(x, y) ?? fill;
      const idx = (y * 24 + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return data;
}

function mockCanvas2d(data: Uint8ClampedArray | Error) {
  const drawImage = vi.fn();
  const getImageData = vi.fn(() => {
    if (data instanceof Error) throw data;
    return { data, width: 24, height: 36, colorSpace: "srgb" } as ImageData;
  });
  const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    return { drawImage, getImageData } as unknown as CanvasRenderingContext2D;
  });
  return { spy, drawImage, getImageData };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bookAppearance & bookColor fallbacks", () => {
  it("preserves deterministic archival cloth fallback values", () => {
    const first = bookAppearance("persuasion-1817");
    const second = bookAppearance("persuasion-1817");
    expect(first).toEqual(second);
    expect(bookColor("persuasion-1817")).toBe(first.cloth);
    expect(first.cloth).toMatch(HEX_PATTERN);
    expect(first.ink).toMatch(HEX_PATTERN);
    expect(typeof first.seed).toBe("number");
  });
});

describe("contrastRatio", () => {
  it("computes standard WCAG 2.x contrast ratios accurately", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#336699", "#336699")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 1);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
    expect(contrastRatio("#f7efe0", "#1c1914")).toBeGreaterThan(15);
    expect(contrastRatio("#253b4c", "#f7efe0")).toBeCloseTo(
      contrastRatio("#f7efe0", "#253b4c"),
      5,
    );
  });
});

describe("deriveSpinePaletteFromRgb", () => {
  const cases: Array<{ label: string; rgb: [number, number, number]; expectedHue?: number }> = [
    { label: "pure black", rgb: [0, 0, 0] },
    { label: "near black", rgb: [8, 8, 10] },
    { label: "deep navy", rgb: [14, 28, 58], expectedHue: 221 },
    { label: "midtone gray", rgb: [118, 118, 118] },
    { label: "midtone red", rgb: [180, 62, 54], expectedHue: 4 },
    { label: "midtone green", rgb: [68, 138, 92], expectedHue: 141 },
    { label: "midtone blue", rgb: [72, 112, 168], expectedHue: 215 },
    { label: "midtone orange", rgb: [212, 126, 48], expectedHue: 29 },
    { label: "midtone purple", rgb: [130, 74, 156], expectedHue: 281 },
    { label: "midtone teal", rgb: [44, 128, 128], expectedHue: 180 },
    { label: "midtone rose", rgb: [172, 104, 118], expectedHue: 348 },
    { label: "bright pastel blue", rgb: [218, 232, 248], expectedHue: 212 },
    { label: "near-white warm", rgb: [250, 240, 240] },
    { label: "pure white", rgb: [255, 255, 255] },
    { label: "neon red", rgb: [255, 0, 0], expectedHue: 0 },
    { label: "neon green", rgb: [0, 255, 0], expectedHue: 120 },
    { label: "neon blue", rgb: [0, 0, 255], expectedHue: 240 },
    { label: "neon magenta", rgb: [255, 0, 255], expectedHue: 300 },
    { label: "neon cyan", rgb: [0, 255, 255], expectedHue: 180 },
    { label: "neon yellow", rgb: [255, 255, 0], expectedHue: 60 },
  ];

  it.each(cases)("guarantees WCAG AA contrast and valid hexes for $label", ({ rgb, expectedHue }) => {
    const palette = deriveSpinePaletteFromRgb(rgb[0], rgb[1], rgb[2]);

    expect(palette.cloth).toMatch(HEX_PATTERN);
    expect(palette.foil).toMatch(HEX_PATTERN);
    expect(["#f7efe0", "#1c1914"]).toContain(palette.ink);
    expect(contrastRatio(palette.cloth, palette.ink)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(palette.cloth, palette.foil)).toBeGreaterThanOrEqual(1.8);

    const [h, s, l] = hexToHsl(palette.cloth);
    expect(s).toBeLessThanOrEqual(0.6);
    expect(l).toBeGreaterThanOrEqual(0.15);
    expect(l).toBeLessThanOrEqual(0.8);

    if (expectedHue !== undefined) {
      expect(hueDistance(h, expectedHue)).toBeLessThan(8);
    }
  });

  it("softens pure white into warm archival linen and lifts pure black off #000000", () => {
    const white = deriveSpinePaletteFromRgb(255, 255, 255);
    const black = deriveSpinePaletteFromRgb(0, 0, 0);

    expect(white.cloth).not.toBe("#ffffff");
    expect(white.ink).toBe("#1c1914");
    expect(black.cloth).not.toBe("#000000");
    expect(black.ink).toBe("#f7efe0");
    expect(hexToHsl(white.cloth)[2]).toBeLessThanOrEqual(0.78);
    expect(hexToHsl(black.cloth)[2]).toBeGreaterThanOrEqual(0.15);
  });

  it("does not oversaturate faint tinted whites into neon pastel cloth", () => {
    const tintedWhite = deriveSpinePaletteFromRgb(250, 240, 240);
    const [, s] = hexToHsl(tintedWhite.cloth);
    expect(s).toBeLessThan(0.15);
    expect(contrastRatio(tintedWhite.cloth, tintedWhite.ink)).toBeGreaterThanOrEqual(4.5);
  });

  it("uses chromatic accentRgb for foil band hue while keeping contrast", () => {
    const palette = deriveSpinePaletteFromRgb(28, 54, 92, [235, 180, 42]);
    const [foilH, foilS] = hexToHsl(palette.foil);
    expect(hueDistance(foilH, 43)).toBeLessThan(10);
    expect(foilS).toBeGreaterThanOrEqual(0.25);
    expect(foilS).toBeLessThanOrEqual(0.58);
    expect(contrastRatio(palette.cloth, palette.foil)).toBeGreaterThanOrEqual(1.8);
  });
});

describe("extractSpinePaletteFromImage", () => {
  it("samples left hinge strip (cols 0..3, rows 7..29), ignores edge white noise, extracts full-canvas foil accent, and caches by URL", () => {
    const url = "https://blob.example/covers/dune-hinge-test.jpg";
    const img = makeLoadedImage(url);
    const pixels = makePixelBuffer([20, 40, 70, 255], (x, y) => {
      // Hinge strip: mostly rich cobalt blue with a few pure-white jacket glare pixels
      if (x <= 3 && y >= 7 && y <= 29) {
        if (y === 7 || y === 29) return [255, 255, 255, 255];
        if (x === 0 && y === 12) return [3, 3, 3, 255];
        return [32, 74, 152, 255];
      }
      // Top/bottom outside middle 60%: misleading bright red jacket flap
      if (x <= 3 && (y < 7 || y > 29)) return [220, 20, 20, 255];
      // Full-canvas chromatic accent: warm gold emblem on front cover
      if (x === 14 && y === 18) return [242, 188, 38, 255];
      return undefined;
    });
    const { drawImage, getImageData } = mockCanvas2d(pixels);

    expect(getCachedSpinePalette(url)).toBeUndefined();

    const palette = extractSpinePaletteFromImage(img);
    expect(palette).not.toBeNull();
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(img, 0, 0, 24, 36);
    expect(getImageData).toHaveBeenCalledWith(0, 0, 24, 36);

    const [clothH] = hexToHsl(palette!.cloth);
    const [foilH] = hexToHsl(palette!.foil);
    expect(hueDistance(clothH, 219)).toBeLessThan(8);
    expect(hueDistance(foilH, 44)).toBeLessThan(10);
    expect(contrastRatio(palette!.cloth, palette!.ink)).toBeGreaterThanOrEqual(4.5);

    expect(getCachedSpinePalette(url)).toEqual(palette);

    // Subsequent extraction returns cached value without touching canvas again
    const cachedAgain = extractSpinePaletteFromImage(img);
    expect(cachedAgain).toBe(palette);
    expect(drawImage).toHaveBeenCalledTimes(1);
  });

  it("supports explicit cacheKey override and falls back to all hinge pixels when all are extreme white", () => {
    const customKey = "https://blob.example/covers/custom-cache-key.jpg";
    const img = makeLoadedImage("https://blob.example/covers/raw-src.jpg");
    const whitePixels = makePixelBuffer([254, 254, 254, 255]);
    mockCanvas2d(whitePixels);

    const palette = extractSpinePaletteFromImage(img, customKey);
    expect(palette).not.toBeNull();
    expect(getCachedSpinePalette(customKey)).toEqual(palette);
    expect(getCachedSpinePalette(img.src)).toBeUndefined();
    expect(contrastRatio(palette!.cloth, palette!.ink)).toBeGreaterThanOrEqual(4.5);
  });

  it("prefers img.currentSrc over img.src when cacheKey is omitted", () => {
    const img = makeLoadedImage(
      "https://blob.example/covers/attr-src.jpg",
      "https://blob.example/covers/current-src.jpg",
    );
    mockCanvas2d(makePixelBuffer([56, 98, 72, 255]));

    const palette = extractSpinePaletteFromImage(img);
    expect(palette).not.toBeNull();
    expect(getCachedSpinePalette(img.currentSrc)).toEqual(palette);
    expect(getCachedSpinePalette(img.src)).toBeUndefined();
  });

  it("returns null silently on SecurityError from CORS-tainted canvas and does not cache failure", () => {
    const url = "https://blob.example/covers/tainted-cors.jpg";
    const img = makeLoadedImage(url);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCanvas2d(new DOMException("Tainted canvases may not be exported.", "SecurityError"));

    expect(extractSpinePaletteFromImage(img)).toBeNull();
    expect(getCachedSpinePalette(url)).toBeUndefined();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("returns null silently when canvas 2D context is unavailable in jsdom", () => {
    const url = "https://blob.example/covers/no-context.jpg";
    const img = makeLoadedImage(url);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    expect(extractSpinePaletteFromImage(img)).toBeNull();
    expect(getCachedSpinePalette(url)).toBeUndefined();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("returns null silently for unloaded 0x0 images", () => {
    const url = "https://blob.example/covers/zero-size.jpg";
    const img = makeLoadedImage(url, url, 0, 0);
    const { spy } = mockCanvas2d(makePixelBuffer([100, 100, 100, 255]));

    expect(extractSpinePaletteFromImage(img)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(getCachedSpinePalette(url)).toBeUndefined();
  });
});
