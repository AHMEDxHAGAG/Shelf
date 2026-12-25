  export function bindingMaps(look: { material?: string }): { map: { value: import("three").Texture }; tile: number };
  export function bindingKind(look: { material?: string }): string;
  export function loadBindings(renderer: import("three").WebGLRenderer, ready?: () => void): Promise<void>;
