export const MAX_INPUT_BYTES = 15 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 480_000;
export const DEFAULT_MAX_DIMENSION = 1200;
export const QUALITY_STEPS = [0.85, 0.72, 0.58, 0.45] as const;

export type CoverMime = "image/webp" | "image/jpeg";

export type CoverImageErrorCode =
  | "not_image"
  | "empty_file"
  | "too_large"
  | "decode_failed"
  | "unsupported_canvas"
  | "encode_failed"
  | "output_too_large";

export class CoverImageError extends Error {
  constructor(
    public readonly code: CoverImageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CoverImageError";
  }
}

export interface ResizeCoverOptions {
  maxDimension?: number;
  maxOutputBytes?: number;
  qualitySteps?: readonly number[];
  preferredMime?: CoverMime;
}

export interface ResizedCover {
  blob: Blob;
  mime: CoverMime;
  width: number;
  height: number;
  bytes: number;
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeWithImageBitmap(file: Blob): Promise<DecodedImage> {
  const bitmap = await createImageBitmap(file);
  if (bitmap.width <= 0 || bitmap.height <= 0) {
    bitmap.close();
    throw new CoverImageError("decode_failed", "Image has invalid dimensions.");
  }
  return {
    source: bitmap,
    width: bitmap.width,
    height: bitmap.height,
    cleanup: () => bitmap.close(),
  };
}

function decodeWithImageElement(file: Blob): Promise<DecodedImage> {
  if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function") {
    return Promise.reject(
      new CoverImageError("decode_failed", "Image decoding is unavailable in this browser."),
    );
  }

  const objectUrl = URL.createObjectURL(file);
  return new Promise<DecodedImage>((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";

    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width <= 0 || height <= 0) {
        URL.revokeObjectURL(objectUrl);
        reject(new CoverImageError("decode_failed", "Image has invalid dimensions."));
        return;
      }
      resolve({
        source: img,
        width,
        height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new CoverImageError("decode_failed", "Could not decode this image file."));
    };

    img.src = objectUrl;
  });
}

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      return await decodeWithImageBitmap(file);
    } catch (error) {
      if (error instanceof CoverImageError) throw error;
      // Fall back to HTMLImageElement for formats/environments where createImageBitmap rejects.
    }
  }
  return decodeWithImageElement(file);
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: CoverMime,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
): { width: number; height: number } {
  const longestSide = Math.max(srcWidth, srcHeight);
  if (longestSide <= maxDimension) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const scale = maxDimension / longestSide;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function renderToCanvas(
  decoded: DecodedImage,
  width: number,
  height: number,
  fillBackground: boolean,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new CoverImageError("unsupported_canvas", "Canvas 2D rendering is unavailable.");
  }
  ctx.clearRect(0, 0, width, height);
  if (fillBackground) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(decoded.source, 0, 0, width, height);
  return canvas;
}

const ALLOWED_INPUT_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SCALE_STEP = 0.8;
const MIN_SCALE_DIMENSION = 200;

function inferMimeFromExtension(file: File | Blob): string {
  const maybeName = (file as { name?: unknown }).name;
  if (typeof maybeName !== "string") {
    return "";
  }
  const name = maybeName.toLowerCase();
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  return "";
}

function resolveInputMime(file: File | Blob): string {
  const raw = file.type.trim().toLowerCase();
  if (raw === "image/jpg") return "image/jpeg";
  if (raw !== "") return raw;
  return inferMimeFromExtension(file);
}

/**
 * Validates, downscales, strips EXIF metadata via canvas redraw, and encodes a cover
 * image to WebP (with JPEG fallback), stepping quality down and then iteratively
 * scaling dimensions down until the result is strictly under `maxOutputBytes` (default 480,000 bytes).
 */
export async function resizeCover(
  file: File | Blob,
  options: ResizeCoverOptions = {},
): Promise<ResizedCover> {
  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const qualitySteps = options.qualitySteps ?? QUALITY_STEPS;
  const preferredMime: CoverMime = options.preferredMime ?? "image/webp";

  if (!ALLOWED_INPUT_MIMES.has(resolveInputMime(file))) {
    throw new CoverImageError(
      "not_image",
      "Please select an image file (JPEG, PNG, or WebP).",
    );
  }
  if (file.size <= 0) {
    throw new CoverImageError("empty_file", "The selected image file is empty.");
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new CoverImageError(
      "too_large",
      "Image must be 15 MB or smaller before resizing.",
    );
  }
  if (typeof document === "undefined") {
    throw new CoverImageError(
      "unsupported_canvas",
      "Cover resizing requires a browser canvas environment.",
    );
  }

  const decoded = await decodeImage(file);
  try {
    const { width, height } = computeTargetDimensions(
      decoded.width,
      decoded.height,
      maxDimension,
    );

    const mimeCandidates: CoverMime[] =
      preferredMime === "image/webp" ? ["image/webp", "image/jpeg"] : ["image/jpeg"];

    let lastOversizedBytes = 0;
    let currentWidth = width;
    let currentHeight = height;
    const minLongestSide = Math.min(MIN_SCALE_DIMENSION, Math.max(width, height));
    const unsupportedMimes = new Set<CoverMime>();

    for (;;) {
      for (const targetMime of mimeCandidates) {
        if (unsupportedMimes.has(targetMime)) {
          continue;
        }
        const canvas = renderToCanvas(
          decoded,
          currentWidth,
          currentHeight,
          targetMime === "image/jpeg",
        );

        for (const quality of qualitySteps) {
          const blob = await canvasToBlob(canvas, targetMime, quality);
          if (!blob) {
            unsupportedMimes.add(targetMime);
            break;
          }
          // Older browsers ignore unsupported MIME types (e.g. image/webp) and return image/png.
          if (blob.type !== targetMime) {
            unsupportedMimes.add(targetMime);
            break;
          }
          if (blob.size > 0 && blob.size < maxOutputBytes) {
            return {
              blob,
              mime: targetMime,
              width: currentWidth,
              height: currentHeight,
              bytes: blob.size,
            };
          }
          lastOversizedBytes = blob.size;
        }
      }

      if (unsupportedMimes.size === mimeCandidates.length) {
        break;
      }
      const nextWidth = Math.max(1, Math.round(currentWidth * SCALE_STEP));
      const nextHeight = Math.max(1, Math.round(currentHeight * SCALE_STEP));
      const nextLongest = Math.max(nextWidth, nextHeight);
      if (
        nextLongest < minLongestSide ||
        (nextWidth === currentWidth && nextHeight === currentHeight)
      ) {
        break;
      }
      currentWidth = nextWidth;
      currentHeight = nextHeight;
    }

    if (lastOversizedBytes > 0) {
      throw new CoverImageError(
        "output_too_large",
        `Could not compress the image below ${Math.round(maxOutputBytes / 1000)} KB. Try a smaller or simpler image.`,
      );
    }

    throw new CoverImageError(
      "encode_failed",
      "Could not encode this image as WebP or JPEG.",
    );
  } finally {
    decoded.cleanup();
  }
}
