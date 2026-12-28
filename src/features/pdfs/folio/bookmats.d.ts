  export function fitPages(paper: import("./papermaps").PaperMaps): void;
  export const END_TINT: import("three").Color;
  export const END_OF_SKIN: import("three").Color;
  export const lightUniforms: {
    dusk: { value: number };
    eye: { value: import("three").Vector3 };
    toWorld: { value: import("three").Matrix3 };
    [key: string]: { value: unknown };
  };
  export function edgesPicture(aniso: number, onLoad?: () => void): import("three").Texture;
  export function openBookMaterials(map: import("three").Texture): Record<string, import("three").ShaderMaterial>;
  export function dressOpenBook(
    mats: Record<string, import("three").ShaderMaterial>,
    opts: { cloth: string; maps: unknown; paper: unknown; book: unknown },
  ): void;
