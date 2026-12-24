const clothColors = [
  { cloth: "#54262e", ink: "#f1d59d" },
  { cloth: "#253b4c", ink: "#e8e2ce" },
  { cloth: "#3c4d3b", ink: "#eee0b8" },
  { cloth: "#9c7447", ink: "#211710" },
  { cloth: "#554453", ink: "#f0d5b9" },
  { cloth: "#28504e", ink: "#e7dcc3" },
  { cloth: "#6a4234", ink: "#ffe6b2" },
  { cloth: "#27282a", ink: "#e9dbba" },
  { cloth: "#a99b81", ink: "#2c211a" },
  { cloth: "#723932", ink: "#f6dfba" },
  { cloth: "#c7b895", ink: "#30251b" },
  { cloth: "#3d5365", ink: "#f3e5c7" },
  { cloth: "#73765c", ink: "#fff6de" },
  { cloth: "#937d71", ink: "#211912" },
  { cloth: "#30433b", ink: "#e8dab0" },
  { cloth: "#804855", ink: "#ffe9cb" },
  { cloth: "#524536", ink: "#efdebe" },
  { cloth: "#684d30", ink: "#fff0c8" },
  { cloth: "#596367", ink: "#fff1d8" },
  { cloth: "#ae9975", ink: "#2f2216" },
] as const;

export function bookAppearance(bookId: string) {
  let seed = 2166136261;
  for (const character of bookId) {
    seed = Math.imul(seed ^ character.charCodeAt(0), 16777619);
  }
  seed >>>= 0;
  return { ...(clothColors[seed % clothColors.length] ?? clothColors[0]), seed };
}

export function bookColor(bookId: string): string {
  return bookAppearance(bookId).cloth;
}

export interface SpinePalette {
  cloth: string;
  ink: string;
  foil: string;
}

const CREAM_INK = "#f7efe0";
const DEEP_INK = "#1c1914";
const MIN_CONTRAST_RATIO = 4.5;
const MIN_FOIL_CONTRAST = 1.8;

const SAMPLE_WIDTH = 24;
const SAMPLE_HEIGHT = 36;
const HINGE_START_X = 0;
const HINGE_END_X = 3; // columns 0..3 (~left 12% hinge strip)
const HINGE_START_Y = 7; // middle ~60% vertically (rows 7..29)
const HINGE_END_Y = 29;

const spinePaletteCache = new Map<string, SpinePalette>();

type Rgb = [number, number, number];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function parseHex(hex: string): Rgb {
  const cleaned = hex.trim().replace(/^#/, "");
  const expanded =
    cleaned.length === 3
      ? cleaned
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : cleaned;
  if (!/^[0-9a-f]{6}$/i.test(expanded)) {
    return [0, 0, 0];
  }
  const value = Number.parseInt(expanded, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function srgbChannelToLinear(channel: number): number {
  const s = clamp(channel / 255, 0, 1);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/**
 * Computes the WCAG 2.x relative luminance contrast ratio between two hex colors.
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const lA = relativeLuminance(...parseHex(hexA));
  const lB = relativeLuminance(...parseHex(hexB));
  const lighter = Math.max(lA, lB);
  const darker = Math.min(lA, lB);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number, number] {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const chroma = max - min;
  const l = (max + min) / 2;

  if (chroma === 0) {
    return [0, 0, l, 0];
  }

  const s = chroma / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / chroma + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    h = ((bn - rn) / chroma + 2) * 60;
  } else {
    h = ((rn - gn) / chroma + 4) * 60;
  }

  return [h, s, l, chroma];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;

  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hue < 60) {
    rn = c;
    gn = x;
  } else if (hue < 120) {
    rn = x;
    gn = c;
  } else if (hue < 180) {
    gn = c;
    bn = x;
  } else if (hue < 240) {
    gn = x;
    bn = c;
  } else if (hue < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }

  return [(rn + m) * 255, (gn + m) * 255, (bn + m) * 255];
}

function hslToHex(h: number, s: number, l: number): string {
  return rgbToHex(...hslToRgb(h, s, l));
}

function ensureAccessibleCloth(
  h: number,
  s: number,
  initialL: number,
): { cloth: string; ink: string; l: number } {
  let l = initialL;
  let cloth = hslToHex(h, s, l);
  const creamContrast = contrastRatio(cloth, CREAM_INK);
  const deepContrast = contrastRatio(cloth, DEEP_INK);
  const ink = creamContrast >= deepContrast ? CREAM_INK : DEEP_INK;
  const step = ink === CREAM_INK ? -0.01 : 0.01;

  while (contrastRatio(cloth, ink) < MIN_CONTRAST_RATIO) {
    const nextL = clamp(l + step, 0.04, 0.96);
    if (nextL === l) break;
    l = nextL;
    cloth = hslToHex(h, s, l);
  }

  return { cloth, ink, l };
}

function deriveFoilHex(
  clothHex: string,
  clothH: number,
  clothS: number,
  ink: string,
  accentRgb?: Rgb,
): string {
  const onDark = ink === CREAM_INK;
  let fh = 38;
  let fs = onDark ? 0.45 : 0.34;
  let fl = onDark ? 0.71 : 0.3;

  if (accentRgb) {
    const [ah, as, al, aChroma] = rgbToHsl(accentRgb[0], accentRgb[1], accentRgb[2]);
    if (as >= 0.14 && aChroma >= 0.08) {
      fh = ah;
      fs = clamp(as, 0.28, 0.55);
      fl = onDark ? clamp(al, 0.62, 0.78) : clamp(al, 0.26, 0.42);
    } else if (clothS >= 0.12) {
      fh = clothH;
      fs = clamp(clothS * 0.68, 0.24, 0.44);
      fl = onDark ? 0.74 : 0.3;
    }
  } else if (clothS >= 0.12) {
    fh = clothH;
    fs = clamp(clothS * 0.68, 0.24, 0.44);
    fl = onDark ? 0.74 : 0.3;
  }

  let foil = hslToHex(fh, fs, fl);
  const step = onDark ? 0.02 : -0.02;
  while (contrastRatio(clothHex, foil) < MIN_FOIL_CONTRAST) {
    const nextL = clamp(fl + step, 0.12, 0.9);
    if (nextL === fl) break;
    fl = nextL;
    foil = hslToHex(fh, fs, fl);
  }

  return foil;
}

/**
 * Harmonizes a raw RGB color into a tactile bookcloth spine palette while preserving
 * the cover's real hue and guaranteeing WCAG AA contrast (>= 4.5:1) for spine ink.
 */
export function deriveSpinePaletteFromRgb(
  r: number,
  g: number,
  b: number,
  accentRgb?: Rgb,
): SpinePalette {
  const [rawH, rawS, rawL, chroma] = rgbToHsl(r, g, b);

  // Prevent false saturation blow-up on near-white or near-black jackets when lightness is clamped.
  let h = rawH;
  let s = chroma < 0.08 ? Math.min(rawS, chroma * 2.5) : Math.min(rawS, 0.58);
  let l = clamp(rawL, 0.16, 0.78);

  // Gently warm pure achromatic whites into archival linen so they do not read as flat gray.
  if (rawL > 0.78 && chroma < 0.03) {
    h = 38;
    s = 0.12;
    l = 0.76;
  }

  const { cloth, ink } = ensureAccessibleCloth(h, s, l);
  const foil = deriveFoilHex(cloth, h, s, ink, accentRgb);

  return { cloth, ink, foil };
}

export function getCachedSpinePalette(publicUrl: string): SpinePalette | undefined {
  return spinePaletteCache.get(publicUrl);
}

interface SampledPixel {
  r: number;
  g: number;
  b: number;
  lum: number;
}

function trimmedMeanRgb(pixels: SampledPixel[]): Rgb {
  const sorted = [...pixels].sort((a, b) => a.lum - b.lum);
  const trimCount = sorted.length >= 5 ? Math.floor(sorted.length * 0.2) : 0;
  const kept = sorted.slice(trimCount, sorted.length - trimCount);
  const sample = kept.length > 0 ? kept : sorted;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (const pixel of sample) {
    sumR += pixel.r;
    sumG += pixel.g;
    sumB += pixel.b;
  }

  const count = sample.length;
  return [sumR / count, sumG / count, sumB / count];
}

/**
 * Extracts a cached SpinePalette from the left hinge strip of a loaded cover image.
 * Silently returns null on missing 2D context, 0x0 images, or CORS SecurityError.
 */
export function extractSpinePaletteFromImage(
  img: HTMLImageElement,
  cacheKey?: string,
): SpinePalette | null {
  const key = (cacheKey ?? img.currentSrc) || img.src;
  if (key) {
    const cached = spinePaletteCache.get(key);
    if (cached) return cached;
  }

  if (!img.naturalWidth || !img.naturalHeight) {
    return null;
  }

  try {
    if (typeof document === "undefined") {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_WIDTH;
    canvas.height = SAMPLE_HEIGHT;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return null;
    }

    ctx.drawImage(img, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const { data } = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);

    const hingePixels: SampledPixel[] = [];
    const fallbackHingePixels: SampledPixel[] = [];
    let bestAccent: Rgb | undefined;
    let bestAccentScore = 0;

    for (let y = 0; y < SAMPLE_HEIGHT; y += 1) {
      for (let x = 0; x < SAMPLE_WIDTH; x += 1) {
        const idx = (y * SAMPLE_WIDTH + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (r === undefined || g === undefined || b === undefined || a === undefined) {
          continue;
        }

        if (x >= HINGE_START_X && x <= HINGE_END_X && y >= HINGE_START_Y && y <= HINGE_END_Y) {
          if (a >= 16) {
            const lum = relativeLuminance(r, g, b);
            const pixel: SampledPixel = { r, g, b, lum };
            fallbackHingePixels.push(pixel);
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const isNearWhite = max > 248 && min > 242;
            const isNearBlack = max < 12;
            if (!isNearWhite && !isNearBlack) {
              hingePixels.push(pixel);
            }
          }
        }

        if (a >= 128) {
          const [, , l, chroma] = rgbToHsl(r, g, b);
          if (chroma >= 0.12 && l >= 0.14 && l <= 0.88) {
            const score = chroma * (1 - Math.abs(l - 0.5) * 0.4);
            if (score > bestAccentScore) {
              bestAccentScore = score;
              bestAccent = [r, g, b];
            }
          }
        }
      }
    }

    const chosenHinge = hingePixels.length > 0 ? hingePixels : fallbackHingePixels;
    if (chosenHinge.length === 0) {
      return null;
    }

    const [avgR, avgG, avgB] = trimmedMeanRgb(chosenHinge);
    const palette = deriveSpinePaletteFromRgb(avgR, avgG, avgB, bestAccent);
    if (key) {
      spinePaletteCache.set(key, palette);
    }
    return palette;
  } catch {
    return null;
  }
}
