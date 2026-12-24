import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

/** localStorage key for the persisted chapters-column width (px). */
export const CHAPTERS_PANEL_STORAGE_KEY = "shelf:book-detail:chapters-width";
/** Minimum chapters-column width in px. */
export const CHAPTERS_PANEL_MIN_WIDTH = 280;
/** Minimum width reserved for the middle Reading Circle column at xl. */
export const READING_CIRCLE_MIN_WIDTH = 320;
/** Fixed width reserved for the right book dossier column at xl. */
export const DOSSIER_WIDTH = 280;
/** Maximum chapters-column width as a fraction of the grid container width. */
export const CHAPTERS_PANEL_MAX_WIDTH_FRACTION = 0.55;
/** Keyboard resize step in px (ArrowLeft / ArrowRight). */
export const CHAPTERS_PANEL_KEYBOARD_STEP = 16;

const XL_MEDIA_QUERY = "(min-width: 1280px)";

/** Largest allowed chapters-column width for a given container width. */
export function getMaxChaptersPanelWidth(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return CHAPTERS_PANEL_MIN_WIDTH;
  }
  const byFraction = containerWidth * CHAPTERS_PANEL_MAX_WIDTH_FRACTION;
  const byRemainingSpace = containerWidth - READING_CIRCLE_MIN_WIDTH - DOSSIER_WIDTH;
  return Math.max(
    CHAPTERS_PANEL_MIN_WIDTH,
    Math.floor(Math.min(byFraction, byRemainingSpace)),
  );
}

/**
 * Clamp a requested chapters-column width to [MIN, 55% of container].
 * A container width of 0/unknown skips the upper bound (measured later).
 */
export function clampChaptersPanelWidth(requested: number, containerWidth = 0): number {
  if (!Number.isFinite(requested)) return CHAPTERS_PANEL_MIN_WIDTH;
  const rounded = Math.round(requested);
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return Math.max(CHAPTERS_PANEL_MIN_WIDTH, rounded);
  }
  const max = getMaxChaptersPanelWidth(containerWidth);
  return Math.min(max, Math.max(CHAPTERS_PANEL_MIN_WIDTH, rounded));
}

/**
 * Parse a stored width. Returns null (auto) for missing/invalid/too-small
 * values; otherwise clamps against the container when one is known.
 * Accepts plain numbers ("520") and px-suffixed values ("520px").
 */
export function parseStoredChaptersPanelWidth(
  raw: string | null | undefined,
  containerWidth = 0,
): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim().replace(/px$/i, "").trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < CHAPTERS_PANEL_MIN_WIDTH) return null;
  return clampChaptersPanelWidth(parsed, containerWidth);
}

/** Read the persisted width from localStorage; null when absent/invalid/unavailable. */
export function readStoredChaptersPanelWidth(): number | null {
  try {
    if (typeof window === "undefined") return null;
    return parseStoredChaptersPanelWidth(window.localStorage.getItem(CHAPTERS_PANEL_STORAGE_KEY));
  } catch {
    return null;
  }
}

function persistChaptersPanelWidth(width: number | null): void {
  try {
    if (typeof window === "undefined") return;
    if (width == null) {
      window.localStorage.removeItem(CHAPTERS_PANEL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CHAPTERS_PANEL_STORAGE_KEY, String(Math.round(width)));
    }
  } catch {
    // Storage unavailable (private mode / quota) — resizing still works in-memory.
  }
}

export interface UseResizableChaptersPanelOptions {
  /** Grid variant the custom width applies to at xl. */
  layout?: "three-column" | "two-column";
}

export interface UseResizableChaptersPanelResult {
  /** Custom chapters-column width in px, or null for auto (default grid classes). */
  width: number | null;
  isDragging: boolean;
  /** True when the viewport is at least 1280px (xl). */
  isXlViewport: boolean;
  containerWidth: number;
  maxWidth: number;
  /** Effective width for aria-valuenow on the resize handle. */
  ariaValueNow: number;
  /**
   * Inline gridTemplateColumns to apply on the grid container.
   * Undefined unless xl + a custom width exists, so lg/2-col layouts
   * keep using the Tailwind grid classes untouched.
   */
  gridTemplateColumns: string | undefined;
  /** Callback ref for the grid container element. */
  containerRef: (node: HTMLDivElement | null) => void;
  /** Ref for the chapters section element (measured at drag start). */
  panelRef: React.RefObject<HTMLElement | null>;
  setClampedWidth: (requested: number) => number;
  resetWidth: () => void;
  handlePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

interface DragSession {
  cleanup: () => void;
}

/**
 * Horizontally resizable chapters column (xl only).
 *
 * Owns the grid-container ref, the custom width state (persisted to
 * localStorage), pointer dragging with window listeners, and keyboard
 * resizing for the separator handle. Render-time it only surfaces an
 * inline `gridTemplateColumns` at xl with a custom width, so the
 * default Tailwind grid classes stay byte-identical otherwise.
 */
export function useResizableChaptersPanel(
  options: UseResizableChaptersPanelOptions = {},
): UseResizableChaptersPanelResult {
  const layout = options.layout ?? "three-column";

  const [width, setWidthState] = useState<number | null>(() => readStoredChaptersPanelWidth());
  const [isDragging, setIsDragging] = useState(false);
  const [isXlViewport, setIsXlViewport] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const [measuredPanelWidth, setMeasuredPanelWidth] = useState(0);
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);

  const panelRef = useRef<HTMLElement>(null);
  const containerElRef = useRef<HTMLDivElement | null>(null);
  const widthRef = useRef<number | null>(width);
  const dragRef = useRef<DragSession | null>(null);

  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  const containerRef = useCallback((node: HTMLDivElement | null) => {
    containerElRef.current = node;
    setContainerEl(node);
    if (node) {
      setContainerWidth(node.getBoundingClientRect().width);
    }
  }, []);

  // Track the xl breakpoint so the inline grid style only applies at xl.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    let mediaQuery: MediaQueryList;
    try {
      mediaQuery = window.matchMedia(XL_MEDIA_QUERY);
    } catch {
      return;
    }
    const update = () => setIsXlViewport(mediaQuery.matches);
    update();
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", update);
      return () => mediaQuery.removeEventListener("change", update);
    }
    mediaQuery.addListener?.(update);
    return () => mediaQuery.removeListener?.(update);
  }, []);

  // Track container width and live panel width (ResizeObserver with resize fallback).
  useEffect(() => {
    if (!containerEl) return;
    const panelEl = panelRef.current;
    const update = () => {
      setContainerWidth(containerEl.getBoundingClientRect().width);
      const nextPanelWidth = panelEl?.getBoundingClientRect().width ?? 0;
      if (nextPanelWidth > 0) setMeasuredPanelWidth(Math.round(nextPanelWidth));
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(update);
      observer.observe(containerEl);
      if (panelEl) observer.observe(panelEl);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [containerEl]);

  const measureContainerWidth = useCallback((): number => {
    const liveWidth = containerElRef.current?.getBoundingClientRect().width ?? 0;
    return liveWidth > 0 ? liveWidth : containerWidth;
  }, [containerWidth]);

  const setClampedWidth = useCallback(
    (requested: number): number => {
      const clamped = clampChaptersPanelWidth(requested, measureContainerWidth());
      widthRef.current = clamped;
      setWidthState(clamped);
      persistChaptersPanelWidth(clamped);
      return clamped;
    },
    [measureContainerWidth],
  );

  const resetWidth = useCallback(() => {
    widthRef.current = null;
    setWidthState(null);
    persistChaptersPanelWidth(null);
  }, []);

  // Clamp a persisted width when the container shrinks below it.
  useEffect(() => {
    if (width == null || containerWidth <= 0) return;
    const max = getMaxChaptersPanelWidth(containerWidth);
    if (width > max) {
      widthRef.current = max;
      setWidthState(max);
      persistChaptersPanelWidth(max);
    }
  }, [width, containerWidth]);

  // Unmount safety: tear down any in-flight drag listeners/styles.
  useEffect(() => {
    return () => {
      dragRef.current?.cleanup();
      dragRef.current = null;
    };
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();

      const handle = event.currentTarget;
      try {
        handle.setPointerCapture?.(event.pointerId);
      } catch {
        // Pointer capture is optional; window listeners cover the drag.
      }

      const startX = event.clientX;
      const panelWidth = panelRef.current?.getBoundingClientRect().width ?? 0;
      const startWidth = panelWidth > 0 ? panelWidth : (widthRef.current ?? CHAPTERS_PANEL_MIN_WIDTH);
      let finalWidth = clampChaptersPanelWidth(startWidth, measureContainerWidth());

      setIsDragging(true);
      const previousUserSelect = document.body.style.userSelect;
      const previousCursor = document.body.style.cursor;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";

      const onPointerMove = (moveEvent: globalThis.PointerEvent) => {
        finalWidth = clampChaptersPanelWidth(
          startWidth + (moveEvent.clientX - startX),
          measureContainerWidth(),
        );
        widthRef.current = finalWidth;
        setWidthState(finalWidth);
        persistChaptersPanelWidth(finalWidth);
      };

      const onPointerUp = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        document.body.style.userSelect = previousUserSelect;
        document.body.style.cursor = previousCursor;
        try {
          handle.releasePointerCapture?.(event.pointerId);
        } catch {
          // Already released implicitly on pointerup.
        }
        persistChaptersPanelWidth(finalWidth);
        setIsDragging(false);
        dragRef.current = null;
      };

      dragRef.current = { cleanup: onPointerUp };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    [measureContainerWidth],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const containerPx = measureContainerWidth();
      const panelWidth = panelRef.current?.getBoundingClientRect().width ?? 0;
      const baseWidth = width ?? (panelWidth > 0 ? panelWidth : CHAPTERS_PANEL_MIN_WIDTH);

      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          setClampedWidth(baseWidth - CHAPTERS_PANEL_KEYBOARD_STEP);
          break;
        case "ArrowRight":
          event.preventDefault();
          setClampedWidth(baseWidth + CHAPTERS_PANEL_KEYBOARD_STEP);
          break;
        case "Home":
          event.preventDefault();
          setClampedWidth(CHAPTERS_PANEL_MIN_WIDTH);
          break;
        case "End":
          event.preventDefault();
          setClampedWidth(
            containerPx > 0 ? getMaxChaptersPanelWidth(containerPx) : baseWidth,
          );
          break;
        default:
          break;
      }
    },
    [measureContainerWidth, setClampedWidth, width],
  );

  const maxWidth = useMemo(() => {
    if (containerWidth > 0) return getMaxChaptersPanelWidth(containerWidth);
    return Math.max(CHAPTERS_PANEL_MIN_WIDTH, width ?? CHAPTERS_PANEL_MIN_WIDTH);
  }, [containerWidth, width]);

  const effectiveWidth = useMemo(() => {
    if (width == null) return null;
    return clampChaptersPanelWidth(width, containerWidth);
  }, [width, containerWidth]);

  const gridTemplateColumns = useMemo(() => {
    if (!isXlViewport || effectiveWidth == null) return undefined;
    return layout === "two-column"
      ? `${effectiveWidth}px 280px`
      : `${effectiveWidth}px minmax(320px,1fr) 280px`;
  }, [isXlViewport, effectiveWidth, layout]);

  return {
    width,
    isDragging,
    isXlViewport,
    containerWidth,
    maxWidth,
    ariaValueNow:
      effectiveWidth ?? (measuredPanelWidth > 0 ? measuredPanelWidth : CHAPTERS_PANEL_MIN_WIDTH),
    gridTemplateColumns,
    containerRef,
    panelRef,
    setClampedWidth,
    resetWidth,
    handlePointerDown,
    handleKeyDown,
  };
}
