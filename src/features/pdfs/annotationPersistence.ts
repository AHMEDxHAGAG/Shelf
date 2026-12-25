import { ApiError } from "@/api/client";
import type { PDFAnnotations, PutPDFAnnotationsInput } from "./api";
import { boundStrokePoints, createEmptyAnnotationState, type AnnotationDocumentState } from "./annotations";

export type AnnotationPersistenceStatus =
  | "loading"
  | "ready"
  | "load_error"
  | "conflict"
  | "purged";

export interface AnnotationPersistenceState {
  status: AnnotationPersistenceStatus;
  saving: boolean;
  dirty: boolean;
  conflict: boolean;
  error: string | null;
  serverVersion: string;
}

export interface AnnotationPersistenceController {
  getState: () => AnnotationPersistenceState;
  load: () => Promise<boolean>;
  enqueueEdit: (snapshot: AnnotationDocumentState) => void;
  flush: () => Promise<boolean>;
  retrySave: () => Promise<boolean>;
  purge: () => void;
}

function cloneSnapshot(src: AnnotationDocumentState): AnnotationDocumentState {
  const pages: AnnotationDocumentState["pages"] = {};
  for (const [k, strokes] of Object.entries(src.pages)) {
    pages[k] = strokes.map((s) => ({
      ...s,
      points: boundStrokePoints(s.points).map((pt) => [pt[0]!, pt[1]!]),
    }));
  }
  return {
    bookmarks: src.bookmarks.map((bm) => ({ ...bm })),
    pages,
  };
}

/**
 * Single serialized persistence queue for personal PDF annotations.
 *
 * Guarantees:
 * - At most one PUT in flight at a time (never aborts an in-flight PUT on newer edits).
 * - Monotonic local revisions reconcile server acknowledgements even when newer edits
 *   arrive mid-flight, then immediately send the newer snapshot with the acked version.
 * - Editing is gated until initial load succeeds; failed loads surface an error + retry.
 * - Close/Escape flushes pending/in-flight saves cleanly instead of silently dropping work.
 * - purge() cancels and discards all work on session invalidation, account change, or
 *   revoked membership so edits are never written to a different identity.
 */
export function createAnnotationPersistenceController(options: {
  pdfId: string;
  debounceMs?: number;
  loadAnnotations: (signal: AbortSignal) => Promise<PDFAnnotations>;
  saveAnnotations: (body: PutPDFAnnotationsInput, signal: AbortSignal) => Promise<PDFAnnotations>;
  onLoaded: (snapshot: AnnotationDocumentState, version: string) => void;
  onStateChange: (state: AnnotationPersistenceState) => void;
}): AnnotationPersistenceController {
  const debounceMs = options.debounceMs ?? 400;

  let status: AnnotationPersistenceStatus = "loading";
  let serverVersion = "0";
  let localRevision = 0;
  let ackedRevision = 0;
  let latestSnapshot: AnnotationDocumentState = createEmptyAnnotationState();
  let saving = false;
  let conflict = false;
  let error: string | null = null;
  let purged = false;

  let loadGen = 0;
  let loadAbort: AbortController | null = null;
  let saveAbort: AbortController | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<boolean> | null = null;

  const getState = (): AnnotationPersistenceState => ({
    status,
    saving,
    dirty: !purged && localRevision > ackedRevision,
    conflict,
    error,
    serverVersion,
  });

  const emit = () => {
    options.onStateChange(getState());
  };

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const runSaveLoop = async (): Promise<boolean> => {
    while (!purged && status === "ready" && !conflict && localRevision > ackedRevision) {
      const snapshotToSend = cloneSnapshot(latestSnapshot);
      const revisionToSend = localRevision;
      const versionToSend = serverVersion;

      const controller = new AbortController();
      saveAbort = controller;
      saving = true;
      error = null;
      emit();

      try {
        const saved = await options.saveAnnotations(
          {
            pdf_id: options.pdfId,
            version: versionToSend,
            bookmarks: snapshotToSend.bookmarks,
            pages: snapshotToSend.pages,
          },
          controller.signal,
        );
        if (purged || controller.signal.aborted) {
          saving = false;
          emit();
          return false;
        }
        serverVersion = saved.version;
        ackedRevision = Math.max(ackedRevision, revisionToSend);
        conflict = false;
        error = null;
        // Loop continues automatically if localRevision advanced while this PUT was in flight.
      } catch (cause) {
        if (purged || controller.signal.aborted) {
          saving = false;
          emit();
          return false;
        }
        saving = false;
        if (cause instanceof ApiError && cause.status === 409) {
          conflict = true;
          status = "conflict";
          error =
            "Your annotations were updated in another tab. Reload to fetch the latest marks or discard your unsaved edits.";
        } else {
          error =
            cause instanceof Error
              ? cause.message || "Could not save your private annotations."
              : "Could not save your private annotations.";
        }
        emit();
        return false;
      } finally {
        if (saveAbort === controller) {
          saveAbort = null;
        }
      }
    }

    saving = false;
    emit();
    return !purged && !conflict && localRevision <= ackedRevision;
  };

  const triggerSave = (): Promise<boolean> => {
    if (purged) return Promise.resolve(false);
    if (inFlight) return inFlight;
    if (status !== "ready" || conflict || localRevision <= ackedRevision) {
      return Promise.resolve(!conflict && localRevision <= ackedRevision);
    }
    const promise = runSaveLoop().finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };

  return {
    getState,

    async load(): Promise<boolean> {
      if (purged) return false;
      clearDebounce();
      loadAbort?.abort();
      const controller = new AbortController();
      loadAbort = controller;
      const gen = ++loadGen;

      status = "loading";
      conflict = false;
      error = null;
      emit();

      try {
        const data = await options.loadAnnotations(controller.signal);
        if (purged || controller.signal.aborted || gen !== loadGen) {
          return false;
        }
        serverVersion = data.version;
        latestSnapshot = cloneSnapshot({
          bookmarks: data.bookmarks ?? [],
          pages: data.pages ?? {},
        });
        localRevision = 0;
        ackedRevision = 0;
        status = "ready";
        conflict = false;
        error = null;
        options.onLoaded(cloneSnapshot(latestSnapshot), serverVersion);
        emit();
        return true;
      } catch (cause) {
        if (purged || controller.signal.aborted || gen !== loadGen) {
          return false;
        }
        status = "load_error";
        if (cause instanceof ApiError && cause.status === 409) {
          error = "This PDF was replaced. Reopen the reader to load the latest file.";
        } else {
          error =
            cause instanceof Error && cause.message
              ? `Could not load your private annotations: ${cause.message}`
              : "Could not load your private annotations.";
        }
        emit();
        return false;
      } finally {
        if (loadAbort === controller) {
          loadAbort = null;
        }
      }
    },

    enqueueEdit(snapshot: AnnotationDocumentState) {
      if (purged || status === "loading" || status === "load_error") {
        return;
      }
      latestSnapshot = cloneSnapshot(snapshot);
      localRevision += 1;
      if (conflict) {
        emit();
        return;
      }
      clearDebounce();
      emit();
      if (!inFlight) {
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void triggerSave();
        }, debounceMs);
      }
    },

    async flush(): Promise<boolean> {
      if (purged) return true;
      clearDebounce();
      if (inFlight) {
        const firstOk = await inFlight;
        if (!firstOk || purged || conflict) return false;
      }
      if (localRevision <= ackedRevision) {
        return !conflict;
      }
      if (status !== "ready") {
        return false;
      }
      return triggerSave();
    },

    async retrySave(): Promise<boolean> {
      if (purged || status !== "ready" || conflict) return false;
      clearDebounce();
      return triggerSave();
    },

    purge() {
      if (purged) return;
      purged = true;
      status = "purged";
      saving = false;
      conflict = false;
      error = null;
      localRevision = 0;
      ackedRevision = 0;
      latestSnapshot = createEmptyAnnotationState();
      clearDebounce();
      loadAbort?.abort();
      loadAbort = null;
      saveAbort?.abort();
      saveAbort = null;
      emit();
    },
  };
}
