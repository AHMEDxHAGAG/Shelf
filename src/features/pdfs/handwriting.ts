import type { PDFAnnotationStroke } from "./api";
import { clampNorm, generateStrokeId, TOOL_DEFAULTS } from "./annotations";

// In sync with MaxAnnotationNoteLen in internal/pdfs/annotations.go.
export const MAX_NOTE_LENGTH = 256;

export function supportsNoteText(text: string): boolean {
  return !!text.trim() && !text.includes("\0") && Array.from(text).length <= MAX_NOTE_LENGTH;
}

export function makeNoteStroke({ id, tool, color, text, u, v }: {
  id?: string;
  tool: "pen" | "pencil";
  color: string;
  text: string;
  u: number;
  v: number;
}): PDFAnnotationStroke {
  const anchor = [clampNorm(u), clampNorm(v)];
  return {
    id: id ?? generateStrokeId(),
    tool,
    color,
    width: tool === "pen" ? 0.0015 : 0.00125,
    opacity: TOOL_DEFAULTS[tool].opacity,
    note: text,
    // The existing transport requires a two-point path. A zero-length
    // segment is harmless to older clients which cannot display lettering.
    points: [anchor, anchor],
  };
}
