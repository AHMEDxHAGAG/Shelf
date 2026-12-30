import { useGraphics } from "@/features/library/GraphicsPreferences";
import { finishLabelGesture } from "./labelGesture";
import { useFlatNavigation } from "./useFlatNavigation";
import type { FolioPaperMood } from "./FolioBookView";
import type { MarkHandlers } from "./PageMarks";
import { cachedHighlightRange } from "./textHighlights";
import { finishDot, inkContact, highlightTap } from "./inkContact";
import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PDFAnnotationStroke } from "./api";
import {
  boundStrokePoints, generateStrokeId, hitTestStroke, MAX_STROKE_POINTS,
  renderStrokesOnCanvas, TOOL_DEFAULTS, type AnnotationTool,
} from "./annotations";
import {
  clampMoveDelta, drawSelectionBox, expandHighlightGroup, hitTestBox,
  moveStroke, normalizeRect, pointInRect, selectionVisualBounds,
  type MarqueeBox, type MarkSelection,
} from "./markSelection";
import { sampleBookMetrics } from "./folioAnalysis";
import { computeCappedScale, HIGH_CANVAS_DIM, HIGH_CANVAS_PIXELS, MAX_CANVAS_PIXELS, renderPageCanvas } from "./pageScale";

interface Props extends MarkHandlers {
  doc: PDFDocumentProxy;
  cache?: Map<number, HTMLCanvasElement>;
  page: number;
  zoom: number;
  direction: 1 | -1;
  mood: FolioPaperMood;
  bookmarked: boolean;
  onZoom(value: number): void;
  onStep(delta: number): void;
  strokes?: PDFAnnotationStroke[];
  tool: AnnotationTool;
  color: string;
  toolWidth: number;
  onCommitStroke(page: number, stroke: PDFAnnotationStroke): void;
  onEraseStrokes(erased: ReadonlyMap<number, ReadonlySet<string>>): void;
  onMoveStrokes?(page: number, ids: ReadonlySet<string>, du: number, dv: number, aspect: number): void;
  selection?: MarkSelection | null;
  onSelectionChange?(selection: MarkSelection | null): void;
  onError(message: string | null): void;
}

type SelectDrag = {
  ids: ReadonlySet<string>;
  startU: number;
  startV: number;
  du: number;
  dv: number;
  startX: number;
  startY: number;
  moved: boolean;
  aspect: number;
};

type Gesture = {
  labelStart?: { x: number; y: number };
  selectBox?: MarqueeBox & { startX: number; startY: number; shift: boolean };
  selectDrag?: SelectDrag;
  contact?: ReturnType<typeof inkContact>;
  pointer: number;
  stroke?: PDFAnnotationStroke;
  erased: Set<string>;
};

export const FlatPdfPage = memo(function FlatPdfPage({ doc, cache, page, zoom, direction, mood, bookmarked, onZoom, onStep, strokes, tool, color, toolWidth, onCommitStroke, onEraseStrokes, onMoveStrokes, selection, onSelectionChange, onError, onInkTap, onMoveLabel, onHighlight }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const ink = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const fullQuality = useGraphics().tier === "high";
  const dim = fullQuality ? HIGH_CANVAS_DIM : undefined;
  const budget = fullQuality ? HIGH_CANVAS_PIXELS : MAX_CANVAS_PIXELS;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [raster, setRaster] = useState<HTMLCanvasElement | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const el = host.current!;
    const resize = () => setSize({ width: el.clientWidth || 800, height: el.clientHeight || 600 });
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const sizeSheet = useFlatNavigation(host, paper, {
    zoom, direction, onZoom, onStep, reading: tool === "read",
    onTap: (u, v, aspect) => {
      const rect = ink.current!.getBoundingClientRect();
      return !!onInkTap?.({ page, u, v }, aspect, undefined,
        { x: rect.left + u * rect.width, y: rect.top + v * rect.height, height: rect.height });
    },
    cancelInk() {
      const active = gesture.current;
      if (!active) return;
      active.contact?.stop();
      gesture.current = null;
      cancelAnimationFrame(pendingPaint.current);
      pendingPaint.current = 0;
      if (active.stroke) paintPreview();
      else paintSavedInk();
    },
  });

  // Both views use Folio's centered page box so ink aligns even on mixed-size PDFs.
  useEffect(() => {
    if (!size.width) return;
    let stopped = false;
    let task: RenderTask | undefined;
    let timer: number | undefined;
    const container = paper.current!;
    async function render() {
      const { aspect } = await sampleBookMetrics(doc);
      if (stopped) return;
      const gutter = size.width < 640 ? 48 : 64;
      const height = Math.max(1, Math.min((size.width - 2 * gutter) / aspect, size.height - 80)) * zoom;
      // Scale the displayed sheet immediately and rasterize once the slider settles.
      sizeSheet(height * aspect, height);
      const dpr = window.devicePixelRatio || 1;
      const target = height * (fullQuality ? dpr : Math.min(dpr, 2));
      const pixels = computeCappedScale(aspect, 1, target, dim, budget);
      const cached = cache?.get(page);
      if (cached && cache) {
        cache.delete(page);
        cache.set(page, cached);
        if (container.firstChild !== cached) {
          container.replaceChildren(cached);
          setRaster(cached);
        }
        if (pixels && Math.round(pixels) === cached.height) {
          setFailed(false);
          onError(null);
          return;
        }
      }
      if (!fullQuality && container.firstChild) {
        await new Promise<void>(resolve => { timer = window.setTimeout(resolve, 100); });
        if (stopped) return;
      }
      const pdfPage = await doc.getPage(page);
      try {
        if (stopped) return;
        const render = renderPageCanvas(pdfPage, aspect, target, dim, budget);
        const { canvas } = render;
        canvas.className = "absolute inset-0 h-full w-full";
        task = render.task;
        await task.promise;
        task = undefined;
        if (stopped) return;
        // Cache paper only. Personal marks always come from the current history.
        // One full-size raster budget, up to three pages, scoped to this reader.
        if (cache) {
          cache.delete(page);
          cache.set(page, canvas);
          let total = 0;
          for (const item of cache.values()) total += item.width * item.height;
          for (const [id, item] of cache) {
            if (id === page || (cache.size <= 3 && total <= budget)) break;
            total -= item.width * item.height;
            cache.delete(id);
            item.width = item.height = 1;
          }
        }
        container.replaceChildren(canvas);
        setFailed(false);
        setRaster(canvas);
        onError(null);
      } finally {
        pdfPage.cleanup();
      }
    }
    void render().catch(cause => {
      if (!stopped) {
        setFailed(true);
        onError(cause instanceof Error ? cause.message : "Could not render page.");
      }
    });
    return () => { stopped = true; window.clearTimeout(timer); task?.cancel(); };
  }, [fullQuality, dim, budget, doc, cache, page, size.width, size.height, zoom, onError]);

  function paintSavedInk() {
    const el = ink.current!;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    const erased = gesture.current?.erased;
    const dragged = gesture.current?.selectDrag?.ids;
    const visible = erased?.size || dragged?.size
      ? strokes?.filter(s => !erased?.has(s.id) && !dragged?.has(s.id))
      : strokes;
    renderStrokesOnCanvas(ctx, el.width, el.height, visible);
  }

  function paintSelectionPreview() {
    const el = preview.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    if (tool !== "select") return;
    const aspect = el.width / Math.max(1, el.height);
    const active = gesture.current;
    if (active?.selectDrag) {
      const { ids, du, dv } = active.selectDrag;
      const moved = (strokes ?? [])
        .filter(s => ids.has(s.id))
        .map(s => moveStroke(s, du, dv, aspect));
      if (moved.length) {
        renderStrokesOnCanvas(ctx, el.width, el.height, moved);
        const box = selectionVisualBounds(moved, aspect);
        if (box) drawSelectionBox(ctx, el.width, el.height, box, "selection");
      }
      return;
    }
    if (selection?.page === page && selection.ids.size > 0) {
      const selected = (strokes ?? []).filter(s => selection.ids.has(s.id));
      const box = selectionVisualBounds(selected, aspect);
      if (box) drawSelectionBox(ctx, el.width, el.height, box, "selection");
    }
    if (active?.selectBox) {
      const b = active.selectBox;
      drawSelectionBox(ctx, el.width, el.height, normalizeRect(b.startU, b.startV, b.curU, b.curV), "marquee");
    }
  }

  useLayoutEffect(() => {
    if (!raster) return;
    paintSavedInk();
    if (tool === "select" || !gesture.current?.stroke) paintSelectionPreview();
  }, [raster, strokes, selection, tool, page]);

  // A separate live layer keeps drawing cost independent of saved stroke count.
  // Only clear the previous mark's bounds, even on a zoomed multi-megapixel page.
  const bounds = useRef({ left: 1, top: 1, right: 0, bottom: 0 });
  function snapped(stroke: PDFAnnotationStroke) {
    if (stroke.tool !== "highlighter" || !onHighlight || !stroke.points.length) return null;
    const at = ([u, v]: number[]) => ({ page, u: u!, v: v! });
    return cachedHighlightRange(doc, at(stroke.points[0]!), at(stroke.points.at(-1)!), stroke);
  }
  function paintPreview(stroke?: PDFAnnotationStroke) {
    const el = preview.current!;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const b = bounds.current;
    const pad = Math.ceil(Math.max(el.width, el.height) * Math.min(0.08, toolWidth * 2.5)) + 2;
    ctx.clearRect(Math.floor(b.left * el.width) - pad, Math.floor(b.top * el.height) - pad,
      Math.ceil((b.right - b.left) * el.width) + 2 * pad,
      Math.ceil((b.bottom - b.top) * el.height) + 2 * pad);
    const lines = stroke && snapped(stroke)?.[page];
    if (lines) {
      for (const line of lines) for (const [x, y] of line.points) {
        b.left = Math.min(b.left, x! - line.width);
        b.top = Math.min(b.top, y! - line.width);
        b.right = Math.max(b.right, x! + line.width);
        b.bottom = Math.max(b.bottom, y! + line.width);
      }
    }
    if (stroke) renderStrokesOnCanvas(ctx, el.width, el.height, lines ?? [stroke]);
  }

  // Pointer samples can arrive much faster than the display refresh rate.
  const pendingPaint = useRef(0);
  useLayoutEffect(() => () => {
    const active = gesture.current;
    active?.contact?.stop();
    gesture.current = null;
    if (active?.stroke && preview.current) paintPreview();
    if ((active?.selectBox || active?.selectDrag) && preview.current) paintSelectionPreview();
    cancelAnimationFrame(pendingPaint.current);
    pendingPaint.current = 0;
  }, [page, tool]);
  function queuePaint(active: Gesture) {
    if (pendingPaint.current) return;
    pendingPaint.current = requestAnimationFrame(() => {
      pendingPaint.current = 0;
      if (gesture.current !== active) return;
      if (active.selectBox || active.selectDrag) paintSelectionPreview();
      else if (active.stroke) paintPreview(active.stroke);
      else paintSavedInk();
    });
  }

  function updateSelectHover(e: PointerEvent<HTMLCanvasElement>) {
    if (tool !== "select" || gesture.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const u = (e.clientX - rect.left) / rect.width;
    const v = (e.clientY - rect.top) / rect.height;
    const aspect = rect.width / rect.height;
    const list = strokes ?? [];
    if (selection?.page === page && selection.ids.size > 0) {
      const box = selectionVisualBounds(list.filter(s => selection.ids.has(s.id)), aspect);
      if (box && pointInRect(u, v, box, 8 / rect.width, 8 / rect.height)) {
        e.currentTarget.style.cursor = "move";
        return;
      }
    }
    e.currentTarget.style.cursor = hitTestStroke(list, u, v, 0.012, undefined, aspect) ? "move" : "default";
  }

  function sample(e: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current;
    if (!active) {
      updateSelectHover(e);
      return;
    }
    if (active.labelStart || active.pointer !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (active.selectDrag) {
      const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const selected = (strokes ?? []).filter(s => active.selectDrag!.ids.has(s.id));
      const delta = clampMoveDelta(selected, u - active.selectDrag.startU, v - active.selectDrag.startV, active.selectDrag.aspect);
      active.selectDrag.du = delta.du;
      active.selectDrag.dv = delta.dv;
      if (Math.hypot(e.clientX - active.selectDrag.startX, e.clientY - active.selectDrag.startY) > 3) {
        active.selectDrag.moved = true;
      }
      queuePaint(active);
      return;
    }
    if (active.selectBox) {
      active.selectBox.curU = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      active.selectBox.curV = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      queuePaint(active);
      return;
    }
    const samples = e.type === "pointermove" ? e.nativeEvent.getCoalescedEvents?.() : undefined;
    if (samples?.length) {
      for (const point of samples) addPoint(point, rect, active);
    } else addPoint(e, rect, active);
  }

  function addPoint(e: Pick<globalThis.PointerEvent, "clientX" | "clientY" | "pointerType" | "pressure" | "timeStamp">,
    rect: DOMRect, active: NonNullable<typeof gesture.current>) {
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
    if (active.stroke) {
      active.contact?.update(e);
      const points = active.stroke.points;
      const last = points.at(-1);
      if (last && Math.hypot(x - last[0]!, y - last[1]!) < 0.00025) return;
      const b = bounds.current;
      b.left = Math.min(b.left, x);
      b.top = Math.min(b.top, y);
      b.right = Math.max(b.right, x);
      b.bottom = Math.max(b.bottom, y);
      points.push([x, y]);
      if (points.length >= MAX_STROKE_POINTS * 2) active.stroke.points = boundStrokePoints(points);
      queuePaint(active);
    } else {
      const id = hitTestStroke(strokes ?? [], x, y, toolWidth / 2, active.erased, rect.width / rect.height);
      if (!id) return;
      active.erased.add(id);
      queuePaint(active);
    }
  }

  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (tool === "read" || gesture.current || e.button !== 0) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* Contact already ended. */ }
    if (tool === "text") {
      gesture.current = { pointer: e.pointerId, erased: new Set(), labelStart: { x: e.clientX, y: e.clientY } };
      return;
    }
    if (tool === "select") {
      const rect = e.currentTarget.getBoundingClientRect();
      const u = (e.clientX - rect.left) / rect.width;
      const v = (e.clientY - rect.top) / rect.height;
      if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return;
      const aspect = rect.width / rect.height;
      const list = strokes ?? [];
      if (!e.shiftKey && selection?.page === page && selection.ids.size > 0) {
        const box = selectionVisualBounds(list.filter(s => selection.ids.has(s.id)), aspect);
        if (box && pointInRect(u, v, box, 8 / rect.width, 8 / rect.height)) {
          gesture.current = {
            pointer: e.pointerId,
            erased: new Set(),
            selectDrag: {
              ids: selection.ids, startU: u, startV: v, du: 0, dv: 0,
              startX: e.clientX, startY: e.clientY, moved: false, aspect,
            },
          };
          e.currentTarget.style.cursor = "grabbing";
          paintSavedInk();
          paintSelectionPreview();
          return;
        }
      }
      const hitId = hitTestStroke(list, u, v, 0.012, undefined, aspect);
      if (hitId) {
        const groupIds = expandHighlightGroup(list, hitId);
        if (e.shiftKey) {
          const next = new Set(selection?.page === page ? selection.ids : []);
          const allSelected = [...groupIds].every(id => next.has(id));
          for (const id of groupIds) {
            if (allSelected) next.delete(id);
            else next.add(id);
          }
          onSelectionChange?.(next.size ? { page, ids: next } : null);
          return;
        }
        gesture.current = {
          pointer: e.pointerId,
          erased: new Set(),
          selectDrag: {
            ids: groupIds, startU: u, startV: v, du: 0, dv: 0,
            startX: e.clientX, startY: e.clientY, moved: false, aspect,
          },
        };
        onSelectionChange?.({ page, ids: groupIds });
        e.currentTarget.style.cursor = "grabbing";
        paintSavedInk();
        paintSelectionPreview();
        return;
      }
      gesture.current = {
        pointer: e.pointerId,
        erased: new Set(),
        selectBox: {
          page, startU: u, startV: v, curU: u, curV: v,
          startX: e.clientX, startY: e.clientY, shift: e.shiftKey,
        },
      };
      return;
    }
    bounds.current = { left: 1, top: 1, right: 0, bottom: 0 };
    gesture.current = { pointer: e.pointerId, erased: new Set(),
      stroke: tool === "eraser" ? undefined : { ...TOOL_DEFAULTS[tool], width: toolWidth, color, tool, id: generateStrokeId(), points: [] } };
    const active = gesture.current;
    if (active.stroke) active.contact = inkContact(active.stroke, e, () => queuePaint(active));
    sample(e);
  }

  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== e.pointerId) return;
    if (e.type === "pointerup" && active.stroke) sample(e);
    active.contact?.stop();
    cancelAnimationFrame(pendingPaint.current);
    pendingPaint.current = 0;
    gesture.current = null;
    if (active.selectDrag) {
      const d = active.selectDrag;
      if (e.type === "pointerup" && d.moved && (d.du !== 0 || d.dv !== 0)) {
        onMoveStrokes?.(page, d.ids, d.du, d.dv, d.aspect);
      }
      e.currentTarget.style.cursor = "move";
      paintSavedInk();
      paintSelectionPreview();
      return;
    }
    if (active.selectBox) {
      const b = active.selectBox;
      if (e.type === "pointerup") {
        const rect = e.currentTarget.getBoundingClientRect();
        if (Math.hypot(e.clientX - b.startX, e.clientY - b.startY) > 4) {
          const hits = hitTestBox(strokes ?? [], b.startU, b.startV, b.curU, b.curV, rect.width / rect.height);
          const next = new Set(b.shift && selection?.page === page ? selection.ids : []);
          for (const id of hits) next.add(id);
          onSelectionChange?.(next.size ? { page, ids: next } : null);
        } else if (!b.shift) {
          onSelectionChange?.(null);
        }
      }
      e.currentTarget.style.cursor = "default";
      paintSelectionPreview();
      return;
    }
    if (active.labelStart) {
      if (e.type !== "pointerup") return;
      const { x, y } = active.labelStart;
      const rect = e.currentTarget.getBoundingClientRect();
      const point = (px: number, py: number) => ({
        page, u: (px - rect.left) / rect.width, v: (py - rect.top) / rect.height,
      });
      const end = point(e.clientX, e.clientY);
      if (end.u >= 0 && end.u <= 1 && end.v >= 0 && end.v <= 1) {
        finishLabelGesture({ onInkTap, onMoveLabel }, point(x, y), end, rect.width / rect.height,
          Math.hypot(x - e.clientX, y - e.clientY), { x, y, height: rect.height });
      }
      return;
    }
    if (e.type === "pointerup") {
      const { stroke, erased } = active;
      if (stroke?.points.length) {
        const rect = e.currentTarget.getBoundingClientRect();
        const aspect = rect.width / rect.height;
        const [u, v] = stroke.points[0]!;
        const tapped = highlightTap(stroke, aspect, rect.height);
        if (!(tapped && onInkTap?.({ page, u: u!, v: v! }, aspect, stroke))) {
          const lines = snapped(stroke);
          if (lines) onHighlight?.(lines);
          else {
            finishDot(stroke);
            onCommitStroke(page, { ...stroke, points: boundStrokePoints(stroke.points) });
          }
        }
      }
      if (erased.size) onEraseStrokes(new Map([[page, erased]]));
    }
    if (active.stroke) paintPreview();
    else paintSavedInk();
  }

  const dark = mood === "dark";
  const inkBlend = dark ? "mix-blend-screen brightness-150 contrast-75" : "mix-blend-multiply";
  return (
    <div ref={host} data-testid="pdf-reader-2d" className={`absolute inset-0 touch-none select-none overflow-auto overscroll-contain ${dark ? "bg-black/85" : "bg-black/20"} [overflow-anchor:none] ${tool === "read" && zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}>
      {!raster && !failed && <div role="status" className="absolute inset-0 grid place-items-center text-sm">Loading page…</div>}
      <div className="flex min-h-full min-w-full w-max px-12 pt-3 pb-16 sm:px-16">
        <div className="relative isolate m-auto bg-white shadow-xl">
          <div ref={paper} className={dark ? "relative invert hue-rotate-180 contrast-90" : "relative"} />
          {mood && mood !== "dark" && mood !== "bright" && <div aria-hidden="true" className="pointer-events-none absolute inset-0 mix-blend-multiply"
            style={{ background: { wove: "#fffcf5", cream: "#fff1d3", aged: "#edd8b4" }[mood] }} />}
          {bookmarked && tool === "read" && <span aria-hidden="true"
            className={`pointer-events-none absolute -top-1 z-10 h-7 w-4 bg-[#a23829] shadow-sm [clip-path:polygon(0_0,100%_0,100%_100%,50%_76%,0_100%)] ${direction === 1 ? "right-4" : "left-4"}`} />}
          {raster && <canvas ref={preview} width={raster.width} height={raster.height}
            className={`pointer-events-none absolute inset-0 z-10 h-full w-full ${inkBlend}`} />}
          {raster && <canvas ref={ink} width={raster.width} height={raster.height} aria-label={`PDF page ${page}`}
            className={`absolute inset-0 h-full w-full ${inkBlend} ${tool === "read" ? "" : tool === "select" ? "touch-none cursor-default" : tool === "text" ? "touch-none cursor-text" : "touch-none cursor-crosshair"}`}
            onContextMenu={e => { if (tool !== "read") e.preventDefault(); }} onPointerDown={begin} onPointerMove={sample} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />}
        </div>
      </div>
    </div>
  );
});
