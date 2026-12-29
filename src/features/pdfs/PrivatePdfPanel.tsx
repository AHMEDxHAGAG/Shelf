import { SaveOffline } from "./OfflineShelf";
import { downloads, offlineBytes, removeDownloads, updateOffline, watchDownloads, type OfflineBook } from "./offline";
import { draftSlot } from "./readerDrafts";
import { PdfPositions } from "./PdfPositions";
import { ConfirmDelete } from "@/ui/ConfirmDelete";
import { ReaderDeskContext } from "../library/deskTransition";
import { lazy, Suspense, useContext, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { BookOpen, FileUp, Lock, Trash2 } from "lucide-react";
import { ApiError } from "@/api/client";
import { Button } from "@/ui";
import {
  MAX_PDF_BYTES,
  deleteEditionPdf,
  getEditionPdf,
  savePdfPosition,
  replaceEditionChapters,
  inspectPdfPageCount,
  type Edition,
  type EditionPDF,
} from "./api";
import { PdfCompressionControls } from "./PdfCompressionControls";
import { formatPdfSize } from "./pdfCompress";
import { pdfUploadManager, useEditionPdfUpload } from "./uploadManager";

import type { PageSyncOptions, PageSyncResult } from "./PrivatePdfReaderModal";

export type { PageSyncOptions, PageSyncResult };

const LazyPrivatePdfReaderModal = lazy(() => import("./PrivatePdfReaderModal"));

export interface PrivatePdfPanelProps {
  inLibrary?: boolean;
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  author?: string;
  readingStatus?: string;
  edition?: Edition | null;
  currentUserId: string | null;
  canUpload: boolean;
  canEditBooks?: boolean;
  canManageAnyPdf: boolean;
  initialPage?: number | null;
  progressVersion?: string;
  onSyncPage?: (
    page: number,
    options?: PageSyncOptions,
  ) => Promise<PageSyncResult> | PageSyncResult;
  onEditionUpdated?: (edition: Edition) => void;
  onReaderActiveChange?: (active: boolean) => void;
}

export function PrivatePdfPanel({
  inLibrary = false,
  spaceId,
  bookId,
  editionId,
  bookTitle,
  author, readingStatus,
  edition = null,
  currentUserId,
  canUpload,
  canEditBooks = false,
  canManageAnyPdf,
  initialPage,
  progressVersion,
  onSyncPage,
  onEditionUpdated,
  onReaderActiveChange,
}: PrivatePdfPanelProps) {
  const attestationId = useId();
  const [pdf, setPdf] = useState<EditionPDF | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [pendingPage, setPendingPage] = useState<{ pdfId: string; page: number }>();
  const [readerOpen, setReaderOpen] = useState(false);
  const [localCopy, setLocalCopy] = useState<{book: OfflineBook; bytes: Uint8Array<ArrayBuffer>}>();
  useEffect(() => {
    if (!localCopy) return;
    const refresh = () => void downloads().then(list => {
      if (!list.some(item => item.userId === localCopy.book.userId && item.pdfId === localCopy.book.pdfId)) {
        setLocalCopy(undefined);
        setReaderOpen(false);
      }
    }).catch(() => {});
    const stop = watchDownloads(refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      stop();
      window.clearInterval(timer);
    };
  }, [localCopy]);
  const refreshPosition = useRef(false);
  const desk = useContext(ReaderDeskContext);
  useEffect(() => {
    if (!desk?.opening || loading) return;
    if (!pdf || pdf.edition_id !== editionId) desk.finishSwitch();
    else if (navigator.onLine) setReaderOpen(true);
    else void read();
  }, [desk, loading, pdf, editionId]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [compressedFile, setCompressedFile] = useState<File | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [pageCount, setPageCount] = useState("1");
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const effectiveFile = compressedFile ?? file;
  const isEpub = /\.epub$/i.test(file?.name ?? "");
  const attachedEpub = /\.epub$/i.test(pdf?.original_filename ?? "");
  const [epubChapters, setEpubChapters] = useState<Array<{title: string; start_page:number; end_page:number}>>([]);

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
    setPendingPage(undefined);
    refreshPosition.current = false;
    setLookupError(null);
    setError(null);
    setReaderOpen(false);
    setLocalCopy(undefined);
    setUploadOpen(false);
    setFile(null);
    setCompressedFile(null);
    setCompressing(false);
    setAttested(false);
    setPageCount("1");
    setBusy(false);

    const lookup = !navigator.onLine && currentUserId && spaceId !== "midnight-shelf"
      ? downloads().then(list => {
          const item = list.find(book => book.userId === currentUserId && book.spaceId === spaceId &&
            book.bookId === bookId && book.editionId === editionId);
          if (!item) throw new Error("No download.");
          return item.pdf;
        })
      : getEditionPdf(spaceId, bookId, editionId, controller.signal);
    void lookup
      .then(async (result) => {
        if (navigator.onLine && currentUserId && !controller.signal.aborted) {
          void removeDownloads(currentUserId, b => b.spaceId === spaceId && b.bookId === bookId &&
            b.editionId === editionId && b.pdfId !== result?.id).catch(() => {});
        }
        if (currentUserId && result) {
          const slot = draftSlot({
            userId: currentUserId, spaceId, bookId, editionId, pdfId: result.id,
          }, "position");
          const local = await slot.read();
          if (controller.signal.aborted || scopeGenRef.current !== gen) return;
          const remote = result.positions?.find(p => p.user_id === currentUserId)?.page ?? 0;
          if (local && remote === local.previous && local.page <= result.page_count) {
            setPendingPage({ pdfId: result.id, page: local.page });
          } else if (local) void slot.write();
        }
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
        if (currentUserId && cause instanceof ApiError && [403, 404].includes(cause.status)) {
          void removeDownloads(currentUserId, b => b.spaceId === spaceId && b.editionId === editionId).catch(() => {});
        }
        setPdf(null);
        setLoading(false);
        setLookupError(cause instanceof ApiError && [403, 404].includes(cause.status)
          ? "This edition is unavailable. Check your space and edition."
          : "Couldn’t check for a PDF. Try again.");
      });

    return () => {
      controller.abort();
      inspectControllerRef.current?.abort();
      inspectControllerRef.current = null;
      deleteControllerRef.current?.abort();
      deleteControllerRef.current = null;
    };
  }, [spaceId, bookId, editionId, currentUserId, retry]);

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
      setCompressedFile(null);
      setCompressing(false);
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
    setEpubChapters([]);
    setCompressedFile(null);
    setCompressing(false);
    setError(null);
    if (!selected) return;

    if (/\.epub$/i.test(selected.name)) {
      setPageCount("");
      try {
        const { inspectEpub } = await import("./privateEpub");
        const meta = await inspectEpub(selected, controller.signal);
        if (controller.signal.aborted || scopeGenRef.current !== gen) return;
        setPageCount(String(meta.pageCount));
        setEpubChapters(meta.chapters);
      } catch {
        if (!controller.signal.aborted) setError("Couldn’t read this EPUB. Choose an unlocked text-based edition.");
      }
      return;
    }
    const detected = await inspectPdfPageCount(selected, controller.signal);
    if (controller.signal.aborted || scopeGenRef.current !== gen) return;
    if (detected !== null) {
      setPageCount(String(detected));
    }
  }

  function handleUpload(event: FormEvent) {
    event.preventDefault();
    if (!effectiveFile || !attested || busy || uploading || compressing || !currentUserId) return;
    if (effectiveFile.size > MAX_PDF_BYTES) {
      setError("PDF files must be between 5 bytes and 50 MiB.");
      return;
    }

    setError(null);
    const gen = scopeGenRef.current;
    void pdfUploadManager.startUpload({
      userId: currentUserId,
      spaceId,
      bookId,
      editionId,
      bookTitle,
      file: effectiveFile,
      legalAttestation: attested,
      pageCount: Number.parseInt(pageCount, 10) || 1,
    }).then(async uploaded => {
      if (!uploaded || scopeGenRef.current !== gen || !isEpub || !canEditBooks ||
          !edition || edition.chapters.length || !epubChapters.length || epubChapters.length > 1000) return;
      // Never replace an existing outline automatically. Concurrent changes
      // require an explicit review in the reader, including on re-upload.
      try {
        const updated = await replaceEditionChapters({
          spaceId, bookId, editionId, version: edition.version, chapters: epubChapters,
          signal: inspectControllerRef.current?.signal,
        });
        if (scopeGenRef.current === gen) onEditionUpdated?.(updated);
      } catch {
        if (scopeGenRef.current === gen) setError("EPUB attached. Review and import its chapters in the reader outline.");
      }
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
      if (currentUserId) void removeDownloads(currentUserId, b => b.spaceId === spaceId && b.editionId === editionId).catch(() => {});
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
    return <div role="status" className="mt-4 h-20 rounded-lg bg-ink/5 motion-safe:animate-pulse">
      <span className="sr-only">Checking for a private PDF…</span>
    </div>;
  }

  if (!pdf && lookupError && !uploading) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted" role="alert">
        <span>{lookupError}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => setRetry(n => n + 1)}>
          Retry PDF
        </Button>
      </div>
    );
  }

  if (!pdf && !canUpload) {
    return null;
  }

  async function read() {
    if (!pdf || !currentUserId || spaceId === "midnight-shelf") return setReaderOpen(true);
    const generation = scopeGenRef.current;
    const available = (await downloads().catch(() => [])).find(book =>
      book.userId === currentUserId && book.spaceId === spaceId && book.bookId === bookId &&
      book.editionId === editionId && book.pdfId === pdf.id && book.pdf.sha256 === pdf.sha256);
    if (generation !== scopeGenRef.current) return;
    if (available) {
      // Revalidate membership before online use, even when the shelf was left open.
      if (navigator.onLine) {
        try {
          const fresh = await getEditionPdf(spaceId, bookId, editionId);
          if (generation !== scopeGenRef.current) return;
          if (fresh?.id !== pdf.id || fresh.sha256 !== pdf.sha256) {
            setRetry(value => value + 1);
            return;
          }
        } catch {
          setRetry(value => value + 1);
          return;
        }
      }
      const bytes = await offlineBytes(available).catch(() => undefined);
      if (generation !== scopeGenRef.current) return;
      if (bytes) setLocalCopy({book:available,bytes});
      else if (!navigator.onLine) return setError("Download unavailable. Reconnect and save it again.");
    } else if (!navigator.onLine) return setError("Reconnect and save this book for offline reading.");
    setReaderOpen(true);
  }

  const lastPage = pendingPage && pendingPage.pdfId === pdf?.id
    ? pendingPage.page : pdf?.positions?.find(p => p.user_id === currentUserId)?.page;
  const resumePage = lastPage ?? (initialPage && initialPage > 1 ? initialPage : null);

  return (
    <section className="mt-4" aria-label={spaceId==="midnight-shelf"?"Public edition":"Private Space PDF"}>
      {pdf ? (
        <div className="space-y-2.5">
          <Button
            variant="primary"
            className="h-11 w-full justify-center gap-2 rounded-lg text-sm font-semibold shadow-sm"
            onClick={() => void read()}
          >
            <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{resumePage ? `Continue reading · p. ${resumePage}` : spaceId==="midnight-shelf" ? "Open book" : attachedEpub ? "Read EPUB" : "Read PDF"}</span>
          </Button>

          <p className="text-xs text-muted">{spaceId==="midnight-shelf" ? (currentUserId==="library-guest" ? "Your notes and progress stay on this device." : "Your notes and progress are private to you.") : attachedEpub ? "Your last EPUB page is visible to members of this space." : "Your last PDF page is visible to members of this space."}</p>
          {spaceId !== "midnight-shelf" && currentUserId && <SaveOffline key={pdf.id} userId={currentUserId}
            spaceId={spaceId} bookId={bookId} pdf={pdf} title={bookTitle} />}
          {spaceId!=="midnight-shelf" && <PdfPositions pdf={pdf} spaceId={spaceId} bookId={bookId} userId={currentUserId} />}
          <div hidden={spaceId==="midnight-shelf"} className="space-y-1 px-0.5 text-[11px] leading-snug text-muted">
            <div className="flex items-center gap-1.5 min-w-0">
              <Lock className="h-3 w-3 shrink-0 text-muted/80" aria-hidden="true" />
              <span className="truncate text-ink/75" title={pdf.original_filename}>
                {pdf.original_filename}
              </span>
              <span className="shrink-0 tabular-nums text-muted">
                · {pdf.page_count} pp · {formatPdfSize(pdf.byte_size)}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-muted/85">{pdf.drive ? "Google Drive · Space members only" : "Space members only"}</span>
              {canUpload || canDelete ? (
                <div className="flex shrink-0 items-center gap-3">
                  {canUpload ? (
                    <button
                      type="button"
                      disabled={busy || uploading}
                      onClick={() => setUploadOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 font-medium text-ink/70 transition-colors hover:text-ink hover:underline disabled:opacity-40"
                    >
                      <FileUp className="h-3 w-3" aria-hidden="true" />
                      <span>Replace</span>
                    </button>
                  ) : null}
                  {canDelete ? (
                    <ConfirmDelete
                      type="button"
                      disabled={busy || uploading}
                      question={pdf.drive ? "Remove this PDF from Shelf? The creator keeps the Drive copy." : "Delete the PDF for everyone in this space?"}
                      onConfirm={() => void handleDelete()}
                      className="inline-flex items-center gap-1 font-medium text-muted transition-colors hover:text-danger-text hover:underline disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      <span>Delete</span>
                    </ConfirmDelete>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-y border-line/60 py-2.5 text-xs">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-muted">
            <Lock className="h-3.5 w-3.5 shrink-0 text-muted/80" aria-hidden="true" />
            <span className="truncate">Private PDF or EPUB · members only</span>
          </span>
          <button
            type="button"
            onClick={() => setUploadOpen((prev) => !prev)}
            className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Attach PDF or EPUB</span>
          </button>
        </div>
      )}

      {uploadOpen && canUpload ? (
        <form onSubmit={(e) => void handleUpload(e)} className="mt-3 space-y-2.5 border-t border-line/70 pt-2.5">
          <input
            type="file"
            aria-label="Choose PDF file or EPUB"
            accept="application/pdf,.pdf,application/epub+zip,.epub"
            onChange={(e) => void handleFileSelect(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-ink file:mr-2 file:rounded-lg file:border-0 file:bg-ink/10 file:px-2.5 file:py-1 file:text-xs file:font-medium"
          />
          {file && !isEpub ? (
            <PdfCompressionControls
              file={file}
              disabled={busy || uploading}
              onEffectiveFileChange={(next) => setCompressedFile(next === file ? null : next)}
              onBusyChange={setCompressing}
            />
          ) : null}
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor={`${attestationId}-pages`} className="text-muted">
              Pages
            </label>
            <input
              id={`${attestationId}-pages`}
              type="number"
              min={1}
              max={100000}
              readOnly={isEpub}
              value={pageCount}
              onChange={(e) => setPageCount(e.target.value)}
              className="w-24 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink"
            />
          </div>
          {isEpub && !!epubChapters.length && <p className="text-xs text-muted">
            {epubChapters.length} chapters detected. {canEditBooks && edition && !edition.chapters.length && epubChapters.length <= 1000
              ? "They’ll be added to the empty edition outline." : "You can view them in the reader outline."}
          </p>}
          <label htmlFor={attestationId} className="flex items-start gap-2 text-xs text-ink/90">
            <input
              id={attestationId}
              type="checkbox"
              checked={attested}
              onChange={(e) => setAttested(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I confirm I have the legal right to upload this {isEpub ? "EPUB" : "PDF"} for private reading with members of this space.
            </span>
          </label>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              type="submit"
              disabled={
                busy ||
                uploading ||
                compressing ||
                !effectiveFile || (isEpub && !pageCount) ||
                !attested ||
                effectiveFile.size > MAX_PDF_BYTES
              }
            >
              {uploading ? "Uploading…" : compressing ? "Compressing…" : isEpub ? "Upload private EPUB" : "Upload private PDF"}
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
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => {
                  setUploadOpen(false);
                  setCompressedFile(null);
                  setCompressing(false);
                }}
              >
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
        <p className="mt-2 text-xs text-danger-text" role="alert">
          {error}
        </p>
      ) : null}

      {readerOpen && pdf ? (
        <Suspense
          fallback={
            inLibrary
              ? null
              : createPortal(
                  <div className="fixed inset-0 z-[var(--z-reader)] flex h-dvh w-screen items-center justify-center bg-[#241e14] text-sm text-[#f5efe6]/75">
                    Opening book on the desk…
                  </div>,
                  document.body,
                )
          }
        >
          <LazyPrivatePdfReaderModal
            key={`${currentUserId}:${bookId}:${pdf.id}`}
            offlineCopy={localCopy}
            cinematicEntrance={inLibrary}
            spaceId={spaceId}
            bookId={bookId}
            editionId={editionId}
            bookTitle={bookTitle} author={author} readingStatus={readingStatus}
            pdf={pdf}
            edition={edition}
            currentUserId={currentUserId}
            canEditBooks={canEditBooks}
            initialPage={initialPage}
            progressVersion={progressVersion}
            lastPdfPage={lastPage}
            onLocalPosition={page => setPendingPage({ pdfId: pdf.id, page })}
            onSavePosition={currentUserId ? async (page, previous) => {
              try {
                if (previous === undefined) await savePdfPosition(spaceId, bookId, editionId, pdf.id, page);
                else await savePdfPosition(spaceId, bookId, editionId, pdf.id, page, previous);
              } catch (cause) {
                if (cause instanceof ApiError && cause.status === 409) refreshPosition.current = true;
                throw cause;
              }
              void updateOffline({userId: currentUserId, spaceId, bookId, editionId, pdfId:pdf.id}, page).catch(() => {});
              setPendingPage(undefined);
              setPdf(previous => previous?.id === pdf.id ? {
                ...previous, positions: [{ user_id: currentUserId, page },
                  ...(previous.positions ?? []).filter(p => p.user_id !== currentUserId)],
              } : previous);
            } : undefined}
            onSyncPage={onSyncPage}
            onEditionUpdated={onEditionUpdated}
            onReaderActiveChange={onReaderActiveChange}
            onClose={() => {
              onReaderActiveChange?.(false);
              setReaderOpen(false);
              setLocalCopy(undefined);
              if (refreshPosition.current) setRetry(value => value + 1);
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}
