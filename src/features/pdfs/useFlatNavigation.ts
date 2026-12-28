import { useLayoutEffect, useRef, type RefObject } from "react";

type Point = { x: number; y: number };
type Options = {
  zoom: number;
  reading: boolean;
  direction: 1 | -1;
  onZoom: (zoom: number) => void;
  onStep: (delta: number) => void;
  cancelInk: () => void;
  onTap?: (u: number, v: number, aspect: number) => boolean;
};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function useFlatNavigation(host: RefObject<HTMLDivElement | null>,
  paper: RefObject<HTMLDivElement | null>, options: Options) {
  const current = useRef(options);
  current.current = options;
  const anchor = useRef<{ u: number; v: number; x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = host.current!;
    const sheet = paper.current!;
    const points = new Map<number, Point>();
    let start: Point | undefined;
    let pinch: { span: number; zoom: number; u: number; v: number } | undefined;
    let multi = false;
    let lastTap: Point | undefined;
    let lastTime = 0;
    let edgeTimer = 0;
    let frame = 0;
    let nextZoom = current.current.zoom;

    function position(p: Point) {
      const r = sheet.getBoundingClientRect();
      return { u: (p.x - r.left) / r.width, v: (p.y - r.top) / r.height };
    }
    function magnify(value: number, p: Point, origin = position(p)) {
      if (!Number.isFinite(origin.u) || !Number.isFinite(origin.v)) return;
      nextZoom = Math.min(6, Math.max(0.5, value));
      anchor.current = { ...origin, ...p };
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (current.current.zoom === nextZoom) restoreAnchor();
        else current.current.onZoom(nextZoom);
      });
    }
    function pair() {
      const [a, b] = Array.from(points.values());
      return { span: Math.max(1, distance(a!, b!)), x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
    }
    function down(e: PointerEvent) {
      if (e.button !== 0) return;
      const p = { x: e.clientX, y: e.clientY };
      points.set(e.pointerId, p);
      if (points.size === 1) {
        clearTimeout(edgeTimer);
        start = p;
        if (!current.current.reading) return;
      } else {
        multi = true;
        start = undefined;
        lastTap = undefined;
        clearTimeout(edgeTimer);
        current.current.cancelInk();
        e.stopPropagation();
        if (points.size === 2) {
          const center = pair();
          pinch = { span: center.span, zoom: current.current.zoom, ...position(center) };
        }
      }
      try { el.setPointerCapture(e.pointerId); } catch { /* Synthetic or ended contact. */ }
    }
    function move(e: PointerEvent) {
      const previous = points.get(e.pointerId);
      if (!previous) return;
      const p = { x: e.clientX, y: e.clientY };
      points.set(e.pointerId, p);
      if (pinch && points.size === 2) {
        const center = pair();
        magnify(pinch.zoom * center.span / pinch.span, center, pinch);
      } else if (start && current.current.reading && current.current.zoom > 1) {
        el.scrollLeft += previous.x - p.x;
        el.scrollTop += previous.y - p.y;
      }
    }
    function up(e: PointerEvent) {
      if (!points.delete(e.pointerId)) return;
      if (multi) {
        pinch = undefined;
        if (!points.size) multi = false;
        return;
      }
      if (!start || !current.current.reading || e.type !== "pointerup") return;
      const p = { x: e.clientX, y: e.clientY };
      const dx = p.x - start.x, dy = p.y - start.y;
      const { zoom, direction, onStep } = current.current;
      if (distance(start, p) > 8) {
        lastTap = undefined;
        clearTimeout(edgeTimer);
        if (zoom <= 1 && Math.max(Math.abs(dx), Math.abs(dy)) >= 40) {
          if (Math.abs(dx) > Math.abs(dy) * 1.3) onStep(-Math.sign(dx) * direction);
          else if (Math.abs(dy) > Math.abs(dx) * 1.3) onStep(-Math.sign(dy));
        }
        return;
      }
      const { u, v } = position(p);
      const rect = sheet.getBoundingClientRect();
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1 && current.current.onTap?.(u, v, rect.width / rect.height)) {
        lastTap = undefined;
        return;
      }
      const now = performance.now();
      if (lastTap && now - lastTime < 300 && distance(lastTap, p) < 30) {
        clearTimeout(edgeTimer);
        lastTap = undefined;
        magnify(zoom > 1 ? 1 : 2, p);
        return;
      }
      lastTap = p;
      lastTime = now;
      if (zoom <= 1 && (u <= 0.2 || u >= 0.8)) {
        clearTimeout(edgeTimer);
        edgeTimer = window.setTimeout(() => onStep((u < 0.5 ? -1 : 1) * direction), 300);
      }
    }
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (points.size) return;
      clearTimeout(edgeTimer);
      lastTap = undefined;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
      magnify((frame ? nextZoom : current.current.zoom) * Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.002)),
        { x: e.clientX, y: e.clientY });
    }
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move, true);
    el.addEventListener("pointerup", up, true);
    el.addEventListener("pointercancel", up, true);
    el.addEventListener("lostpointercapture", up, true);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(edgeTimer);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move, true);
      el.removeEventListener("pointerup", up, true);
      el.removeEventListener("pointercancel", up, true);
      el.removeEventListener("lostpointercapture", up, true);
      el.removeEventListener("wheel", wheel);
    };
  }, [host, paper, options.reading, options.direction]);

  // After CSS sizing, keep the same document point under the fingers or cursor.
  function restoreAnchor() {
    const a = anchor.current;
    if (!a || !host.current || !paper.current) return;
    anchor.current = null;
    const r = paper.current.getBoundingClientRect();
    host.current.scrollLeft += r.left + a.u * r.width - a.x;
    host.current.scrollTop += r.top + a.v * r.height - a.y;
  }
  // Slider and keyboard zoom have no pointer location. Preserve the viewport center.
  return function sizeSheet(width: number, height: number) {
    const sheet = paper.current!;
    const viewport = host.current!;
    if (!anchor.current && sheet.style.width) {
      const r = sheet.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      const x = box.left + viewport.clientWidth / 2;
      const y = box.top + viewport.clientHeight / 2;
      if (r.width && r.height) anchor.current = { x, y, u: (x - r.left) / r.width, v: (y - r.top) / r.height };
    }
    sheet.style.width = width + "px";
    sheet.style.height = height + "px";
    restoreAnchor();
  };
}
