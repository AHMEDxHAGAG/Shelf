// Header-layout fixture: isolate the real React chrome from PDF/GPU rendering.
export const DEFAULT_TILT_DEG = 0;
export const FOLIO_CLOTH_SWATCHES = [{ hex: "#5c1f22", label: "Morocco red" }];
export const FOLIO_VIEW_ANGLES = [
  { label: "Overhead", tiltDeg: 0 },
  { label: "Balanced", tiltDeg: 11 },
  { label: "Classic", tiltDeg: 22 },
];
export const pickDefaultCloth = () => "#5c1f22";
export function createFolioBookView() {
  const noop = () => {};
  return { setDocument: noop, setAnnotations: noop, setBookmarks: noop, setLighting: noop, setAppearance: noop, setTool: noop, setSelection: noop, setZoom: noop, goToPage: noop, turnBy: noop, resize: noop, resetView: noop, dispose: noop };
}
