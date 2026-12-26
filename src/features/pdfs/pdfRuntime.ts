// The main thread and range worker have separate globals. Both need the
// compatibility build for browsers without Map.getOrInsertComputed.
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
export { pdfjsLib };
