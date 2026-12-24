import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CoverImageError,
  MAX_INPUT_BYTES,
  MAX_OUTPUT_BYTES,
  QUALITY_STEPS,
  resizeCover,
} from "../src/lib/images";

interface CanvasMockOptions {
  toBlobImpl: (mime: string, quality: number) => Blob | null;
}

function makeSizedBlob(type: string, size: number): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

function installCanvasMock({ toBlobImpl }: CanvasMockOptions) {
  const drawImage = vi.fn();
  const clearRect = vi.fn();
  const fillRect = vi.fn();
  const toBlobCalls: Array<{ mime: string; quality: number }> = [];
  const canvasSizes: Array<{ width: number; height: number }> = [];

  const originalCreateElement = document.createElement.bind(document);
  const spy = vi.spyOn(document, "createElement").mockImplementation((tagName: string) => {
    if (tagName.toLowerCase() === "canvas") {
      let width = 0;
      let height = 0;
      const canvas = {
        get width() {
          return width;
        },
        set width(value: number) {
          width = value;
          canvasSizes.push({ width, height });
        },
        get height() {
          return height;
        },
        set height(value: number) {
          height = value;
          canvasSizes.push({ width, height });
        },
        getContext: vi.fn(() => ({
          clearRect,
          fillRect,
          drawImage,
          fillStyle: "",
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
        })),
        toBlob: vi.fn(
          (cb: (blob: Blob | null) => void, mime = "image/png", quality = 0.92) => {
            toBlobCalls.push({ mime, quality });
            cb(toBlobImpl(mime, quality));
          },
        ),
      };
      return canvas as unknown as HTMLCanvasElement;
    }
    return originalCreateElement(tagName);
  });

  return { spy, drawImage, clearRect, fillRect, toBlobCalls, canvasSizes };
}

function installImageBitmapMock(width: number, height: number) {
  const close = vi.fn();
  const createImageBitmapMock = vi.fn(async () => ({ width, height, close }));
  vi.stubGlobal("createImageBitmap", createImageBitmapMock);
  return { createImageBitmapMock, close };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("resizeCover", () => {
  it("rejects non-image files before decoding", async () => {
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    await expect(resizeCover(file)).rejects.toMatchObject<Partial<CoverImageError>>({
      name: "CoverImageError",
      code: "not_image",
    });
    expect(createImageBitmapMock).not.toHaveBeenCalled();
  });

  it("rejects empty image files before decoding", async () => {
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const file = new File([], "empty.png", { type: "image/png" });
    await expect(resizeCover(file)).rejects.toMatchObject<Partial<CoverImageError>>({
      code: "empty_file",
    });
    expect(createImageBitmapMock).not.toHaveBeenCalled();
  });

  it("rejects files larger than 15 MB before decoding", async () => {
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const oversized = new Blob([new Uint8Array(MAX_INPUT_BYTES + 1)], {
      type: "image/jpeg",
    });
    await expect(resizeCover(oversized)).rejects.toMatchObject<Partial<CoverImageError>>({
      code: "too_large",
    });
    expect(createImageBitmapMock).not.toHaveBeenCalled();
  });

  it("downscales large portrait images to fit within 1200px maintaining aspect ratio", async () => {
    const { close } = installImageBitmapMock(2400, 3600);
    const { drawImage, toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime) => makeSizedBlob(mime, 120_000),
    });

    const input = new File([new Uint8Array(2048)], "cover.jpg", { type: "image/jpeg" });
    const result = await resizeCover(input);

    expect(result.width).toBe(800);
    expect(result.height).toBe(1200);
    expect(result.mime).toBe("image/webp");
    expect(result.bytes).toBe(120_000);
    expect(result.blob.size).toBeLessThan(MAX_OUTPUT_BYTES);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 800, 1200);
    expect(toBlobCalls).toEqual([{ mime: "image/webp", quality: QUALITY_STEPS[0] }]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("does not upscale images already within maxDimension", async () => {
    installImageBitmapMock(600, 900);
    installCanvasMock({
      toBlobImpl: (mime) => makeSizedBlob(mime, 40_000),
    });

    const input = new File([new Uint8Array(1024)], "small.png", { type: "image/png" });
    const result = await resizeCover(input);

    expect(result.width).toBe(600);
    expect(result.height).toBe(900);
  });

  it("steps quality down until blob size is strictly under 480,000 bytes", async () => {
    installImageBitmapMock(1600, 2400);
    const { toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime, quality) => {
        if (quality >= 0.72) return makeSizedBlob(mime, 510_000);
        return makeSizedBlob(mime, 340_000);
      },
    });

    const input = new File([new Uint8Array(4096)], "dense.jpg", { type: "image/jpeg" });
    const result = await resizeCover(input);

    expect(result.bytes).toBe(340_000);
    expect(result.mime).toBe("image/webp");
    expect(toBlobCalls).toEqual([
      { mime: "image/webp", quality: 0.85 },
      { mime: "image/webp", quality: 0.72 },
      { mime: "image/webp", quality: 0.58 },
    ]);
  });

  it("falls back to image/jpeg with white background when WebP encoding is unsupported", async () => {
    installImageBitmapMock(1000, 1500);
    const { fillRect, toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime) => {
        if (mime === "image/webp") {
          // Simulates older browsers returning image/png instead of image/webp.
          return makeSizedBlob("image/png", 200_000);
        }
        return makeSizedBlob("image/jpeg", 190_000);
      },
    });

    const input = new File([new Uint8Array(1024)], "cover.png", { type: "image/png" });
    const result = await resizeCover(input);

    expect(result.mime).toBe("image/jpeg");
    expect(result.bytes).toBe(190_000);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 800, 1200);
    expect(toBlobCalls).toEqual([
      { mime: "image/webp", quality: 0.85 },
      { mime: "image/jpeg", quality: 0.85 },
    ]);
  });

  it("accepts image/jpg and infers MIME from file extension when file.type is empty", async () => {
    installImageBitmapMock(600, 900);
    installCanvasMock({
      toBlobImpl: (mime) => makeSizedBlob(mime, 50_000),
    });

    const jpgMime = new File([new Uint8Array(1024)], "cover.jpg", { type: "image/jpg" });
    await expect(resizeCover(jpgMime)).resolves.toMatchObject({ mime: "image/webp", width: 600 });

    for (const filename of ["cover.jpg", "cover.JPEG", "cover.png", "cover.webp"]) {
      const noMime = new File([new Uint8Array(1024)], filename, { type: "" });
      await expect(resizeCover(noMime)).resolves.toMatchObject({ mime: "image/webp" });
    }

    const unknownExt = new File([new Uint8Array(1024)], "notes.txt", { type: "" });
    await expect(resizeCover(unknownExt)).rejects.toMatchObject<Partial<CoverImageError>>({
      code: "not_image",
    });

    const spoofedExt = new File([new Uint8Array(1024)], "fake.jpg", { type: "text/plain" });
    await expect(resizeCover(spoofedExt)).rejects.toMatchObject<Partial<CoverImageError>>({
      code: "not_image",
    });
  });

  it("falls through from WebP to JPEG when WebP stays oversized at all qualities", async () => {
    installImageBitmapMock(1000, 1500);
    const { toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime, quality) => {
        if (mime === "image/webp") return makeSizedBlob(mime, 520_000);
        if (quality <= 0.72) return makeSizedBlob(mime, 320_000);
        return makeSizedBlob(mime, 510_000);
      },
    });

    const input = new File([new Uint8Array(2048)], "cover.jpg", { type: "image/jpeg" });
    const result = await resizeCover(input);

    expect(result.mime).toBe("image/jpeg");
    expect(result.width).toBe(800);
    expect(result.height).toBe(1200);
    expect(result.bytes).toBe(320_000);
    expect(toBlobCalls).toEqual([
      ...QUALITY_STEPS.map((quality) => ({ mime: "image/webp", quality })),
      { mime: "image/jpeg", quality: 0.85 },
      { mime: "image/jpeg", quality: 0.72 },
    ]);
  });

  it("iteratively scales dimensions down when initial size exceeds maxOutputBytes", async () => {
    installImageBitmapMock(1200, 1200);
    const { canvasSizes, toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime) => {
        const latest = canvasSizes[canvasSizes.length - 1];
        if (latest && Math.max(latest.width, latest.height) <= 960) {
          return makeSizedBlob(mime, 280_000);
        }
        return makeSizedBlob(mime, 500_000);
      },
    });

    const input = new File([new Uint8Array(4096)], "busy.png", { type: "image/png" });
    const result = await resizeCover(input);

    expect(result.mime).toBe("image/webp");
    expect(result.width).toBe(960);
    expect(result.height).toBe(960);
    expect(result.bytes).toBe(280_000);
    // Tried all WebP + JPEG quality steps at 1200 before scaling down to 960.
    expect(toBlobCalls).toHaveLength(QUALITY_STEPS.length * 2 + 1);
  });

  it("throws output_too_large after exhausting formats, qualities, and downscaled sizes", async () => {
    installImageBitmapMock(1200, 1200);
    const { toBlobCalls } = installCanvasMock({
      toBlobImpl: (mime) => makeSizedBlob(mime, 480_000),
    });

    const input = new File([new Uint8Array(4096)], "noisy.png", { type: "image/png" });
    await expect(resizeCover(input)).rejects.toMatchObject<Partial<CoverImageError>>({
      code: "output_too_large",
    });
    expect(toBlobCalls.some((c) => c.mime === "image/webp")).toBe(true);
    expect(toBlobCalls.some((c) => c.mime === "image/jpeg")).toBe(true);
    expect(toBlobCalls.length).toBeGreaterThan(QUALITY_STEPS.length * 2);
  });

  it("falls back to HTMLImageElement when createImageBitmap is unavailable", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:mock-cover"),
        revokeObjectURL,
      }),
    );

    class MockImage {
      decoding = "";
      naturalWidth = 2000;
      naturalHeight = 1000;
      width = 2000;
      height = 1000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", MockImage);

    installCanvasMock({
      toBlobImpl: (mime) => makeSizedBlob(mime, 80_000),
    });

    const input = new File([new Uint8Array(1024)], "wide.jpg", { type: "image/jpeg" });
    const result = await resizeCover(input);

    expect(result.width).toBe(1200);
    expect(result.height).toBe(600);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-cover");
  });
});
