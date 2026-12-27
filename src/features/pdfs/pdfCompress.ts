import { MAX_PDF_BYTES } from "./api";

export type PdfCompressionPreset = "balanced" | "compact" | "lossless";

export type PdfCompressionFallbackReason =
  | "not_smaller"
  | "encrypted"
  | "invalid_pdf"
  | "too_large_for_local"
  | "unsupported"
  | "error";

export interface PdfCompressionPresetConfig {
  id: PdfCompressionPreset;
  label: string;
  description: string;
  jpegQuality: number | null;
  maxImageDimension: number | null;
  minImageBytes: number;
  minImagePixels: number;
  minSavingsRatio: number;
}

export const MAX_COMPRESS_INPUT_BYTES = 200 * 1024 * 1024;

export const PDF_COMPRESSION_PRESETS: Record<PdfCompressionPreset, PdfCompressionPresetConfig> = {
  balanced: {
    id: "balanced",
    label: "Balanced",
    description: "Preserves crisp reading quality while shrinking large images.",
    jpegQuality: 0.85,
    maxImageDimension: 2400,
    minImageBytes: 16 * 1024,
    minImagePixels: 64 * 64,
    minSavingsRatio: 0.05,
  },
  compact: {
    id: "compact",
    label: "Smaller",
    description: "Stronger image compression for oversized scans and photo PDFs.",
    jpegQuality: 0.65,
    maxImageDimension: 1600,
    minImageBytes: 8 * 1024,
    minImagePixels: 64 * 64,
    minSavingsRatio: 0.03,
  },
  lossless: {
    id: "lossless",
    label: "Lossless",
    description: "Optimizes PDF structure and streams only. Zero image quality loss.",
    jpegQuality: null,
    maxImageDimension: null,
    minImageBytes: 0,
    minImagePixels: 0,
    minSavingsRatio: 0,
  },
};

export const PDF_COMPRESSION_PRESET_ORDER: readonly PdfCompressionPreset[] = [
  "balanced",
  "compact",
  "lossless",
];

export interface PdfCompressionProgress {
  stage: "loading" | "optimizing_images" | "optimizing_streams" | "saving" | "done";
  current: number;
  total: number;
  message: string;
}

export interface PdfCompressionOptions {
  preset?: PdfCompressionPreset;
  signal?: AbortSignal;
  onProgress?: (progress: PdfCompressionProgress) => void;
}

export interface PdfCompressionResult {
  file: File;
  originalBytes: number;
  finalBytes: number;
  savedBytes: number;
  savedPercent: number;
  preset: PdfCompressionPreset;
  imagesOptimized: number;
  imagesSkipped: number;
  streamsCompressed: number;
  usedOriginal: boolean;
  fallbackReason?: PdfCompressionFallbackReason;
  message: string;
  exceedsLimit: boolean;
}

export function formatPdfSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KiB";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

export function isAbortError(cause: unknown): boolean {
  return (
    (cause instanceof DOMException && cause.name === "AbortError") ||
    (cause instanceof Error && cause.name === "AbortError")
  );
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Compression cancelled", "AbortError");
  }
}

function fallbackResult(
  file: File,
  preset: PdfCompressionPreset,
  reason: PdfCompressionFallbackReason,
  message: string,
  counts: { imagesOptimized?: number; imagesSkipped?: number; streamsCompressed?: number } = {},
): PdfCompressionResult {
  return {
    file,
    originalBytes: file.size,
    finalBytes: file.size,
    savedBytes: 0,
    savedPercent: 0,
    preset,
    imagesOptimized: counts.imagesOptimized ?? 0,
    imagesSkipped: counts.imagesSkipped ?? 0,
    streamsCompressed: counts.streamsCompressed ?? 0,
    usedOriginal: true,
    fallbackReason: reason,
    message,
    exceedsLimit: file.size > MAX_PDF_BYTES,
  };
}

function isEncryptedError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return /encrypt/i.test(cause.name) || /encrypt/i.test(cause.message);
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 5) return false;
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

async function runByteStream(
  input: Uint8Array,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writePromise = writer.write(input.slice()).then(() => writer.close());

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function") return null;
  try {
    return await runByteStream(input, new CompressionStream("deflate"));
  } catch {
    return null;
  }
}

async function inflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== "function") return null;
  try {
    return await runByteStream(input, new DecompressionStream("deflate"));
  } catch {
    return null;
  }
}

interface ImageEncodeSupport {
  available: boolean;
}

function canEncodeImagesInBrowser(): ImageEncodeSupport {
  const hasCanvas =
    typeof OffscreenCanvas !== "undefined" ||
    (typeof document !== "undefined" && typeof document.createElement === "function");
  return { available: hasCanvas };
}

interface DecodedRaster {
  source: CanvasImageSource | ImageData;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeJpegBytes(bytes: Uint8Array): Promise<DecodedRaster | null> {
  const blob = new Blob([bytes.slice()], { type: "image/jpeg" });

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      if (bitmap.width <= 0 || bitmap.height <= 0) {
        bitmap.close();
        return null;
      }
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement if available.
    }
  }

  if (typeof Image === "undefined" || typeof URL?.createObjectURL !== "function") {
    return null;
  }

  const url = URL.createObjectURL(blob);
  return new Promise<DecodedRaster | null>((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width <= 0 || height <= 0) {
        URL.revokeObjectURL(url);
        resolve(null);
        return;
      }
      resolve({
        source: img,
        width,
        height,
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function computeTargetDimensions(
  width: number,
  height: number,
  maxDimension: number | null,
): { width: number; height: number } {
  if (!maxDimension || Math.max(width, height) <= maxDimension) {
    return { width, height };
  }
  const scale = maxDimension / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function encodeRasterToJpeg(
  decoded: DecodedRaster,
  targetWidth: number,
  targetHeight: number,
  quality: number,
): Promise<Uint8Array | null> {
  const isImageData =
    typeof ImageData !== "undefined" && decoded.source instanceof ImageData;

  const drawSource = async (
    targetCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  ): Promise<boolean> => {
    if (isImageData) {
      const imgData = decoded.source as ImageData;
      if (targetWidth === decoded.width && targetHeight === decoded.height) {
        targetCtx.putImageData(imgData, 0, 0);
        return true;
      }
      if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(imgData);
        try {
          targetCtx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
        } finally {
          bitmap.close();
        }
        return true;
      }
      if (typeof document !== "undefined") {
        const scratch = document.createElement("canvas");
        scratch.width = decoded.width;
        scratch.height = decoded.height;
        const scratchCtx = scratch.getContext("2d");
        if (!scratchCtx) return false;
        scratchCtx.putImageData(imgData, 0, 0);
        targetCtx.drawImage(scratch, 0, 0, targetWidth, targetHeight);
        return true;
      }
      return false;
    }

    targetCtx.drawImage(decoded.source as CanvasImageSource, 0, 0, targetWidth, targetHeight);
    return true;
  };

  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const ok = await drawSource(ctx);
        if (ok && typeof canvas.convertToBlob === "function") {
          const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
          if (blob.type === "image/jpeg" && blob.size > 0) {
            return new Uint8Array(await blob.arrayBuffer());
          }
        }
      }
    } catch {
      // Fall through to HTMLCanvasElement.
    }
  }

  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const ok = await drawSource(ctx);
    if (!ok) return null;

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), "image/jpeg", quality);
    });
    if (blob && blob.type === "image/jpeg" && blob.size > 0) {
      return new Uint8Array(await blob.arrayBuffer());
    }
  }

  return null;
}

function rawPixelsToImageData(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: 1 | 3,
): ImageData | null {
  if (typeof ImageData === "undefined") return null;
  const expected = width * height * channels;
  if (pixels.byteLength !== expected) return null;

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (channels === 3) {
    for (let src = 0, dst = 0; src < expected; src += 3, dst += 4) {
      rgba[dst] = pixels[src]!;
      rgba[dst + 1] = pixels[src + 1]!;
      rgba[dst + 2] = pixels[src + 2]!;
      rgba[dst + 3] = 255;
    }
  } else {
    for (let src = 0, dst = 0; src < expected; src += 1, dst += 4) {
      const gray = pixels[src]!;
      rgba[dst] = gray;
      rgba[dst + 1] = gray;
      rgba[dst + 2] = gray;
      rgba[dst + 3] = 255;
    }
  }
  return new ImageData(rgba, width, height);
}

/**
 * Compresses a PDF locally in the browser without uploading it anywhere.
 * Preserves selectable text, hyperlinks, outlines/bookmarks, page boxes,
 * rotations, and form fields by optimizing PDF objects, streams, and
 * optionally re-encoding large embedded raster images instead of rasterizing
 * pages.
 */
export async function compressPdfFile(
  file: File,
  options: PdfCompressionOptions = {},
): Promise<PdfCompressionResult> {
  const preset = options.preset ?? "balanced";
  const config = PDF_COMPRESSION_PRESETS[preset];
  const signal = options.signal;
  const report = options.onProgress;

  throwIfAborted(signal);

  if (file.size < 5) {
    return fallbackResult(
      file,
      preset,
      "invalid_pdf",
      "The selected file is too small to be a valid PDF. Keeping original.",
    );
  }

  if (file.size > MAX_COMPRESS_INPUT_BYTES) {
    return fallbackResult(
      file,
      preset,
      "too_large_for_local",
      `This PDF exceeds ${formatPdfSize(MAX_COMPRESS_INPUT_BYTES)} for safe local compression. Keeping original.`,
    );
  }

  report?.({
    stage: "loading",
    current: 0,
    total: 1,
    message: "Reading PDF locally…",
  });

  let sourceBytes: Uint8Array;
  try {
    sourceBytes = new Uint8Array(await file.arrayBuffer());
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return fallbackResult(
      file,
      preset,
      "error",
      "Could not read PDF locally. Using original file.",
    );
  }

  throwIfAborted(signal);

  if (!hasPdfHeader(sourceBytes)) {
    return fallbackResult(
      file,
      preset,
      "invalid_pdf",
      "The selected file does not start with a valid %PDF- header. Keeping original.",
    );
  }

  let pdfLib: typeof import("pdf-lib");
  try {
    pdfLib = await import("pdf-lib");
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return fallbackResult(
      file,
      preset,
      "unsupported",
      "Local PDF compression is unavailable in this browser. Using original file.",
    );
  }

  throwIfAborted(signal);

  const { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } = pdfLib;

  let pdfDoc: import("pdf-lib").PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(sourceBytes, {
      updateMetadata: false,
      ignoreEncryption: false,
    });
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    if (isEncryptedError(cause)) {
      return fallbackResult(
        file,
        preset,
        "encrypted",
        "Encrypted PDF couldn’t be compressed locally. Using original file.",
      );
    }
    return fallbackResult(
      file,
      preset,
      "invalid_pdf",
      "Couldn’t parse PDF structure locally. Using original file.",
    );
  }

  throwIfAborted(signal);

  const subtypeKey = PDFName.of("Subtype");
  const typeKey = PDFName.of("Type");
  const imageName = PDFName.of("Image");
  const filterKey = PDFName.of("Filter");
  const dctName = PDFName.of("DCTDecode");
  const flateName = PDFName.of("FlateDecode");
  const widthKey = PDFName.of("Width");
  const heightKey = PDFName.of("Height");
  const bpcKey = PDFName.of("BitsPerComponent");
  const csKey = PDFName.of("ColorSpace");
  const rgbName = PDFName.of("DeviceRGB");
  const grayName = PDFName.of("DeviceGray");
  const iccName = PDFName.of("ICCBased");
  const imageMaskKey = PDFName.of("ImageMask");
  const maskKey = PDFName.of("Mask");
  const sMaskKey = PDFName.of("SMask");
  const decodeKey = PDFName.of("Decode");
  const decodeParmsKey = PDFName.of("DecodeParms");
  const predictorKey = PDFName.of("Predictor");
  const lengthKey = PDFName.of("Length");
  const metadataName = PDFName.of("Metadata");
  const objStmName = PDFName.of("ObjStm");
  const xrefName = PDFName.of("XRef");
  const nKey = PDFName.of("N");

  const resolveChannels = (dict: import("pdf-lib").PDFDict): 1 | 3 | null => {
    const rawCs = dict.get(csKey);
    const cs = rawCs ? pdfDoc.context.lookup(rawCs) : undefined;
    if (!cs) return null;
    if (cs === rgbName) return 3;
    if (cs === grayName) return 1;
    if (cs instanceof PDFArray && cs.size() >= 2) {
      const head = pdfDoc.context.lookup(cs.get(0));
      if (head === iccName) {
        const profile = pdfDoc.context.lookup(cs.get(1));
        if (profile instanceof PDFRawStream || profile instanceof PDFDict) {
          const profileDict = profile instanceof PDFRawStream ? profile.dict : profile;
          const nObj = pdfDoc.context.lookupMaybe(profileDict.get(nKey), PDFNumber);
          const n = nObj?.asNumber();
          if (n === 3) return 3;
          if (n === 1) return 1;
        }
      }
    }
    return null;
  };

  let imagesOptimized = 0;
  let imagesSkipped = 0;
  let streamsCompressed = 0;

  const indirectObjects = pdfDoc.context.enumerateIndirectObjects();

  // 1) Optional embedded raster image re-encoding (never rasterizes pages).
  if (config.jpegQuality !== null && canEncodeImagesInBrowser().available) {
    const imageEntries = indirectObjects.filter(([, obj]) => {
      if (!(obj instanceof PDFRawStream)) return false;
      return pdfDoc.context.lookup(obj.dict.get(subtypeKey)) === imageName;
    });

    for (let i = 0; i < imageEntries.length; i += 1) {
      throwIfAborted(signal);
      const [ref, obj] = imageEntries[i]!;
      const stream = obj as import("pdf-lib").PDFRawStream;
      const dict = stream.dict;

      report?.({
        stage: "optimizing_images",
        current: i + 1,
        total: imageEntries.length,
        message: `Optimizing images (${i + 1}/${imageEntries.length})…`,
      });

      try {
        const isImageMask = pdfDoc.context.lookupMaybe(dict.get(imageMaskKey), PDFBool);
        if (isImageMask?.asBoolean()) {
          imagesSkipped += 1;
          continue;
        }
        // Preserve soft masks, explicit masks, and custom decode ranges verbatim.
        if (dict.has(maskKey) || dict.has(sMaskKey) || dict.has(decodeKey)) {
          imagesSkipped += 1;
          continue;
        }

        const widthNum = pdfDoc.context.lookupMaybe(dict.get(widthKey), PDFNumber);
        const heightNum = pdfDoc.context.lookupMaybe(dict.get(heightKey), PDFNumber);
        const width = widthNum?.asNumber() ?? 0;
        const height = heightNum?.asNumber() ?? 0;
        if (width <= 0 || height <= 0 || width * height < config.minImagePixels) {
          imagesSkipped += 1;
          continue;
        }

        const bpcNum = pdfDoc.context.lookupMaybe(dict.get(bpcKey), PDFNumber);
        if (bpcNum && bpcNum.asNumber() !== 8) {
          imagesSkipped += 1;
          continue;
        }

        const rawContents = stream.getContents();
        if (rawContents.byteLength < config.minImageBytes) {
          imagesSkipped += 1;
          continue;
        }

        const channels = resolveChannels(dict);
        if (!channels) {
          imagesSkipped += 1;
          continue;
        }

        const rawFilter = dict.get(filterKey);
        const filter = rawFilter ? pdfDoc.context.lookup(rawFilter) : undefined;
        if (filter instanceof PDFArray) {
          imagesSkipped += 1;
          continue;
        }

        let decoded: DecodedRaster | null = null;
        if (filter === dctName) {
          decoded = await decodeJpegBytes(rawContents);
        } else if (filter === flateName || !filter) {
          if (filter === flateName) {
            const parms = pdfDoc.context.lookupMaybe(dict.get(decodeParmsKey), PDFDict);
            const predictor = parms
              ? pdfDoc.context.lookupMaybe(parms.get(predictorKey), PDFNumber)?.asNumber()
              : undefined;
            if (predictor && predictor > 1) {
              imagesSkipped += 1;
              continue;
            }
          }
          const pixelBytes = filter === flateName ? await inflateBytes(rawContents) : rawContents;
          if (!pixelBytes) {
            imagesSkipped += 1;
            continue;
          }
          const imageData = rawPixelsToImageData(pixelBytes, width, height, channels);
          if (!imageData) {
            imagesSkipped += 1;
            continue;
          }
          decoded = {
            source: imageData,
            width,
            height,
            cleanup: () => {},
          };
        } else {
          // Leave JPXDecode, JBIG2Decode, CCITTFaxDecode, LZWDecode, etc. untouched.
          imagesSkipped += 1;
          continue;
        }

        if (!decoded) {
          imagesSkipped += 1;
          continue;
        }

        let encodedBytes: Uint8Array | null = null;
        const target = computeTargetDimensions(decoded.width, decoded.height, config.maxImageDimension);
        try {
          throwIfAborted(signal);
          encodedBytes = await encodeRasterToJpeg(
            decoded,
            target.width,
            target.height,
            config.jpegQuality,
          );
        } finally {
          decoded.cleanup();
        }

        throwIfAborted(signal);

        if (
          !encodedBytes ||
          encodedBytes.byteLength >= rawContents.byteLength * (1 - config.minSavingsRatio)
        ) {
          imagesSkipped += 1;
          continue;
        }

        const newDict = dict.clone(pdfDoc.context);
        newDict.set(widthKey, PDFNumber.of(target.width));
        newDict.set(heightKey, PDFNumber.of(target.height));
        newDict.set(bpcKey, PDFNumber.of(8));
        newDict.set(csKey, rgbName);
        newDict.set(filterKey, dctName);
        newDict.set(lengthKey, PDFNumber.of(encodedBytes.byteLength));
        newDict.delete(decodeParmsKey);

        pdfDoc.context.assign(ref, PDFRawStream.of(newDict, encodedBytes));
        imagesOptimized += 1;
      } catch (cause) {
        if (isAbortError(cause)) throw cause;
        imagesSkipped += 1;
      }
    }
  }

  // 2) Lossless Flate compression for uncompressed non-image streams (e.g. text/vector content).
  if (typeof CompressionStream === "function") {
    const streamEntries = indirectObjects.filter(([, obj]) => {
      if (!(obj instanceof PDFRawStream)) return false;
      const dict = obj.dict;
      if (dict.has(filterKey)) return false;
      const subtype = pdfDoc.context.lookup(dict.get(subtypeKey));
      if (subtype === imageName) return false;
      const type = pdfDoc.context.lookup(dict.get(typeKey));
      if (type === metadataName || type === objStmName || type === xrefName) return false;
      return obj.getContents().byteLength >= 128;
    });

    for (let i = 0; i < streamEntries.length; i += 1) {
      throwIfAborted(signal);
      const [ref, obj] = streamEntries[i]!;
      const stream = obj as import("pdf-lib").PDFRawStream;
      const contents = stream.getContents();

      report?.({
        stage: "optimizing_streams",
        current: i + 1,
        total: streamEntries.length,
        message: `Compressing PDF streams (${i + 1}/${streamEntries.length})…`,
      });

      const compressed = await deflateBytes(contents);
      throwIfAborted(signal);

      if (compressed && compressed.byteLength < contents.byteLength) {
        const newDict = stream.dict.clone(pdfDoc.context);
        newDict.set(filterKey, flateName);
        newDict.set(lengthKey, PDFNumber.of(compressed.byteLength));
        pdfDoc.context.assign(ref, PDFRawStream.of(newDict, compressed));
        streamsCompressed += 1;
      }
    }
  }

  throwIfAborted(signal);
  report?.({
    stage: "saving",
    current: 0,
    total: 1,
    message: "Rebuilding optimized PDF…",
  });

  let savedBytes: Uint8Array;
  try {
    savedBytes = await pdfDoc.save({
      useObjectStreams: true,
      updateFieldAppearances: false,
    });
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    return fallbackResult(
      file,
      preset,
      "error",
      "Couldn’t finish local PDF compression. Using original file.",
      { imagesOptimized, imagesSkipped, streamsCompressed },
    );
  }

  throwIfAborted(signal);

  if (!hasPdfHeader(savedBytes) || savedBytes.byteLength >= file.size) {
    report?.({
      stage: "done",
      current: 1,
      total: 1,
      message: "Original PDF kept (already compact).",
    });
    return fallbackResult(
      file,
      preset,
      "not_smaller",
      `Already compact — keeping original (${formatPdfSize(file.size)}).`,
      { imagesOptimized, imagesSkipped, streamsCompressed },
    );
  }

  const savedBytesCount = file.size - savedBytes.byteLength;
  const savedPercent = Math.round((savedBytesCount / file.size) * 100);
  const compressedFile = new File([savedBytes.slice()], file.name, {
    type: "application/pdf",
    lastModified: file.lastModified,
  });

  const message =
    compressedFile.size > MAX_PDF_BYTES
      ? `Compressed from ${formatPdfSize(file.size)} to ${formatPdfSize(compressedFile.size)} (−${savedPercent}%), still over the 50 MiB limit.`
      : `Compressed locally: ${formatPdfSize(file.size)} → ${formatPdfSize(compressedFile.size)} (−${savedPercent}%). Text, links & outlines preserved.`;

  report?.({
    stage: "done",
    current: 1,
    total: 1,
    message,
  });

  return {
    file: compressedFile,
    originalBytes: file.size,
    finalBytes: compressedFile.size,
    savedBytes: savedBytesCount,
    savedPercent,
    preset,
    imagesOptimized,
    imagesSkipped,
    streamsCompressed,
    usedOriginal: false,
    message,
    exceedsLimit: compressedFile.size > MAX_PDF_BYTES,
  };
}
