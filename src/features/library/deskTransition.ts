import { createContext, type ReactNode } from "react";
import type { components } from "@/api/generated/schema";
import type { useRoomAudio } from "./roomAudio";
import type { PersonalMusicController } from "./usePersonalMusic";
import type { PresenceEntry } from "./useRoomPresence";
import type { Texture, WebGLRenderer } from "three";

// Only the local PDF view borrows this renderer. The room owns its lifetime.
export interface DeskSurface {
  renderer: WebGLRenderer;
  backdrop: Texture;
  restore(): void;
}

// false waits for the camera, true allows standalone / no-WebGL fallback.
export const DeskControls = createContext<ReactNode>(null);
export interface ReaderDesk {
  audio: ReturnType<typeof useRoomAudio>;
  music?: PersonalMusicController;
  ambience?: { playing: boolean; toggle: () => void };
  canJoin: boolean;
  userId: string;
  roster: PresenceEntry[];
  members: Readonly<Record<string, components["schemas"]["Member"]>>;
  books: readonly components["schemas"]["Card"][];
  switchBook: (id: string) => void;
  opening: boolean;
  finishSwitch: () => void;
}
export const ReaderDeskContext = createContext<ReaderDesk | null>(null);
export const DeskReadyContext = createContext<boolean | DeskSurface>(true);
