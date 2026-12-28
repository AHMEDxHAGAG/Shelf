import type { DrawingTool } from "./annotations";

export const TOOL_DEFAULTS: Record<DrawingTool, { color: string; width: number; opacity: number }> = {
  pen: { color: "#1d4ed8", width: 0.0035, opacity: 0.95 },
  pencil: { color: "#334155", width: 0.0028, opacity: 0.68 },
  highlighter: { color: "#fde047", width: 0.028, opacity: 0.36 },
};

export const INK_COLORS = [
  { label: "Blue", value: "#1d4ed8" },
  { label: "Ink", value: "#1e293b" },
  { label: "Crimson", value: "#dc2626" },
  { label: "Forest", value: "#15803d" },
  { label: "Yellow", value: "#fde047" },
  { label: "Mint", value: "#86efac" },
] as const;
