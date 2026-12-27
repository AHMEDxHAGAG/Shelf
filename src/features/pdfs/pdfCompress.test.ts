import { describe, expect, it, vi, afterEach } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFString,
  StandardFonts,
  degrees,
  rgb,
} from "pdf-lib";
import { MAX_PDF_BYTES } from "./api";
import {
  MAX_COMPRESS_INPUT_BYTES,
  compressPdfFile,
  formatPdfSize,
  isAbortError,
} from "./pdfCompress";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function buildStructuredPdf(options?: { bloatStream?: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const page1 = doc.addPage([612, 792]);
  page1.setCropBox(36, 36, 540, 720);
  page1.drawText("Shelf local PDF compression test", {
    x: 72,
    y: 700,
    size: 16,
    font,
    color: rgb(0.1, 0.1, 0.1),
  });

  // Add a hyperlink annotation (/Subtype /Link) on page 1.
  const linkAnnot = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [72, 680, 260, 705],
    Border: [0, 0, 0],
    A: {
      S: "URI",
      URI: PDFString.of("https://example.com/shelf-docs"),
    },
  });
  const linkRef = doc.context.register(linkAnnot);
  page1.node.set(PDFName.of("Annots"), doc.context.obj([linkRef]));

  const page2 = doc.addPage([612, 792]);
  page2.setRotation(degrees(90));
  page2.drawText("Chapter 2: Preserved outline and text", {
    x: 72,
    y: 650,
    size: 14,
    font,
  });

  // Add an outline/bookmark tree (/Outlines) pointing to page 1 and page 2.
  const outlineRef = doc.context.nextRef();
  const item1Ref = doc.context.nextRef();
  const item2Ref = doc.context.nextRef();
  doc.context.assign(
    item1Ref,
    doc.context.obj({
      Title: PDFString.of("Introduction"),
      Parent: outlineRef,
      Next: item2Ref,
      Dest: [page1.ref, PDFName.of("Fit")],
    }),
  );
  doc.context.assign(
    item2Ref,
    doc.context.obj({
      Title: PDFString.of("Chapter Two"),
      Parent: outlineRef,
      Prev: item1Ref,
      Dest: [page2.ref, PDFName.of("Fit")],
    }),
  );
  doc.context.assign(
    outlineRef,
    doc.context.obj({
      Type: "Outlines",
      First: item1Ref,
      Last: item2Ref,
      Count: PDFNumber.of(2),
    }),
  );
  doc.catalog.set(PDFName.of("Outlines"), outlineRef);

  if (options?.bloatStream) {
    // Add an uncompressed repetitive stream (simulates verbose vector/text streams).
    const verbose = "q 0 0 0 rg 10 10 100 20 re f Q\n".repeat(400);
    const stream = doc.context.stream(verbose);
    const streamRef = doc.context.register(stream);
    doc.catalog.set(PDFName.of("ShelfTestVerboseStream"), streamRef);
  }

  return doc.save({ useObjectStreams: false });
}

describe("formatPdfSize", () => {
  it("formats zero, KiB, and MiB consistently", () => {
    expect(formatPdfSize(0)).toBe("0 KiB");
    expect(formatPdfSize(512)).toBe("1 KiB");
    expect(formatPdfSize(2048)).toBe("2 KiB");
    expect(formatPdfSize(5 * 1024 * 1024 + 512 * 1024)).toBe("5.5 MiB");
  });
});

describe("compressPdfFile", () => {
  it("compresses locally without network calls while preserving text, links, outlines, CropBox, and rotation", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("Unexpected external upload or fetch");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const bytes = await buildStructuredPdf({ bloatStream: true });
    const file = new File([bytes.slice()], "guide.pdf", { type: "application/pdf" });

    const progressStages: string[] = [];
    const result = await compressPdfFile(file, {
      preset: "lossless",
      onProgress: (p) => progressStages.push(p.stage),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.usedOriginal).toBe(false);
    expect(result.finalBytes).toBeLessThan(result.originalBytes);
    expect(result.savedBytes).toBe(result.originalBytes - result.finalBytes);
    expect(result.savedPercent).toBeGreaterThan(0);
    expect(result.streamsCompressed).toBeGreaterThanOrEqual(1);
    expect(result.imagesOptimized).toBe(0);
    expect(result.file.name).toBe("guide.pdf");
    expect(result.file.type).toBe("application/pdf");
    expect(result.exceedsLimit).toBe(false);
    expect(progressStages).toContain("loading");
    expect(progressStages).toContain("optimizing_streams");
    expect(progressStages).toContain("saving");
    expect(progressStages).toContain("done");

    const reloaded = await PDFDocument.load(new Uint8Array(await result.file.arrayBuffer()));
    expect(reloaded.getPageCount()).toBe(2);

    const p1 = reloaded.getPages()[0]!;
    const p2 = reloaded.getPages()[1]!;
    expect(p1.getCropBox()).toEqual({ x: 36, y: 36, width: 540, height: 720 });
    expect(p2.getRotation().angle).toBe(90);

    // Link annotation preserved.
    const annots = reloaded.context.lookup(p1.node.get(PDFName.of("Annots")), PDFArray);
    expect(annots.size()).toBe(1);
    const annotDict = reloaded.context.lookup(annots.get(0));
    const annotAction =
      annotDict && "get" in annotDict
        ? reloaded.context.lookup((annotDict as { get: (k: PDFName) => unknown }).get(PDFName.of("A")) as never)
        : null;
    expect(String(annotAction)).toContain("https://example.com/shelf-docs");

    // Outline/bookmarks preserved.
    const outlines = reloaded.context.lookup(reloaded.catalog.get(PDFName.of("Outlines")));
    expect(outlines).toBeDefined();
    expect(String(outlines)).toContain("/Count 2");
    const firstOutline =
      outlines && "get" in outlines
        ? reloaded.context.lookup((outlines as { get: (k: PDFName) => unknown }).get(PDFName.of("First")) as never)
        : null;
    expect(String(firstOutline)).toContain("Introduction");

    // Content stream still exists on page 1.
    const contents = p1.node.get(PDFName.of("Contents"));
    expect(contents).toBeDefined();
  });

  it("falls back safely to the original file when compression does not reduce size", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const alreadyCompact = await doc.save({ useObjectStreams: true });
    const file = new File([alreadyCompact.slice()], "tiny.pdf", { type: "application/pdf" });

    const result = await compressPdfFile(file, { preset: "lossless" });
    expect(result.usedOriginal).toBe(true);
    expect(result.fallbackReason).toBe("not_smaller");
    expect(result.file).toBe(file);
    expect(result.finalBytes).toBe(file.size);
    expect(result.savedBytes).toBe(0);
  });

  it("falls back safely on invalid or non-PDF files", async () => {
    const invalid = new File(["<html>not a pdf</html>"], "fake.pdf", { type: "application/pdf" });
    const result = await compressPdfFile(invalid);
    expect(result.usedOriginal).toBe(true);
    expect(result.fallbackReason).toBe("invalid_pdf");
    expect(result.file).toBe(invalid);
  });

  it("falls back safely when input exceeds the local safety ceiling and marks exceedsLimit", async () => {
    const huge = new File(["%PDF-1.7"], "huge.pdf", { type: "application/pdf" });
    Object.defineProperty(huge, "size", { value: MAX_COMPRESS_INPUT_BYTES + 1 });

    const result = await compressPdfFile(huge);
    expect(result.usedOriginal).toBe(true);
    expect(result.fallbackReason).toBe("too_large_for_local");
    expect(result.exceedsLimit).toBe(true);
    expect(MAX_COMPRESS_INPUT_BYTES).toBeGreaterThan(MAX_PDF_BYTES);
  });

  it("falls back safely on encrypted PDFs", async () => {
    const bytes = await buildStructuredPdf();
    const file = new File([bytes.slice()], "locked.pdf", { type: "application/pdf" });

    const loadSpy = vi.spyOn(PDFDocument, "load").mockRejectedValueOnce(
      Object.assign(new Error("Input document to PDFDocument.load is encrypted."), {
        name: "EncryptedPDFError",
      }),
    );

    const result = await compressPdfFile(file);
    expect(loadSpy).toHaveBeenCalledOnce();
    expect(result.usedOriginal).toBe(true);
    expect(result.fallbackReason).toBe("encrypted");
    expect(result.message).toMatch(/encrypted/i);
    expect(result.file).toBe(file);
  });

  it("honors AbortSignal cancellation cleanly", async () => {
    const bytes = await buildStructuredPdf({ bloatStream: true });
    const file = new File([bytes.slice()], "cancel.pdf", { type: "application/pdf" });
    const controller = new AbortController();
    controller.abort();

    let caught: unknown;
    try {
      await compressPdfFile(file, { signal: controller.signal });
    } catch (err) {
      caught = err;
    }
    expect(isAbortError(caught)).toBe(true);
  });

  it("safely skips SMask and ImageMask images even in balanced mode", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);

    const fakeImage = new Uint8Array(20_000);
    fakeImage.fill(128);
    const maskRef = doc.context.register(doc.context.stream(new Uint8Array(64)));
    const smaskImg = PDFRawStream.of(
      doc.context.obj({
        Type: "XObject",
        Subtype: "Image",
        Width: 100,
        Height: 100,
        BitsPerComponent: 8,
        ColorSpace: "DeviceRGB",
        SMask: maskRef,
        Length: fakeImage.byteLength,
      }),
      fakeImage,
    );
    doc.context.register(smaskImg);

    const imageMaskImg = PDFRawStream.of(
      doc.context.obj({
        Type: "XObject",
        Subtype: "Image",
        Width: 100,
        Height: 100,
        ImageMask: true,
        Length: fakeImage.byteLength,
      }),
      fakeImage,
    );
    doc.context.register(imageMaskImg);

    const bytes = await doc.save({ useObjectStreams: false });
    const file = new File([bytes.slice()], "masked.pdf", { type: "application/pdf" });

    // Even though canvas exists in DOM environments, masked images must never be altered.
    const result = await compressPdfFile(file, { preset: "balanced" });
    expect(result.imagesOptimized).toBe(0);
    expect(result.imagesSkipped).toBe(2);
  });
});
