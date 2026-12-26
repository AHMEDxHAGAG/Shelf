import { pageOf, pagesAt, spreadOf } from "./folio/leaves.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  Flame,
  Highlighter,
  Lamp,
  Layers,
  ListTree,
  Moon,
  Pen,
  Pencil,
  Redo2,
  Search,
  SlidersHorizontal,
  Sun,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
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
  type FolioLightingPreset,
  type FolioPaperMood,
} from "./FolioBookView";
import { sampleBookMetrics } from "./folioAnalysis";
import { readingSign } from "./readingDirection";
import {
  PDFJS_DOCUMENT_OPTIONS,
  getEditionPdfAnnotations,
  putEditionPdfAnnotations,
  replaceEditionChapters,
  type Edition,
  type EditionPDF,
  type PDFAnnotationStroke,
} from "./api";
import {
  INK_COLORS,
  TOOL_DEFAULTS,
  clampNorm,
  createAnnotationHistory,
  generateStrokeId,
  eraseStrokesFromPages,
  hitTestStroke,
  pushAnnotationHistory,
  redoAnnotationHistory,
  renderStrokesOnCanvas,
  undoAnnotationHistory,
  type AnnotationHistory,
  type AnnotationTool,
  type DrawingTool,
} from "./annotations";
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

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type LightingPreset = FolioLightingPreset;
type SidePanel = "none" | "search" | "outline" | "bookmarks";

const APPEARANCE_STORAGE_PREFIX = "shelf.folio.appearance.v2.";

function loadSavedAppearance(bookId: string): FolioBookAppearance {
  const fallback: FolioBookAppearance = {
    material: "cloth",
    cloth: pickDefaultCloth(bookId),
    paper: "wove",
    tiltDeg: DEFAULT_TILT_DEG,
    readingDirection: "ltr",
  };
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_PREFIX + bookId);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<FolioBookAppearance>;
    return {
      material: parsed.material === "leather" ? "leather" : "cloth",
      readingDirection: parsed.readingDirection === "rtl" ? "rtl" : "ltr",
      cloth: typeof parsed.cloth === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.cloth) ? parsed.cloth : fallback.cloth,
      paper:
        parsed.paper === "bright" || parsed.paper === "cream" || parsed.paper === "aged"
          ? parsed.paper
          : "wove",
      tiltDeg:
        typeof parsed.tiltDeg === "number" && Number.isFinite(parsed.tiltDeg)
          ? Math.max(0, Math.min(32, parsed.tiltDeg))
          : DEFAULT_TILT_DEG,
    };
  } catch {
    return fallback;
  }
}

function saveAppearance(bookId: string, next: FolioBookAppearance): void {
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_PREFIX + bookId, JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

const FOLIO_LIGHT_OPTIONS: ReadonlyArray<{ id: LightingPreset; label: string }> = [
  { id: "daylight", label: "Daylight" },
  { id: "sun", label: "Sunny window" },
  { id: "rain", label: "Rainy window" },
  { id: "lamp", label: "Banker's lamp" },
  { id: "oil", label: "Oil lamp" },
  { id: "candle", label: "Candle" },
  { id: "fire", label: "Fireside" },
  { id: "dark", label: "Night pages" },
];

const FOLIO_PAPER_OPTIONS: ReadonlyArray<{ id: FolioPaperMood; label: string }> = [
  { id: "wove", label: "Book wove" },
  { id: "bright", label: "Bright" },
  { id: "cream", label: "Warm cream" },
  { id: "aged", label: "Aged" },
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
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  pdf: EditionPDF;
  onReaderActiveChange?: (active: boolean) => void;
  edition?: Edition | null;
  currentUserId?: string | null;
  canEditBooks?: boolean;
  initialPage?: number | null;
  onSyncPage?: (
    page: number,
    options?: PageSyncOptions,
  ) => Promise<PageSyncResult> | PageSyncResult;
  onEditionUpdated?: (edition: Edition) => void;
  onClose: () => void;
}

const MAX_CANVAS_DIM = 2048;
const MAX_CANVAS_PIXELS = 4_000_000;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;
const ZOOM_STEP = 0.25;
const ZOOM_STEP_HIGH = 0.5;
const MARGIN_DRAG_RATIO = 0.22;
const TURN_COMMIT_THRESHOLD = 0.25;

const LIGHTING: Record<
  LightingPreset,
  { bg: number; ambient: number; ambientIntensity: number; key: number; keyIntensity: number; invert: boolean }
> = {
  daylight: { bg: 0xede7dc, ambient: 0xfffaf0, ambientIntensity: 1.75, key: 0xffffff, keyIntensity: 1.15, invert: false },
  sun: { bg: 0xf1eadb, ambient: 0xfff7e6, ambientIntensity: 1.65, key: 0xffe9c2, keyIntensity: 1.25, invert: false },
  rain: { bg: 0xd9dde2, ambient: 0xdbe3ee, ambientIntensity: 1.45, key: 0xcdd8e6, keyIntensity: 0.9, invert: false },
  lamp: { bg: 0x26211c, ambient: 0xffd7a3, ambientIntensity: 0.85, key: 0xffc67a, keyIntensity: 0.95, invert: false },
  oil: { bg: 0x221b14, ambient: 0xffcb88, ambientIntensity: 0.8, key: 0xffae52, keyIntensity: 0.95, invert: false },
  candle: { bg: 0x1a130e, ambient: 0xffae66, ambientIntensity: 0.72, key: 0xff9244, keyIntensity: 0.95, invert: false },
  fire: { bg: 0x1c120d, ambient: 0xff9e57, ambientIntensity: 0.72, key: 0xff7b36, keyIntensity: 0.95, invert: false },
  dark: { bg: 0x141517, ambient: 0xd9e0ea, ambientIntensity: 0.9, key: 0xffffff, keyIntensity: 0.55, invert: true },
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isCancelledRenderError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return cause.name === "RenderingCancelledException" || cause.name === "AbortException";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function computeCappedScale(
  baseWidth: number,
  baseHeight: number,
  desiredScale: number,
): number | null {
  if (
    !Number.isFinite(baseWidth) ||
    !Number.isFinite(baseHeight) ||
    !Number.isFinite(desiredScale) ||
    baseWidth <= 0 ||
    baseHeight <= 0 ||
    desiredScale <= 0
  ) {
    return null;
  }
  const maxDimScale = Math.min(MAX_CANVAS_DIM / baseWidth, MAX_CANVAS_DIM / baseHeight);
  const maxAreaScale = Math.sqrt(MAX_CANVAS_PIXELS / (baseWidth * baseHeight));
  const scale = Math.min(desiredScale, maxDimScale, maxAreaScale);
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }
  return scale;
}

function clearCanvas(canvas: HTMLCanvasElement | null, fillStyle = "#1b1916") {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = fillStyle;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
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
  spaceId,
  bookId,
  editionId,
  bookTitle,
  pdf,
  edition = null,
  currentUserId = null,
  canEditBooks = false,
  initialPage,
  onSyncPage,
  onEditionUpdated,
  onReaderActiveChange,
  onClose,
}: PrivatePdfReaderModalProps) {
  const printedOffset = Number.isFinite(pdf.printed_page_offset) ? pdf.printed_page_offset : 0;
  const safePageCount = Number.isFinite(pdf.page_count) && pdf.page_count > 0 ? pdf.page_count : 1;
  const startPage = Math.max(
    1,
    Math.min(safePageCount, (initialPage ?? 1) + printedOffset),
  );
  const initialLogicalPage = Math.max(1, startPage - printedOffset);

  const [page, setPage] = useState(startPage);
  const [numPages, setNumPages] = useState(pdf.page_count);
  const [mode, setMode] = useState<"3d" | "2d">(() => (prefersReducedMotion() ? "2d" : "3d"));
  const [lighting, setLighting] = useState<LightingPreset>("daylight");
  const [appearance, setAppearance] = useState<FolioBookAppearance>(() => loadSavedAppearance(bookId));
  const [bookMenuOpen, setBookMenuOpen] = useState(false);
  const [hintVisible, setHintVisible] = useState(true);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [loupePos, setLoupePos] = useState<{ x: number; y: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [sceneReady, setSceneReady] = useState(0);

  // Suspend the room throughout loading, reading and recovery.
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

  // Interactive page turn preview (for 2D slide and accessibility status)
  const [turnDragOffset, setTurnDragOffset] = useState(0);

  // Personal annotations, highlights & bookmarks
  const [tool, setTool] = useState<AnnotationTool>("read");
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
  const [activeStroke, setActiveStroke] = useState<PDFAnnotationStroke | null>(null);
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
  const mount3DRef = useRef<HTMLDivElement | null>(null);
  const stage2DRef = useRef<HTMLDivElement | null>(null);
  const canvas2DRef = useRef<HTMLCanvasElement | null>(null);
  const overlay2DRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const folioViewRef = useRef<FolioBookView | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const lightingRef = useRef(lighting);
  lightingRef.current = lighting;
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const folioSyncedPageRef = useRef<number | null>(null);
  const folioSyncedZoomRef = useRef<number | null>(null);

  const activeTasksRef = useRef<Set<RenderTask>>(new Set());
  const renderSerialRef = useRef(0);
  const renderChainRef = useRef<Promise<void>>(Promise.resolve());

  const textCacheRef = useRef<Map<number, string>>(new Map());
  const searchControllerRef = useRef<AbortController | null>(null);
  const outlineControllerRef = useRef<AbortController | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);

  const persistenceRef = useRef<AnnotationPersistenceController | null>(null);
  const drawingPointerRef = useRef<number | null>(null);
  const activeStrokeRef = useRef<PDFAnnotationStroke | null>(null);

  const dragTurnRef = useRef<{
    pointerId: number;
    direction: 1 | -1;
    startX: number;
    width: number;
    progress: number;
  } | null>(null);

  const animTurnRef = useRef<{
    direction: 1 | -1;
    progress: number;
    target: number;
    active: boolean;
  }>({ direction: 1, progress: 0, target: 0, active: false });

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
  const canEditAnnotations = annPersist.status === "ready" && !error;
  const logicalPage = Math.max(1, page - pdf.printed_page_offset);
  const activeChapter = useMemo(
    () => findChapterForPage(edition?.chapters, logicalPage),
    [edition?.chapters, logicalPage],
  );
  const activeChapterRef = useRef(activeChapter);
  activeChapterRef.current = activeChapter;
  const spread = spreadOf(1, page);
  const { left, right } = pagesAt(1, numPages, spread);
  const isOpenPage = (n: number) => mode === "3d" ? n === left || n === right : n === page;
  const isCurrentPageBookmarked = annotations.bookmarks.some(bm => isOpenPage(bm.page));

  const cancelActiveRenders = useCallback(async () => {
    const tasks = Array.from(activeTasksRef.current);
    for (const task of tasks) {
      try {
        task.cancel();
      } catch {
        // Task may have already settled.
      }
    }
    await Promise.allSettled(tasks.map((task) => task.promise));
    activeTasksRef.current.clear();
  }, []);

  const purgeVisualResources = useCallback(() => {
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
    clearCanvas(canvas2DRef.current);
    clearCanvas(overlay2DRef.current, "transparent");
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

  // Close and purge memory immediately if the Shelf session changes or expires.
  useEffect(
    () =>
      onSessionInvalidated(() => {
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
      pdfId: pdf.id,
      loadAnnotations: (signal) =>
        getEditionPdfAnnotations(spaceId, bookId, editionId, pdf.id, signal),
      saveAnnotations: (body, signal) =>
        putEditionPdfAnnotations(spaceId, bookId, editionId, body, signal),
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
      ctrl.purge();
      if (persistenceRef.current === ctrl) {
        persistenceRef.current = null;
      }
    };
  }, [spaceId, bookId, editionId, pdf.id, currentUserId]);

  const reloadAnnotations = useCallback(async () => {
    setClosePrompt(false);
    await persistenceRef.current?.load();
  }, []);

  const requestClose = useCallback(() => {
    const ctrl = persistenceRef.current;
    if (!ctrl || error) {
      ctrl?.purge();
      onCloseRef.current();
      return;
    }
    const st = ctrl.getState();
    if (!st.dirty && !st.saving && !st.conflict) {
      onCloseRef.current();
      return;
    }
    if (st.conflict) {
      setClosePrompt(true);
      return;
    }
    setClosingFlush(true);
    void ctrl
      .flush()
      .then((ok) => {
        setClosingFlush(false);
        if (ok) {
          onCloseRef.current();
        } else {
          setClosePrompt(true);
        }
      })
      .catch(() => {
        setClosingFlush(false);
        setClosePrompt(true);
      });
  }, [error]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Load PDF document via authenticated bounded Range transport pinned to pdf.id.
  useEffect(() => {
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
      void cancelActiveRenders();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      persistenceRef.current?.purge();
      purgeVisualResources();
      // Purge all sensitive annotation, search, and outline UI state immediately.
      setAnnHistory(createAnnotationHistory());
      activeStrokeRef.current = null;
      setActiveStroke(null);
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
      setLoupeEnabled(false);
      setLoupePos(null);
      setPendingBackwardSync(null);
      setClosePrompt(false);
      setLoading(false);
      setError(cause.message || "Your access to this private PDF ended or the stream was interrupted.");
    };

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
      range: transport,
      rangeChunkSize: chunkSize,
      ...PDFJS_DOCUMENT_OPTIONS,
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
          cause instanceof Error ? cause : new Error("Could not open this private PDF."),
        );
      });

    return () => {
      active = false;
      controller.abort();
      scheduler.abort();
      void cancelActiveRenders();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      purgeVisualResources();
    };
  }, [spaceId, bookId, editionId, pdf.id, pdf.byte_size, pdf.max_chunk_bytes, cancelActiveRenders, purgeVisualResources]);

  // Debounced Shelf reading progress sync — uses stable ref and deduplicates saved page.
  useEffect(() => {
    if (loading || error || !hasNavigatedRef.current) return;
    const syncFn = onSyncPageRef.current;
    if (!syncFn) return;
    const nextLogical = Math.max(1, page - pdf.printed_page_offset);
    if (
      lastSyncedRef.current &&
      lastSyncedRef.current.pdfId === pdf.id &&
      lastSyncedRef.current.page === nextLogical
    ) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const activeSync = onSyncPageRef.current;
      if (!activeSync || cancelled) return;
      const chapter = activeChapterRef.current;
      const call = chapter
        ? activeSync(nextLogical, { targetChapterId: chapter.id })
        : activeSync(nextLogical);
      void Promise.resolve(call)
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
          lastSyncedRef.current = { pdfId: pdf.id, page: nextLogical };
          setPendingBackwardSync(null);
          setSyncError(null);
        })
        .catch(() => {
          if (!cancelled) {
            setSyncError("Could not save your reading page.");
          }
        });
    }, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [page, pdf.id, pdf.printed_page_offset, loading, error]);

  const step = mode === "3d" ? 2 : 1;

  const triggerTurnAnimation = useCallback((direction: 1 | -1) => {
    if (prefersReducedMotion()) return;
    animTurnRef.current = {
      direction,
      progress: 0.01,
      target: 1,
      active: true,
    };
  }, []);

  const navigate = useCallback(
    (delta: number) => {
      if (delta === 0) return;
      hasNavigatedRef.current = true;
      setPage((p) => {
        const next = mode === "3d"
          ? pageOf(1, numPages, Math.min(spreadOf(1, numPages), spreadOf(1, p) + Math.sign(delta)))
          : Math.max(1, Math.min(numPages, p + delta));
        if (next !== p) {
          triggerTurnAnimation(next > p ? 1 : -1);
        }
        return next;
      });
    },
    [mode, numPages, triggerTurnAnimation],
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
      if (event.key === "Escape") {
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
        } else if (tool !== "read") setTool("read");
        else if (!event.repeat) requestCloseRef.current();
        return;
      }
      if (bookMenuOpen || moreOpen) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        navigate((mode === "3d" ? 2 : 1) * (event.key === "PageDown" ? 1 : readingSign(appearance.readingDirection)));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        navigate((mode === "3d" ? -2 : -1) * (event.key === "PageUp" ? 1 : readingSign(appearance.readingDirection)));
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
  }, [mode, numPages, navigate, jumpToPage, bookMenuOpen, moreOpen, panel, tool, appearance.readingDirection]);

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

  // Mount & explicitly dispose the real Folio 3D open-book engine whenever 3D mode is active.
  useEffect(() => {
    if (mode !== "3d" || error || !mount3DRef.current) return;
    const container = mount3DRef.current;
    folioSyncedPageRef.current = null;
    folioSyncedZoomRef.current = null;

    const view = createFolioBookView({
      container,
      bookId,
      bookTitle,
      pageCount: Math.max(1, numPages),
      initialPage: pageRef.current,
      lighting: lightingRef.current,
      appearance: appearanceRef.current,
      zoom: zoomRef.current,
      maxCanvasDim: MAX_CANVAS_DIM,
      maxCanvasPixels: MAX_CANVAS_PIXELS,
      onPageChange: (nextPage) => {
        folioSyncedPageRef.current = nextPage;
        hasNavigatedRef.current = true;
        setPage(nextPage);
      },
      onZoomChange: (nextZoom) => {
        folioSyncedZoomRef.current = nextZoom;
        setZoom(nextZoom);
      },
      onTiltChange: (tiltDeg) => setAppearance((prev) => ({ ...prev, tiltDeg })),
      onCommitStroke: (strokePage, stroke) => {
        applyAnnotationMutationRef.current?.((prev) => {
          const key = String(strokePage);
          const list = prev.pages[key] ?? [];
          return {
            ...prev,
            pages: {
              ...prev.pages,
              [key]: [...list, stroke],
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
      onRenderError: (msg) => setRenderError(msg),
      onWebGLUnavailable: () => setMode("2d"),
    });
    if (!view) return;

    folioViewRef.current = view;
    setSceneReady((n) => n + 1);

    return () => {
      folioViewRef.current = null;
      view.dispose();
    };
  }, [mode, error, bookId, bookTitle]);

  // Attach Shelf's authenticated Range PDFDocumentProxy once loaded, sampling median aspect across interior pages.
  useEffect(() => {
    const view = folioViewRef.current;
    const doc = docRef.current;
    if (mode !== "3d" || !view || !doc || loading || error) return;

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
  }, [mode, loading, error, sceneReady]);

  // Sync lighting, appearance, bookmarks, zoom, page jumps, and personal annotations into Folio 3D view.
  useEffect(() => {
    folioViewRef.current?.setLighting(lighting);
  }, [lighting, sceneReady]);

  useEffect(() => {
    folioViewRef.current?.setAppearance(appearance);
    saveAppearance(bookId, appearance);
  }, [appearance, bookId, sceneReady]);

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
    folioViewRef.current?.setAnnotations(annotations.pages);
  }, [annotations.pages, sceneReady]);

  useEffect(() => {
    folioViewRef.current?.setTool(canEditAnnotations ? tool : "read", inkColor);
  }, [tool, inkColor, canEditAnnotations, sceneReady]);

  useEffect(() => {
    const view = folioViewRef.current;
    if (!view || mode !== "3d") return;
    if (folioSyncedPageRef.current === page) {
      folioSyncedPageRef.current = null;
      return;
    }
    view.goToPage(page);
  }, [page, mode, sceneReady]);

  // Draw personal strokes onto the 2D overlay canvas whenever strokes or activeStroke change.
  const drawOverlay2D = useCallback(() => {
    const overlay = overlay2DRef.current;
    const base = canvas2DRef.current;
    if (!overlay || !base) return;
    if (overlay.width !== base.width || overlay.height !== base.height) {
      overlay.width = base.width;
      overlay.height = base.height;
    }
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const pageStrokes = annotations.pages[String(page)] ?? [];
    renderStrokesOnCanvas(ctx, overlay.width, overlay.height, pageStrokes);
    if (activeStroke) {
      renderStrokesOnCanvas(ctx, overlay.width, overlay.height, [activeStroke]);
    }
  }, [annotations.pages, page, activeStroke]);

  useEffect(() => {
    if (mode === "2d") {
      drawOverlay2D();
    }
  }, [mode, drawOverlay2D]);

  // Serialized, cancellable PDF.js rendering to 3D spread textures or 2D canvas.
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || loading || error) return;

    const runId = ++renderSerialRef.current;
    const invert = LIGHTING[lighting].invert;

    const renderSinglePage = async (
      pageNumber: number,
      targetCanvas: HTMLCanvasElement,
      desiredScale: number,
      compositeAnnotations: boolean,
    ) => {
      if (runId !== renderSerialRef.current) return;
      const ctx = targetCanvas.getContext("2d");
      if (!ctx) return;

      if (pageNumber < 1 || pageNumber > doc.numPages) {
        targetCanvas.width = 768;
        targetCanvas.height = 1024;
        ctx.fillStyle = invert ? "#1d1f22" : "#f7f3ea";
        ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
        return;
      }

      const pdfPage = await doc.getPage(pageNumber);
      try {
        if (runId !== renderSerialRef.current) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const cappedScale = computeCappedScale(baseViewport.width, baseViewport.height, desiredScale);
        if (cappedScale === null) {
          throw new Error("This PDF page has invalid dimensions and cannot be rendered.");
        }
        const viewport = pdfPage.getViewport({ scale: cappedScale });

        const canvasW = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.floor(viewport.width)));
        const canvasH = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.floor(viewport.height)));
        targetCanvas.width = canvasW;
        targetCanvas.height = canvasH;
        ctx.save();
        ctx.fillStyle = "#faf6ee";
        ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

        const task = pdfPage.render({ canvasContext: ctx, viewport, canvas: targetCanvas });
        activeTasksRef.current.add(task);
        try {
          await task.promise;
        } finally {
          activeTasksRef.current.delete(task);
        }

        if (runId === renderSerialRef.current && invert) {
          ctx.globalCompositeOperation = "difference";
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
        }
        ctx.restore();

        if (runId === renderSerialRef.current && compositeAnnotations) {
          renderStrokesOnCanvas(ctx, canvasW, canvasH, annotations.pages[String(pageNumber)]);
        }
      } finally {
        pdfPage.cleanup();
      }
    };

    const run = async () => {
      await cancelActiveRenders();
      if (runId !== renderSerialRef.current) return;
      setRenderError(null);

      if (mode === "2d" && canvas2DRef.current) {
        await renderSinglePage(page, canvas2DRef.current, 1.4 * zoom, false);
        if (runId === renderSerialRef.current) {
          drawOverlay2D();
        }
      }
    };

    renderChainRef.current = renderChainRef.current
      .catch(() => {})
      .then(run)
      .catch((cause: unknown) => {
        if (runId !== renderSerialRef.current || isCancelledRenderError(cause)) return;
        setRenderError(cause instanceof Error ? cause.message : "Could not render this page.");
      });

    return () => {
      renderSerialRef.current += 1;
      void cancelActiveRenders();
    };
  }, [page, mode, lighting, zoom, loading, error, sceneReady, annotations.pages, cancelActiveRenders, drawOverlay2D]);

  // Margin drag handlers for interactive page turning in 2D mode (Folio handles 3D corner peel & drag directly).
  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (error || loading || tool !== "read" || loupeEnabled) return;
    if (mode === "3d") return;
    const rect = event.currentTarget.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const relX = (event.clientX - rect.left) / width;
    let direction: 1 | -1 | null = null;
    const readingX = appearance.readingDirection === "rtl" ? 1 - relX : relX;
    if (readingX >= 1 - MARGIN_DRAG_RATIO && page < numPages) {
      direction = 1;
    } else if (readingX <= MARGIN_DRAG_RATIO && page > 1) {
      direction = -1;
    }
    if (!direction) return;

    dragTurnRef.current = {
      pointerId: event.pointerId,
      direction,
      startX: event.clientX,
      width,
      progress: 0,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // jsdom or synthetic pointer events may not support capture.
    }
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragTurnRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const directedDx = dx * readingSign(appearance.readingDirection);
    const signed = drag.direction === 1 ? -directedDx : directedDx;
    const progress = Math.max(0, Math.min(1, signed / Math.max(80, drag.width * 0.45)));
    drag.progress = progress;
    if (mode === "2d" && !prefersReducedMotion()) {
      setTurnDragOffset((drag.direction === 1 ? -progress * 48 : progress * 48) * readingSign(appearance.readingDirection));
    }
  };

  const finishStagePointerDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragTurnRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragTurnRef.current = null;
    setTurnDragOffset(0);
    if (!cancelled && drag.progress >= TURN_COMMIT_THRESHOLD) {
      navigate(drag.direction * step);
    }
  };

  // Annotation pointer handlers (works natively in both 3D curved-page mode and 2D mode).
  const selectTool = (nextTool: AnnotationTool) => {
    setTool(nextTool);
    if (nextTool !== "read") {
      setLoupeEnabled(false);
      if (nextTool === "pen" || nextTool === "pencil" || nextTool === "highlighter") {
        setInkColor(TOOL_DEFAULTS[nextTool].color);
      }
    }
  };

  const getNormalizedPoint = (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return [clampNorm((event.clientX - rect.left) / w), clampNorm((event.clientY - rect.top) / h)];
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

  const handleOverlayPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (tool === "read" || error || loading || !canEditAnnotations) return;
    event.stopPropagation();
    const pt = getNormalizedPoint(event);

    if (tool === "eraser") {
      const pageKey = String(page);
      const current = annotations.pages[pageKey] ?? [];
      const hitId = hitTestStroke(current, pt[0], pt[1]);
      if (hitId) {
        applyAnnotationMutation((prev) => {
          const remaining = (prev.pages[pageKey] ?? []).filter((s) => s.id !== hitId);
          const nextPages = { ...prev.pages };
          if (remaining.length === 0) {
            delete nextPages[pageKey];
          } else {
            nextPages[pageKey] = remaining;
          }
          return { ...prev, pages: nextPages };
        });
      }
      return;
    }

    const drawTool: DrawingTool = tool;
    const defaults = TOOL_DEFAULTS[drawTool];
    const stroke: PDFAnnotationStroke = {
      id: generateStrokeId(),
      tool: drawTool,
      color: inkColor,
      width: defaults.width,
      opacity: defaults.opacity,
      points: [pt, pt],
    };
    drawingPointerRef.current = event.pointerId;
    activeStrokeRef.current = stroke;
    setActiveStroke(stroke);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore in synthetic environments.
    }
  };

  const handleOverlayPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drawingPointerRef.current !== event.pointerId || !activeStrokeRef.current) return;
    const pt = getNormalizedPoint(event);
    const current = activeStrokeRef.current;
    if (current.points.length >= 499) return;
    const updated: PDFAnnotationStroke = {
      ...current,
      points: [...current.points, pt],
    };
    activeStrokeRef.current = updated;
    setActiveStroke(updated);
  };

  const finishOverlayStroke = (event: ReactPointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    if (drawingPointerRef.current !== event.pointerId) return;
    drawingPointerRef.current = null;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setActiveStroke(null);
    if (cancelled || !finished || finished.points.length < 2) return;

    const pageKey = String(page);
    applyAnnotationMutation((prev) => ({
      ...prev,
      pages: {
        ...prev.pages,
        [pageKey]: [...(prev.pages[pageKey] ?? []), finished],
      },
    }));
  };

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

  // Reading loupe pointer tracking (2D mode).
  const handleLoupeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!loupeEnabled || mode !== "2d" || !canvas2DRef.current) return;
    const canvas = canvas2DRef.current;
    const rect = canvas.getBoundingClientRect();
    const relX = event.clientX - rect.left;
    const relY = event.clientY - rect.top;
    if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) {
      setLoupePos(null);
      return;
    }
    setLoupePos({ x: relX, y: relY });

    const loupe = loupeCanvasRef.current;
    if (!loupe) return;
    const lctx = loupe.getContext("2d");
    if (!lctx) return;
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const srcW = loupe.width / 2.2;
    const srcH = loupe.height / 2.2;
    const sx = Math.max(0, Math.min(canvas.width - srcW, relX * scaleX - srcW / 2));
    const sy = Math.max(0, Math.min(canvas.height - srcH, relY * scaleY - srcH / 2));
    lctx.clearRect(0, 0, loupe.width, loupe.height);
    lctx.drawImage(canvas, sx, sy, srcW, srcH, 0, 0, loupe.width, loupe.height);
    if (overlay2DRef.current) {
      lctx.drawImage(overlay2DRef.current, sx, sy, srcW, srcH, 0, 0, loupe.width, loupe.height);
    }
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
    const chosen = chosenImportDrafts
      .map((d) => ({
        title: d.title.trim().slice(0, 500),
        start_page: Math.max(1, d.startPage - pdf.printed_page_offset),
      }));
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
        pages: annotations.pages,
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

  // Match the reader shell chrome to the active room lighting so daylight/sun/rain
  // feel natively integrated with Shelf's parchment theme, while evening modes
  // dim gracefully to warm walnut-espresso.
  const isLightChrome = lighting === "daylight" || lighting === "sun" || lighting === "rain";
  const chrome = isLightChrome
    ? {
        shell: "bg-canvas text-ink",
        bar: "border-line/90 bg-surface/88 backdrop-blur-md",
        muted: "text-muted",
        subtle: "text-muted/80",
        divider: "bg-line",
        btnIdle: "text-muted hover:bg-ink/6 hover:text-ink",
        btnActive: "bg-accent/12 text-accent ring-1 ring-accent/25",
        btnAccent: "bg-accent/12 text-accent ring-1 ring-accent/30",
        btnText: "text-ink/85 hover:bg-ink/6 hover:text-ink",
        swatchIdle: "border-ink/20",
        swatchActive: "scale-110 border-accent ring-1 ring-accent",
        popover: "border-line bg-surface/98 text-ink shadow-[var(--shelf-shadow-popover)]",
        popoverLabel: "text-muted",
        popoverChipIdle: "bg-canvas text-ink/80 hover:bg-ink/6",
        popoverChipActive: "bg-accent/12 font-medium text-accent ring-1 ring-accent/35",
        swatchRingOffset: "ring-accent ring-offset-2 ring-offset-surface",
        swatchRingIdle: "ring-1 ring-ink/20 hover:scale-110",
        slider: "accent-accent",
        hint: "border border-line/80 bg-surface/82 text-muted shadow-xs backdrop-blur-sm",
        loadingOverlay: "bg-canvas/85 text-muted",
        sidePanel: "border-line bg-surface text-ink",
        sideHeading: "text-ink",
        input: "border-line bg-canvas text-ink placeholder:text-muted/75 focus:border-accent focus:outline-none",
        listItemIdle: "bg-canvas/70 text-ink/80 hover:bg-canvas",
        listItemActive: "bg-accent/12 text-ink ring-1 ring-accent/25",
        matchPage: "text-accent",
        outlineBtn: "text-ink/85 hover:bg-ink/6",
        statusChip: "bg-amber-100/90 text-amber-950 border border-amber-300/70",
        linkHover: "underline hover:opacity-75",
        bannerWarn: "border-amber-400/60 bg-amber-50/95 text-amber-950",
        bannerErr: "border-danger-border bg-danger-soft text-danger-text",
        bannerOk: "border-accent/30 bg-accent/10 text-accent",
        loupeBorder: "border-accent/80",
      }
    : {
        shell: "bg-[#1b1916] text-[#f5efe6]",
        bar: "border-white/10 bg-[#1b1916]/88 backdrop-blur-md",
        muted: "text-white/60",
        subtle: "text-white/50",
        divider: "bg-white/12",
        btnIdle: "text-white/65 hover:bg-white/10 hover:text-white",
        btnActive: "bg-white/18 text-white ring-1 ring-white/20",
        btnAccent: "bg-amber-200/20 text-amber-100 ring-1 ring-amber-200/35",
        btnText: "text-white/85 hover:bg-white/10 hover:text-white",
        swatchIdle: "border-white/30",
        swatchActive: "scale-110 border-white",
        popover: "border-white/12 bg-[#23201c]/95 text-[#f5efe6] shadow-2xl",
        popoverLabel: "text-white/50",
        popoverChipIdle: "bg-white/6 text-white/75 hover:bg-white/12",
        popoverChipActive: "bg-amber-200/20 font-medium text-amber-100 ring-1 ring-amber-200/40",
        swatchRingOffset: "ring-white ring-offset-2 ring-offset-[#23201c]",
        swatchRingIdle: "ring-1 ring-white/25 hover:scale-110",
        slider: "accent-amber-200",
        hint: "border border-white/10 bg-[#1b1916]/60 text-white/75 backdrop-blur-sm",
        loadingOverlay: "bg-[#1b1916]/85 text-white/75",
        sidePanel: "border-white/10 bg-[#211e1a] text-[#f5efe6]",
        sideHeading: "text-white",
        input: "border-white/15 bg-black/25 text-white placeholder:text-white/45 focus:border-amber-200/60 focus:outline-none",
        listItemIdle: "bg-black/20 text-white/75 hover:bg-white/10",
        listItemActive: "bg-white/15 text-white",
        matchPage: "text-amber-200",
        outlineBtn: "text-white/80 hover:bg-white/10",
        statusChip: "bg-amber-950/85 text-amber-100 border border-amber-400/30",
        linkHover: "underline hover:text-white",
        bannerWarn: "border-amber-400/35 bg-amber-950/60 text-amber-100",
        bannerErr: "border-red-400/30 bg-red-950/55 text-red-100",
        bannerOk: "bg-emerald-950/70 text-emerald-200",
        loupeBorder: "border-amber-300/80",
      };

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Private PDF reader: ${bookTitle}`}
      onKeyDown={handleDialogKeyDown}
      className={`fixed inset-0 z-[100] flex h-dvh w-screen flex-col overflow-hidden transition-colors duration-200 ${chrome.shell}`}
    >
      <header className={`relative flex min-h-12 shrink-0 flex-nowrap items-center justify-between gap-2 border-b px-2 py-1.5 sm:px-4 max-lg:[&_button]:min-h-10 max-lg:[&_button]:min-w-10 ${chrome.bar}`}>
        <div className="min-w-0 flex-1 lg:max-w-[170px] xl:max-w-[260px]">
          <div dir="auto" className="truncate font-serif text-[15px] leading-tight font-medium tracking-[-0.01em]">
            {bookTitle}
          </div>
          <div className={`truncate text-[11px] ${chrome.muted}`}>
            {pdf.original_filename} · Private to this space
            {activeChapter ? ` · ${activeChapter.title}` : ""}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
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
          <button ref={moreTrigger} type="button" aria-label="More reader controls" aria-controls="reader-more-controls" aria-expanded={moreOpen} onClick={() => { setMoreOpen((open) => !open); setBookMenuOpen(false); }} className={`rounded-lg px-2 lg:hidden ${chrome.btnIdle}`}>⋯</button>
          <div id="reader-more-controls" aria-label="Additional reader controls" className={`${moreOpen ? "flex" : "hidden"} absolute inset-x-2 top-full z-30 max-h-[75dvh] flex-wrap items-center gap-1 overflow-y-auto rounded-xl border p-2 shadow-xl lg:static lg:flex lg:max-h-none lg:flex-nowrap lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none ${chrome.bar}`}>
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

          {/* Search, Outline, Bookmarks, Loupe, Zoom */}
          <button
            type="button"
            onClick={() => togglePanel("outline")}
            aria-label="PDF outline"
            aria-pressed={panel === "outline"}
            title="PDF outline"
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

          <button
            type="button"
            onClick={() =>
              setZoom((z) => {
                const delta = z > 2 ? ZOOM_STEP_HIGH : ZOOM_STEP;
                return Math.max(MIN_ZOOM, Number((z - delta).toFixed(2)));
              })
            }
            disabled={zoom <= MIN_ZOOM}
            aria-label="Zoom out"
            className={`rounded-lg p-1.5 transition disabled:opacity-35 ${chrome.btnIdle}`}
          >
            <ZoomOut className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className={`min-w-9 text-center text-xs tabular-nums ${chrome.muted}`}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() =>
              setZoom((z) => {
                const delta = z >= 2 ? ZOOM_STEP_HIGH : ZOOM_STEP;
                return Math.min(MAX_ZOOM, Number((z + delta).toFixed(2)));
              })
            }
            disabled={zoom >= MAX_ZOOM}
            aria-label="Zoom in"
            className={`rounded-lg p-1.5 transition disabled:opacity-35 ${chrome.btnIdle}`}
          >
            <ZoomIn className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !loupeEnabled;
              setLoupeEnabled(next);
              setLoupePos(null);
              if (next) {
                setTool("read");
                if (mode === "3d") setMode("2d");
              }
            }}
            aria-label="Toggle reading loupe"
            aria-pressed={loupeEnabled}
            className={`rounded-lg px-2 py-1 text-xs whitespace-nowrap transition ${
              loupeEnabled ? chrome.btnActive : chrome.btnIdle
            }`}
          >
            Loupe
          </button>

          <button
            type="button"
            onClick={() => void handleExportAnnotatedPdf()}
            disabled={Boolean(exportStatus) || loading || Boolean(error)}
            aria-label="Export annotated PDF"
            title="Export annotated PDF locally"
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition disabled:opacity-40 ${chrome.btnText}`}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">{exportStatus ? "Exporting…" : "Export"}</span>
          </button>

          <span className={`mx-0.5 h-4 w-px ${chrome.divider}`} aria-hidden="true" />

          {/* Lighting presets */}
          {(
            [
              ["daylight", Sun, "Daylight"],
              ["lamp", Lamp, "Lamp"],
              ["candle", Flame, "Candle"],
              ["dark", Moon, "Dark pages"],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLighting(id)}
              title={label}
              aria-label={label}
              className={`rounded-lg p-1.5 text-xs transition ${
                lighting === id ? chrome.btnActive : chrome.btnIdle
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </button>
          ))}
          {mode === "3d" ? (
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
          ) : null}
          {mode === "3d" ? (
              <button
                type="button"
                onClick={() => { setMoreOpen(false); setBookMenuOpen((open) => !open); }}
                aria-label="Book & light settings"
                ref={bookMenuTriggerRef}
                aria-expanded={bookMenuOpen}
                title="Book binding, paper & room lighting"
                className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition ${
                  bookMenuOpen ? chrome.btnActive : chrome.btnText
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Book &amp; light</span>
              </button>
          ) : null}
          </div>
          {mode === "3d" && bookMenuOpen ? (
                <div
                  role="dialog"
                  ref={bookMenuRef}
                  tabIndex={-1}
                  aria-modal="true"
                  aria-label="Book and light preferences"
                  className={`absolute right-0 top-full z-40 mt-2 max-h-[65dvh] w-64 space-y-3 overflow-y-auto max-lg:fixed max-lg:inset-x-3 max-lg:top-16 max-lg:w-auto rounded-xl border p-3 text-xs backdrop-blur-md ${chrome.popover}`}
                >
                  <label className="flex items-center justify-between gap-2">
                    <span>Reading direction</span>
                    <select
                      aria-label="Reading direction"
                      value={appearance.readingDirection}
                      onChange={(event) => setAppearance((prev) => ({
                        ...prev, readingDirection: event.target.value === "rtl" ? "rtl" : "ltr",
                      }))}
                      className={`rounded-md border px-2 py-1 ${chrome.popover}`}
                    >
                      <option value="ltr">LTR</option>
                      <option value="rtl">RTL</option>
                    </select>
                  </label>
                  <div className="space-y-1.5">
                    <div className={`flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.12em] ${chrome.popoverLabel}`}>
                      <span>View angle</span>
                      <span className="tabular-nums opacity-85">
                        {Math.round(appearance.tiltDeg)}&deg;
                      </span>
                    </div>
                    <div className="flex gap-1">
                      {FOLIO_VIEW_ANGLES.map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => setAppearance((prev) => ({ ...prev, tiltDeg: opt.tiltDeg }))}
                          aria-pressed={Math.abs(appearance.tiltDeg - opt.tiltDeg) <= 2}
                          className={`flex-1 rounded-md px-2 py-1 transition ${
                            Math.abs(appearance.tiltDeg - opt.tiltDeg) <= 2
                              ? chrome.popoverChipActive
                              : chrome.popoverChipIdle
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      step={1}
                      aria-label="3D book viewing angle"
                      value={Math.round(appearance.tiltDeg)}
                      onChange={(e) =>
                        setAppearance((prev) => ({
                          ...prev,
                          tiltDeg: Number(e.target.value),
                        }))
                      }
                      className={`w-full ${chrome.slider}`}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${chrome.popoverLabel}`}>
                      Room lighting
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {FOLIO_LIGHT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setLighting(opt.id)}
                          aria-pressed={lighting === opt.id}
                          className={`rounded-md px-2 py-1 text-left transition ${
                            lighting === opt.id
                              ? chrome.popoverChipActive
                              : chrome.popoverChipIdle
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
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
                    <div className="flex flex-wrap gap-1.5 pt-1">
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
                  <div className="space-y-1.5">
                    <div className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${chrome.popoverLabel}`}>
                      Paper feel
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {FOLIO_PAPER_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAppearance((prev) => ({ ...prev, paper: opt.id }))}
                          aria-pressed={appearance.paper === opt.id}
                          className={`rounded-md px-2 py-1 text-left transition ${
                            appearance.paper === opt.id
                              ? chrome.popoverChipActive
                              : chrome.popoverChipIdle
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const nextMode = mode === "3d" ? "2d" : "3d";
              setBookMenuOpen(false);
              setMoreOpen(false);
              if (nextMode === "3d") setLoupeEnabled(false);
              setMode(nextMode);
            }}
            aria-label={mode === "3d" ? "2D mode" : "3D book"}
            className={`text-xs ${chrome.btnText}`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{mode === "3d" ? "2D mode" : "3D book"}</span>
          </Button>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={closingFlush}
            onClick={() => requestClose()}
            aria-label="Close reader"
            className={`rounded-lg p-1.5 transition disabled:opacity-40 ${chrome.btnText}`}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="relative flex flex-1 overflow-hidden">
        {/* Main reader stage */}
        <div
          className="relative flex flex-1 items-center justify-center overflow-hidden"
          onPointerDownCapture={() => setHintVisible(false)}
          onWheelCapture={() => setHintVisible(false)}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={(e) => finishStagePointerDrag(e, false)}
          onPointerCancel={(e) => finishStagePointerDrag(e, true)}
        >
          {!error && mode === "3d" ? (
            <>
              <div
                ref={mount3DRef}
                data-testid="pdf-reader-3d-mount"
                className="h-full w-full touch-none"
              />
              {!loading && hintVisible ? (
                <div className={`pointer-events-none pointer-coarse:hidden max-w-[95%] truncate absolute bottom-16 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-[11px] whitespace-nowrap ${chrome.hint}`}>
                  {tool !== "read"
                    ? "Drag on page to mark · Shift+drag to tilt · Scroll to zoom · Press 0 to reset"
                    : "Drag corners to turn · Shift+drag to tilt · Scroll or double-click to zoom · Press 0 to reset"}
                </div>
              ) : null}
            </>
          ) : null}

          {/* Floating in-book ink tray (works natively on both curved 3D pages and 2D pages, inspired by Folio #tray) */}
          {!error ? (
            <div
              role="toolbar"
              aria-label="In-book marking tools"
              className={`absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border px-2 py-1 shadow-[var(--shelf-shadow-popover)] backdrop-blur-md ${chrome.popover}`}
            >
              {(
                [
                  ["pen", Pen, "Pen tool"],
                  ["pencil", Pencil, "Pencil tool"],
                  ["highlighter", Highlighter, "Highlighter tool"],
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
                  title={label}
                  className={`rounded-full p-1.5 text-xs transition disabled:opacity-35 ${
                    tool === id ? chrome.btnAccent : chrome.btnIdle
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </button>
              ))}

              {tool === "pen" || tool === "pencil" || tool === "highlighter" ? (
                <>
                  <span className={`mx-0.5 h-4 w-px ${chrome.divider}`} aria-hidden="true" />
                  <div className="flex items-center gap-1 px-0.5" role="group" aria-label="Ink color">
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
          ) : null}

          {!error && mode === "2d" ? (
            <div
              ref={stage2DRef}
              onPointerMove={handleLoupeMove}
              onPointerLeave={() => setLoupePos(null)}
              className="flex h-full w-full items-center justify-center overflow-auto p-4"
            >
              <div
                className="relative inline-block transition-transform duration-150"
                style={{
                  transform: turnDragOffset !== 0 ? `translateX(${turnDragOffset}px)` : undefined,
                }}
              >
                <canvas
                  ref={canvas2DRef}
                  data-testid="pdf-reader-2d-canvas"
                  className="max-h-[82vh] max-w-full rounded shadow-2xl"
                />
                <canvas
                  ref={overlay2DRef}
                  data-testid="pdf-annotation-overlay"
                  onPointerDown={handleOverlayPointerDown}
                  onPointerMove={handleOverlayPointerMove}
                  onPointerUp={(e) => finishOverlayStroke(e, false)}
                  onPointerCancel={(e) => finishOverlayStroke(e, true)}
                  className={`absolute inset-0 h-full w-full touch-none ${
                    tool === "read" ? "pointer-events-none" : "cursor-crosshair"
                  }`}
                />
                {loupeEnabled && loupePos ? (
                  <canvas
                    ref={loupeCanvasRef}
                    data-testid="pdf-reading-loupe"
                    width={168}
                    height={168}
                    style={{
                      left: Math.max(8, loupePos.x - 84),
                      top: Math.max(8, loupePos.y - 84),
                    }}
                    className={`pointer-events-none absolute z-20 rounded-full border-2 shadow-2xl ${chrome.loupeBorder}`}
                  />
                ) : null}
              </div>
            </div>
          ) : null}

          {loading && !error ? (
            <div className={`absolute inset-0 flex items-center justify-center text-sm ${chrome.loadingOverlay}`}>
              Streaming private PDF…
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
        {panel !== "none" && !error ? (
          <aside
            aria-label={
              panel === "search"
                ? "In-book search"
                : panel === "outline"
                  ? "PDF outline"
                  : "Personal bookmarks"
            }
            className={`flex w-80 max-w-full flex-col border-l p-3 text-xs ${chrome.sidePanel}`}
          >
            {panel === "search" ? (
              <div className="flex h-full flex-col gap-2">
                <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex gap-1.5">
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search text in PDF…"
                    aria-label="Search text in PDF"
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
                  <div className={chrome.muted}>Reading PDF outline…</div>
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
                    <label className="flex items-center gap-2">
                      Outline depth
                      <select aria-label="Outline depth" value={importDepth} onChange={(event) => { setImportDepth(event.target.value as "chapters" | "all"); setImportConfirm(null); }} className={`rounded border p-1 ${chrome.input}`}>
                        <option value="chapters">Parts &amp; Chapters</option>
                        <option value="all">All entries</option>
                      </select>
                    </label>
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

      <footer dir={appearance.readingDirection} className={`flex min-h-10 flex-wrap items-center justify-center gap-4 border-t px-4 py-1.5 text-xs ${chrome.bar}`}>
        <Button
          size="sm"
          variant="ghost"
          disabled={page <= 1 || Boolean(error)}
          onClick={() => navigate(-step)}
          aria-keyshortcuts={appearance.readingDirection === "rtl" ? "ArrowRight" : "ArrowLeft"}
          className={chrome.btnText}
        >
          <ChevronLeft className={`h-4 w-4 ${appearance.readingDirection === "rtl" ? "rotate-180" : ""}`} aria-hidden="true" />
          <span>Previous</span>
        </Button>
        <span dir="ltr" className={`tabular-nums ${chrome.muted}`}>
          {mode === "3d" && left && right
            ? `Pages ${left}–${right} of ${numPages}`
            : `Page ${page} of ${numPages}`}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={(mode === "3d" ? spread >= spreadOf(1, numPages) : page >= numPages) || Boolean(error)}
          onClick={() => navigate(step)}
          aria-keyshortcuts={appearance.readingDirection === "rtl" ? "ArrowLeft" : "ArrowRight"}
          className={chrome.btnText}
        >
          <span>Next</span>
          <ChevronRight className={`h-4 w-4 ${appearance.readingDirection === "rtl" ? "rotate-180" : ""}`} aria-hidden="true" />
        </Button>
        {closingFlush || annPersist.saving ? (
          <span className={chrome.subtle}>Saving marks…</span>
        ) : null}
        {annPersist.status === "load_error" && annPersist.error ? (
          <span role="alert" className="flex items-center gap-2 text-amber-500">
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
        {annPersist.status !== "load_error" && annPersist.error ? (
          <span role="status" className="flex items-center gap-2 text-amber-500">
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
            {!annPersist.conflict ? (
              <button
                type="button"
                onClick={() => requestClose()}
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
          <span role="alert" className={isLightChrome ? "text-danger-text" : "text-red-300"}>
            {exportError}
          </span>
        ) : null}
        {syncError ? (
          <span role="status" className="text-amber-500">
            {syncError}
          </span>
        ) : null}
      </footer>
    </div>,
    document.body,
  );
}
