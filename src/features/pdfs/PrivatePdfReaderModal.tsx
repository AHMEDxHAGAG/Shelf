import { MarkdownButton } from "./MarkdownButton";
import { useGraphics } from "@/features/library/GraphicsPreferences";
import { PUBLIC_SPACE } from "@/router/publicSpace";
import { PrivateNotesBoard } from "@/features/notes/PrivateNotesBoard";
import { StudyControls } from "@/features/study/StudyControls";
import { SelectMenu } from "@/ui/SelectMenu";
import { ReaderAudio, ShelfPicker } from "../library/ReaderTools";
import { DeskReadyContext, ReaderDeskContext } from "../library/deskTransition";
import { pageOf, pagesAt, spreadOf } from "./folio/leaves.js";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  Bookmark,
  ChevronLeft,
  Download,
  Eraser,
  Highlighter,
  Hand,
  ListTree,
  MoreHorizontal,
  MousePointer2,
  NotebookPen,
  Pen,
  Pencil,
  Redo2,
  Search,
  SlidersHorizontal,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { pdfjsLib } from "./pdfRuntime";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ApiError, onSessionInvalidated } from "@/api/client";
import { Button } from "@/ui";
import {
  DEFAULT_TILT_DEG,
  FOLIO_CLOTH_SWATCHES,
  FOLIO_VIEW_ANGLES,
  createFolioBookView,
  pickDefaultCloth,
  type FolioBindingMaterial,
  type FolioBookAppearance,
  type FolioBookView,
  type FolioBookOptions,
  type FolioLightingPreset,
  type FolioPaperMood,
} from "./FolioBookView";
import { ReaderRails } from "./ReaderRails";
import { draftSlot, hasDraftStorage } from "./readerDrafts";
import { updateOffline, type OfflineBook } from "./offline";
import { PdfPositions, usePdfPosition } from "./PdfPositions";
import { InkSize, useInkSizes } from "./InkSize";
import { usePageMarks } from "./PageMarks";
import { prepareHighlightPage } from "./textHighlights";
import { FlatPdfPage } from "./FlatPdfPage";
import { HIGH_CANVAS_DIM, HIGH_CANVAS_PIXELS, MAX_CANVAS_DIM, MAX_CANVAS_PIXELS } from "./pageScale";
export { computeCappedScale } from "./pageScale";
import { sampleBookMetrics } from "./folioAnalysis";
import { readingSign } from "./readingDirection";
import {
  PDFJS_DOCUMENT_OPTIONS,
  getEditionPdfAnnotations,
  putEditionPdfAnnotations,
  replaceEditionChapters,
  type Edition,
  type EditionPDF,
} from "./api";
import {
  INK_COLORS,
  TOOL_DEFAULTS,
  createAnnotationHistory,
  compactInk,
  eraseStrokesFromPages,
  pushAnnotationHistory,
  redoAnnotationHistory,
  undoAnnotationHistory,
  type AnnotationHistory,
  type AnnotationTool,
} from "./annotations";
import { moveStrokesInPages, pruneSelection, type MarkSelection } from "./markSelection";
import {
  createAnnotationPersistenceController,
  type AnnotationPersistenceController,
  type AnnotationPersistenceState,
} from "./annotationPersistence";
import { createBoundedRangeScheduler, createEditionPdfFetcher } from "./rangeTransport";
import {
  extractPdfOutline,
  findChapterForPage,
  searchPdfDocument,
  selectOutlineBranch,
  outlinePageWarning,
  type PdfOutlineEntry,
  type PdfSearchMatch,
} from "./searchAndOutline";

const DriveOpen = lazy(() => import("./DriveOpen").then(module => ({ default: module.DriveOpen })));

// Locked to the single warm desk banker's lamp matching the seated 3D library desk.
const DESK_LIGHTING: FolioLightingPreset = "lamp";
type SidePanel = "notes" | "none" | "search" | "outline" | "bookmarks";

// View preferences follow the reader across spaces. Binding and direction belong to a book.
function appearanceKeys(userId: string | null, bookId: string) {
  return {
    view: "shelf.folio.view.v1." + JSON.stringify(userId),
    book: "shelf.folio.appearance.v3." + JSON.stringify([userId, bookId]),
    legacy: "shelf.folio.appearance.v2." + bookId,
  };
}

function readAppearance(key: string): Partial<FolioBookAppearance> | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function loadSavedAppearance(userId: string | null, bookId: string): FolioBookAppearance {
  const fallback: FolioBookAppearance = {
    material: "cloth",
    cloth: pickDefaultCloth(bookId),
    paper: "wove",
    tiltDeg: DEFAULT_TILT_DEG,
    readingDirection: "ltr",
  };
  const keys = appearanceKeys(userId, bookId);
  const book = readAppearance(keys.book) ?? readAppearance(keys.legacy) ?? fallback;
  const { paper, tiltDeg } = readAppearance(keys.view) ?? book;
  return {
    material: book.material === "leather" ? "leather" : "cloth",
    readingDirection: book.readingDirection === "rtl" ? "rtl" : "ltr",
    cloth: typeof book.cloth === "string" && /^#[0-9a-fA-F]{6}$/.test(book.cloth) ? book.cloth : fallback.cloth,
    paper: FOLIO_PAPER_OPTIONS.find(option => option.id === paper)?.id ?? fallback.paper,
    tiltDeg: typeof tiltDeg === "number" && Number.isFinite(tiltDeg)
      ? Math.max(0, Math.min(32, tiltDeg)) : fallback.tiltDeg,
  };
}

function saveAppearance(userId: string | null, bookId: string, next: FolioBookAppearance): void {
  const keys = appearanceKeys(userId, bookId);
  const { paper, tiltDeg, ...book } = next;
  try {
    window.localStorage.setItem(keys.view, JSON.stringify({ paper, tiltDeg }));
    window.localStorage.setItem(keys.book, JSON.stringify(book));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

const preferencePill = "min-h-11 flex-auto whitespace-nowrap rounded-full border border-[#aa997d]/55 px-2.5 text-[13px] font-medium text-[#f5efe6] transition-colors hover:border-[#e6d4b2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9ddbc1] aria-pressed:border-transparent aria-pressed:bg-[#80c5a3] aria-pressed:text-[#10271b] lg:min-h-9";

const FOLIO_PAPER_OPTIONS: ReadonlyArray<{ id: FolioPaperMood; label: string }> = [
  { id: "wove", label: "Book wove" },
  { id: "bright", label: "Bright" },
  { id: "cream", label: "Warm cream" },
  { id: "aged", label: "Aged" },
  { id: "dark", label: "Dark paper" },
];

export type PageSyncResult =
  | boolean
  | void
  | { status: "saved" }
  | { status: "error"; message?: string }
  | {
      status: "confirm_backward";
      chapterId: string;
      chapterTitle: string;
      uncheckCount: number;
      page: number;
    };

export interface PageSyncOptions {
  targetChapterId?: string | null;
  allowBackward?: boolean;
}

export interface PrivatePdfReaderModalProps {
  offlineCopy?: {book: OfflineBook; bytes: Uint8Array<ArrayBuffer>};
  cinematicEntrance?: boolean;
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  author?: string;
  readingStatus?: string;
  pdf: EditionPDF;
  onReaderActiveChange?: (active: boolean) => void;
  edition?: Edition | null;
  currentUserId?: string | null;
  canEditBooks?: boolean;
  initialPage?: number | null;
  progressVersion?: string;
  lastPdfPage?: number;
  onLocalPosition?: (page: number) => void;
  onSavePosition?: (page: number, previous?: number) => Promise<void>;
  onSyncPage?: (
    page: number,
    options?: PageSyncOptions,
  ) => Promise<PageSyncResult> | PageSyncResult;
  onEditionUpdated?: (edition: Edition) => void;
  onClose: () => void;
}

const VIEW_KEY = "shelf.pdf.view";
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => {
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      if (node.hidden || node.hasAttribute("inert") || node.getAttribute("aria-hidden") === "true") return false;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return element.tabIndex >= 0;
  });
}

interface OutlineImportDraft {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  selected: boolean;
  depth: number;
}

export default function PrivatePdfReaderModal({
  offlineCopy,
  cinematicEntrance = false,
  spaceId,
  bookId,
  editionId,
  bookTitle,
  author, readingStatus,
  pdf,
  edition = null,
  currentUserId = null,
  canEditBooks = false,
  initialPage,
  progressVersion,
  lastPdfPage,
  onSavePosition,
  onLocalPosition,
  onSyncPage,
  onEditionUpdated,
  onReaderActiveChange,
  onClose,
}: PrivatePdfReaderModalProps) {
  const printedOffset = Number.isFinite(pdf.printed_page_offset) ? pdf.printed_page_offset : 0;
  const safePageCount = Number.isFinite(pdf.page_count) && pdf.page_count > 0 ? pdf.page_count : 1;
  const startPage = Math.max(
    1,
    Math.min(safePageCount, lastPdfPage ?? ((initialPage ?? 1) + printedOffset)),
  );
  const initialLogicalPage = Math.max(1, startPage - printedOffset);

  const [page, setPage] = useState(startPage);
  const [numPages, setNumPages] = useState(pdf.page_count);
  const [flat, setFlat] = useState(() => {
    try { return localStorage.getItem(VIEW_KEY) === "2d"; } catch { return false; }
  });
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [webglRetryTick, setWebglRetryTick] = useState(0);
  const [appearance, setAppearance] = useState<FolioBookAppearance>(() => loadSavedAppearance(currentUserId, bookId));
  const privateEpub = spaceId !== PUBLIC_SPACE && /\.epub$/i.test(pdf.original_filename);
  const styleKey = `shelf:epub:${currentUserId}:${pdf.id}`;
  const [epubOptions, setEpubOptions] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(styleKey) ?? "{}");
      return {
        margin: saved.margin === 48 ? 48 : 74,
        size: saved.size === 18 || saved.size === 25 ? Number(saved.size) : 21,
        sans: saved.sans === true,
      };
    } catch { return {margin: 74, size: 21, sans: false}; }
  });
  useEffect(() => {
    if (privateEpub) {
      try { localStorage.setItem(styleKey, JSON.stringify(epubOptions)); } catch { /* Optional. */ }
    }
  }, [privateEpub, styleKey, epubOptions]);
  const epubStyle = useMemo(() => privateEpub
    ? {...epubOptions, rtl: appearance.readingDirection === "rtl"} : null,
  [privateEpub, epubOptions, appearance.readingDirection]);
  const [bookMenuOpen, setBookMenuOpen] = useState(false);
  const [hintVisible, setHintVisible] = useState(true);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [driveBytes, setDriveBytes] = useState<Uint8Array | undefined>(offlineCopy?.bytes);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [sceneReady, setSceneReady] = useState(0);
  const desk = useContext(ReaderDeskContext);
  const deskReady = useContext(DeskReadyContext);
  const entranceRevealed = !cinematicEntrance || !!deskReady;
  const deskSurface = cinematicEntrance && typeof deskReady === "object" ? deskReady : undefined;

  const onReaderActiveChangeRef = useRef(onReaderActiveChange);
  onReaderActiveChangeRef.current = onReaderActiveChange;
  useEffect(() => {
    onReaderActiveChangeRef.current?.(true);
    return () => {
      onReaderActiveChangeRef.current?.(false);
    };
  }, []);

  // Side panels
  const [panel, setPanel] = useState<SidePanel>("none");

  // Personal annotations, highlights & bookmarks
  const [tool, setTool] = useState<AnnotationTool>("read");
  const [markSelection, setMarkSelection] = useState<MarkSelection | null>(null);
  const { sizes, resize } = useInkSizes();
  const toolWidth = tool === "read" || tool === "select" || tool === "text" ? 0 : sizes[tool] / 1000;
  const [inkColor, setInkColor] = useState<string>(TOOL_DEFAULTS.pen.color);
  const [annHistory, setAnnHistory] = useState<AnnotationHistory>(() => createAnnotationHistory());
  const [annPersist, setAnnPersist] = useState<AnnotationPersistenceState>({
    status: "loading",
    saving: false,
    dirty: false,
    conflict: false,
    error: null,
    serverVersion: "0",
  });
  const [closingFlush, setClosingFlush] = useState(false);
  const [closePrompt, setClosePrompt] = useState(false);
  const [pendingBackwardSync, setPendingBackwardSync] = useState<{
    chapterId: string;
    chapterTitle: string;
    uncheckCount: number;
    page: number;
  } | null>(null);

  // In-book search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatch[]>([]);
  const [searchIndex, setSearchIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ scanned: number; total: number } | null>(null);

  // PDF outline & explicit user-reviewed chapter import
  const [outlineEntries, setOutlineEntries] = useState<PdfOutlineEntry[] | null>(null);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [importDrafts, setImportDrafts] = useState<OutlineImportDraft[] | null>(null);
  const [importDepth, setImportDepth] = useState<"chapters" | "all">("chapters");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [importConfirm, setImportConfirm] = useState<{ affected: number; digest: string } | null>(null);
  const chosenImportDrafts = importDrafts?.filter((draft) => draft.selected && draft.title.trim() && (importDepth === "all" || draft.depth <= 1)) ?? [];
  const importWarning = outlinePageWarning(chosenImportDrafts.map((draft) => Math.max(1, draft.startPage - pdf.printed_page_offset)));

  // Annotated PDF export
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bookMenuRef = useRef<HTMLDivElement | null>(null);
  const bookMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const docRef = useRef<PDFDocumentProxy | null>(null);
  const fullQuality = useGraphics().tier === "high";
  const mount3DRef = useRef<HTMLDivElement | null>(null);
  const folioViewRef = useRef<FolioBookView | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const folioSyncedPageRef = useRef<number | null>(null);
  const folioSyncedZoomRef = useRef<number | null>(null);

  const textCacheRef = useRef<Map<number, string>>(new Map());
  const searchControllerRef = useRef<AbortController | null>(null);
  const outlineControllerRef = useRef<AbortController | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);

  const persistenceRef = useRef<AnnotationPersistenceController | null>(null);

  const onSyncPageRef = useRef(onSyncPage);
  onSyncPageRef.current = onSyncPage;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const applyAnnotationMutationRef = useRef<
    ((updater: (prev: typeof annotations) => typeof annotations) => void) | null
  >(null);
  const onEditionUpdatedRef = useRef(onEditionUpdated);
  onEditionUpdatedRef.current = onEditionUpdated;

  const hasNavigatedRef = useRef(false);
  const lastSyncedRef = useRef<{ pdfId: string; page: number } | null>({
    pdfId: pdf.id,
    page: initialLogicalPage,
  });

  const annotations = annHistory.present;
  const annHistoryRef = useRef(annHistory);
  annHistoryRef.current = annHistory;
  const canEditAnnotations = annPersist.status === "ready" && !error && !webglUnavailable;
  const marks = usePageMarks(docRef, annotations.pages, applyAnnotationMutationRef, canEditAnnotations);
  const logicalPage = Math.max(1, page - pdf.printed_page_offset);
  const activeChapter = useMemo(
    () => findChapterForPage(edition?.chapters, logicalPage),
    [edition?.chapters, logicalPage],
  );
  const activeChapterRef = useRef(activeChapter);
  activeChapterRef.current = activeChapter;
  const spread = spreadOf(1, page);
  const { left, right } = pagesAt(1, numPages, spread);
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || loading || tool !== "highlighter") return;
    for (const n of flat ? [page] : [left, right]) {
      if (n) void prepareHighlightPage(doc, n);
    }
  }, [loading, tool, flat, page, left, right]);
  const isOpenPage = (n: number) => flat ? n === page : n === left || n === right;
  const isCurrentPageBookmarked = annotations.bookmarks.some(bm => isOpenPage(bm.page));

  const flatPages = useRef(new Map<number, HTMLCanvasElement>());
  const purgeVisualResources = useCallback(() => {
    flatPages.current.clear();
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    outlineControllerRef.current?.abort();
    outlineControllerRef.current = null;
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    textCacheRef.current.clear();

    const view = folioViewRef.current;
    folioViewRef.current = null;
    if (view) {
      view.dispose();
    }
  }, []);

  // Save previous focus, focus the modal, and restore focus on close/unmount.
  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.getElementById("root");
    const wasInert = root?.getAttribute("inert") ?? null;
    const wasHidden = root?.getAttribute("aria-hidden") ?? null;
    closeButtonRef.current?.focus();
    root?.setAttribute("inert", "");
    root?.setAttribute("aria-hidden", "true");
    return () => {
      if (wasInert === null) root?.removeAttribute("inert"); else root?.setAttribute("inert", wasInert);
      if (wasHidden === null) root?.removeAttribute("aria-hidden"); else root?.setAttribute("aria-hidden", wasHidden);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && document.contains(prev)) {
        prev.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (bookMenuOpen && bookMenuRef.current) getFocusableElements(bookMenuRef.current)[0]?.focus();
  }, [bookMenuOpen]);

  const scope = useMemo(() => currentUserId && hasDraftStorage()
    ? { userId: currentUserId, spaceId, bookId, editionId, pdfId: pdf.id } : undefined,
    [currentUserId, spaceId, bookId, editionId, pdf.id]);
  const progressDraft = useMemo(() => scope && draftSlot(scope, "progress"), [scope]);
  const serverPage = scope ? pdf.positions?.find(p => p.user_id === currentUserId)?.page : lastPdfPage;
  const position = usePdfPosition(page, serverPage, loading || error ? undefined : onSavePosition, scope);
  const { persist, failed: positionFailed, cancelled: cancelPosition } = position;
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  const [localMarks, setLocalMarks] = useState(false);
  const [localPage, setLocalPage] = useState(false);
  const [positionPrompt, setPositionPrompt] = useState(false);
  useEffect(() => { setPositionPrompt(false); }, [page]);

  // Close and purge memory immediately if the Shelf session changes or expires.
  useEffect(
    () =>
      onSessionInvalidated(() => {
        position.discard();
        void progressDraft?.write();
        persistenceRef.current?.purge();
        onCloseRef.current();
      }),
    [],
  );

  // Single serialized annotation persistence controller scoped to (pdf.id, currentUserId).
  useEffect(() => {
    setAnnHistory(createAnnotationHistory());
    setClosePrompt(false);
    setClosingFlush(false);

    const ctrl = createAnnotationPersistenceController({
      pdfId: pdf.id, scope,
      loadAnnotations: async (signal) => {
        if (offlineCopy && !navigator.onLine) return offlineCopy.book.marks;
        const marks = await getEditionPdfAnnotations(spaceId, bookId, editionId, pdf.id, signal);
        if (scope && !signal.aborted) void updateOffline(scope, marks).catch(() => {});
        return marks;
      },
      saveAnnotations: async (body, signal) => {
        if (offlineCopy && !navigator.onLine) throw new Error("Waiting for connection.");
        const marks = await putEditionPdfAnnotations(spaceId, bookId, editionId, body, signal);
        if (scope) void updateOffline(scope, marks, body).catch(() => {});
        return marks;
      },
      onLoaded: (snapshot) => {
        setAnnHistory(createAnnotationHistory(snapshot));
      },
      onStateChange: (next) => {
        setAnnPersist(next);
      },
    });
    persistenceRef.current = ctrl;
    void ctrl.load();

    return () => {
      ctrl.purge(false);
      if (persistenceRef.current === ctrl) {
        persistenceRef.current = null;
      }
    };
  }, [spaceId, bookId, editionId, pdf.id, currentUserId]);

  const reloadAnnotations = useCallback(async () => {
    setClosePrompt(false);
    await persistenceRef.current?.load();
  }, []);

  const syncPending = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    const flush = () => {
      void persistenceRef.current?.flush();
      void syncPending.current?.();
    };
    const hidden = () => { if (document.hidden) flush(); };
    const online = () => {
      setOffline(false);
      flush();
    };
    const disconnected = () => setOffline(true);
    window.addEventListener("online", online);
    window.addEventListener("shelf-reader-reconnected", online);
    window.addEventListener("offline", disconnected);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    const timer = window.setInterval(() => {
      if (navigator.onLine !== false) flush();
    }, 15000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", online);
      window.removeEventListener("shelf-reader-reconnected", online);
      window.removeEventListener("offline", disconnected);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  const retryDestination = useRef<string | undefined>(undefined);
  const requestClose = useCallback(async (destination?: string, skipPage = false, keepLocal = !!offlineCopy && !navigator.onLine) => {
    if (closingFlush) return;
    retryDestination.current = destination;
    const ctrl = persistenceRef.current;
    const sync = syncPending.current;
    let retained = false;
    let localPosition = false;
    try {
      if (sync && !keepLocal) {
        setClosingFlush(true);
        await sync();
        if (persistenceRef.current !== ctrl || syncPending.current !== sync) return;
      }
      // Check marks after progress sync so strokes made during a slow save are included.
      if (ctrl && !error) {
        const state = ctrl.getState();
        if (state.conflict) {
          setClosePrompt(true);
          return;
        }
        if (state.dirty || state.saving) {
          setClosingFlush(true);
          const saved = !keepLocal && await ctrl.flush();
          if (persistenceRef.current !== ctrl) return;
          if (!saved || ctrl.getState().dirty) {
            const stored = await ctrl.stored();
            if (persistenceRef.current !== ctrl) return;
            if (!keepLocal || !stored) {
              setLocalMarks(stored);
              setClosePrompt(true);
              return;
            }
            retained = true;
          }
        }
      } else {
        ctrl?.purge(false);
      }
      // A confirmed local close must not wait for a second network timeout.
      if (keepLocal && !skipPage) localPosition = await position.stored();
      const savingPage = skipPage || localPosition ? null : persist.current();
      if (savingPage) {
        setClosingFlush(true);
        const saved = await savingPage;
        if (!saved) {
          const stored = await position.stored();
          if (!keepLocal || !stored) {
            setLocalPage(stored);
            setPositionPrompt(true);
            return;
          }
          localPosition = true;
        }
      }
      if (ctrl?.getState().dirty && (!retained || !(await ctrl.stored()))) return;
      if (persistenceRef.current !== ctrl || pageRef.current !== page || (destination && syncPending.current !== sync)) return;
      if (localPosition) {
        onLocalPosition?.(page);
        cancelPosition.current = true;
      }
      if (skipPage) position.discard();
      if (destination && desk) desk.switchBook(destination);
      else onCloseRef.current();
    } catch {
      if (persistenceRef.current === ctrl) setClosePrompt(true);
    } finally {
      if (persistenceRef.current === ctrl) setClosingFlush(false);
    }
  }, [error, desk, closingFlush, page, persist, position, onLocalPosition]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Drive bytes have already been checked against the saved digest. PDF.js
  // takes ownership of the buffer, so export reads it back from the worker.
  useEffect(() => {
    if ((pdf.drive || epubStyle) && !driveBytes) return;
    const controller = new AbortController();
    let active = true;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    setLoading(true);
    setError(null);
    setRenderError(null);
    setOutlineEntries(null);
    setSearchMatches([]);

    const chunkSize = Math.min(512 * 1024, Math.max(64 * 1024, pdf.max_chunk_bytes));
    const transport = new pdfjsLib.PDFDataRangeTransport(pdf.byte_size, null);

    const handleFatalAccessFailure = (cause: Error) => {
      if (!active) return;
      active = false;
      controller.abort();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      persistenceRef.current?.purge(cause instanceof ApiError && [401,403,404].includes(cause.status));
      purgeVisualResources();
      // Purge all sensitive annotation, search, and outline UI state immediately.
      setAnnHistory(createAnnotationHistory());
      setSearchQuery("");
      setSearchMatches([]);
      setSearchIndex(0);
      setSearching(false);
      setSearchProgress(null);
      setOutlineEntries(null);
      setOutlineLoading(false);
      setImportDrafts(null);
      setImportConfirm(null);
      setImportError(null);
      setImportSuccess(null);
      setPanel("none");
      setPendingBackwardSync(null);
      setClosePrompt(false);
      setLoading(false);
      setError(cause.message || (spaceId === PUBLIC_SPACE ? "The public edition stream was interrupted." : "Your access to this private PDF ended or the stream was interrupted."));
    };

    if (epubStyle && driveBytes) {
      void import("./privateEpub").then(m =>
        m.openPrivateEpub(driveBytes, epubStyle, controller.signal)
      ).then(({doc, destroy}) => {
        if (!active) { destroy(); return; }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setSceneReady(n => n + 1);
        setLoading(false);
      }).catch(() => {
        if (active) handleFatalAccessFailure(new Error("Couldn’t open this EPUB. Check its format and try again."));
      });
      return () => {
        active = false;
        controller.abort();
        void docRef.current?.cleanup();
        docRef.current = null;
        flatPages.current.clear();
        textCacheRef.current.clear();
        searchControllerRef.current?.abort();
        outlineControllerRef.current?.abort();
      };
    }

    if(spaceId === PUBLIC_SPACE){
      let close: (()=>void)|undefined;
      void import("../publicLibrary/stream").then(m=>m.openPublicDocument(bookId,controller.signal)).then(({doc,destroy})=>{
        if(!active){destroy();return}
        close=destroy;
        docRef.current=doc;
        setNumPages(doc.numPages);
        setLoading(false);
      }).catch(error=>{if(active)handleFatalAccessFailure(error)});
      return ()=>{active=false;controller.abort();close?.();docRef.current=null;purgeVisualResources()};
    }

    const scheduler = createBoundedRangeScheduler({
      byteSize: pdf.byte_size,
      maxChunkBytes: pdf.max_chunk_bytes,
      fetchChunk: createEditionPdfFetcher({
        spaceId,
        bookId,
        editionId,
        pdfId: pdf.id,
        byteSize: pdf.byte_size,
      }),
      target: transport,
      signal: controller.signal,
      onFatalError: handleFatalAccessFailure,
    });

    transport.requestDataRange = (begin: number, end: number) => {
      scheduler.requestDataRange(begin, end);
    };

    loadingTask = pdfjsLib.getDocument({
      ...(driveBytes ? { data: offlineCopy ? driveBytes.slice() : driveBytes } : { range: transport, rangeChunkSize: chunkSize }),
      ...PDFJS_DOCUMENT_OPTIONS,
      disableWorkerRendering: false,
    });

    void loadingTask.promise
      .then((doc) => {
        if (!active || controller.signal.aborted) {
          void doc.cleanup();
          void loadingTask?.destroy().catch(() => {});
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        handleFatalAccessFailure(
          cause instanceof Error ? cause : new Error(spaceId === PUBLIC_SPACE ? "Could not open this public edition." : "Could not open this private PDF."),
        );
      });

    return () => {
      active = false;
      controller.abort();
      scheduler.abort();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      purgeVisualResources();
    };
  }, [spaceId, bookId, editionId, pdf.id, pdf.byte_size, pdf.max_chunk_bytes, purgeVisualResources, pdf.drive, driveBytes, epubStyle]);

  // Replay logical progress only in the open book, with the current chapter
  // rules and an unchanged server starting point. Never replay a confirmation.
  const [recoveredProgress, setRecoveredProgress] = useState(false);
  const initialProgress = useRef(initialPage ?? 0);
  const progressReady = useRef<Promise<unknown> | undefined>(undefined);
  useEffect(() => {
    if (!progressDraft || (offlineCopy && !onSyncPage)) return;
    let active = true;
    progressReady.current = progressDraft.read().then(change => {
      if (!active || !change || hasNavigatedRef.current) return;
      if (
        change.previous === initialProgress.current && change.page === initialLogicalPage &&
        change.version === progressVersion && change.editionVersion === edition?.version
      ) {
        lastSyncedRef.current = null;
        setRecoveredProgress(true);
      } else void progressDraft.write();
    });
    return () => { active = false; };
  }, [progressDraft]);

  // Debounced Shelf reading progress sync — uses stable ref and deduplicates saved page.
  useEffect(() => {
    if (loading || error || (!hasNavigatedRef.current && !recoveredProgress)) return;
    const syncFn = onSyncPageRef.current;
    if (!syncFn) return;
    const nextLogical = Math.max(1, page - pdf.printed_page_offset);
    if (
      lastSyncedRef.current &&
      lastSyncedRef.current.pdfId === pdf.id &&
      lastSyncedRef.current.page === nextLogical
    ) {
      void progressDraft?.write();
      return;
    }

    let cancelled = false;
    let finished = false;
    void progressReady.current?.then(() => {
      if (!cancelled && !finished) {
        void progressDraft?.write({
          page: nextLogical,
          previous: initialProgress.current,
          version: progressVersion,
          editionVersion: edition?.version,
        });
      }
    });
    let inFlight: Promise<void> | undefined;
    const sync = () => {
      if (inFlight) return inFlight;
      const activeSync = onSyncPageRef.current;
      if (!activeSync || cancelled || finished) return Promise.resolve();
      const chapter = activeChapterRef.current;
      inFlight = Promise.resolve().then(() => chapter
        ? activeSync(nextLogical, { targetChapterId: chapter.id })
        : activeSync(nextLogical))
        .then((result) => {
          if (cancelled) return;
          if (result === false) {
            setSyncError("Could not save your reading page.");
            return;
          }
          if (result && typeof result === "object") {
            if (result.status === "error") {
              setSyncError(result.message ?? "Could not save your reading page.");
              return;
            }
            if (result.status === "confirm_backward") {
              finished = true;
              void progressDraft?.write();
              setPendingBackwardSync({
                chapterId: result.chapterId,
                chapterTitle: result.chapterTitle,
                uncheckCount: result.uncheckCount,
                page: result.page,
              });
              setSyncError(null);
              return;
            }
          }
          finished = true;
          initialProgress.current = nextLogical;
          void progressDraft?.write();
          lastSyncedRef.current = { pdfId: pdf.id, page: nextLogical };
          setPendingBackwardSync(null);
          setSyncError(null);
        })
        .catch(() => {
          if (!cancelled) {
            setSyncError("Could not save your reading page.");
          }
        }).finally(() => { inFlight = undefined; });
      return inFlight;
    };
    syncPending.current = sync;
    const timer = window.setTimeout(sync, scope ? 5000 : 800);
    return () => {
      syncPending.current = null;
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [page, pdf.id, pdf.printed_page_offset, loading, error, scope, recoveredProgress]);

  const singlePage = flat || zoom > 1.01;

  const navigate = useCallback(
    (delta: number) => {
      if (delta === 0) return;
      hasNavigatedRef.current = true;
      setPage((p) => {
        if (singlePage) return Math.max(1, Math.min(numPages, p + Math.sign(delta)));
        const nextSpread = Math.max(0, Math.min(spreadOf(1, numPages), spreadOf(1, p) + Math.sign(delta)));
        return pageOf(1, numPages, nextSpread);
      });
    },
    [numPages, singlePage],
  );

  const jumpToPage = useCallback(
    (targetPage: number) => {
      hasNavigatedRef.current = true;
      setPage(Math.max(1, Math.min(numPages, targetPage)));
    },
    [numPages],
  );

  useEffect(() => {
    if (!bookMenuOpen && !moreOpen) return;
    function outside(event: PointerEvent) {
      if (!(event.target instanceof Element)) return;
      if (!bookMenuRef.current?.contains(event.target) && !bookMenuTriggerRef.current?.contains(event.target)) {
        setBookMenuOpen(false);
      }
      if (!event.target.closest("#reader-more-controls") && !moreTrigger.current?.contains(event.target)) {
        setMoreOpen(false);
      }
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [bookMenuOpen, moreOpen]);

  // Capture Escape and keyboard navigation at window level.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector(".desk-popup[open], dialog[data-page-mark][open], [data-inline-label]")) return;
      if (panel === "notes" && event.target instanceof Element && event.target.closest('[aria-label="Private notes"][role="dialog"]')) return;
      if (event.key === "Escape" && event.target instanceof Element &&
          event.target.closest("[data-ink-size]")?.querySelector('[aria-expanded="true"]')) return;
      if (event.key === "Escape") {
        if (event.target instanceof HTMLInputElement && event.target.matches(".reader-pages input[type=text]")) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (bookMenuOpen) {
          setBookMenuOpen(false);
          const trigger = bookMenuTriggerRef.current;
          (trigger?.closest(".hidden") && window.matchMedia?.("(max-width: 1023px)").matches
            ? moreTrigger.current : trigger)?.focus();
        }
        else if (moreOpen) { setMoreOpen(false); moreTrigger.current?.focus(); }
        else if (panel !== "none") {
          if (panel === "search") cancelSearch();
          setPanel("none");
        } else if (tool === "select" && markSelection) {
          setMarkSelection(null);
        } else if (tool !== "read") setTool("read");
        else if (!event.repeat) requestCloseRef.current();
        return;
      }
      if (bookMenuOpen || moreOpen) return;
      if (isEditableTarget(event.target)) return;
      if ((event.key === "Delete" || event.key === "Backspace") && canEditAnnotations && tool === "select" && markSelection && markSelection.ids.size > 0 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        deleteSelectedMarks();
      } else if (event.key === "8" && canEditAnnotations && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        selectTool("text");
      } else if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        navigate(2 * (event.key === "PageDown" ? 1 : readingSign(appearance.readingDirection)));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        navigate(-2 * (event.key === "PageUp" ? 1 : readingSign(appearance.readingDirection)));
      } else if (event.key === "Home") {
        event.preventDefault();
        jumpToPage(1);
      } else if (event.key === "End") {
        event.preventDefault();
        jumpToPage(numPages);
      } else if (event.key === "0") {
        event.preventDefault();
        setZoom(1);
        folioViewRef.current?.resetView();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onWindowKeyDown, { capture: true });
  }, [canEditAnnotations, numPages, navigate, jumpToPage, bookMenuOpen, moreOpen, panel, tool, markSelection, appearance.readingDirection]);

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const scope = bookMenuOpen && bookMenuRef.current ? bookMenuRef.current : dialogRef.current;
    const focusables = getFocusableElements(scope);
    if (focusables.length === 0) { event.preventDefault(); scope.focus(); return; }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey) {
      if (document.activeElement === first || !focusables.includes(document.activeElement as HTMLElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !focusables.includes(document.activeElement as HTMLElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  function toggleView() {
    setFlat(!flat);
    setWebglUnavailable(false);
    setRenderError(null);
    setMoreOpen(false);
    setBookMenuOpen(false);
    try { localStorage.setItem(VIEW_KEY, flat ? "3d" : "2d"); } catch { /* Session only. */ }
  }

  const inkHandlers = useMemo<Required<Pick<FolioBookOptions, "onCommitStroke" | "onEraseStrokes" | "onMoveStrokes">>>(() => ({
    onCommitStroke: (strokePage, stroke) => {
      applyAnnotationMutationRef.current?.((prev) => {
        const key = String(strokePage);
        const list = prev.pages[key] ?? [];
        return {
          ...prev,
          pages: {
            ...prev.pages,
            [key]: [...list, compactInk(stroke)],
          },
        };
      });
    },
    onEraseStrokes: (erased) => {
      applyAnnotationMutationRef.current?.((prev) => {
        const pages = eraseStrokesFromPages(prev.pages, erased);
        if (pages === prev.pages) return prev;
        return { ...prev, pages };
      });
    },
    onMoveStrokes: (strokePage, ids, du, dv, aspect) => {
      applyAnnotationMutationRef.current?.((prev) => {
        const pages = moveStrokesInPages(prev.pages, strokePage, ids, du, dv, aspect);
        if (pages === prev.pages) return prev;
        return { ...prev, pages };
      });
    },
  }), []);

  // Mount & explicitly dispose the real Folio 3D open-book engine locked to the seated warm desk lamp.
  useEffect(() => {
    if (flat || !entranceRevealed || error || webglUnavailable || !mount3DRef.current) return;
    const container = mount3DRef.current;
    folioSyncedPageRef.current = null;
    folioSyncedZoomRef.current = null;

    const view = createFolioBookView({
      container, deskSurface,
      bookId,
      bookTitle,
      pageCount: Math.max(1, numPages),
      initialPage: pageRef.current,
      lighting: DESK_LIGHTING,
      appearance: appearanceRef.current,
      zoom: zoomRef.current,
      fullQuality,
      maxCanvasDim: fullQuality ? HIGH_CANVAS_DIM : MAX_CANVAS_DIM,
      maxCanvasPixels: fullQuality ? HIGH_CANVAS_PIXELS : MAX_CANVAS_PIXELS,
      onPageChange: (nextPage) => {
        folioSyncedPageRef.current = zoomRef.current > 1.01 ? null : nextPage;
        hasNavigatedRef.current = true;
        // Folio reports a spread's first page even when going back to its second.
        setPage(current => spreadOf(1, current) === spreadOf(1, nextPage)
          ? current : nextPage);
      },
      onZoomChange: (nextZoom) => {
        folioSyncedZoomRef.current = nextZoom;
        setZoom(nextZoom);
      },
      onTiltChange: (tiltDeg) => setAppearance((prev) => ({ ...prev, tiltDeg })),
      ...inkHandlers,
      onSelectionChange: setMarkSelection,
      ...marks.handlers,
      onRenderError: (msg) => setRenderError(msg),
      onWebGLUnavailable: () => setWebglUnavailable(true),
    });
    if (!view) {
      setWebglUnavailable(true);
      return;
    }

    folioViewRef.current = view;
    setSceneReady((n) => n + 1);

    return () => {
      folioViewRef.current = null;
      view.dispose();
    };
  }, [fullQuality, flat, inkHandlers, marks.handlers, deskSurface, entranceRevealed, error, webglUnavailable, webglRetryTick, bookId, bookTitle]);

  // Attach Shelf's authenticated Range PDFDocumentProxy once loaded, sampling median aspect across interior pages.
  useEffect(() => {
    const view = folioViewRef.current;
    const doc = docRef.current;
    if (!view || !doc || loading || error || webglUnavailable) return;

    let active = true;
    void sampleBookMetrics(doc)
      .then((metrics) => {
        if (!active || folioViewRef.current !== view) return;
        view.setDocument(doc, doc.numPages, metrics.aspect, pageRef.current);
        view.setAnnotations(annotations.pages);
        view.setBookmarks(annotations.bookmarks);
      })
      .catch((cause: unknown) => {
        if (!active || folioViewRef.current !== view) return;
        setRenderError(cause instanceof Error ? cause.message : "Could not open this page.");
      });

    return () => {
      active = false;
    };
  }, [loading, error, webglUnavailable, sceneReady]);

  // Sync appearance, bookmarks, zoom, page jumps, and personal annotations into Folio 3D view.
  useEffect(() => {
    folioViewRef.current?.setAppearance(appearance);
  }, [appearance, sceneReady]);

  useEffect(() => {
    saveAppearance(currentUserId, bookId, appearance);
  }, [appearance, bookId, currentUserId]);

  useEffect(() => {
    folioViewRef.current?.setBookmarks(annotations.bookmarks);
  }, [annotations.bookmarks, sceneReady]);

  useEffect(() => {
    if (folioSyncedZoomRef.current === zoom) {
      folioSyncedZoomRef.current = null;
      return;
    }
    folioViewRef.current?.setZoom(zoom);
  }, [zoom, sceneReady]);

  useEffect(() => {
    folioViewRef.current?.setAnnotations(marks.preview);
  }, [marks.preview, sceneReady]);

  useEffect(() => {
    folioViewRef.current?.setTool(canEditAnnotations ? tool : "read", inkColor, toolWidth);
  }, [tool, inkColor, toolWidth, canEditAnnotations, sceneReady]);

  useEffect(() => {
    folioViewRef.current?.setSelection(canEditAnnotations && tool === "select" ? markSelection : null);
  }, [markSelection, tool, canEditAnnotations, sceneReady]);

  useEffect(() => {
    if (!markSelection) return;
    if (!canEditAnnotations || tool !== "select" || !isOpenPage(markSelection.page)) {
      setMarkSelection(null);
      return;
    }
    const pruned = pruneSelection(markSelection, annHistory.present.pages);
    if (pruned !== markSelection) setMarkSelection(pruned);
  }, [markSelection, tool, canEditAnnotations, flat, page, left, right, annHistory.present.pages]);

  const deleteSelectedMarks = () => {
    if (!markSelection || markSelection.ids.size === 0) return;
    const { page: selPage, ids } = markSelection;
    applyAnnotationMutationRef.current?.((prev) => {
      const pages = eraseStrokesFromPages(prev.pages, new Map([[selPage, ids]]));
      if (pages === prev.pages) return prev;
      return { ...prev, pages };
    });
    setMarkSelection(null);
  };

  useEffect(() => {
    const view = folioViewRef.current;
    if (!view) return;
    if (folioSyncedPageRef.current === page) {
      folioSyncedPageRef.current = null;
      return;
    }
    view.goToPage(page);
  }, [page, sceneReady]);

  // Shared tool selection and history across both renderers.
  const selectTool = (nextTool: AnnotationTool) => {
    setTool(nextTool);
    setHintVisible(nextTool !== "read");
    if (nextTool === "pen" || nextTool === "pencil" || nextTool === "highlighter") {
      setInkColor(TOOL_DEFAULTS[nextTool].color);
    }
  };

  const applyAnnotationMutation = useCallback(
    (updater: (prev: typeof annotations) => typeof annotations) => {
      const ctrl = persistenceRef.current;
      if (!ctrl || ctrl.getState().status !== "ready") return;
      const next = pushAnnotationHistory(annHistoryRef.current, updater(annHistoryRef.current.present));
      annHistoryRef.current = next;
      setAnnHistory(next);
      ctrl.enqueueEdit(next.present);
    },
    [],
  );
  applyAnnotationMutationRef.current = applyAnnotationMutation;

  const handleUndo = () => {
    const ctrl = persistenceRef.current;
    if (!ctrl || ctrl.getState().status !== "ready" || annHistoryRef.current.past.length === 0) return;
    const next = undoAnnotationHistory(annHistoryRef.current);
    annHistoryRef.current = next;
    setAnnHistory(next);
    ctrl.enqueueEdit(next.present);
  };

  const handleRedo = () => {
    const ctrl = persistenceRef.current;
    if (!ctrl || ctrl.getState().status !== "ready" || annHistoryRef.current.future.length === 0) return;
    const next = redoAnnotationHistory(annHistoryRef.current);
    annHistoryRef.current = next;
    setAnnHistory(next);
    ctrl.enqueueEdit(next.present);
  };

  const handleToggleBookmark = () => {
    applyAnnotationMutation((prev) => {
      const exists = prev.bookmarks.find(bm => bm.page === page) ??
        prev.bookmarks.find(bm => isOpenPage(bm.page));
      if (exists) {
        return {
          ...prev,
          bookmarks: prev.bookmarks.filter((bm) => bm.page !== exists.page),
        };
      }
      return {
        ...prev,
        bookmarks: [
          ...prev.bookmarks,
          {
            page,
            label: activeChapter ? `${activeChapter.title} · p. ${page}` : `Page ${page}`,
            created_at: new Date().toISOString(),
          },
        ].sort((a, b) => a.page - b.page),
      };
    });
  };

  // In-book text search (bounded, lazy, cancellable).
  const handleSearchSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const doc = docRef.current;
    if (!doc) return;
    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;

    if (!searchQuery.trim()) {
      setSearchMatches([]);
      setSearchIndex(0);
      setSearching(false);
      setSearchProgress(null);
      return;
    }

    setSearching(true);
    setSearchProgress({ scanned: 0, total: doc.numPages });
    try {
      const results = await searchPdfDocument({
        doc,
        query: searchQuery,
        textCache: textCacheRef.current,
        signal: controller.signal,
        onProgress: (scanned, total) => {
          if (!controller.signal.aborted) {
            setSearchProgress({ scanned, total });
          }
        },
      });
      if (controller.signal.aborted) return;
      setSearchMatches(results);
      setSearchIndex(0);
      if (results.length > 0) {
        jumpToPage(results[0]!.page);
      }
    } finally {
      if (!controller.signal.aborted) {
        setSearching(false);
      }
    }
  };

  const cancelSearch = () => {
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    setSearching(false);
  };

  const stepSearchMatch = (delta: 1 | -1) => {
    if (searchMatches.length === 0) return;
    const nextIdx = (searchIndex + delta + searchMatches.length) % searchMatches.length;
    setSearchIndex(nextIdx);
    jumpToPage(searchMatches[nextIdx]!.page);
  };

  // Lazy PDF outline extraction when Outline panel opens.
  useEffect(() => {
    if (panel !== "outline" || outlineEntries !== null || loading || error) return;
    const doc = docRef.current;
    if (!doc) return;
    outlineControllerRef.current?.abort();
    const controller = new AbortController();
    outlineControllerRef.current = controller;
    setOutlineLoading(true);
    void extractPdfOutline(doc, controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) {
          setOutlineEntries(entries);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setOutlineLoading(false);
        }
      });
    return () => controller.abort();
  }, [panel, outlineEntries, loading, error]);

  const startOutlineImportReview = () => {
    if (!outlineEntries || outlineEntries.length === 0) return;
    setImportError(null);
    setImportSuccess(null);
    setImportConfirm(null);
    setImportDepth("chapters");
    setImportDrafts(
      outlineEntries.map((entry) => ({
        id: entry.id,
        title: entry.title,
        startPage: entry.startPage,
        endPage: entry.endPage,
        depth: entry.depth,
        selected: true,
      })),
    );
  };

  const handleConfirmOutlineImport = async (confirmDigest?: string) => {
    if (!edition || !importDrafts || importBusy) return;
    if (importWarning) { setImportError(importWarning); return; }
    // Preserve saved chapter IDs when outline titles match existing chapters so reader checks are never unnecessarily retired.
    const existingByTitle = new Map<string, string[]>();
    for (const ch of edition.chapters) {
      const key = ch.title.trim().replace(/\s+/g, " ").toLowerCase();
      if (!key) continue;
      const bucket = existingByTitle.get(key);
      if (bucket) bucket.push(ch.id);
      else existingByTitle.set(key, [ch.id]);
    }
    const maxPage = edition.pages != null && edition.pages > 0 ? edition.pages : 100_000;
    const chosen = chosenImportDrafts.map((d, idx) => {
      const title = d.title.trim().slice(0, 500);
      const matchedId = existingByTitle.get(title.replace(/\s+/g, " ").toLowerCase())?.shift();
      const rawStart = Math.max(1, d.startPage - pdf.printed_page_offset);
      const startPage = rawStart <= maxPage ? rawStart : null;
      const next = chosenImportDrafts[idx + 1];
      const nextStart = next ? Math.max(1, next.startPage - pdf.printed_page_offset) : null;
      const derivedEnd =
        startPage !== null
          ? nextStart !== null && nextStart > startPage
            ? Math.min(maxPage, nextStart - 1)
            : Math.min(maxPage, Math.max(startPage, d.endPage - pdf.printed_page_offset))
          : null;
      return {
        ...(matchedId ? { id: matchedId } : {}),
        title,
        ...(startPage !== null ? { start_page: startPage } : {}),
        ...(derivedEnd !== null && startPage !== null && derivedEnd >= startPage ? { end_page: derivedEnd } : {}),
      };
    });
    if (chosen.length === 0) {
      setImportError("Select at least one outline entry to import.");
      return;
    }

    setImportBusy(true);
    setImportError(null);
    try {
      const updated = await replaceEditionChapters({
        spaceId,
        bookId,
        editionId,
        version: edition.version,
        chapters: chosen,
        confirmRemoval: confirmDigest,
      });
      setImportDrafts(null);
      setImportConfirm(null);
      setImportSuccess(`Imported ${updated.chapters.length} chapters with page boundaries.`);
      onEditionUpdatedRef.current?.(updated);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.payload.code === "confirmation_required" &&
        "details" in cause.payload
      ) {
        const details = cause.payload.details;
        if (details?.digest) {
          setImportConfirm({
            affected: details.affected_count ?? 0,
            digest: details.digest,
          });
          setImportError(
            `Replacing existing chapters will retire ${details.affected_count ?? "existing"} reader chapter checks. Confirm below to proceed.`,
          );
          return;
        }
      }
      setImportError(cause instanceof Error ? cause.message : "Could not import chapters.");
    } finally {
      setImportBusy(false);
    }
  };

  // Lazy annotated PDF export via pdf-lib (member-authorized bytes + current user's marks only).
  const handleExportAnnotatedPdf = async () => {
    if (exportStatus || error || loading) return;
    exportControllerRef.current?.abort();
    const controller = new AbortController();
    exportControllerRef.current = controller;
    setExportError(null);
    setExportStatus("Loading PDF exporter…");
    try {
      const { exportAnnotatedPrivatePdf } = await import("./exportPdf");
      await exportAnnotatedPrivatePdf({
        spaceId,
        bookId,
        editionId,
        pdf,
        source: pdf.drive ? await docRef.current?.getData() : undefined,
        pages: annotations.pages,
        sheetAspect: docRef.current ? (await sampleBookMetrics(docRef.current)).aspect : undefined,
        signal: controller.signal,
        onProgress: (stage) => {
          if (!controller.signal.aborted) setExportStatus(stage);
        },
      });
      if (!controller.signal.aborted) {
        setExportStatus(null);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setExportStatus(null);
      setExportError(
        cause instanceof Error ? cause.message : "Could not export annotated PDF.",
      );
    }
  };

  const togglePanel = (next: SidePanel) => {
    setMoreOpen(false);
    setPanel((prev) => {
      if (prev === "search" && next !== "search") {
        cancelSearch();
      }
      return prev === next ? "none" : next;
    });
  };

  // Lock background page scroll while the full-screen reader covers the viewport.
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Warm antique olive-walnut smoked-glass chrome unified with the seated 3D library reading desk.
  const chrome = {
    shell: "bg-[#241e14] text-[#f5efe6]",
    bar: "border-[rgba(245,228,192,0.16)] bg-[#211b12]/78 backdrop-blur-xl",
    muted: "text-[#dcd1bc]/75",
    subtle: "text-[#cfc2a9]/60",
    divider: "bg-[rgba(245,228,192,0.16)]",
    btnIdle: "text-[#eee4d2]/75 hover:bg-amber-100/10 hover:text-[#faf4ea]",
    btnActive: "bg-amber-100/18 text-[#faf4ea] ring-1 ring-amber-200/25",
    btnAccent: "bg-amber-200/20 text-amber-100 ring-1 ring-amber-200/38",
    btnText: "text-[#f2e9dc]/88 hover:bg-amber-100/10 hover:text-white",
    swatchIdle: "border-white/30",
    swatchActive: "scale-110 border-white",
    popover: "border-[rgba(245,228,192,0.16)] bg-[#251f15]/88 text-[#f5efe6] shadow-[0_24px_56px_-14px_rgba(0,0,0,0.72)]",
    popoverLabel: "text-[#dcd1bc]/65",
    popoverChipIdle: "bg-white/6 text-[#eee4d2]/80 hover:bg-amber-100/12",
    popoverChipActive: "bg-amber-200/20 font-medium text-amber-100 ring-1 ring-amber-200/40",
    swatchRingOffset: "ring-white ring-offset-2 ring-offset-[#251f15]",
    swatchRingIdle: "ring-1 ring-white/25 hover:scale-110",
    hint: "border border-[rgba(245,228,192,0.15)] bg-[#211b12]/68 text-[#f2e9dc]/82 backdrop-blur-md",
    loadingOverlay: "bg-[#241e14]/82 text-[#eee4d2]/82",
    sidePanel: "border-[rgba(245,228,192,0.15)] bg-[#231d14]/92 text-[#f5efe6] backdrop-blur-xl",
    sideHeading: "text-[#faf4ea]",
    input: "border-[rgba(245,228,192,0.18)] bg-black/25 text-white placeholder:text-white/45 focus:border-amber-200/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
    listItemIdle: "bg-black/20 text-[#eee4d2]/80 hover:bg-amber-100/10",
    listItemActive: "bg-amber-100/15 text-white",
    matchPage: "text-amber-200",
    outlineBtn: "text-[#f2e9dc]/85 hover:bg-amber-100/10",
    statusChip: "bg-amber-950/85 text-amber-100 border border-amber-400/30",
    linkHover: "underline hover:text-white",
    bannerWarn: "border-amber-400/35 bg-amber-950/60 text-amber-100",
    bannerErr: "border-red-400/30 bg-red-950/55 text-red-100",
    bannerOk: "bg-emerald-950/70 text-emerald-200",
  };

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${spaceId === PUBLIC_SPACE ? "Public library reader" : privateEpub ? "Private EPUB reader" : "Private PDF reader"}: ${bookTitle}`}
      onKeyDown={handleDialogKeyDown}
      data-library-folio={deskSurface ? "" : undefined}
      className={`fixed inset-0 z-[var(--z-reader)] flex h-dvh w-screen flex-col overflow-hidden transition-[opacity,background-color] duration-300 ease-out motion-reduce:transition-none ${
        entranceRevealed ? "opacity-100" : "opacity-0 pointer-events-none"
      } ${chrome.shell}`}
    >
      <header className={`relative z-30 flex min-h-12 shrink-0 flex-nowrap items-center justify-between gap-2 border-b px-2 py-1.5 sm:px-4 max-lg:[&_button]:min-h-10 max-lg:[&_button]:min-w-10 ${chrome.bar}`}>
        <div className="min-w-0 flex-1">
          <ShelfPicker bookId={bookId} onPick={requestClose} disabled={closingFlush}>
            <span className="block min-w-0">
              <span dir="auto" className="block truncate font-serif text-[15px] leading-tight font-medium tracking-[-0.01em]">
                {bookTitle}
              </span>
              <span className={`block truncate text-[11px] ${chrome.muted}`} title={pdf.original_filename}>
                {desk ? "Switch book" : pdf.original_filename}
                <span className="hidden sm:inline"> · {activeChapter?.title ?? (spaceId==="midnight-shelf"?"Public library":"Private to this space")}</span>
              </span>
            </span>
          </ShelfPicker>
        </div>

        <div className="reader-actions flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => togglePanel("search")}
            aria-label="Search in book"
            aria-pressed={panel === "search"}
            title="Search in book"
            className={`rounded-lg p-1.5 text-xs transition ${
              panel === "search" ? chrome.btnActive : chrome.btnIdle
            }`}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={toggleView}
            aria-label={flat ? "Switch to 3D book" : privateEpub ? "Switch to 2D EPUB" : "Switch to 2D PDF"}
            title={flat ? "Switch to 3D book" : privateEpub ? "Switch to 2D EPUB" : "Switch to lightweight 2D PDF"}
            className={`min-w-10 rounded-lg border px-2 py-1 text-xs font-semibold ${chrome.btnIdle}`}>
            {flat ? "3D" : "2D"}
          </button>
          <StudyControls bookId={bookId} onSwitchBook={desk ? id => void requestClose(id) : undefined} />
          <button ref={moreTrigger} type="button" aria-label="More reader controls" aria-controls="reader-more-controls" aria-expanded={moreOpen} onClick={() => { setMoreOpen((open) => !open); setBookMenuOpen(false); }} className={`rounded-lg px-2 lg:hidden ${chrome.btnIdle}`}><MoreHorizontal size={18} aria-hidden="true" /></button>
          <div id="reader-more-controls" aria-label="Additional reader controls" className={`${moreOpen ? "flex" : "hidden"} absolute inset-x-2 top-full z-30 max-h-[65dvh] flex-wrap items-center justify-center gap-1 max-lg:[&_button]:min-h-11 max-lg:[&_button]:min-w-11 overflow-y-auto rounded-xl border p-2 shadow-xl lg:static lg:flex lg:max-h-none lg:flex-nowrap lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none ${chrome.bar}`}>
          {currentUserId && (
            <button
              type="button"
              onClick={() => togglePanel("notes")}
              aria-label="Private notes"
              aria-expanded={panel === "notes"}
              title="Private notes"
              className={`rounded-lg p-1.5 transition ${panel === "notes" ? chrome.btnAccent : chrome.btnIdle}`}
            >
              <NotebookPen size={16} aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleBookmark}
            disabled={!canEditAnnotations}
            aria-label={isCurrentPageBookmarked ? "Remove page bookmark" : "Bookmark this page"}
            aria-pressed={isCurrentPageBookmarked}
            title="Bookmark page"
            className={`rounded-lg p-1.5 text-xs transition disabled:opacity-35 ${
              isCurrentPageBookmarked ? chrome.btnAccent : chrome.btnIdle
            }`}
          >
            <Bookmark className="h-4 w-4" aria-hidden="true" />
          </button>

          <span className={`mx-0.5 h-4 w-px ${chrome.divider}`} aria-hidden="true" />

          {/* Outline and bookmarks */}
          <button
            type="button"
            onClick={() => togglePanel("outline")}
            aria-label={privateEpub ? "EPUB outline" : "PDF outline"}
            aria-pressed={panel === "outline"}
            title={privateEpub ? "EPUB outline" : "PDF outline"}
            className={`rounded-lg p-1.5 text-xs transition ${
              panel === "outline" ? chrome.btnActive : chrome.btnIdle
            }`}
          >
            <ListTree className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => togglePanel("bookmarks")}
            aria-label="Personal bookmarks"
            aria-pressed={panel === "bookmarks"}
            title="Personal bookmarks"
            className={`rounded-lg px-2 py-1 text-xs whitespace-nowrap transition ${
              panel === "bookmarks" ? chrome.btnActive : chrome.btnIdle
            }`}
          >
            Bookmarks ({annotations.bookmarks.length})
          </button>

          {spaceId!=="midnight-shelf" && !privateEpub && <button
            type="button"
            onClick={() => void handleExportAnnotatedPdf()}
            disabled={Boolean(exportStatus) || loading || Boolean(error)}
            aria-label="Export annotated PDF"
            title="Export annotated PDF locally"
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition disabled:opacity-40 ${chrome.btnText}`}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">{exportStatus ? "Exporting…" : "Export"}</span>
          </button>}

          <span className={`mx-0.5 h-4 w-px ${chrome.divider}`} aria-hidden="true" />

          {!flat && (
          <button
            type="button"
            onClick={() =>
              setAppearance((prev) => ({
                ...prev,
                tiltDeg: prev.tiltDeg <= 4 ? 22 : 0,
              }))
            }
            aria-label={appearance.tiltDeg <= 4 ? "Switch to angled 3D view" : "Switch to overhead top view"}
            aria-pressed={appearance.tiltDeg <= 4}
            title={appearance.tiltDeg <= 4 ? "Return to classic 22° desk angle" : "Tilt book up for a flat top-down 3D view"}
            className={`rounded-lg px-2 py-1 text-xs whitespace-nowrap transition ${
              appearance.tiltDeg <= 4 ? chrome.btnAccent : chrome.btnText
            }`}
          >
            {appearance.tiltDeg <= 4 ? "Angled view" : "Top view"}
          </button>
          )}
          <button
            type="button"
            onClick={() => { setMoreOpen(false); setBookMenuOpen((open) => !open); }}
            aria-label="Book settings"
            aria-haspopup="dialog"
            aria-controls={bookMenuOpen ? "folio-preferences" : undefined}
            ref={bookMenuTriggerRef}
            aria-expanded={bookMenuOpen}
            title={flat ? "Paper and reading direction" : "Book binding, paper & view angle"}
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition ${
              bookMenuOpen ? chrome.btnActive : chrome.btnText
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Book</span>
          </button>
          </div>
          {bookMenuOpen ? (
                <div
                  role="dialog"
                  id="folio-preferences"
                  ref={bookMenuRef}
                  tabIndex={-1}
                  aria-modal="true"
                  aria-label="Book preferences"
                  className="absolute right-3 top-full z-40 mt-2 max-h-[calc(100dvh-6rem)] w-[23rem] space-y-4 overflow-y-auto overscroll-contain rounded-2xl border border-[#ab9575]/40 bg-[#211a14] p-4 text-xs text-[#f5efe6] shadow-2xl max-lg:fixed max-lg:inset-x-3 max-lg:top-16 max-lg:mx-auto max-lg:w-auto max-lg:max-w-[23rem]"
                >
                  {currentUserId && edition && <MarkdownButton key={pdf.id} user={currentUserId} spaceId={spaceId} bookId={bookId} edition={edition} title={bookTitle} author={author} status={readingStatus} marks={annotations} doc={docRef.current} />}
                  {privateEpub && (
                    <fieldset className="space-y-2">
                      <legend className="text-sm text-[#dccdb6]">EPUB text</legend>
                      <div className="flex gap-2">
                        {[18, 21, 25].map((size, index) => <button
                          type="button" key={size} className={preferencePill}
                          aria-pressed={epubOptions.size === size}
                          onClick={() => setEpubOptions(prev => ({ ...prev, size }))}
                        >{["Small", "Regular", "Large"][index]}</button>)}
                      </div>
                      <div className="flex gap-2">
                        <button type="button" className={preferencePill}
                          aria-pressed={epubOptions.sans}
                          onClick={() => setEpubOptions(prev => ({ ...prev, sans: !prev.sans }))}
                        >Sans serif</button>
                        <button type="button" className={preferencePill}
                          aria-pressed={epubOptions.margin === 48}
                          onClick={() => setEpubOptions(prev => ({ ...prev, margin: prev.margin === 48 ? 74 : 48 }))}
                        >Narrow margins</button>
                      </div>
                      <p className="text-[#dccdb6]">Ink stays on the same page. Text can shift underneath it.</p>
                    </fieldset>
                  )}
                  {!flat && (
                    <fieldset className="min-w-0">
                      <legend className="mb-2 w-full text-sm text-[#dccdb6]">
                        Angle
                        <span aria-hidden="true" className="float-right tabular-nums">{Math.round(appearance.tiltDeg)}&deg;</span>
                      </legend>
                      <div className="flex flex-wrap gap-2">
                        {FOLIO_VIEW_ANGLES.map(({ label, tiltDeg }) => (
                          <button
                            key={label}
                            type="button"
                            className={preferencePill}
                            onClick={() => setAppearance(prev => ({ ...prev, tiltDeg }))}
                            aria-pressed={appearance.tiltDeg === tiltDeg}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={32}
                        step={1}
                        aria-label="3D book viewing angle"
                        aria-valuetext={Math.round(appearance.tiltDeg) + " degrees"}
                        value={Math.round(appearance.tiltDeg)}
                        onChange={event => {
                          const tiltDeg = event.currentTarget.valueAsNumber;
                          setAppearance(prev => ({ ...prev, tiltDeg }));
                        }}
                        className="mt-2 block h-6 w-full cursor-pointer accent-[#80c5a3]"
                      />
                    </fieldset>
                  )}
                  <fieldset className="min-w-0">
                    <legend className="mb-2 text-sm text-[#dccdb6]">Paper</legend>
                    <div className="flex flex-wrap gap-2">
                      {FOLIO_PAPER_OPTIONS.map(({ id, label }) => (
                        <button
                          key={id}
                          type="button"
                          className={`${preferencePill} basis-1/4 max-[360px]:px-1 max-[360px]:text-xs`}
                          onClick={() => setAppearance(prev => ({ ...prev, paper: id }))}
                          aria-pressed={appearance.paper === id}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <div className="flex items-center justify-between gap-2 border-t border-white/15 pt-3">
                    <span>Reading direction</span>
                    <SelectMenu size="sm" align="right" aria-label="Reading direction"
                      value={appearance.readingDirection}
                      options={[{ value: "ltr", label: "LTR" }, { value: "rtl", label: "RTL" }]}
                      onChange={value => setAppearance(prev => ({
                        ...prev, readingDirection: value === "rtl" ? "rtl" : "ltr",
                      }))} />
                  </div>
                  {!flat && (
                    <div className="space-y-1.5">
                      <div className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${chrome.popoverLabel}`}>
                        Binding
                      </div>
                      <div className="flex gap-1">
                        {(["cloth", "leather"] as FolioBindingMaterial[]).map((mat) => (
                          <button
                            key={mat}
                            type="button"
                            onClick={() => setAppearance((prev) => ({ ...prev, material: mat }))}
                            aria-pressed={appearance.material === mat}
                            className={`flex-1 rounded-md px-2 py-1 capitalize transition ${
                              appearance.material === mat
                                ? chrome.popoverChipActive
                                : chrome.popoverChipIdle
                            }`}
                          >
                            {mat}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-4 justify-items-center gap-2 pt-1 lg:flex lg:flex-wrap">
                        {FOLIO_CLOTH_SWATCHES.map((swatch) => (
                          <button
                            key={swatch.hex}
                            type="button"
                            title={swatch.label}
                            aria-label={`Binding color ${swatch.label}`}
                            aria-pressed={appearance.cloth.toLowerCase() === swatch.hex.toLowerCase()}
                            onClick={() => setAppearance((prev) => ({ ...prev, cloth: swatch.hex }))}
                            style={{ backgroundColor: swatch.hex }}
                            className={`h-5 w-5 rounded-full transition ${
                              appearance.cloth.toLowerCase() === swatch.hex.toLowerCase()
                                ? `ring-2 ${chrome.swatchRingOffset}`
                                : chrome.swatchRingIdle
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
          ) : null}
          <ReaderAudio />
          <button
            ref={closeButtonRef}
            type="button"
            disabled={closingFlush}
            onClick={() => requestClose()}
            aria-label="Close reader"
            title="Return to your seat"
            className={`inline-flex items-center gap-1.5 rounded-lg border border-[rgba(245,222,184,0.16)] bg-amber-100/8 px-2 py-1 text-xs font-medium transition disabled:opacity-40 ${chrome.btnText}`}
          >
            <X className="h-3.5 w-3.5 sm:hidden" aria-hidden="true" />
            <ChevronLeft className="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
            <span className="hidden sm:inline">Seat</span>
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {panel === "notes" && currentUserId && (
          <PrivateNotesBoard split key={bookId} spaceId={spaceId} subject={currentUserId}
            bookId={bookId} bookTitle={bookTitle} onClose={() => setPanel("none")} />
        )}
        {/* PDF reader stage */}
        <div
          className="relative flex flex-1 items-center justify-center overflow-hidden"
          onPointerDownCapture={() => setHintVisible(false)}
          onWheelCapture={() => setHintVisible(false)}
        >
          {!error && flat && !loading && docRef.current && (
            <FlatPdfPage key={page} cache={flatPages.current} doc={docRef.current} page={page} zoom={zoom}
              direction={readingSign(appearance.readingDirection)} mood={appearance.paper}
              bookmarked={isCurrentPageBookmarked} onStep={navigate} onZoom={setZoom}
              strokes={marks.preview[page]} {...marks.handlers} tool={canEditAnnotations ? tool : "read"}
              color={inkColor} toolWidth={toolWidth} onError={setRenderError}
              selection={canEditAnnotations && tool === "select" ? markSelection : null}
              onSelectionChange={setMarkSelection} {...inkHandlers} />
          )}
          {flat && !error && !loading && hintVisible && tool === "read" && (
            <div className={`reader-hint pointer-events-none absolute top-3 left-1/2 max-w-[96%] -translate-x-1/2 truncate rounded-full px-3 py-1 text-[11px] whitespace-nowrap ${chrome.hint}`}>
              <span className="pointer-coarse:hidden">Click edges or drag to turn · Scroll or double-click to zoom</span>
              <span className="hidden pointer-coarse:inline">Swipe to turn · Pinch or double-tap to zoom</span>
            </div>
          )}
          {!error && !flat && !webglUnavailable ? (
            <>
              <div
                ref={mount3DRef}
                data-testid="pdf-reader-3d-mount"
                className="h-full w-full touch-none"
              />
              {!loading && hintVisible && tool === "read" ? (
                <div className={`reader-hint pointer-events-none pointer-coarse:hidden max-w-[95%] truncate absolute top-3 left-1/2 -translate-x-1/2 rounded-full px-3.5 py-1 text-[11px] whitespace-nowrap ${chrome.hint}`}>
                  Drag corners to turn · Shift+drag to tilt · Scroll or double-click to zoom · Press 0 to reset
                </div>
              ) : null}
            </>
          ) : null}

          {!error && !webglUnavailable && (
            <ReaderRails page={page} count={numPages} zoom={zoom} flat={flat}
              rtl={appearance.readingDirection === "rtl"}
              pageLabel={!singlePage && left && right
                ? `Pages ${left}–${right} of ${numPages}` : `Page ${page} of ${numPages}`}
              canAdvance={singlePage ? page < numPages : spread < spreadOf(1, numPages)}
              onStep={navigate} onJump={jumpToPage} onZoom={setZoom}
              onToggleFit={() => {
                if (zoom > 1.01) {
                  setZoom(1);
                  folioViewRef.current?.resetView();
                } else {
                  setZoom(2);
                  folioViewRef.current?.setZoom(2);
                  folioViewRef.current?.focusPage(page);
                }
              }} />
          )}

          {marks.editor}
          {!marks.typing && tool !== "read" && tool !== "eraser" && !loading && hintVisible && (
            <div className={`reader-hint pointer-events-none absolute top-3 left-1/2 max-w-[95%] -translate-x-1/2 rounded-full px-3 py-1 text-center text-[11px] ${chrome.hint}`}>
              {tool === "select"
                ? "Drag to select · Drag selection to move · Delete to remove"
                : tool === "text"
                  ? "Tap to add or edit text · Drag a label to move"
                  : tool === "highlighter"
                    ? "Drag over text · Tap a highlight to edit"
                    : "Tap for a dot · Drag to draw"}
            </div>
          )}

          {/* Shared ink tray */}
          {!marks.typing && !error && !webglUnavailable ? (
            <div
              role="toolbar"
              aria-label="In-book marking tools"
              className={`absolute bottom-[max(.75rem,env(safe-area-inset-bottom))] left-1/2 z-20 flex w-max max-w-[98%] -translate-x-1/2 flex-wrap items-center justify-center gap-1 [&>*]:shrink-0 rounded-3xl border px-2 py-1 shadow-[var(--shelf-shadow-popover)] backdrop-blur-md ${chrome.popover}`}
            >
              {canEditAnnotations && tool === "select" && markSelection && markSelection.ids.size > 0 && (
                <div
                  role="group"
                  aria-label="Selected marks"
                  className={`absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs shadow-[var(--shelf-shadow-popover)] backdrop-blur-md ${chrome.popover}`}
                >
                  <span className="px-1 whitespace-nowrap tabular-nums">
                    {markSelection.ids.size} selected
                  </span>
                  <span className={`h-3.5 w-px ${chrome.divider}`} aria-hidden="true" />
                  <button
                    type="button"
                    onClick={deleteSelectedMarks}
                    aria-label="Remove selected"
                    title="Remove selected (Delete)"
                    className={`flex items-center gap-1 rounded-full px-2 py-1 whitespace-nowrap transition ${chrome.btnIdle}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMarkSelection(null)}
                    aria-label="Clear selection"
                    title="Clear selection (Escape)"
                    className={`rounded-full p-1 transition ${chrome.btnIdle}`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
              {(
                [
                  ["read", Hand, "Hand tool"],
                  ["select", MousePointer2, "Select tool"],
                  ["pen", Pen, "Pen tool"],
                  ["pencil", Pencil, "Pencil tool"],
                  ["highlighter", Highlighter, "Highlighter tool"],
                  ["text", Type, "Text tool"],
                  ["eraser", Eraser, "Eraser tool"],
                ] as const
              ).map(([id, Icon, label]) => (
                <button
                  key={id}
                  type="button"
                  disabled={!canEditAnnotations}
                  onClick={() => selectTool(tool === id ? "read" : id)}
                  aria-label={label}
                  aria-pressed={tool === id}
                  aria-keyshortcuts={id === "text" ? "8" : undefined}
                  title={id === "text" ? "Text tool (8)" : label}
                  className={`rounded-full p-1.5 text-xs transition disabled:opacity-35 ${
                    tool === id ? chrome.btnAccent : chrome.btnIdle
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </button>
              ))}

              {tool !== "read" && tool !== "select" && tool !== "text" && <InkSize key={tool} tool={tool} value={sizes[tool]} color={inkColor}
                onChange={size => resize(tool, size)} />}

              {tool === "pen" || tool === "pencil" || tool === "highlighter" ? (
                <>
                  <span className={`mx-0.5 h-4 w-px max-[480px]:hidden ${chrome.divider}`} aria-hidden="true" />
                  <div className="flex items-center justify-center gap-2 px-0.5 max-[480px]:order-last max-[480px]:w-full max-[480px]:py-1" role="group" aria-label="Ink color">
                    {INK_COLORS.map((swatch) => (
                      <button
                        key={swatch.value}
                        type="button"
                        aria-label={`Color ${swatch.label}`}
                        aria-pressed={inkColor === swatch.value}
                        onClick={() => setInkColor(swatch.value)}
                        style={{ backgroundColor: swatch.value }}
                        className={`h-4 w-4 rounded-full border ${
                          inkColor === swatch.value ? chrome.swatchActive : chrome.swatchIdle
                        }`}
                      />
                    ))}
                  </div>
                </>
              ) : null}

              <div className="flex items-center gap-1">
                <span className={`mx-0.5 h-4 w-px ${chrome.divider}`} aria-hidden="true" />

                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={!canEditAnnotations || annHistory.past.length === 0}
                  aria-label="Undo annotation"
                  title="Undo"
                  className={`rounded-full p-1.5 transition disabled:opacity-35 ${chrome.btnIdle}`}
                >
                  <Undo2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={!canEditAnnotations || annHistory.future.length === 0}
                  aria-label="Redo annotation"
                  title="Redo"
                  className={`rounded-full p-1.5 transition disabled:opacity-35 ${chrome.btnIdle}`}
                >
                  <Redo2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          {!error && webglUnavailable ? (
            <div
              role="alert"
              data-testid="pdf-reader-webgl-fallback"
              className="mx-4 max-w-md space-y-3 rounded-xl border border-white/12 bg-[#23201c]/95 p-5 text-center shadow-2xl"
            >
              <p className="font-serif text-lg font-medium text-[#f5efe6]">
                3D book view requires WebGL
              </p>
              <p className="text-xs leading-relaxed text-white/70">
                This browser or device could not create a WebGL graphics context for the interactive 3D reading table.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button size="sm" variant="primary" onClick={toggleView}>Read in 2D</Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setWebglUnavailable(false);
                    setWebglRetryTick((n) => n + 1);
                  }}
                >
                  Retry 3D reader
                </Button>
                <Button size="sm" variant="secondary" onClick={() => requestClose()}>
                  Return to desk
                </Button>
              </div>
            </div>
          ) : null}

          {loading && !error && !webglUnavailable ? (
            <div className={`absolute inset-0 flex items-center justify-center text-sm ${chrome.loadingOverlay}`}>
              {(pdf.drive || privateEpub) && !driveBytes ? (
                <Suspense fallback="Preparing book…">
                  <DriveOpen key={pdf.id} spaceId={spaceId} bookId={bookId} pdf={pdf} ready={setDriveBytes} />
                </Suspense>
              ) : offlineCopy ? "Opening download…" : spaceId === PUBLIC_SPACE ? "Opening public edition…" : privateEpub ? "Typesetting EPUB…" : pdf.drive ? "Rendering PDF…" : "Streaming private PDF…"}
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className={`max-w-md rounded-xl border p-4 text-center text-sm ${chrome.bannerErr}`}
            >
              {error}
            </div>
          ) : null}

          {renderError && !error ? (
            <div
              role="alert"
              className={`absolute bottom-16 left-1/2 z-30 -translate-x-1/2 rounded-lg border px-3 py-1.5 text-xs ${chrome.bannerWarn}`}
            >
              {renderError}
            </div>
          ) : null}
        </div>

        {/* Side panel: Search / Outline / Bookmarks */}
        {panel !== "none" && panel !== "notes" && !error ? (
          <aside
            aria-label={
              panel === "search"
                ? "In-book search"
                : panel === "outline"
                  ? privateEpub ? "EPUB outline" : "PDF outline"
                  : "Personal bookmarks"
            }
            className={`flex w-80 max-w-full flex-col border-l max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:z-30 p-3 text-xs ${chrome.sidePanel}`}
          >
            {panel === "search" ? (
              <div className="flex h-full flex-col gap-2">
                <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex gap-1.5">
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search text in PDF…"
                    aria-label={privateEpub ? "Search text in EPUB" : "Search text in PDF"}
                    className={`min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs ${chrome.input}`}
                  />
                  {searching ? (
                    <Button size="sm" variant="ghost" type="button" onClick={cancelSearch}>
                      Stop
                    </Button>
                  ) : (
                    <Button size="sm" type="submit">
                      Find
                    </Button>
                  )}
                </form>

                {searching && searchProgress ? (
                  <div className={chrome.muted}>
                    Scanning page {searchProgress.scanned} of {searchProgress.total}…
                  </div>
                ) : null}

                {searchMatches.length > 0 ? (
                  <div className={`flex items-center justify-between ${chrome.muted}`}>
                    <span>
                      Match {searchIndex + 1} of {searchMatches.length}
                    </span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => stepSearchMatch(-1)}
                        className={`rounded px-2 py-0.5 transition ${chrome.popoverChipIdle}`}
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => stepSearchMatch(1)}
                        className={`rounded px-2 py-0.5 transition ${chrome.popoverChipIdle}`}
                      >
                        Next
                      </button>
                    </div>
                  </div>
                ) : !searching && searchQuery.trim() ? (
                  <div className={chrome.subtle}>No matches found.</div>
                ) : null}

                <ul className="flex-1 space-y-1.5 overflow-y-auto pr-1 editorial-scroll">
                  {searchMatches.map((m, idx) => (
                    <li key={`${m.page}-${m.matchIndex}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchIndex(idx);
                          jumpToPage(m.page);
                        }}
                        className={`w-full rounded-lg p-2 text-left transition ${
                          idx === searchIndex ? chrome.listItemActive : chrome.listItemIdle
                        }`}
                      >
                        <div className={`font-medium ${chrome.matchPage}`}>Page {m.page}</div>
                        <div className={`mt-0.5 line-clamp-2 text-[11px] ${chrome.muted}`}>{m.snippet}</div>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {panel === "outline" ? (
              <div className="flex h-full flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className={`font-semibold ${chrome.sideHeading}`}>PDF Outline</span>
                  {canEditBooks && edition && outlineEntries && outlineEntries.length > 0 && !importDrafts ? (
                    <Button size="sm" variant="ghost" onClick={startOutlineImportReview}>
                      Import to chapters…
                    </Button>
                  ) : null}
                </div>

                {importSuccess ? (
                  <div role="status" className={`rounded-lg border p-2 ${chrome.bannerOk}`}>
                    {importSuccess}
                  </div>
                ) : null}

                {outlineLoading ? (
                  <div className={chrome.muted}>Reading outline…</div>
                ) : importDrafts ? (
                  <div className="flex flex-1 flex-col gap-2 overflow-hidden">
                    <div className={`rounded-lg border p-2 text-[11px] ${chrome.bannerWarn}`}>
                      Review chapters and page boundaries before saving.
                      {edition && edition.chapters.length > 0
                        ? ` Saving will replace the ${edition.chapters.length} existing chapters on this edition.`
                        : ""}
                    </div>
                    {importError ? (
                      <div role="alert" className={`rounded-lg border p-2 ${chrome.bannerErr}`}>
                        {importError}
                      </div>
                    ) : null}
                    <div className="flex items-center gap-2">
                      Outline depth
                      <SelectMenu size="sm" aria-label="Outline depth" value={importDepth}
                        onChange={value => { setImportDepth(value === "all" ? "all" : "chapters"); setImportConfirm(null); }}
                        options={[{ value: "chapters", label: "Parts & Chapters" }, { value: "all", label: "All entries" }]} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(["Select all", "Top-level only", "Clear all"] as const).map((label) => (
                        <button key={label} type="button" className={`rounded px-2 py-1 ${chrome.btnIdle}`} onClick={() => {
                          setImportConfirm(null);
                          setImportDrafts((prev) => prev?.map((item) => ({ ...item, selected: label === "Select all" || (label === "Top-level only" && item.depth === 0) })) ?? null);
                        }}>{label}</button>
                      ))}
                    </div>
                    {importWarning ? <div role="alert" className={`rounded border p-2 ${chrome.bannerWarn}`}>
                      {importWarning}
                      <button type="button" className="block underline" onClick={() => {
                        const seen = new Set<number>();
                        setImportConfirm(null);
                        setImportError(null);
                        setImportDrafts((prev) => prev ? [...prev].sort((a, b) => a.startPage - b.startPage).map((item) => {
                          const logical = Math.max(1, item.startPage - pdf.printed_page_offset);
                          const selected = item.selected && (importDepth === "all" || item.depth <= 1) && !seen.has(logical);
                          if (selected) seen.add(logical);
                          return { ...item, selected, depth: 0 };
                        }) : null);
                        setImportDepth("all");
                      }}>Sort by page and remove duplicates</button>
                    </div> : null}
                    <ul className="flex-1 space-y-1.5 overflow-y-auto pr-1 editorial-scroll">
                      {importDrafts.filter((draft) => importDepth === "all" || draft.depth <= 1).map((draft) => (
                        <li key={draft.id} className={`flex items-center gap-1.5 rounded p-1.5 ${chrome.listItemIdle}`}>
                          <input
                            type="checkbox"
                            checked={draft.selected}
                            aria-label={`Include ${draft.title}`}
                            disabled={importBusy}
                            onChange={(e) => {
                              setImportConfirm(null);
                              setImportError(null);
                              setImportDrafts((prev) =>
                                prev ? selectOutlineBranch(prev, draft.id, e.target.checked) : null,
                              );
                            }}
                          />
                          <input
                            type="text"
                            value={draft.title}
                            aria-label={`Chapter title for page ${draft.startPage}`}
                            disabled={importBusy}
                            onChange={(e) => {
                              setImportConfirm(null);
                              setImportDrafts((prev) =>
                                prev?.map((item) =>
                                  item.id === draft.id ? { ...item, title: e.target.value } : item,
                                ) ?? null,
                              );
                            }}
                            className={`min-w-0 flex-1 rounded border px-1.5 py-0.5 text-xs ${chrome.input}`}
                          />
                          <span className={`shrink-0 tabular-nums ${chrome.muted}`}>p.{draft.startPage}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {importConfirm ? (
                        <Button
                          size="sm"
                          disabled={importBusy}
                          onClick={() => void handleConfirmOutlineImport(importConfirm.digest)}
                        >
                          {importBusy ? "Saving…" : "Confirm replace chapters"}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          disabled={importBusy}
                          onClick={() => void handleConfirmOutlineImport()}
                        >
                          {importBusy ? "Saving…" : "Save chapters"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={importBusy}
                        onClick={() => {
                          setImportDrafts(null);
                          setImportConfirm(null);
                          setImportError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : outlineEntries && outlineEntries.length > 0 ? (
                  <ul className="flex-1 space-y-1 overflow-y-auto pr-1 editorial-scroll">
                    {outlineEntries.map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          onClick={() => jumpToPage(entry.startPage)}
                          style={{ paddingLeft: `${Math.min(entry.depth, 3) * 12 + 8}px` }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg py-1.5 pr-2 text-left transition ${chrome.outlineBtn}`}
                        >
                          <span className="truncate">{entry.title}</span>
                          <span className={`shrink-0 tabular-nums text-[11px] ${chrome.subtle}`}>
                            {entry.endPage > entry.startPage
                              ? `pp. ${entry.startPage}–${entry.endPage}`
                              : `p. ${entry.startPage}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className={chrome.subtle}>This PDF has no embedded outline.</div>
                )}
              </div>
            ) : null}

            {panel === "bookmarks" ? (
              <div className="flex h-full flex-col gap-2">
                <PdfPositions pdf={pdf} spaceId={spaceId} bookId={bookId} userId={currentUserId} onJump={jumpToPage} />
                <div className="flex items-center justify-between">
                  <span className={`font-semibold ${chrome.sideHeading}`}>Your private bookmarks</span>
                  <span className={`text-[11px] ${chrome.subtle}`}>Only visible to you</span>
                </div>
                {annotations.bookmarks.length === 0 ? (
                  <div className={chrome.subtle}>No bookmarks yet. Click the bookmark icon to flag a page.</div>
                ) : (
                  <ul className="flex-1 space-y-1 overflow-y-auto pr-1 editorial-scroll">
                    {annotations.bookmarks.map((bm) => (
                      <li key={bm.page} className={`flex items-center justify-between gap-2 rounded-lg p-2 ${chrome.listItemIdle}`}>
                        <button
                          type="button"
                          onClick={() => jumpToPage(bm.page)}
                          className="min-w-0 flex-1 text-left transition hover:text-accent"
                        >
                          <div className="truncate font-medium">{bm.label || `Page ${bm.page}`}</div>
                          <div className={`text-[11px] ${chrome.subtle}`}>Page {bm.page}</div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove bookmark on page ${bm.page}`}
                          onClick={() =>
                            applyAnnotationMutation((prev) => ({
                              ...prev,
                              bookmarks: prev.bookmarks.filter((item) => item.page !== bm.page),
                            }))
                          }
                          className={`rounded p-1 transition ${chrome.btnIdle}`}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </aside>
        ) : null}
      </div>

      <div className={`relative flex shrink-0 flex-wrap items-center justify-center gap-2 px-2 text-xs empty:hidden [&>span:not(.absolute)]:py-1 ${chrome.bar}`}>
        {offline && scope && <span role="status">Offline · Sync paused</span>}
        {closingFlush || annPersist.saving ? (
          <span className={`absolute bottom-16 z-30 rounded px-2 py-1 ${chrome.bar}`}>{closingFlush ? "Saving…" : "Saving marks…"}</span>
        ) : null}
        {annPersist.status === "load_error" && annPersist.error ? (
          <span role="alert" className={`flex items-center gap-2 ${chrome.matchPage}`}>
            <span>{annPersist.error}</span>
            <button
              type="button"
              onClick={() => void reloadAnnotations()}
              className={chrome.linkHover}
            >
              Retry loading marks
            </button>
          </span>
        ) : null}
        {annPersist.status !== "load_error" && annPersist.error && !(offlineCopy && offline && annPersist.error === "Waiting for connection.") ? (
          <span role="status" className={`flex items-center gap-2 ${chrome.matchPage}`}>
            <span>{annPersist.error}</span>
            {annPersist.conflict ? (
              <button
                type="button"
                onClick={() => void reloadAnnotations()}
                className={chrome.linkHover}
              >
                Reload
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void persistenceRef.current?.retrySave()}
                className={chrome.linkHover}
              >
                Retry save
              </button>
            )}
          </span>
        ) : null}
        {closePrompt ? (
          <span role="alert" className={`flex items-center gap-2 rounded px-2.5 py-1 ${chrome.statusChip}`}>
            <span>Unsaved private marks could not be saved.</span>
            {localMarks && !annPersist.conflict && <button type="button" className={chrome.linkHover}
              onClick={() => { setClosePrompt(false); void requestClose(retryDestination.current, false, true); }}>
              Keep on this device and close
            </button>}
            {!annPersist.conflict ? (
              <button
                type="button"
                onClick={() => requestClose(retryDestination.current)}
                className={chrome.linkHover}
              >
                Retry save
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void reloadAnnotations()}
                className={chrome.linkHover}
              >
                Reload server marks
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                persistenceRef.current?.purge();
                setClosePrompt(false);
                onCloseRef.current();
              }}
              className={chrome.linkHover}
            >
              Discard and close
            </button>
          </span>
        ) : null}
        {pendingBackwardSync ? (
          <span role="status" className={`flex items-center gap-2 rounded px-2.5 py-1 ${chrome.statusChip}`}>
            <span>
              Page {pendingBackwardSync.page} is in {pendingBackwardSync.chapterTitle} (
              {pendingBackwardSync.uncheckCount} completed{" "}
              {pendingBackwardSync.uncheckCount === 1 ? "chapter" : "chapters"} would be unchecked).
            </span>
            <button
              type="button"
              onClick={() => {
                const pending = pendingBackwardSync;
                const activeSync = onSyncPageRef.current;
                if (!activeSync) return;
                void Promise.resolve(
                  activeSync(pending.page, {
                    targetChapterId: pending.chapterId,
                    allowBackward: true,
                  }),
                )
                  .then((result) => {
                    if (result === false || (result && typeof result === "object" && result.status === "error")) {
                      setSyncError(
                        result && typeof result === "object" && result.message
                          ? result.message
                          : "Could not save your reading page.",
                      );
                      return;
                    }
                    initialProgress.current = pending.page;
                    lastSyncedRef.current = { pdfId: pdf.id, page: pending.page };
                    setPendingBackwardSync(null);
                    setSyncError(null);
                  })
                  .catch(() => {
                    setSyncError("Could not save your reading page.");
                  });
              }}
              className={chrome.linkHover}
            >
              Move progress back
            </button>
            <button
              type="button"
              onClick={() => setPendingBackwardSync(null)}
              className={chrome.linkHover}
            >
              Keep current chapter
            </button>
          </span>
        ) : null}
        {exportStatus ? (
          <span role="status" className={chrome.matchPage}>
            {exportStatus}
          </span>
        ) : null}
        {exportError ? (
          <span role="alert" className="text-red-300">
            {exportError}
          </span>
        ) : null}
        {position.conflict && <span role="status" className={chrome.matchPage}>
          Your saved page changed elsewhere. Reopen the book to refresh it.
        </span>}
        {positionFailed && (!offlineCopy || !offline || positionPrompt) && <span role="status" className={chrome.matchPage}>
          Couldn’t save your last PDF page.{" "}
          <button type="button" className="underline" onClick={() => positionPrompt
            ? void requestClose(retryDestination.current) : void persist.current()}>Retry</button>
          {positionPrompt && localPage && <button type="button" className="ml-3 underline" onClick={() => {
            void requestClose(retryDestination.current, false, true);
          }}>Keep on this device and close</button>}
          {positionPrompt && <button type="button" className="ml-3 underline" onClick={() => {
            void requestClose(retryDestination.current, true);
          }}>Continue without saving page</button>}
        </span>}
        {syncError ? (
          <span role="status" className={chrome.matchPage}>
            {syncError}
          </span>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
