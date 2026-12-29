import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfjsLib } from "./features/pdfs/pdfRuntime";

// Publishers allow single byte ranges but do not expose Content-Range.
// Use the verified edition size and reject redirects or full-body fallbacks.
export async function openPdfDocument(
  source: string,
  size: number,
  signal: AbortSignal,
): Promise<{ doc: PDFDocumentProxy; destroy: () => void }> {
  const network = new AbortController();
  const chunk = 256 * 1024;
  async function bytes(begin: number, end: number) {
    const response = await fetch(source, {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { Range: "bytes=" + begin + "-" + (end - 1) },
      signal: AbortSignal.any([network.signal, AbortSignal.timeout(30000)]),
    });
    if (
      response.status !== 206 ||
      Number(response.headers.get("content-length")) !== end - begin
    ) {
      await response.body?.cancel();
      throw new Error("Unexpected range response");
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== end - begin)
      throw new Error("Incomplete document range");
    return data;
  }
  const cancel = () => network.abort();
  signal.addEventListener("abort", cancel, { once: true });
  signal.throwIfAborted();
  const head = await bytes(0, Math.min(chunk, size));
  if (new TextDecoder().decode(head.subarray(0, 5)) !== "%PDF-")
    throw new Error("Invalid PDF");
  const range = new pdfjsLib.PDFDataRangeTransport(size, head);
  range.abort = cancel;
  // PDF.js can leave a pending page promise when a custom range fails.
  // Reject the active operation as well as shutting down the worker.
  const interrupted = new Promise<never>((_, reject) => {
    network.signal.addEventListener(
      "abort",
      () => reject(new Error("Interrupted document")),
      { once: true },
    );
  });
  range.requestDataRange = (begin, end) => {
    void bytes(begin, end)
      .then((data) => range.onDataRange(begin, data))
      .catch(() => destroy());
  };
  const task = pdfjsLib.getDocument({
    range,
    rangeChunkSize: chunk,
    disableStream: true,
    disableAutoFetch: true,
    enableXfa: false,
    disableWorkerRendering: true,
    useSystemFonts: false,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  });
  function destroy() {
    cancel();
    void task.destroy();
  }
  signal.addEventListener("abort", destroy, { once: true });
  const timer = setTimeout(destroy, 45000);
  const doc = await Promise.race([task.promise, interrupted]).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", destroy);
    signal.removeEventListener("abort", cancel);
  });
  return { doc, destroy };
}

export async function openBook(
  source: string,
  size: number,
  signal: AbortSignal,
) {
  const { doc, destroy } = await openPdfDocument(source, size, signal);
  return {
    destroy,
    pages: doc.numPages,
    async page(number: number) {
      const timer = setTimeout(destroy, 45000);
      try {
        const page = await doc.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: 1600 / Math.max(base.width, base.height),
        });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const text = await page.getTextContent();
        canvas.setAttribute("role", "img");
        canvas.setAttribute(
          "aria-label",
          text.items.map((item) => ("str" in item ? item.str : "")).join(" ") ||
            "Page " + number,
        );
        page.cleanup();
        return canvas;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
