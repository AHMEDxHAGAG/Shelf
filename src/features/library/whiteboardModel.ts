import * as THREE from "three";
import { ensureExcalidrawAssetPath } from "./excalidrawAssets";
import { roomLoader } from "./roomLoader";
import { fetchSpaceWhiteboard, type WhiteboardSnapshot } from "./whiteboardApi";
import {
  WHITEBOARD_BOARD_COLOR,
  WHITEBOARD_CANVAS_HEIGHT,
  WHITEBOARD_CANVAS_WIDTH,
  WHITEBOARD_PLACEMENT,
  clearWhiteboardState,
  drawWelcomeBoard,
  loadWhiteboardState,
  saveWhiteboardState,
} from "./whiteboardStore";

export const WHITEBOARD_GLB_URL = "/library/whiteboard.glb";

let cachedWhiteboardScene: THREE.Group | null = null;
let inflightWhiteboardScene: Promise<THREE.Group> | null = null;

function loadWhiteboardGlb(url: string): Promise<THREE.Group> {
  if (cachedWhiteboardScene) return Promise.resolve(cachedWhiteboardScene.clone(true));
  if (!inflightWhiteboardScene) {
    inflightWhiteboardScene = roomLoader()
      .loadAsync(url)
      .then((gltf) => {
        cachedWhiteboardScene = gltf.scene;
        return cachedWhiteboardScene.clone(true);
      })
      .finally(() => {
        inflightWhiteboardScene = null;
      });
  }
  return inflightWhiteboardScene.then((g) => g.clone(true));
}

export class LibraryWhiteboard {
  readonly group = new THREE.Group();
  private readonly canvas: HTMLCanvasElement;
  private readonly texture: THREE.CanvasTexture;
  private readonly surfaceMaterial: THREE.MeshStandardMaterial;
  private disposed = false;
  private loaded = false;
  private renderToken = 0;
  private lastRevision: string | null = null;

  constructor(
    anisotropy: number,
    private readonly onNeedsRender: () => void,
    private readonly onLoaded?: () => void,
  ) {
    this.group.name = "LibraryWhiteboard";
    this.group.position.set(WHITEBOARD_PLACEMENT.x, WHITEBOARD_PLACEMENT.y, WHITEBOARD_PLACEMENT.z);
    this.group.rotation.y = WHITEBOARD_PLACEMENT.yaw;
    this.group.scale.setScalar(WHITEBOARD_PLACEMENT.scale);
    this.group.userData = { pickKind: "whiteboard" };

    this.canvas = document.createElement("canvas");
    drawWelcomeBoard(this.canvas);

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = Math.min(8, Math.max(1, anisotropy));
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;

    this.surfaceMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.texture,
      emissive: 0xffffff,
      emissiveMap: this.texture,
      // Subtle ceramic readability under warm moody gallery lighting.
      emissiveIntensity: 0.22,
      roughness: 0.42,
      metalness: 0.0,
    });
  }

  async init(spaceId?: string): Promise<void> {
    if (this.loaded || this.disposed) return;
    try {
      const model = await loadWhiteboardGlb(WHITEBOARD_GLB_URL);
      if (this.disposed) return;
      model.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.userData = { ...obj.userData, pickKind: "whiteboard" };
        if (
          obj.name === "Whiteboard_Surface_Front" ||
          obj.name === "Whiteboard_Surface_Back"
        ) {
          obj.material = this.surfaceMaterial;
          obj.castShadow = false;
          obj.receiveShadow = true;
        } else {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
      this.group.add(model);
      this.loaded = true;
      this.onLoaded?.();
      this.onNeedsRender();
      if (spaceId) {
        void this.loadSpaceBoard(spaceId);
      }
    } catch {
      // Keep the library usable even if the optional whiteboard asset fails to load.
    }
  }

  /** Draws a pre-rendered Excalidraw canvas onto the 3D whiteboard surfaces. */
  updateFromCanvas(source: HTMLCanvasElement, backgroundColor = WHITEBOARD_BOARD_COLOR): void {
    if (this.disposed) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;

    this.canvas.width = WHITEBOARD_CANVAS_WIDTH;
    this.canvas.height = WHITEBOARD_CANVAS_HEIGHT;
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    if (source.width > 0 && source.height > 0) {
      const pad = 28;
      const maxW = this.canvas.width - pad * 2;
      const maxH = this.canvas.height - pad * 2;
      const scale = Math.min(maxW / source.width, maxH / source.height);
      const drawW = source.width * scale;
      const drawH = source.height * scale;
      const offsetX = (this.canvas.width - drawW) * 0.5;
      const offsetY = (this.canvas.height - drawH) * 0.5;
      ctx.drawImage(source, offsetX, offsetY, drawW, drawH);
    }

    this.texture.needsUpdate = true;
    this.onNeedsRender();
  }

  resetToWelcome(): void {
    if (this.disposed) return;
    drawWelcomeBoard(this.canvas);
    this.texture.needsUpdate = true;
    this.onNeedsRender();
  }

  private async renderElements(
    elements: readonly unknown[],
    backgroundColor: string,
    files: Record<string, unknown>,
    token: number,
  ): Promise<void> {
    const liveElements = elements.filter(
      (el) => el && typeof el === "object" && (el as { isDeleted?: boolean }).isDeleted !== true,
    );
    if (liveElements.length === 0) {
      if (!this.disposed && token === this.renderToken) this.resetToWelcome();
      return;
    }

    try {
      ensureExcalidrawAssetPath();
      const { exportToCanvas } = await import("@excalidraw/excalidraw");
      if (this.disposed || token !== this.renderToken) return;
      const rendered = await exportToCanvas({
        elements: liveElements as Parameters<typeof exportToCanvas>[0]["elements"],
        appState: {
          viewBackgroundColor: backgroundColor || WHITEBOARD_BOARD_COLOR,
          exportWithDarkMode: false,
          exportBackground: true,
        },
        files: files as Parameters<typeof exportToCanvas>[0]["files"],
        maxWidthOrHeight: WHITEBOARD_CANVAS_WIDTH,
      });
      if (this.disposed || token !== this.renderToken) return;
      this.updateFromCanvas(rendered, backgroundColor);
    } catch {
      if (!this.disposed && token === this.renderToken) this.resetToWelcome();
    }
  }

  async applySnapshot(spaceId: string, snapshot: WhiteboardSnapshot): Promise<void> {
    if (this.disposed || snapshot.unchanged) return;
    if (this.lastRevision === snapshot.revision) return;
    this.lastRevision = snapshot.revision;
    const token = ++this.renderToken;
    const activeElements = snapshot.elements
      .filter((el) => !el.is_deleted)
      .map((el) => el.data);
    if (activeElements.length === 0) {
      clearWhiteboardState(spaceId);
      this.resetToWelcome();
      return;
    }
    saveWhiteboardState(spaceId, {
      backgroundColor: snapshot.background_color || WHITEBOARD_BOARD_COLOR,
      elements: activeElements,
      files: {},
    });
    await this.renderElements(activeElements, snapshot.background_color, {}, token);
  }

  /** Renders cached state immediately, then hydrates the shared board from the server. */
  async loadSpaceBoard(spaceId: string): Promise<void> {
    this.lastRevision = null;
    const token = ++this.renderToken;
    const cached = loadWhiteboardState(spaceId);
    if (cached && cached.elements.length > 0) {
      await this.renderElements(cached.elements, cached.backgroundColor, cached.files, token);
    } else {
      this.resetToWelcome();
    }

    try {
      const remote = await fetchSpaceWhiteboard(spaceId);
      if (this.disposed || token !== this.renderToken || !remote) return;
      await this.applySnapshot(spaceId, remote);
    } catch {
      // Offline / unavailable — keep cached or welcome board visible.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.renderToken += 1;
    // Cached GLB geometries/materials stay alive across space switches.
    this.surfaceMaterial.dispose();
    this.texture.dispose();
  }
}
