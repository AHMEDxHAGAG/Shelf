import { firstBatch } from "./annotationBatch";
import { draftSlot, lostAccess, type ReaderScope } from "./readerDrafts";
import { ApiError } from "@/api/client";
import type { PDFAnnotations, PutPDFAnnotationsInput } from "./api";
import { boundStrokePoints, createEmptyAnnotationState, type AnnotationDocumentState } from "./annotations";

export type AnnotationPersistenceStatus = "loading" | "ready" | "load_error" | "conflict" | "purged";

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
  purge: (discard?: boolean) => void;
  stored: () => Promise<boolean>;
}

// History is immutable. Unchanged page arrays are shared, so the hot path
// visits page keys without copying or walking the rest of the book's points.
function changes(
  pdfId: string,
  version: string,
  base: AnnotationDocumentState,
  next: AnnotationDocumentState,
): PutPDFAnnotationsInput {
  const pages: AnnotationDocumentState["pages"] = {};
  for (const page of new Set([...Object.keys(base.pages), ...Object.keys(next.pages)])) {
    if (base.pages[page] === next.pages[page]) continue;
    pages[page] = (next.pages[page] ?? []).map((stroke) => {
      const points = boundStrokePoints(stroke.points);
      return points === stroke.points ? stroke : { ...stroke, points };
    });
  }
  return {
    pdf_id: pdfId,
    version,
    partial: true,
    pages,
    ...(base.bookmarks === next.bookmarks ? {} : { bookmarks: next.bookmarks }),
  };
}

function restore(base: AnnotationDocumentState, patch: PutPDFAnnotationsInput) {
  const pages = { ...base.pages };
  for (const [page, strokes] of Object.entries(patch.pages)) {
    if (strokes.length) pages[page] = strokes;
    else delete pages[page];
  }
  return { pages, bookmarks: patch.bookmarks ?? base.bookmarks };
}

// A crash may leave an already acknowledged change on disk. Compare values
// independent of object key order (Postgres JSONB reorders keys).
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && same(value, Reflect.get(b, key)))
  );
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
  scope?: ReaderScope;
  debounceMs?: number;
  loadAnnotations: (signal: AbortSignal) => Promise<PDFAnnotations>;
  saveAnnotations: (body: PutPDFAnnotationsInput, signal: AbortSignal) => Promise<PDFAnnotations>;
  onLoaded: (snapshot: AnnotationDocumentState, version: string) => void;
  onStateChange: (state: AnnotationPersistenceState) => void;
}): AnnotationPersistenceController {
  const draft = options.scope && draftSlot(options.scope, "marks");
  const unmount = draft?.mount();
  let base = createEmptyAnnotationState();
  let firstDirty = 0;
  const delta = () => changes(options.pdfId, serverVersion, base, latestSnapshot);
  let durable = false;
  const checkpoint = () => {
    durable = false;
    const revision = localRevision;
    void draft?.write(delta()).then((ok) => {
      if (purged || localRevision !== revision || ackedRevision >= revision) return;
      durable = ok;
      if (!ok && !conflict) {
        error = "Local backup unavailable. Keep this reader open until marks sync.";
        emit();
      }
    });
  };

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
      const snapshotToSend = latestSnapshot;
      const pending = delta();
      const body = firstBatch(pending);
      if (!Object.keys(body.pages).length && !body.bookmarks) {
        ackedRevision = localRevision;
        firstDirty = 0;
        void draft?.write();
        break;
      }
      const revisionToSend = localRevision;
      firstDirty = 0;

      const controller = new AbortController();
      saveAbort = controller;
      saving = true;
      error = null;
      emit();

      try {
        const saved = await options.saveAnnotations(body, controller.signal);
        if (purged || controller.signal.aborted) {
          saving = false;
          emit();
          return false;
        }
        serverVersion = saved.version;
        if (body !== pending) {
          // Only advance the pages acknowledged by this PUT. Preserve the
          // original references so edits made during the request stay dirty.
          const pages: AnnotationDocumentState["pages"] = {};
          for (const key of Object.keys(body.pages)) pages[key] = snapshotToSend.pages[key] ?? [];
          base = restore(base, { ...body, pages });
          checkpoint();
          continue;
        }
        base = snapshotToSend;
        ackedRevision = Math.max(ackedRevision, revisionToSend);
        conflict = false;
        error = null;
        if (localRevision === revisionToSend) void draft?.write();
        else checkpoint();
        // Loop continues automatically if localRevision advanced while this PUT was in flight.
      } catch (cause) {
        if (purged || controller.signal.aborted) {
          saving = false;
          emit();
          return false;
        }
        saving = false;
        if (lostAccess(cause)) {
          void draft?.write();
          latestSnapshot = base = createEmptyAnnotationState();
          ackedRevision = localRevision;
          options.onLoaded(latestSnapshot, serverVersion);
          status = "load_error";
          error = "Access to these private marks has ended.";
        } else if (cause instanceof ApiError && cause.status === 409) {
          conflict = true;
          status = "conflict";
          error =
            "Your annotations were updated in another tab. Reload to fetch the latest marks or discard your unsaved edits.";
        } else if (cause instanceof ApiError && cause.status === 413) {
          error = "This page has too much ink to sync. Export your marks before erasing any strokes.";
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

  function schedule() {
    const now = Date.now();
    firstDirty ||= now;
    const delay = options.debounceMs ?? (draft?.available() ? 5000 : 400);
    clearDebounce();
    debounceTimer = setTimeout(
      () => {
        debounceTimer = null;
        void triggerSave();
      },
      Math.min(delay, Math.max(0, firstDirty + 15000 - now)),
    );
  }

  return {
    getState,
    async stored() {
      if (!draft || purged || conflict || status !== "ready") return false;
      const revision = localRevision;
      return !!(await draft.durable()) && durable && revision === localRevision && !purged;
    },

    async load(): Promise<boolean> {
      if (purged) return false;
      clearDebounce();
      loadAbort?.abort();
      const controller = new AbortController();
      loadAbort = controller;
      const gen = ++loadGen;

      const discard = conflict;
      status = "loading";
      conflict = false;
      error = null;
      emit();

      const readingDraft = discard ? undefined : draft?.read();
      try {
        const [data, pending] = await Promise.all([options.loadAnnotations(controller.signal), readingDraft]);
        if (purged || controller.signal.aborted || gen !== loadGen) {
          return false;
        }
        serverVersion = data.version;
        base = { bookmarks: data.bookmarks ?? [], pages: data.pages ?? {} };
        latestSnapshot = base;
        localRevision = ackedRevision = firstDirty = 0;
        status = "ready";
        conflict = false;
        error = null;
        if (discard) void draft?.write();
        if (pending && pending.pdf_id === options.pdfId) {
          const recovered = restore(base, pending);
          if (same(recovered, base)) {
            void draft?.write();
          } else {
            latestSnapshot = recovered;
            localRevision = 1;
            durable = true;
            if (pending.version !== serverVersion) {
              conflict = true;
              status = "conflict";
              error = "Your saved marks changed on another device. Reload to discard the local changes.";
            } else schedule();
          }
        }
        options.onLoaded(latestSnapshot, serverVersion);
        emit();
        return true;
      } catch (cause) {
        if (purged || controller.signal.aborted || gen !== loadGen) {
          return false;
        }
        status = "load_error";
        if (lostAccess(cause) || (cause instanceof ApiError && cause.status === 409)) {
          // A fast denial may arrive before IndexedDB returns the draft revision.
          await readingDraft;
          if (purged || controller.signal.aborted || gen !== loadGen) return false;
          void draft?.write();
          latestSnapshot = base = createEmptyAnnotationState();
          ackedRevision = localRevision;
          options.onLoaded(latestSnapshot, serverVersion);
        }
        if (cause instanceof ApiError && cause.status === 409) {
          error = "This PDF was replaced. Reopen the reader to load the latest file.";
        } else if (cause instanceof ApiError && cause.status === 413) {
          error = "This page has too much ink to sync. Export your marks before erasing any strokes.";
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
      latestSnapshot = snapshot;
      localRevision += 1;
      if (conflict) {
        emit();
        return;
      }
      checkpoint();
      emit();
      if (!inFlight) schedule();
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

    purge(discard = true) {
      if (discard) void draft?.write();
      if (purged) return;
      unmount?.();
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
