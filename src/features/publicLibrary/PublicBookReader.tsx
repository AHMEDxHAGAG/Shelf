import { useGraphics } from "@/features/library/GraphicsPreferences";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  RefreshCw,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  FOLIO_VIEW_ANGLES,
  createFolioBookView,
  pickDefaultCloth,
  type FolioBookAppearance,
  type FolioBookView,
  type FolioPaperMood,
} from "@/features/pdfs/FolioBookView";
import {
  HIGH_CANVAS_DIM,
  HIGH_CANVAS_PIXELS,
  MAX_CANVAS_DIM,
  MAX_CANVAS_PIXELS,
} from "@/features/pdfs/pageScale";
import { BookCover, Button } from "@/ui";
import type { PublicEdition } from "./publicCatalog";
import type { PublicEdition as MidnightEdition } from "./schema";
import { VIRTUAL_PAGE_ASPECT, createXhtmlBookDocument } from "./xhtmlBookDoc";

export type ReaderEdition = Omit<PublicEdition, "format"> & {
  format: MidnightEdition["format"];
  midnight?: MidnightEdition;
};

const PAPER_OPTIONS: ReadonlyArray<{ id: FolioPaperMood; label: string }> = [
  { id: "wove", label: "Book wove" },
  { id: "bright", label: "Bright" },
  { id: "cream", label: "Warm cream" },
  { id: "aged", label: "Aged" },
  { id: "dark", label: "Dark paper" },
];

/**
 * Extracts readable plain text from a Standard Ebooks XHTML chapter inside a
 * detached XML document. Never inserts source HTML, scripts, styles, SVGs, or images.
 */
export function extractSafeXhtmlText(raw: string): string {
  const xml = new DOMParser().parseFromString(raw, "application/xml");
  if (xml.querySelector("parsererror")) {
    throw new Error("Invalid section");
  }
  const body = xml.querySelector("body");
  if (!body) {
    throw new Error("Missing body");
  }
  for (const node of body.querySelectorAll("script,style,svg")) {
    node.remove();
  }
  for (const br of body.querySelectorAll("br")) {
    br.replaceWith("\n");
  }
  for (const block of body.querySelectorAll(
    "p,h1,h2,h3,h4,h5,h6,li,tr,dt,dd,blockquote,header,footer,div",
  )) {
    block.append("\n\n");
  }
  const text = (body.textContent ?? "")
    .trim()
    .replace(/(Act|Scene)\s+([IVX]+)\b/g, "$1 $2")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  if (!text) {
    throw new Error("Empty section");
  }
  return text;
}

function formatChapterLabel(name: string, index: number): string {
  const clean = name.replaceAll("-", " ");
  return `${index + 1} · ${clean.charAt(0).toUpperCase()}${clean.slice(1)}`;
}

function formatChapterHeading(name: string): string {
  const clean = name.replaceAll("-", " ");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export interface PublicBookReaderProps {
  edition: ReaderEdition;
  onClose: () => void;
  initialChapter?: number;
  initialPage?: number;
  tools?: (page: number, chapter: number) => React.ReactNode;
  notes?: React.ReactNode;
}

export function PublicBookReader({
  edition,
  onClose,
  initialPage,
  initialChapter = 0,
  tools,
  notes,
}: PublicBookReaderProps) {
  // The Midnight stream adapter exposes a single paginated document in every format.
  const paged = !!edition.midnight || edition.format === "pdf";
  const resume = useRef({
    chapter: Math.max(
      0,
      Math.min(initialChapter, (edition.chapters?.length ?? 1) - 1),
    ),
    page: initialPage,
  });
  const [chapterIndex, setChapterIndex] = useState(resume.current.chapter);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [plainText, setPlainText] = useState<string>("");
  const [showInfo, setShowInfo] = useState(false);
  const [showLook, setShowLook] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(
    () => !supportsWebGL(),
  );
  const [retryTick, setRetryTick] = useState(0);
  const [appearance, setAppearance] = useState<FolioBookAppearance>(() => ({
    material: "cloth",
    cloth: pickDefaultCloth(edition.id),
    paper: "wove",
    tiltDeg: 14,
    readingDirection: "ltr",
  }));

  const stageRef = useRef<HTMLDivElement>(null);
  const fullQuality = useGraphics().tier === "high";
  const folioRef = useRef<FolioBookView | null>(null);
  const activeDocRef = useRef<{
    doc: PDFDocumentProxy;
    destroy: () => void;
  } | null>(null);
  const pdfFallbackHostRef = useRef<HTMLDivElement>(null);
  const lastRequestAtRef = useRef(0);
  const coverImageRef = useRef<HTMLImageElement | null>(null);

  // Reset per-edition state when opening a new book.
  useEffect(() => {
    setChapterIndex(resume.current.chapter);
    setPageNumber(1);
    setPageCount(1);
    setZoom(1);
    setPlainText("");
    setShowInfo(false);
    setShowLook(false);
    setAppearance({
      material: "cloth",
      cloth: pickDefaultCloth(edition.id),
      paper: "wove",
      tiltDeg: 14,
      readingDirection: "ltr",
    });
    coverImageRef.current = null;
    if (edition.art && typeof Image !== "undefined") {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        coverImageRef.current = img;
      };
      img.src = edition.art;
    }
    return () => {
      activeDocRef.current?.destroy();
      activeDocRef.current = null;
    };
  }, [edition]);

  // Mount Shelf's real 3D FolioBookView stage once WebGL is available.
  useEffect(() => {
    if (webglUnavailable) return;
    const container = stageRef.current;
    if (!container) return;

    const view = createFolioBookView({
      container,
      bookId: edition.id,
      bookTitle: edition.title,
      pageCount: 2,
      initialPage: 1,
      lighting: "lamp",
      appearance,
      zoom: 1,
      fullQuality,
      maxCanvasDim: fullQuality ? HIGH_CANVAS_DIM : MAX_CANVAS_DIM,
      maxCanvasPixels: fullQuality ? HIGH_CANVAS_PIXELS : MAX_CANVAS_PIXELS,
      onPageChange: (nextPage) => setPageNumber(nextPage),
      onZoomChange: (nextZoom) => setZoom(nextZoom),
      onTiltChange: (tiltDeg) =>
        setAppearance((cur) =>
          cur.tiltDeg === tiltDeg ? cur : { ...cur, tiltDeg },
        ),
      onRenderError: () => {},
      onWebGLUnavailable: () => setWebglUnavailable(true),
    });

    if (!view) {
      setWebglUnavailable(true);
      return;
    }

    folioRef.current = view;
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => view.resize())
        : null;
    ro?.observe(container);

    return () => {
      ro?.disconnect();
      if (folioRef.current === view) folioRef.current = null;
      view.dispose();
    };
  }, [fullQuality, edition.id, edition.title, webglUnavailable]);

  // Sync local appearance toggles (tilt & paper mood) into FolioBookView.
  useEffect(() => {
    folioRef.current?.setAppearance(appearance);
  }, [appearance]);

  // Keyboard navigation: Escape closes popovers or returns to the walkable 3D room;
  // ArrowLeft / ArrowRight turn 3D book spreads naturally.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (notes || event.defaultPrevented) return;
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const editable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if (event.key === "Escape" && !event.repeat) {
        event.preventDefault();
        if (showInfo) setShowInfo(false);
        else if (showLook) setShowLook(false);
        else onClose();
        return;
      }

      if (editable) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        folioRef.current?.turnBy(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        folioRef.current?.turnBy(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, showInfo, showLook, notes]);

  // Stream the chapter (XHTML) or byte-range PDF directly from its verified publisher source
  // and load it into Shelf's real 3D FolioBookView.
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setStatus("loading");

    const load = async () => {
      try {
        const waitMs = Math.max(0, lastRequestAtRef.current + 500 - Date.now());
        if (waitMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(resolve, waitMs);
            controller.signal.addEventListener(
              "abort",
              () => {
                window.clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
          });
        }
        controller.signal.throwIfAborted();
        lastRequestAtRef.current = Date.now();

        if (paged) {
          let existing = activeDocRef.current;
          if (!existing) {
            if (edition.midnight) {
              const { openPublicDocument } = await import("./stream");
              controller.signal.throwIfAborted();
              existing = await openPublicDocument(
                edition.id,
                controller.signal,
              );
            } else {
              const { openPdfDocument } = await import("@/publicReader");
              controller.signal.throwIfAborted();
              existing = await openPdfDocument(
                edition.source,
                edition.size!,
                controller.signal,
              );
            }
            if (controller.signal.aborted || cancelled) {
              existing.destroy();
              return;
            }
            activeDocRef.current = existing;
          }
          const firstPage = await existing.doc.getPage(1);
          const vp = firstPage.getViewport({ scale: 1 });
          const aspect = vp.height > 0 ? vp.width / vp.height : 0.72;
          firstPage.cleanup();
          if (controller.signal.aborted || cancelled) return;

          setPageCount(existing.doc.numPages);
          const first = Math.min(
            existing.doc.numPages,
            resume.current.page ??
              edition.midnight?.chapters[resume.current.chapter]?.page ??
              1,
          );
          setPageNumber(first);
          if (folioRef.current) {
            folioRef.current.setDocument(
              existing.doc,
              existing.doc.numPages,
              aspect,
              first,
            );
          }
          setStatus("ready");
          return;
        }

        const chapterName = edition.chapters?.[chapterIndex];
        if (!chapterName) throw new Error("Missing chapter");
        const url = new URL(`text/${chapterName}.xhtml`, edition.evidence);
        const response = await fetch(url, {
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(25_000),
          ]),
        });
        if (!response.ok) {
          throw new Error(`Source unavailable (${response.status})`);
        }
        const raw = await response.text();
        controller.signal.throwIfAborted();
        const extracted = extractSafeXhtmlText(raw);
        if (cancelled) return;

        setPlainText(extracted);
        const chapterHeading = formatChapterHeading(chapterName);
        const virtualDoc = createXhtmlBookDocument(
          { ...edition, subject: edition.displaySubject, chapters: [] },
          [{ title: chapterHeading, text: extracted }],
          coverImageRef.current,
        );
        activeDocRef.current?.destroy();
        activeDocRef.current = { doc: virtualDoc, destroy: () => {} };

        // Open directly onto spread 1 (pages 2–3) so visitors immediately see an open
        // two-page 3D hardcover book spread (while Page 1 holds the title/frontispiece).
        const startPage =
          resume.current.chapter === chapterIndex && resume.current.page
            ? Math.min(virtualDoc.numPages, resume.current.page)
            : virtualDoc.numPages >= 2
              ? 2
              : 1;
        setPageCount(virtualDoc.numPages);
        setPageNumber(startPage);
        folioRef.current?.setDocument(
          virtualDoc,
          virtualDoc.numPages,
          VIRTUAL_PAGE_ASPECT,
          startPage,
        );
        setStatus("ready");
      } catch {
        if (controller.signal.aborted || cancelled) return;
        setStatus("error");
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fullQuality, chapterIndex, edition, paged, retryTick, webglUnavailable]);

  useEffect(() => {
    const doc = activeDocRef.current?.doc;
    if (!webglUnavailable || !paged || !doc || status !== "ready") return;
    let current = true;
    void doc
      .getPage(pageNumber)
      .then(async (page) => {
        if (!current) return;
        const vp = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale:
            (fullQuality ? HIGH_CANVAS_DIM : 1600) /
            Math.max(vp.width, vp.height),
        });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        page.cleanup();
        if (current) pdfFallbackHostRef.current?.replaceChildren(canvas);
      })
      .catch(() => {
        if (current) setStatus("error");
      });
    return () => {
      current = false;
    };
  }, [fullQuality, edition, paged, pageNumber, status, webglUnavailable]);

  const handleTurnPrev = useCallback(() => {
    if (folioRef.current) {
      if (pageNumber <= 1 && !paged && chapterIndex > 0) {
        setChapterIndex((i) => Math.max(0, i - 1));
      } else {
        folioRef.current.turnBy(-1);
      }
    } else if (paged) {
      setPageNumber((p) => Math.max(1, p - 1));
    } else if (chapterIndex > 0) {
      setChapterIndex((i) => Math.max(0, i - 1));
    }
  }, [chapterIndex, paged, pageNumber]);

  const handleTurnNext = useCallback(() => {
    if (folioRef.current) {
      const totalChapters = edition.chapters?.length ?? 1;
      if (
        pageNumber >= pageCount &&
        !paged &&
        chapterIndex < totalChapters - 1
      ) {
        setChapterIndex((i) => Math.min(totalChapters - 1, i + 1));
      } else {
        folioRef.current.turnBy(1);
      }
    } else if (paged) {
      setPageNumber((p) => Math.min(pageCount, p + 1));
    } else {
      const totalChapters = edition.chapters?.length ?? 1;
      if (chapterIndex < totalChapters - 1) setChapterIndex((i) => i + 1);
    }
  }, [chapterIndex, edition.chapters?.length, paged, pageCount, pageNumber]);

  const handleZoomStep = useCallback(
    (delta: number) => {
      const next = Math.max(
        0.75,
        Math.min(3, Number((zoom + delta).toFixed(2))),
      );
      folioRef.current?.setZoom(next);
      setZoom(next);
    },
    [zoom],
  );

  const handleRetry = useCallback(() => {
    activeDocRef.current?.destroy();
    activeDocRef.current = null;
    setRetryTick((t) => t + 1);
  }, []);

  const totalChapters = edition.chapters?.length ?? 1;
  const canPrev = pageNumber > 1 || (!paged && chapterIndex > 0);
  const canNext =
    pageNumber < pageCount || (!paged && chapterIndex < totalChapters - 1);
  const paragraphs = plainText ? plainText.split(/\n{2,}/) : [];

  return (
    <div
      className="public-reader-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="public-reader-title"
      data-testid="public-book-reader"
      data-reader-mode={webglUnavailable ? "fallback" : "folio-3d"}
    >
      {notes}
      <header className="public-reader-header">
        <div className="public-reader-header-left">
          <Button
            size="sm"
            variant="secondary"
            onClick={onClose}
            aria-label="Back to 3D library"
            className="shrink-0"
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to library</span>
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="public-reader-subject">
                {edition.displaySubject}
              </span>
              <span className="hidden text-xs text-muted sm:inline">
                {edition.midnight
                  ? "3D Folio · " + edition.format.toUpperCase()
                  : edition.format === "pdf"
                    ? "3D Folio · Direct PDF stream"
                    : "3D Folio · Direct source stream"}
              </span>
            </div>
            <h2
              id="public-reader-title"
              className="truncate font-serif text-base font-semibold text-ink sm:text-lg"
            >
              {edition.title}
            </h2>
          </div>
        </div>

        <div className="public-reader-header-right">
          {status === "ready" &&
            tools?.(
              pageNumber,
              edition.midnight
                ? edition.midnight.chapters.reduce(
                    (found, { page }, i) =>
                      page != null && page <= pageNumber ? i : found,
                    0,
                  )
                : chapterIndex,
            )}
          {!paged ? (
            <>
              <label className="sr-only" htmlFor="public-reader-section">
                Chapter
              </label>
              <select
                id="public-reader-section"
                aria-label="Chapter"
                value={chapterIndex}
                onChange={(e) => setChapterIndex(Number(e.target.value))}
                className="public-reader-select"
              >
                {(edition.chapters ?? []).map((name, i) => (
                  <option key={name} value={i}>
                    {formatChapterLabel(name, i)}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <label className="sr-only" htmlFor="public-reader-section">
                Page
              </label>
              <select
                id="public-reader-section"
                aria-label="Page"
                value={pageNumber}
                onChange={(e) => {
                  const target = Number(e.target.value);
                  setPageNumber(target);
                  folioRef.current?.goToPage(target);
                }}
                className="public-reader-select"
              >
                {Array.from({ length: pageCount }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    Page {i + 1} of {pageCount}
                  </option>
                ))}
              </select>
            </>
          )}

          {!webglUnavailable && (
            <div className="hidden items-center gap-1 md:flex">
              <button
                type="button"
                onClick={() => handleZoomStep(-0.25)}
                aria-label="Zoom out"
                title="Zoom out"
                className="public-reader-icon-btn"
              >
                <ZoomOut size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => handleZoomStep(0.25)}
                aria-label="Zoom in"
                title="Zoom in"
                className="public-reader-icon-btn"
              >
                <ZoomIn size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-expanded={showLook}
                aria-label="Book view and paper settings"
                title="Book view and paper"
                onClick={() => {
                  setShowInfo(false);
                  setShowLook((cur) => !cur);
                }}
                className="public-reader-icon-btn"
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
              </button>
            </div>
          )}

          <button
            type="button"
            aria-expanded={showInfo}
            aria-label="Edition details and license"
            onClick={() => {
              setShowLook(false);
              setShowInfo((cur) => !cur);
            }}
            className="public-reader-icon-btn"
            title="Edition details and license"
          >
            <Info size={16} aria-hidden="true" />
            <span className="hidden md:inline">About</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close reader"
            className="public-reader-icon-btn"
            title="Close reader (Esc)"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      {showLook && !webglUnavailable && (
        <section className="public-reader-info" aria-label="Book appearance">
          <div className="public-reader-look-inner">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted">Angle:</span>
              {FOLIO_VIEW_ANGLES.map((angle) => (
                <button
                  key={angle.label}
                  type="button"
                  aria-pressed={
                    Math.abs(appearance.tiltDeg - angle.tiltDeg) < 3
                  }
                  onClick={() =>
                    setAppearance((cur) => ({ ...cur, tiltDeg: angle.tiltDeg }))
                  }
                  className="public-reader-chip"
                >
                  {angle.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted">Paper:</span>
              {PAPER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={appearance.paper === opt.id}
                  onClick={() =>
                    setAppearance((cur) => ({ ...cur, paper: opt.id }))
                  }
                  className="public-reader-chip"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {showInfo && (
        <section
          className="public-reader-info"
          aria-label="Edition details and license"
        >
          <div className="public-reader-info-inner">
            <BookCover
              id={edition.id}
              title={edition.title}
              cover={
                edition.art
                  ? { id: `${edition.id}-art`, public_url: edition.art }
                  : null
              }
              size="sm"
              decorative
              className="h-28 w-20 shrink-0 rounded"
            />
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-serif text-base font-semibold text-ink">
                {edition.title}
              </p>
              <p className="text-xs text-muted">{edition.author}</p>
              {edition.description && (
                <p className="text-xs leading-relaxed text-ink/90">
                  {edition.description}
                </p>
              )}
              <p className="text-xs text-muted">
                {edition.publisher} · {edition.license}
              </p>
              <p className="text-[11px] text-muted">
                Read-only guest mode · Sign in to annotate pages, bookmark
                progress, or add your own PDFs.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                <a
                  href={edition.evidence}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-accent underline underline-offset-4"
                >
                  <span>Edition &amp; rights</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
                <a
                  href={edition.source}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-accent underline underline-offset-4"
                >
                  <span>Original source</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="public-reader-stage-wrap">
        {!webglUnavailable ? (
          <div
            ref={stageRef}
            className="public-reader-folio-host"
            data-testid="public-folio-stage"
            aria-label="3D Folio book viewer — drag page edges or use Previous and Next to turn pages"
          />
        ) : (
          <div className="public-reader-scroll editorial-scroll">
            <article
              tabIndex={-1}
              aria-label="Book text"
              className={
                paged ? "public-reader-pdf-stage" : "public-reader-prose"
              }
            >
              {paged ? (
                <div
                  ref={pdfFallbackHostRef}
                  className="public-reader-pdf-canvas-host"
                />
              ) : (
                status === "ready" &&
                paragraphs.map((para, idx) => (
                  <p key={idx} className="public-reader-paragraph">
                    {para}
                  </p>
                ))
              )}
            </article>
          </div>
        )}

        {/* Screen-reader accessible mirror of the active chapter text while 3D WebGL Folio renders visually. */}
        {!webglUnavailable && status === "ready" && plainText && (
          <article aria-label="Book text" className="sr-only">
            {paragraphs.map((para, idx) => (
              <p key={idx}>{para}</p>
            ))}
          </article>
        )}

        {status === "loading" && (
          <div className="public-reader-loading-pill" role="status">
            {edition.format === "pdf"
              ? "Streaming PDF from publisher into 3D book…"
              : "Opening chapter in 3D Folio viewer…"}
          </div>
        )}

        {status === "error" && (
          <div className="public-reader-error-card" role="alert">
            <p className="text-sm text-ink">
              This section could not be streamed from the publisher.
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="primary" onClick={handleRetry}>
                <RefreshCw size={14} aria-hidden="true" />
                <span>Try again</span>
              </Button>
              <a
                href={edition.source}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-line px-3 text-xs text-ink hover:bg-surface"
              >
                <span>Open original source</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </div>
          </div>
        )}
      </div>

      <footer className="public-reader-footer">
        <Button
          size="sm"
          variant="secondary"
          disabled={!canPrev}
          onClick={handleTurnPrev}
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>Previous</span>
        </Button>

        <div className="flex min-w-0 flex-col items-center text-center">
          <span
            className="text-xs font-medium text-ink tabular-nums"
            data-testid="public-reader-page-status"
          >
            Page {pageNumber} of {pageCount}
            {!webglUnavailable
              ? " · Drag page corner or use arrows to turn"
              : ""}
          </span>
          <p className="hidden truncate text-[11px] text-muted sm:block">
            {edition.publisher} · {edition.license} · Public domain status
            refers to the US.
          </p>
        </div>

        <Button
          size="sm"
          variant="secondary"
          disabled={!canNext}
          onClick={handleTurnNext}
        >
          <span>Next</span>
          <ChevronRight size={15} aria-hidden="true" />
        </Button>
      </footer>
    </div>
  );
}
