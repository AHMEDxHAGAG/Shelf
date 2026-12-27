import { ApiError, isCurrentSubject } from "@/api/client";
import { putEditionPdfAnnotations, savePdfPosition } from "./api";
import { acknowledge, isActiveDraft, lostAccess, pendingFor } from "./readerDrafts";

// Closed books can sync without downloading the PDF. Chapter transitions
// require live tracking permissions and confirmation in an open reader.
export function watchReaderDrafts(userId: string) {
  const controller = new AbortController();
  let running = false;
  const blocked = new Map<string, string>();
  const sync = async () => {
    if (running || navigator.onLine === false) return;
    running = true;
    try {
      for (const row of await pendingFor(userId)) {
        if (controller.signal.aborted || !isCurrentSubject(userId)) return;
        if (isActiveDraft(row.key) || row.kind === "progress" || blocked.get(row.key) === row.revision)
          continue;
        blocked.delete(row.key);
        const { spaceId, bookId, editionId, pdfId, change } = row;
        try {
          if ("pdf_id" in change) {
            if (row.kind !== "marks" || change.pdf_id !== pdfId) continue;
            await putEditionPdfAnnotations(spaceId, bookId, editionId, change, controller.signal);
          } else if (row.kind === "position") {
            await savePdfPosition(spaceId, bookId, editionId, pdfId, change.page, change.previous);
          }
          await acknowledge(row);
        } catch (cause) {
          // Stale marks stay available for explicit resolution on reopen.
          if (
            lostAccess(cause) ||
            (row.kind === "position" && cause instanceof ApiError && cause.status === 409)
          ) {
            await acknowledge(row);
          } else if (!(cause instanceof ApiError) || cause.status === 429 || cause.status >= 500) {
            break;
          } else {
            // The same payload cannot fix a conflict or validation error.
            blocked.set(row.key, row.revision);
          }
        }
      }
    } catch {
      /* A later online event can retry an unavailable local database. */
    } finally {
      running = false;
    }
  };
  void sync();
  window.addEventListener("online", sync);
  const timer = window.setInterval(sync, 60000);
  return () => {
    controller.abort();
    window.removeEventListener("online", sync);
    window.clearInterval(timer);
  };
}
