import type { PDFAnnotationStroke as Stroke } from "./api";

export const labelFonts = { sans: "sans-serif", serif: "serif", mono: "monospace", hand: "ShelfHand, cursive" };
const alignFactor = { left: 0, center: 0.5, right: 1 };
const lineHeight = 1.35;
const padding = 0.15;

// Wrap in em units at a fixed measurement size so zooming cannot reflow a label.
function wrap(text: string, measure: (text: string) => number, max: number) {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let line = "";
    for (const token of paragraph.split(/(\s+)/)) {
      if (measure(line + token) > max && line.trim()) {
        lines.push(line.trimEnd());
        line = "";
        if (!token.trim()) continue;
      }
      if (measure(token) <= max) {
        line += token;
        continue;
      }
      for (const character of token) {
        if (line && measure(line + character) > max) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

// Positions, dimensions and font size are fractions of the longer sheet edge.
function layout(stroke: Stroke, aspect: number) {
  const { font, align } = stroke.label!;
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = "100px " + labelFonts[font];
  const measure = (s: string) => ctx ? ctx.measureText(s).width / 100 : Array.from(s).length * 0.6;
  const w = Math.min(1, aspect), h = Math.min(1, 1 / aspect);
  const lines = wrap(stroke.note!, measure, w * 0.98 / stroke.width - 2 * padding);
  const emWidth = Math.max(0.5, ...lines.map(measure)) + 2 * padding;
  const emHeight = lines.length * lineHeight + 2 * padding;
  const size = Math.min(stroke.width, w * 0.98 / emWidth, h * 0.98 / emHeight);
  const width = emWidth * size, height = emHeight * size;
  const [u, v] = stroke.points[0]!;
  const x = Math.max(w * 0.01, Math.min(w * 0.99 - width, u! * w - width * alignFactor[align]));
  const y = Math.max(h * 0.01, Math.min(h * 0.99 - height, v! * h));
  return { aspect, x, y, width, height, size, lines };
}

let layouts = new WeakMap<Stroke, ReturnType<typeof layout>>();
export async function loadHandFont() {
  if (!document.fonts || document.fonts.check("16px ShelfHand")) return false;
  try {
    await document.fonts.load("16px ShelfHand");
    layouts = new WeakMap();
    return true;
  } catch { return false; } // Fall back to the device cursive face.
}

export function labelLayout(stroke: Stroke, aspect: number) {
  const cached = layouts.get(stroke);
  if (cached?.aspect === aspect) return cached;
  const box = layout(stroke, aspect);
  layouts.set(stroke, box);
  return box;
}

export function drawLabel(ctx: CanvasRenderingContext2D, stroke: Stroke, box: ReturnType<typeof layout>, scale: number) {
  const { font, align } = stroke.label!;
  const { x, y, width, size, lines } = box;
  const inset = size * padding;
  ctx.save();
  ctx.font = size * scale + "px " + labelFonts[font];
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillStyle = stroke.color;
  ctx.globalAlpha = stroke.opacity;
  const anchor = x + inset + (width - 2 * inset) * alignFactor[align];
  lines.forEach((line, index) => {
    const first = line.match(/\p{L}/u)?.[0] ?? "";
    ctx.direction = /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(first) ? "rtl" : "ltr";
    ctx.fillText(line, anchor * scale, (y + inset + (index + 0.5) * lineHeight * size) * scale);
  });
  ctx.restore();
}
