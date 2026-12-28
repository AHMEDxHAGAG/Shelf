// The main thread and range worker have separate globals. Both need the
// compatibility build for browsers without Map.getOrInsertComputed.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import rendererUrl from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
pdfjsLib.GlobalWorkerOptions.rendererSrc = rendererUrl;
export { pdfjsLib };
