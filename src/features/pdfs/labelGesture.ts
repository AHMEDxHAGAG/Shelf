import type { LabelAnchor, MarkHandlers } from "./PageMarks";
import { generateStrokeId } from "./annotations";
import type { PagePoint } from "./textHighlights";

// A label has a single anchor. Waiting for release lets pinch and pointer
// cancellation take precedence without leaving a mark or opening the editor.
export function finishLabelGesture(
  handlers: MarkHandlers, start: PagePoint, end: PagePoint, aspect: number, distancePx: number, anchor: LabelAnchor,
) {
  if (start.page !== end.page) return;
  if (distancePx > 6) {
    handlers.onMoveLabel?.(start, end, aspect);
    return;
  }
  const { u, v } = start;
  handlers.onInkTap?.(start, aspect, {
    id: generateStrokeId(), tool: "pen", color: "#1e293b", width: 0.022, opacity: 1,
    label: { font: "sans", align: "left" }, points: [[u, v], [u, v]],
  }, anchor);
}
