import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { PDFAnnotationStroke } from "./api";
import {
  boundStrokePoints, generateStrokeId, hitTestStroke, MAX_STROKE_POINTS,
  renderStrokesOnCanvas, TOOL_DEFAULTS, type AnnotationTool,
} from "./annotations";
import { sampleBookMetrics } from "./folioAnalysis";
import { computeCappedScale, MAX_CANVAS_PIXELS, renderPageCanvas } from "./pageScale";

interface Props {
  doc: PDFDocumentProxy;
  cache?: Map<number, HTMLCanvasElement>;
  page: number;
  zoom: number;
  strokes?: PDFAnnotationStroke[];
  tool: AnnotationTool;
  color: string;
  toolWidth: number;
  onCommitStroke(page: number, stroke: PDFAnnotationStroke): void;
  onEraseStrokes(erased: ReadonlyMap<number, ReadonlySet<string>>): void;
  onError(message: string | null): void;
}

type Gesture = { pointer: number; stroke?: PDFAnnotationStroke; erased: Set<string> };

export const FlatPdfPage = memo(function FlatPdfPage({ doc, cache, page, zoom, strokes, tool, color, toolWidth, onCommitStroke, onEraseStrokes, onError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const ink = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);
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
      container.style.width = height * aspect + "px";
      container.style.height = height + "px";
      const target = height * Math.min(window.devicePixelRatio || 1, 2);
      const pixels = computeCappedScale(aspect, 1, target);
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
      if (container.firstChild) {
        await new Promise<void>(resolve => { timer = window.setTimeout(resolve, 100); });
        if (stopped) return;
      }
      const pdfPage = await doc.getPage(page);
      try {
        if (stopped) return;
        const render = renderPageCanvas(pdfPage, aspect, target);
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
            if (id === page || (cache.size <= 3 && total <= MAX_CANVAS_PIXELS)) break;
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
  }, [doc, cache, page, size.width, size.height, zoom, onError]);

  function paintSavedInk() {
    const el = ink.current!;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    const erased = gesture.current?.erased;
    renderStrokesOnCanvas(ctx, el.width, el.height,
      erased?.size ? strokes?.filter(s => !erased.has(s.id)) : strokes);
  }

  useLayoutEffect(() => {
    if (raster) paintSavedInk();
  }, [raster, strokes]);

  // A separate live layer keeps drawing cost independent of saved stroke count.
  function paintPreview(stroke?: PDFAnnotationStroke) {
    const el = preview.current!;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, el.width, el.height);
    if (stroke) renderStrokesOnCanvas(ctx, el.width, el.height, [stroke]);
  }

  // Pointer samples can arrive much faster than the display refresh rate.
  const pendingPaint = useRef(0);
  useLayoutEffect(() => () => cancelAnimationFrame(pendingPaint.current), []);
  function queuePaint(active: Gesture) {
    if (pendingPaint.current) return;
    pendingPaint.current = requestAnimationFrame(() => {
      pendingPaint.current = 0;
      if (gesture.current !== active) return;
      if (active.stroke) paintPreview(active.stroke);
      else paintSavedInk();
    });
  }

  function sample(e: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
    if (active.stroke) {
      const points = active.stroke.points;
      const last = points.at(-1);
      if (last && Math.hypot(x - last[0]!, y - last[1]!) < 0.0012) return;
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
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { pointer: e.pointerId, erased: new Set(),
      stroke: tool === "eraser" ? undefined : { ...TOOL_DEFAULTS[tool], width: toolWidth, color, tool, id: generateStrokeId(), points: [] } };
    sample(e);
  }

  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== e.pointerId) return;
    cancelAnimationFrame(pendingPaint.current);
    pendingPaint.current = 0;
    gesture.current = null;
    if (e.type === "pointerup") {
      const { stroke, erased } = active;
      if (stroke && stroke.points.length >= 2) onCommitStroke(page, { ...stroke, points: boundStrokePoints(stroke.points) });
      if (erased.size) onEraseStrokes(new Map([[page, erased]]));
    }
    if (active.stroke) paintPreview();
    else paintSavedInk();
  }

  return (
    <div ref={host} data-testid="pdf-reader-2d" className="absolute inset-0 overflow-auto overscroll-contain bg-black/20">
      {!raster && !failed && <div role="status" className="absolute inset-0 grid place-items-center text-sm">Loading page…</div>}
      <div className="flex min-h-full min-w-full w-max px-12 pt-3 pb-16 sm:px-16">
        <div className="relative isolate m-auto bg-white shadow-xl">
          <div ref={paper} className="relative" />
          {raster && <canvas ref={preview} width={raster.width} height={raster.height}
            className="pointer-events-none absolute inset-0 z-10 h-full w-full mix-blend-multiply" />}
          {raster && <canvas ref={ink} width={raster.width} height={raster.height} aria-label={`PDF page ${page}`}
            className={`absolute inset-0 h-full w-full mix-blend-multiply ${tool === "read" ? "" : "touch-none cursor-crosshair"}`}
            onPointerDown={begin} onPointerMove={sample} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />}
        </div>
      </div>
    </div>
  );
});
