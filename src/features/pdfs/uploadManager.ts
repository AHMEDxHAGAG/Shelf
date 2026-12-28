import { useSyncExternalStore } from "react";
import { ApiError } from "@/api/client";
import { uploadEditionPdf, type EditionPDF, type PdfUploadStage } from "./api";

export type PdfUploadStatus = "uploading" | "completed" | "error";

export function parseRetryAfterSeconds(response: Response | null | undefined): number | null {
  const raw = response?.headers?.get("Retry-After")?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) && secs > 0 ? Math.min(secs, 300) : null;
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const deltaSecs = Math.ceil((parsedDate - Date.now()) / 1000);
    return deltaSecs > 0 ? Math.min(deltaSecs, 300) : null;
  }
  return null;
}

export interface PdfUploadJob {
  id: string;
  key: string;
  userId: string;
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  filename: string;
  status: PdfUploadStatus;
  stage?: PdfUploadStage;
  error: string | null;
  errorCode?: string | null;
  retryAfterSeconds?: number | null;
  pdf: EditionPDF | null;
  startedAt: number;
  finishedAt: number | null;
}

const COMPLETED_AUTO_DISMISS_MS = 6000;
const EMPTY_SNAPSHOT: readonly PdfUploadJob[] = [];

export function pdfUploadKey(spaceId: string, bookId: string, editionId: string): string {
  return `${spaceId}:${bookId}:${editionId}`;
}

export interface PdfUploadResult {
  pdf: EditionPDF | null;
  aborted: boolean;
  error: string | null;
  errorCode: string | null;
  errorStatus: number | null;
  retryAfterSeconds: number | null;
}

export interface StartPdfUploadInput {
  userId: string;
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  file: File;
  legalAttestation: boolean;
  onlyIfEmpty?: boolean;
  pageCount: number;
  printedPageOffset?: number;
  signal?: AbortSignal;
  onStage?: (stage: PdfUploadStage) => void;
}

class PdfUploadManager {
  private jobs = new Map<string, PdfUploadJob>();
  private controllers = new Map<string, AbortController>();
  private dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private snapshot: readonly PdfUploadJob[] = EMPTY_SNAPSHOT;
  private nextId = 1;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly PdfUploadJob[] => this.snapshot;

  getJobForEdition(spaceId: string, bookId: string, editionId: string): PdfUploadJob | null {
    const key = pdfUploadKey(spaceId, bookId, editionId);
    return this.jobs.get(key) ?? null;
  }

  hasActiveUploads(): boolean {
    for (const job of this.jobs.values()) {
      if (job.status === "uploading") return true;
    }
    return false;
  }

  private emit(): void {
    this.snapshot = Array.from(this.jobs.values()).sort((a, b) => b.startedAt - a.startedAt);
    for (const listener of this.listeners) {
      listener();
    }
  }

  private clearDismissTimer(key: string): void {
    const timer = this.dismissTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.dismissTimers.delete(key);
    }
  }

  private scheduleAutoDismiss(key: string, expectedJobId: string): void {
    this.clearDismissTimer(key);
    const timer = setTimeout(() => {
      const current = this.jobs.get(key);
      if (current && current.id === expectedJobId && current.status === "completed") {
        this.jobs.delete(key);
        this.dismissTimers.delete(key);
        this.emit();
      }
    }, COMPLETED_AUTO_DISMISS_MS);
    this.dismissTimers.set(key, timer);
  }

  startUpload(input: StartPdfUploadInput): Promise<EditionPDF | null> {
    return this.startUploadDetailed(input).then((result) => result.pdf);
  }

  startUploadDetailed(input: StartPdfUploadInput): Promise<PdfUploadResult> {
    const key = pdfUploadKey(input.spaceId, input.bookId, input.editionId);
    const existing = this.jobs.get(key);
    if (existing?.status === "uploading") {
      return Promise.resolve({
        pdf: null,
        aborted: false,
        error: null,
        errorCode: null,
        errorStatus: null,
        retryAfterSeconds: null,
      });
    }

    this.clearDismissTimer(key);
    const id = `pdf-upload-${this.nextId++}`;
    const controller = new AbortController();
    this.controllers.set(key, controller);
    const onExternalAbort = () => {
      this.cancelUpload(key);
    };
    if (input.signal) {
      if (input.signal.aborted) {
        this.controllers.delete(key);
        return Promise.resolve({
          pdf: null,
          aborted: true,
          error: null,
          errorCode: null,
          errorStatus: null,
          retryAfterSeconds: null,
        });
      }
      input.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const detachExternalAbort = () => {
      input.signal?.removeEventListener("abort", onExternalAbort);
    };

    let currentJob: PdfUploadJob = {
      id,
      key,
      userId: input.userId,
      spaceId: input.spaceId,
      bookId: input.bookId,
      editionId: input.editionId,
      bookTitle: input.bookTitle,
      filename: input.file.name.trim() || "document.pdf",
      status: "uploading",
      stage: "validating",
      error: null,
      errorCode: null,
      retryAfterSeconds: null,
      pdf: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(key, currentJob);
    this.emit();
    input.onStage?.("validating");

    return uploadEditionPdf({
      spaceId: input.spaceId,
      bookId: input.bookId,
      editionId: input.editionId,
      file: input.file,
      legalAttestation: input.legalAttestation,
      onlyIfEmpty: input.onlyIfEmpty,
      pageCount: input.pageCount,
      printedPageOffset: input.printedPageOffset,
      signal: controller.signal,
      onStage: (stage) => {
        if (controller.signal.aborted || this.jobs.get(key)?.id !== id) return;
        currentJob = { ...currentJob, stage };
        this.jobs.set(key, currentJob);
        this.emit();
        input.onStage?.(stage);
      },
    })
      .then((uploaded) => {
        detachExternalAbort();
        if (controller.signal.aborted || this.jobs.get(key)?.id !== id) {
          return {
            pdf: null,
            aborted: true,
            error: null,
            errorCode: null,
            errorStatus: null,
            retryAfterSeconds: null,
          };
        }
        this.controllers.delete(key);
        this.jobs.set(key, {
          ...currentJob,
          status: "completed",
          stage: undefined,
          pdf: uploaded,
          error: null,
          errorCode: null,
          retryAfterSeconds: null,
          finishedAt: Date.now(),
        });
        this.scheduleAutoDismiss(key, id);
        this.emit();
        return {
          pdf: uploaded,
          aborted: false,
          error: null,
          errorCode: null,
          errorStatus: null,
          retryAfterSeconds: null,
        };
      })
      .catch((cause: unknown) => {
        detachExternalAbort();
        if (controller.signal.aborted || this.jobs.get(key)?.id !== id) {
          return {
            pdf: null,
            aborted: true,
            error: null,
            errorCode: null,
            errorStatus: null,
            retryAfterSeconds: null,
          };
        }
        this.controllers.delete(key);
        const errorMessage = cause instanceof Error ? cause.message : "Could not upload private PDF.";
        const errorCode = cause instanceof ApiError ? cause.code : null;
        const errorStatus = cause instanceof ApiError ? cause.status : null;
        const retryAfterSeconds = cause instanceof ApiError ? parseRetryAfterSeconds(cause.response) : null;
        this.jobs.set(key, {
          ...currentJob,
          status: "error",
          stage: undefined,
          pdf: null,
          error: errorMessage,
          errorCode,
          retryAfterSeconds,
          finishedAt: Date.now(),
        });
        this.emit();
        return {
          pdf: null,
          aborted: false,
          error: errorMessage,
          errorCode,
          errorStatus,
          retryAfterSeconds,
        };
      });
  }

  cancelUpload(key: string): void {
    const controller = this.controllers.get(key);
    if (controller) {
      controller.abort();
      this.controllers.delete(key);
    }
    this.clearDismissTimer(key);
    if (this.jobs.delete(key)) {
      this.emit();
    }
  }

  dismissJob(key: string): void {
    const current = this.jobs.get(key);
    if (!current || current.status === "uploading") return;
    this.clearDismissTimer(key);
    this.jobs.delete(key);
    this.emit();
  }

  abortAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
    for (const timer of this.dismissTimers.values()) {
      clearTimeout(timer);
    }
    this.dismissTimers.clear();
    if (this.jobs.size > 0) {
      this.jobs.clear();
      this.emit();
    }
  }
}

export const pdfUploadManager = new PdfUploadManager();

export function usePdfUploads(): readonly PdfUploadJob[] {
  return useSyncExternalStore(
    pdfUploadManager.subscribe,
    pdfUploadManager.getSnapshot,
    () => EMPTY_SNAPSHOT,
  );
}

export function useEditionPdfUpload(
  spaceId: string,
  bookId: string,
  editionId: string,
  currentUserId: string | null,
): PdfUploadJob | null {
  const jobs = usePdfUploads();
  const key = pdfUploadKey(spaceId, bookId, editionId);
  const job = jobs.find((item) => item.key === key) ?? null;
  if (!job || !currentUserId || job.userId !== currentUserId) {
    return null;
  }
  return job;
}
