import { useSyncExternalStore } from "react";
import { uploadEditionPdf, type EditionPDF } from "./api";

export type PdfUploadStatus = "uploading" | "completed" | "error";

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
  error: string | null;
  pdf: EditionPDF | null;
  startedAt: number;
  finishedAt: number | null;
}

const COMPLETED_AUTO_DISMISS_MS = 6000;
const EMPTY_SNAPSHOT: readonly PdfUploadJob[] = [];

export function pdfUploadKey(spaceId: string, bookId: string, editionId: string): string {
  return `${spaceId}:${bookId}:${editionId}`;
}

export interface StartPdfUploadInput {
  userId: string;
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  file: File;
  legalAttestation: boolean;
  pageCount: number;
  printedPageOffset?: number;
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
    const key = pdfUploadKey(input.spaceId, input.bookId, input.editionId);
    const existing = this.jobs.get(key);
    if (existing?.status === "uploading") {
      return Promise.resolve(null);
    }

    this.clearDismissTimer(key);
    const id = `pdf-upload-${this.nextId++}`;
    const controller = new AbortController();
    this.controllers.set(key, controller);

    const job: PdfUploadJob = {
      id,
      key,
      userId: input.userId,
      spaceId: input.spaceId,
      bookId: input.bookId,
      editionId: input.editionId,
      bookTitle: input.bookTitle,
      filename: input.file.name.trim() || "document.pdf",
      status: "uploading",
      error: null,
      pdf: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.jobs.set(key, job);
    this.emit();

    return uploadEditionPdf({
      spaceId: input.spaceId,
      bookId: input.bookId,
      editionId: input.editionId,
      file: input.file,
      legalAttestation: input.legalAttestation,
      pageCount: input.pageCount,
      printedPageOffset: input.printedPageOffset,
      signal: controller.signal,
    })
      .then((uploaded) => {
        if (controller.signal.aborted || this.jobs.get(key)?.id !== id) {
          return null;
        }
        this.controllers.delete(key);
        this.jobs.set(key, {
          ...job,
          status: "completed",
          pdf: uploaded,
          error: null,
          finishedAt: Date.now(),
        });
        this.scheduleAutoDismiss(key, id);
        this.emit();
        return uploaded;
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || this.jobs.get(key)?.id !== id) {
          return null;
        }
        this.controllers.delete(key);
        this.jobs.set(key, {
          ...job,
          status: "error",
          pdf: null,
          error: cause instanceof Error ? cause.message : "Could not upload private PDF.",
          finishedAt: Date.now(),
        });
        this.emit();
        return null;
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
