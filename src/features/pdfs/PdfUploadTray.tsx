import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { pdfUploadManager, usePdfUploads } from "./uploadManager";

export interface PdfUploadTrayProps {
  currentUserId: string | null;
  onOpenBook?: (spaceId: string, bookId: string) => void;
}

/**
 * Global non-blocking tray that keeps active, completed, and failed PDF uploads
 * visible across page navigation and warns before closing the tab mid-upload.
 */
export function PdfUploadTray({ currentUserId, onOpenBook }: PdfUploadTrayProps) {
  const allJobs = usePdfUploads();
  const jobs = currentUserId
    ? allJobs.filter((job) => job.userId === currentUserId)
    : [];
  const hasActive = jobs.some((job) => job.status === "uploading");

  useEffect(() => {
    if (!hasActive) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [hasActive]);

  if (jobs.length === 0) return null;

  return (
    <aside
      aria-label="PDF uploads"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-[var(--z-tray)] flex flex-col items-center gap-2 sm:inset-x-auto sm:left-5 sm:bottom-5 sm:w-full sm:max-w-sm sm:items-start"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      {jobs.map((job) => (
        <div
          key={job.id}
          className="pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border border-line bg-surface/95 p-3 shadow-[var(--shelf-shadow-menu)] backdrop-blur-sm"
        >
          <div className="shrink-0 pt-0.5">
            {job.status === "uploading" ? (
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
            ) : job.status === "completed" ? (
              <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-ink" title={job.filename}>
              {job.status === "uploading"
                ? `Uploading ${job.filename}`
                : job.status === "completed"
                  ? `Uploaded ${job.filename}`
                  : `Upload failed: ${job.filename}`}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-muted">
              {onOpenBook ? (
                <button
                  type="button"
                  onClick={() => onOpenBook(job.spaceId, job.bookId)}
                  className="hover:text-ink hover:underline"
                >
                  {job.bookTitle}
                </button>
              ) : (
                job.bookTitle
              )}
              {job.status === "uploading"
                ? job.stage === "validating"
                  ? " · Validating locally"
                  : job.stage === "initializing"
                    ? " · Preparing private upload"
                    : job.stage === "finalizing"
                      ? " · Verifying & saving"
                      : " · Safe to browse while uploading"
                : null}
            </p>
            {job.status === "error" && job.error ? (
              <p className="mt-1 text-[11px] text-danger-text" role="alert">
                {job.error}
              </p>
            ) : null}
          </div>

          {job.status === "uploading" ? (
            <button
              type="button"
              aria-label={`Cancel upload of ${job.filename}`}
              onClick={() => pdfUploadManager.cancelUpload(job.key)}
              className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-ink/6 hover:text-ink"
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              aria-label={`Dismiss upload status for ${job.filename}`}
              onClick={() => pdfUploadManager.dismissJob(job.key)}
              className="shrink-0 rounded-md p-0.5 text-muted hover:bg-ink/6 hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
    </aside>
  );
}
