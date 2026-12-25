import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BookOpen, FileUp, Lock, Trash2 } from "lucide-react";
import { ApiError } from "@/api/client";
import { Button } from "@/ui";
import {
  deleteEditionPdf,
  getEditionPdf,
  inspectPdfPageCount,
  type Edition,
  type EditionPDF,
} from "./api";
import { pdfUploadManager, useEditionPdfUpload } from "./uploadManager";

import type { PageSyncOptions, PageSyncResult } from "./PrivatePdfReaderModal";

export type { PageSyncOptions, PageSyncResult };

const LazyPrivatePdfReaderModal = lazy(() => import("./PrivatePdfReaderModal"));

export interface PrivatePdfPanelProps {
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  edition?: Edition | null;
  currentUserId: string | null;
  canUpload: boolean;
  canEditBooks?: boolean;
  canManageAnyPdf: boolean;
  initialPage?: number | null;
  onSyncPage?: (
    page: number,
    options?: PageSyncOptions,
  ) => Promise<PageSyncResult> | PageSyncResult;
  onEditionUpdated?: (edition: Edition) => void;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

export function PrivatePdfPanel({
  spaceId,
  bookId,
  editionId,
  bookTitle,
  edition = null,
  currentUserId,
  canUpload,
  canEditBooks = false,
  canManageAnyPdf,
  initialPage,
  onSyncPage,
  onEditionUpdated,
}: PrivatePdfPanelProps) {
  const attestationId = useId();
  const [pdf, setPdf] = useState<EditionPDF | null>(null);
  const [loading, setLoading] = useState(true);
  const [readerOpen, setReaderOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState("1");
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uploadJob = useEditionPdfUpload(spaceId, bookId, editionId, currentUserId);
  const uploading = uploadJob?.status === "uploading";
  const lastAppliedUploadIdRef = useRef<string | null>(null);

  const scopeGenRef = useRef(0);
  const inspectControllerRef = useRef<AbortController | null>(null);
  const deleteControllerRef = useRef<AbortController | null>(null);

  // Abort in-flight reads, page-count inspections, and deletes on edition/account change,
  // while active PDF uploads persist in pdfUploadManager across navigation.
  useEffect(() => {
    const gen = ++scopeGenRef.current;
    inspectControllerRef.current?.abort();
    inspectControllerRef.current = null;
    deleteControllerRef.current?.abort();
    deleteControllerRef.current = null;

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setReaderOpen(false);
    setUploadOpen(false);
    setFile(null);
    setAttested(false);
    setPageCount("1");
    setBusy(false);

    void getEditionPdf(spaceId, bookId, editionId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || scopeGenRef.current !== gen) return;
        const job = pdfUploadManager.getJobForEdition(spaceId, bookId, editionId);
        if (
          !result &&
          job &&
          job.status === "completed" &&
          job.pdf &&
          currentUserId &&
          job.userId === currentUserId
        ) {
          setPdf(job.pdf);
        } else {
          setPdf(result);
        }
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || scopeGenRef.current !== gen) return;
        setPdf(null);
        setLoading(false);
        if (!(cause instanceof ApiError && cause.status === 503)) {
          setError(cause instanceof ApiError ? cause.message : null);
        }
      });

    return () => {
      controller.abort();
      inspectControllerRef.current?.abort();
      inspectControllerRef.current = null;
      deleteControllerRef.current?.abort();
      deleteControllerRef.current = null;
    };
  }, [spaceId, bookId, editionId, currentUserId]);

  // Reflect completed or failed background uploads for this edition immediately.
  useEffect(() => {
    if (!uploadJob || lastAppliedUploadIdRef.current === uploadJob.id + ":" + uploadJob.status) {
      return;
    }
    if (uploadJob.status === "completed" && uploadJob.pdf) {
      lastAppliedUploadIdRef.current = uploadJob.id + ":" + uploadJob.status;
      setPdf(uploadJob.pdf);
      setUploadOpen(false);
      setFile(null);
      setAttested(false);
      setError(null);
    } else if (uploadJob.status === "error" && uploadJob.error) {
      lastAppliedUploadIdRef.current = uploadJob.id + ":" + uploadJob.status;
      setError(uploadJob.error);
    }
  }, [uploadJob]);

  const canDelete = Boolean(
    pdf && (canManageAnyPdf || (currentUserId && pdf.uploaded_by === currentUserId)),
  );

  async function handleFileSelect(selected: File | null) {
    inspectControllerRef.current?.abort();
    const controller = new AbortController();
    inspectControllerRef.current = controller;
    const gen = scopeGenRef.current;

    setFile(selected);
    setError(null);
    if (!selected) return;

    const detected = await inspectPdfPageCount(selected, controller.signal);
    if (controller.signal.aborted || scopeGenRef.current !== gen) return;
    if (detected !== null) {
      setPageCount(String(detected));
    }
  }

  function handleUpload(event: FormEvent) {
    event.preventDefault();
    if (!file || !attested || busy || uploading || !currentUserId) return;

    setError(null);
    void pdfUploadManager.startUpload({
      userId: currentUserId,
      spaceId,
      bookId,
      editionId,
      bookTitle,
      file,
      legalAttestation: attested,
      pageCount: Number.parseInt(pageCount, 10) || 1,
    });
  }

  async function handleDelete() {
    if (!pdf || busy || uploading) return;

    deleteControllerRef.current?.abort();
    const controller = new AbortController();
    deleteControllerRef.current = controller;
    const gen = scopeGenRef.current;

    setBusy(true);
    setError(null);
    try {
      await deleteEditionPdf(spaceId, bookId, editionId, controller.signal);
      if (controller.signal.aborted || scopeGenRef.current !== gen) return;
      setPdf(null);
      setReaderOpen(false);
    } catch (cause) {
      if (controller.signal.aborted || scopeGenRef.current !== gen) return;
      setError(cause instanceof Error ? cause.message : "Could not delete private PDF.");
    } finally {
      if (scopeGenRef.current === gen) {
        setBusy(false);
      }
    }
  }

  if (loading) {
    return null;
  }

  if (!pdf && !canUpload) {
    return null;
  }

  return (
    <section className="mt-3.5 rounded-xl border border-line/80 bg-canvas/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          <Lock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          <span>Private Space PDF</span>
        </div>
        <span className="text-[11px] text-muted">Members only · Never public</span>
      </div>

      {pdf ? (
        <div className="mt-2 space-y-2">
          <div className="truncate text-xs text-ink/90" title={pdf.original_filename}>
            {pdf.original_filename} · {pdf.page_count} pp · {formatSize(pdf.byte_size)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setReaderOpen(true)}>
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Read PDF</span>
            </Button>
            {canUpload ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || uploading}
                onClick={() => setUploadOpen((prev) => !prev)}
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Replace</span>
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || uploading}
                onClick={() => void handleDelete()}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Delete</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setUploadOpen((prev) => !prev)}
          >
            <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Attach your own legal PDF</span>
          </Button>
        </div>
      )}

      {uploadOpen && canUpload ? (
        <form onSubmit={(e) => void handleUpload(e)} className="mt-3 space-y-2.5 border-t border-line/70 pt-2.5">
          <input
            type="file"
            aria-label="Choose PDF file"
            accept="application/pdf,.pdf"
            onChange={(e) => void handleFileSelect(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-ink file:mr-2 file:rounded-lg file:border-0 file:bg-ink/10 file:px-2.5 file:py-1 file:text-xs file:font-medium"
          />
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor={`${attestationId}-pages`} className="text-muted">
              Pages
            </label>
            <input
              id={`${attestationId}-pages`}
              type="number"
              min={1}
              max={100000}
              value={pageCount}
              onChange={(e) => setPageCount(e.target.value)}
              className="w-24 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
            />
          </div>
          <label htmlFor={attestationId} className="flex items-start gap-2 text-xs text-ink/90">
            <input
              id={attestationId}
              type="checkbox"
              checked={attested}
              onChange={(e) => setAttested(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I confirm I have the legal right to upload this PDF for private reading with members of this space.
            </span>
          </label>
          <div className="flex items-center gap-2">
            <Button size="sm" type="submit" disabled={busy || uploading || !file || !attested}>
              {uploading ? "Uploading…" : "Upload private PDF"}
            </Button>
            {uploading && uploadJob ? (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => pdfUploadManager.cancelUpload(uploadJob.key)}
              >
                Cancel upload
              </Button>
            ) : (
              <Button size="sm" variant="ghost" type="button" onClick={() => setUploadOpen(false)}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      ) : null}

      {uploading && !uploadOpen && uploadJob ? (
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
          <span className="truncate">Uploading {uploadJob.filename} in the background…</span>
          <button
            type="button"
            onClick={() => pdfUploadManager.cancelUpload(uploadJob.key)}
            className="shrink-0 font-medium text-ink hover:underline"
          >
            Cancel
          </button>
        </div>
      ) : null}

      {error ? (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {error}
        </p>
      ) : null}

      {readerOpen && pdf ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 text-sm text-white">
              Loading private reader…
            </div>
          }
        >
          <LazyPrivatePdfReaderModal
            spaceId={spaceId}
            bookId={bookId}
            editionId={editionId}
            bookTitle={bookTitle}
            pdf={pdf}
            edition={edition}
            currentUserId={currentUserId}
            canEditBooks={canEditBooks}
            initialPage={initialPage}
            onSyncPage={onSyncPage}
            onEditionUpdated={onEditionUpdated}
            onClose={() => setReaderOpen(false)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}
