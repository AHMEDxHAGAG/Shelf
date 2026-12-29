import type { PDFDocumentProxy } from "pdfjs-dist";
import { pdfjsLib } from "../pdfs/pdfRuntime";

function assertAllowedPdfSource(source: string) {
  if (/^\/api\/v1\/public\/library\/stream\/[a-z0-9][a-z0-9-]{0,120}$/.test(source)) {
    return;
  }
  const url = new URL(source);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Invalid PDF stream URL");
  }
}

// Publishers allow single byte ranges but do not always expose Content-Range.
// Use the verified edition size and reject redirects or full-body fallbacks.
export async function openPdfDocument(
  source: string,
  size: number,
  signal: AbortSignal,
): Promise<{ doc: PDFDocumentProxy; destroy: () => void }> {
  assertAllowedPdfSource(source);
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
    if (response.status !== 206) {
      await response.body?.cancel();
      throw new Error("Unexpected range response");
    }
    const expected = end - begin;
    const rawLen = response.headers.get("content-length");
    if (rawLen !== null && Number(rawLen) !== expected) {
      await response.body?.cancel();
      throw new Error("Unexpected range response");
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== expected) {
      throw new Error("Incomplete document range");
    }
    return data;
  }
  const cancel = () => network.abort();
  signal.addEventListener("abort", cancel, { once: true });
  signal.throwIfAborted();
  const head = await bytes(0, Math.min(chunk, size));
  if (new TextDecoder().decode(head.subarray(0, 5)) !== "%PDF-") {
    throw new Error("Invalid PDF");
  }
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
