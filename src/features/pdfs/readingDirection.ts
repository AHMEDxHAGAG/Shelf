export type ReadingDirection = "ltr" | "rtl";

/** Physical horizontal motion -> the reader's canonical LTR book coordinates. */
export function readingSign(direction: ReadingDirection): 1 | -1 {
  return direction === "rtl" ? -1 : 1;
}

/** Undo back-face and RTL reflection, returning original PDF coordinates. */
export function pageUvToDocument(u: number, v: number, front: boolean, direction: ReadingDirection) {
  const faceU = front ? u : 1 - u;
  return { u: direction === "rtl" ? 1 - faceU : faceU, v: 1 - v };
}
