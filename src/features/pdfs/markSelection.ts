import type { PDFAnnotationStroke } from "./api";
import { clampNorm, compactInk, strokePaths } from "./annotations";
import { labelLayout } from "./textLabel";

export interface MarkSelection {
  page: number;
  ids: ReadonlySet<string>;
}

export interface NormRect {
  minU: number;
  minV: number;
  maxU: number;
  maxV: number;
}

export interface MarqueeBox {
  page: number;
  startU: number;
  startV: number;
  curU: number;
  curV: number;
}

export function normalizeRect(u0: number, v0: number, u1: number, v1: number): NormRect {
  return {
    minU: Math.min(u0, u1),
    minV: Math.min(v0, v1),
    maxU: Math.max(u0, u1),
    maxV: Math.max(v0, v1),
  };
}

export function expandHighlightGroup(
  strokes: readonly PDFAnnotationStroke[],
  id: string,
): Set<string> {
  const hit = strokes.find((s) => s.id === id);
  if (!hit?.group) return new Set([id]);
  const ids = new Set<string>();
  for (const s of strokes) {
    if (s.group === hit.group) ids.add(s.id);
  }
  return ids;
}

export function segmentIntersectsRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const edges: ReadonlyArray<[number, number]> = [
    [-dx, ax - minX],
    [dx, maxX - ax],
    [-dy, ay - minY],
    [dy, maxY - ay],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) <= 1e-12) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return t0 <= t1;
}

/**
 * Returns IDs of all strokes on the page intersecting the normalized marquee box.
 * Uses uniform page metric space so widths and labels behave consistently on rectangular pages.
 */
export function hitTestBox(
  strokes: readonly PDFAnnotationStroke[],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  aspect = 1,
): Set<string> {
  const sx = Math.min(1, aspect);
  const sy = Math.min(1, 1 / aspect);
  const rect = normalizeRect(u0, v0, u1, v1);
  const rx0 = rect.minU * sx;
  const ry0 = rect.minV * sy;
  const rx1 = rect.maxU * sx;
  const ry1 = rect.maxV * sy;
  const matched = new Set<string>();

  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    if (stroke.label) {
      const box = labelLayout(stroke, aspect);
      if (box.x <= rx1 && box.x + box.width >= rx0 && box.y <= ry1 && box.y + box.height >= ry0) {
        matched.add(stroke.id);
      }
      continue;
    }
    const pad = stroke.width / 2;
    const ex0 = rx0 - pad;
    const ey0 = ry0 - pad;
    const ex1 = rx1 + pad;
    const ey1 = ry1 + pad;
    let found = false;
    for (const pts of strokePaths(stroke, aspect)) {
      if (pts.length === 1) {
        const px = pts[0]![0]! * sx;
        const py = pts[0]![1]! * sy;
        if (px >= ex0 && px <= ex1 && py >= ey0 && py <= ey1) {
          found = true;
          break;
        }
        continue;
      }
      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        if (segmentIntersectsRect(a[0]! * sx, a[1]! * sy, b[0]! * sx, b[1]! * sy, ex0, ey0, ex1, ey1)) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (found) matched.add(stroke.id);
  }
  return matched;
}

/**
 * Tight normalized bounds for keeping moved coordinates inside [0, 1].
 * Labels use their rendered box so dragging near an edge cannot push them off-page.
 */
function strokeClampBounds(stroke: PDFAnnotationStroke, aspect: number): NormRect | null {
  if (!stroke.points.length) return null;
  if (stroke.label) {
    const sx = Math.min(1, aspect);
    const sy = Math.min(1, 1 / aspect);
    const box = labelLayout(stroke, aspect);
    return {
      minU: box.x / sx,
      minV: box.y / sy,
      maxU: (box.x + box.width) / sx,
      maxV: (box.y + box.height) / sy,
    };
  }
  const paths = stroke.note ? strokePaths(stroke, aspect) : [stroke.points];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const pts of paths) {
    for (const [u, v] of pts) {
      if (u! < minU) minU = u!;
      if (u! > maxU) maxU = u!;
      if (v! < minV) minV = v!;
      if (v! > maxV) maxV = v!;
    }
  }
  if (!Number.isFinite(minU)) return null;
  return { minU, minV, maxU, maxV };
}

/**
 * Visual normalized bounding box covering all given strokes, including stroke width.
 */
export function selectionVisualBounds(
  strokes: readonly PDFAnnotationStroke[],
  aspect = 1,
): NormRect | null {
  const sx = Math.min(1, aspect);
  const sy = Math.min(1, 1 / aspect);
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;

  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    if (stroke.label) {
      const box = labelLayout(stroke, aspect);
      minU = Math.min(minU, box.x / sx);
      minV = Math.min(minV, box.y / sy);
      maxU = Math.max(maxU, (box.x + box.width) / sx);
      maxV = Math.max(maxV, (box.y + box.height) / sy);
      continue;
    }
    const padU = stroke.width / 2 / sx;
    const padV = stroke.width / 2 / sy;
    for (const pts of strokePaths(stroke, aspect)) {
      for (const [u, v] of pts) {
        minU = Math.min(minU, u! - padU);
        minV = Math.min(minV, v! - padV);
        maxU = Math.max(maxU, u! + padU);
        maxV = Math.max(maxV, v! + padV);
      }
    }
  }
  if (!Number.isFinite(minU)) return null;
  return {
    minU: clampNorm(minU),
    minV: clampNorm(minV),
    maxU: clampNorm(maxU),
    maxV: clampNorm(maxV),
  };
}

export function pointInRect(u: number, v: number, rect: NormRect, padU = 0, padV = 0): boolean {
  return (
    u >= rect.minU - padU &&
    u <= rect.maxU + padU &&
    v >= rect.minV - padV &&
    v <= rect.maxV + padV
  );
}

/**
 * Clamps (du, dv) so the selected group translates rigidly without exiting [0, 1].
 */
export function clampMoveDelta(
  strokes: readonly PDFAnnotationStroke[],
  du: number,
  dv: number,
  aspect = 1,
): { du: number; dv: number } {
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (const stroke of strokes) {
    const b = strokeClampBounds(stroke, aspect);
    if (!b) continue;
    if (b.minU < minU) minU = b.minU;
    if (b.minV < minV) minV = b.minV;
    if (b.maxU > maxU) maxU = b.maxU;
    if (b.maxV > maxV) maxV = b.maxV;
  }
  if (!Number.isFinite(minU)) return { du: 0, dv: 0 };
  const clampedDu = Math.max(-minU, Math.min(1 - maxU, du));
  const clampedDv = Math.max(-minV, Math.min(1 - maxV, dv));
  return {
    du: Number.isFinite(clampedDu) ? clampedDu : 0,
    dv: Number.isFinite(clampedDv) ? clampedDv : 0,
  };
}

export function moveStroke(
  stroke: PDFAnnotationStroke,
  du: number,
  dv: number,
  aspect = 1,
): PDFAnnotationStroke {
  if (du === 0 && dv === 0) return stroke;
  if (stroke.label) {
    const sx = Math.min(1, aspect);
    const sy = Math.min(1, 1 / aspect);
    const box = labelLayout(stroke, aspect);
    const alignOffset = { left: 0, center: 0.5, right: 1 }[stroke.label.align];
    const u = clampNorm((box.x + alignOffset * box.width) / sx + du);
    const v = clampNorm(box.y / sy + dv);
    return { ...stroke, points: [[u, v], [u, v]] };
  }
  return {
    ...stroke,
    points: stroke.points.map(([u, v]) => [clampNorm(u! + du), clampNorm(v! + dv)]),
  };
}

export function moveStrokesInPages(
  pages: Record<string, PDFAnnotationStroke[]>,
  page: number,
  ids: ReadonlySet<string>,
  du: number,
  dv: number,
  aspect = 1,
): Record<string, PDFAnnotationStroke[]> {
  if (ids.size === 0 || (du === 0 && dv === 0)) return pages;
  const key = String(page);
  const list = pages[key];
  if (!list?.length) return pages;
  const selected = list.filter((s) => ids.has(s.id));
  if (!selected.length) return pages;
  const delta = clampMoveDelta(selected, du, dv, aspect);
  if (delta.du === 0 && delta.dv === 0) return pages;
  return {
    ...pages,
    [key]: list.map((s) => (ids.has(s.id) ? compactInk(moveStroke(s, delta.du, delta.dv, aspect)) : s)),
  };
}

export function pruneSelection(
  selection: MarkSelection | null,
  pages: Record<string, PDFAnnotationStroke[]>,
): MarkSelection | null {
  if (!selection) return null;
  const list = pages[String(selection.page)];
  if (!list?.length) return null;
  const present = new Set(list.map((s) => s.id));
  let changed = false;
  const kept = new Set<string>();
  for (const id of selection.ids) {
    if (present.has(id)) kept.add(id);
    else changed = true;
  }
  if (!kept.size) return null;
  return changed ? { page: selection.page, ids: kept } : selection;
}

export function sameSelection(a: MarkSelection | null, b: MarkSelection | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.page !== b.page || a.ids.size !== b.ids.size) return false;
  for (const id of a.ids) {
    if (!b.ids.has(id)) return false;
  }
  return true;
}

/**
 * Draws a crisp non-persisted selection outline and/or marquee box over the page canvas.
 */
export function drawSelectionBox(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  rect: NormRect,
  kind: "selection" | "marquee",
): void {
  if (width <= 0 || height <= 0) return;
  const padPx = kind === "selection" ? 5 : 0;
  const x = Math.max(1, rect.minU * width - padPx);
  const y = Math.max(1, rect.minV * height - padPx);
  const w = Math.min(width - x - 1, Math.max(2, (rect.maxU - rect.minU) * width + 2 * padPx));
  const h = Math.min(height - y - 1, Math.max(2, (rect.maxV - rect.minV) * height + 2 * padPx));
  const strokeWidth = Math.max(1.5, Math.min(3, Math.max(width, height) / 600));
  const dash = kind === "marquee" ? strokeWidth * 3.5 : strokeWidth * 4;

  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = kind === "marquee" ? "rgba(37, 99, 235, 0.11)" : "rgba(37, 99, 235, 0.06)";
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = "#2563eb";
  ctx.lineWidth = strokeWidth;
  ctx.setLineDash([dash, strokeWidth * 2.5]);
  ctx.strokeRect(x, y, w, h);

  if (kind === "selection") {
    ctx.setLineDash([]);
    const r = Math.max(3.5, Math.min(7, strokeWidth * 2.2));
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = strokeWidth;
    for (const [cx, cy] of [
      [x, y],
      [x + w, y],
      [x, y + h],
      [x + w, y + h],
    ] as const) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}
