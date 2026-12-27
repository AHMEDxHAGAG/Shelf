import { PDFDocument } from "pdf-lib";
import type { BoundedRangeTransportTarget } from "../../src/features/pdfs/rangeTransport";

const doc = await PDFDocument.create();
for (let i = 0; i < 10; i++) doc.addPage([300, 400]);
export const bytes = await doc.save();

export function createEditionPdfFetcher() {}
export function createBoundedRangeScheduler({ target }: { target: BoundedRangeTransportTarget }) {
  return {
    requestDataRange(begin: number, end: number) {
      queueMicrotask(() => target.onDataRange(begin, bytes.slice(begin, end)));
    },
    abort() {},
  };
}
