import { createContext, type ReactNode } from "react";
import type { Texture, WebGLRenderer } from "three";

// Only the local PDF view borrows this renderer. The room owns its lifetime.
export interface DeskSurface {
  renderer: WebGLRenderer;
  backdrop: Texture;
  restore(): void;
}

// false waits for the camera, true allows standalone / no-WebGL fallback.
export const DeskControls = createContext<ReactNode>(null);
export const ReaderVoiceControl = createContext<ReactNode>(null);
export const DeskReadyContext = createContext<boolean | DeskSurface>(true);
