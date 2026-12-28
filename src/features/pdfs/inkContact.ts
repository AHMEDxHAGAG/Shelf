import type { PDFAnnotationStroke } from "./api";

type Contact = Pick<PointerEvent, "clientX" | "clientY" | "pointerType" | "pressure" | "timeStamp">;

// The annotation format stores one width per stroke. Smooth hardware pressure
// and latch a deliberate hold near the starting point, even on fixed-force screens.
export function inkContact(stroke: PDFAnnotationStroke, start: Contact, repaint: () => void) {
  const base = stroke.width;
  const touch = start.pointerType === "touch";
  let force = start.pressure || 0.5;
  let held = false;
  let moving = false;
  function resize() {
    const factor = (0.5 + force) * (held ? 1.65 : 1);
    stroke.width = Math.max(0.0005, Math.min(0.08, base * factor));
  }
  if (touch || start.pointerType === "pen") resize();
  const timer = touch ? window.setTimeout(() => {
    held = true;
    resize();
    repaint();
  }, 360) : undefined;
  return {
    update(e: Contact) {
      if (!moving && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 5) {
        moving = true;
        clearTimeout(timer);
      }
      if ((touch || start.pointerType === "pen") && e.pressure > 0) {
        force += (e.pressure - force) * 0.35;
        resize();
      }
    },
    stop() { clearTimeout(timer); },
  };
}

// A tiny segment makes a tap visible even with square caps and in PDF exports.
export function finishDot(stroke: PDFAnnotationStroke) {
  if (stroke.points.length !== 1) return;
  const [x, y] = stroke.points[0]!;
  stroke.points.push([x! + (x! > 0.5 ? -0.0001 : 0.0001), y!]);
}

// Keep a stylus dot (and the dot of a recently written i) as ordinary ink.
export function inkTap(stroke: PDFAnnotationStroke, pointerType: string, page: number,
  aspect: number, renderedHeight: number, last?: { page: number; u: number; v: number; at: number }) {
  const [u, v] = stroke.points[0]!;
  if (stroke.tool !== "highlighter" && (pointerType === "pen" ||
    (last?.page === page && performance.now() - last.at < 1500 && Math.hypot(last.u - u!, last.v - v!) < 0.12))) return false;
  return stroke.points.every(([x, y]) => Math.hypot((x! - u!) * aspect, y! - v!) * renderedHeight < 5);
}
