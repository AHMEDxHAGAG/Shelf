declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

export const EXCALIDRAW_ASSET_PATH = "/excalidraw/";

// Must run before @excalidraw/excalidraw initializes its lazy FontFace registry,
// otherwise every font falls back to https://esm.sh and violates font-src CSP.
export function ensureExcalidrawAssetPath(): void {
  if (typeof window !== "undefined" && !window.EXCALIDRAW_ASSET_PATH) {
    window.EXCALIDRAW_ASSET_PATH = EXCALIDRAW_ASSET_PATH;
  }
}

ensureExcalidrawAssetPath();
