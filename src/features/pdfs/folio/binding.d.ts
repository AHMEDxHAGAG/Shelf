export function bindingMaps(look: { material?: string }): { map: { value: import("three").Texture }; tile: number };
export function bindingKind(look: { material?: string }): string;
export function loadBindings(renderer: import("three").WebGLRenderer, ready: () => void, signal: AbortSignal): Promise<void>;
export function makeSkin(opts?: {
  color?: string | number;
  rough?: number;
  gloss?: number;
  byThePage?: boolean;
  tinted?: boolean;
}): import("three").ShaderMaterial;
