import * as THREE from "three";
import type { BookPlacement } from "./layout";

const MAX_INSTANCES = 2048;
const PULL_OUT_HOVER = 0.026;
const PULL_OUT_FOCUS = 0.042;
const SPINE_LABEL_WIDTH = 96;
const SPINE_LABEL_HEIGHT = 384;
const MAX_SPINE_TEXTURES = 64;

interface SpineOverlay {
  bookId: string;
  labelKey: string;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  texture: THREE.CanvasTexture;
}

function createSpineLabelTexture(placement: BookPlacement): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = SPINE_LABEL_WIDTH;
  canvas.height = SPINE_LABEL_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Rich cloth base with subtle vertical hinge shading
    const grad = ctx.createLinearGradient(0, 0, SPINE_LABEL_WIDTH, 0);
    grad.addColorStop(0, "rgba(0,0,0,0.34)");
    grad.addColorStop(0.14, "rgba(0,0,0,0.06)");
    grad.addColorStop(0.5, "rgba(255,255,255,0.05)");
    grad.addColorStop(0.86, "rgba(0,0,0,0.08)");
    grad.addColorStop(1, "rgba(0,0,0,0.36)");

    ctx.fillStyle = placement.cloth;
    ctx.fillRect(0, 0, SPINE_LABEL_WIDTH, SPINE_LABEL_HEIGHT);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, SPINE_LABEL_WIDTH, SPINE_LABEL_HEIGHT);

    // Restrained brass spine bands top & bottom
    ctx.fillStyle = placement.foil;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(8, 22, SPINE_LABEL_WIDTH - 16, 4);
    ctx.fillRect(8, 32, SPINE_LABEL_WIDTH - 16, 2);
    ctx.fillRect(8, SPINE_LABEL_HEIGHT - 34, SPINE_LABEL_WIDTH - 16, 2);
    ctx.fillRect(8, SPINE_LABEL_HEIGHT - 24, SPINE_LABEL_WIDTH - 16, 4);
    ctx.globalAlpha = 1;

    // Vertical spine title (handles Latin, Arabic/RTL, and long titles via clipping)
    ctx.save();
    ctx.translate(SPINE_LABEL_WIDTH * 0.5, SPINE_LABEL_HEIGHT * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = placement.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const maxTextWidth = SPINE_LABEL_HEIGHT - 96;
    const rawTitle = placement.card.title.trim() || "Untitled";
    let displayTitle = rawTitle;
    ctx.font = '600 22px Georgia, "Times New Roman", serif';
    if (ctx.measureText(displayTitle).width > maxTextWidth) {
      ctx.font = '600 18px Georgia, "Times New Roman", serif';
    }
    while (displayTitle.length > 4 && ctx.measureText(`${displayTitle}…`).width > maxTextWidth) {
      displayTitle = displayTitle.slice(0, -1);
    }
    if (displayTitle !== rawTitle) {
      displayTitle = `${displayTitle.trimEnd()}…`;
    }
    ctx.fillText(displayTitle, 0, -6);

    const rawAuthor = placement.card.author?.trim() ?? "";
    if (rawAuthor) {
      ctx.font = '500 13px system-ui, -apple-system, sans-serif';
      ctx.globalAlpha = 0.8;
      let authorLine = rawAuthor;
      while (authorLine.length > 3 && ctx.measureText(`${authorLine}…`).width > maxTextWidth) {
        authorLine = authorLine.slice(0, -1);
      }
      if (authorLine !== rawAuthor) authorLine = `${authorLine.trimEnd()}…`;
      ctx.fillText(authorLine, 0, 17);
    }
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Renders real Shelf catalog volumes inside the 3D library using instanced meshes
 * (3 draw calls for up to 2,048 spines) plus lazy high-contrast spine labels on the
 * currently focused bay and a restrained brass highlight on hover/focus.
 */
export class LibraryBookRenderer {
  readonly group = new THREE.Group();

  private readonly bodyGeo: THREE.BoxGeometry;
  private readonly pagesGeo: THREE.BoxGeometry;
  private readonly bandGeo: THREE.BoxGeometry;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly pagesMat: THREE.MeshStandardMaterial;
  private readonly bandMat: THREE.MeshStandardMaterial;
  private readonly highlightMat: THREE.MeshStandardMaterial;

  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly pagesMesh: THREE.InstancedMesh;
  private readonly bandMesh: THREE.InstancedMesh;
  private readonly highlightBox: THREE.Mesh;
  private readonly spinePlaneGeo: THREE.PlaneGeometry;

  private placements: BookPlacement[] = [];
  private indexByBookId = new Map<string, number>();
  private matchingIds: ReadonlySet<string> | null = null;
  private hoveredBookId: string | null = null;
  private focusedBookId: string | null = null;
  private focusedBayId: string | null = null;

  private spineOverlays = new Map<string, SpineOverlay>();
  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private readonly dimColor = new THREE.Color("#2a221b");

  constructor() {
    this.group.name = "LiveCatalogBooks";

    this.bodyGeo = new THREE.BoxGeometry(1, 1, 1);
    this.pagesGeo = new THREE.BoxGeometry(0.84, 0.95, 0.94);
    this.bandGeo = new THREE.BoxGeometry(1.03, 0.04, 0.06);
    this.spinePlaneGeo = new THREE.PlaneGeometry(1, 1);

    this.bodyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.04,
    });
    this.pagesMat = new THREE.MeshStandardMaterial({
      color: 0xe6d5b2,
      roughness: 0.86,
      metalness: 0.0,
    });
    this.bandMat = new THREE.MeshStandardMaterial({
      color: 0xc9a054,
      roughness: 0.34,
      metalness: 0.78,
    });
    this.highlightMat = new THREE.MeshStandardMaterial({
      color: 0xdab464,
      emissive: 0x9b7428,
      emissiveIntensity: 0.55,
      roughness: 0.28,
      metalness: 0.85,
      transparent: true,
      opacity: 0.85,
    });

    this.bodyMesh = new THREE.InstancedMesh(this.bodyGeo, this.bodyMat, MAX_INSTANCES);
    this.bodyMesh.name = "CatalogBookBodies";
    this.bodyMesh.count = 0;
    this.bodyMesh.castShadow = true;
    this.bodyMesh.receiveShadow = true;
    this.bodyMesh.frustumCulled = false;

    this.pagesMesh = new THREE.InstancedMesh(this.pagesGeo, this.pagesMat, MAX_INSTANCES);
    this.pagesMesh.name = "CatalogBookPages";
    this.pagesMesh.count = 0;
    this.pagesMesh.frustumCulled = false;

    this.bandMesh = new THREE.InstancedMesh(this.bandGeo, this.bandMat, MAX_INSTANCES);
    this.bandMesh.name = "CatalogBookBands";
    this.bandMesh.count = 0;
    this.bandMesh.frustumCulled = false;

    // Thin restrained brass rim indicator placed at top/front edge of hovered or focused spine
    this.highlightBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.highlightMat);
    this.highlightBox.name = "CatalogBookBrassRim";
    this.highlightBox.visible = false;

    this.group.add(this.bodyMesh, this.pagesMesh, this.bandMesh, this.highlightBox);
  }

  get pickTarget(): THREE.InstancedMesh {
    return this.bodyMesh;
  }

  getBookIdFromInstance(instanceId: number): string | null {
    return this.placements[instanceId]?.bookId ?? null;
  }

  getPlacement(bookId: string): BookPlacement | null {
    const idx = this.indexByBookId.get(bookId);
    return idx === undefined ? null : this.placements[idx] ?? null;
  }

  setPlacements(placements: BookPlacement[], matchingIds: ReadonlySet<string> | null) {
    this.placements = placements.slice(0, MAX_INSTANCES);
    this.matchingIds = matchingIds;
    this.indexByBookId.clear();
    for (let i = 0; i < this.placements.length; i += 1) {
      this.indexByBookId.set(this.placements[i]!.bookId, i);
    }
    this.rebuildInstances();
    this.syncSpineOverlays();
  }

  setHighlightState(params: {
    hoveredBookId: string | null;
    focusedBookId: string | null;
    focusedBayId: string | null;
  }) {
    const bayChanged = this.focusedBayId !== params.focusedBayId;
    const hoverChanged = this.hoveredBookId !== params.hoveredBookId;
    const focusChanged = this.focusedBookId !== params.focusedBookId;
    if (!bayChanged && !hoverChanged && !focusChanged) return;

    const dirtyIds = new Set<string>();
    if (this.hoveredBookId) dirtyIds.add(this.hoveredBookId);
    if (this.focusedBookId) dirtyIds.add(this.focusedBookId);
    if (params.hoveredBookId) dirtyIds.add(params.hoveredBookId);
    if (params.focusedBookId) dirtyIds.add(params.focusedBookId);

    this.hoveredBookId = params.hoveredBookId;
    this.focusedBookId = params.focusedBookId;
    this.focusedBayId = params.focusedBayId;

    for (const id of dirtyIds) {
      const idx = this.indexByBookId.get(id);
      if (idx !== undefined) {
        this.updateSingleInstance(idx);
      }
    }
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.pagesMesh.instanceMatrix.needsUpdate = true;
    this.bandMesh.instanceMatrix.needsUpdate = true;
    this.updateHighlightRim();
    if (bayChanged || hoverChanged || focusChanged) {
      this.syncSpineOverlays();
    }
  }

  private getPullAmount(bookId: string): number {
    if (bookId === this.focusedBookId) return PULL_OUT_FOCUS;
    if (bookId === this.hoveredBookId) return PULL_OUT_HOVER;
    return 0;
  }

  private updateSingleInstance(idx: number) {
    const p = this.placements[idx];
    if (!p) return;
    const pull = this.getPullAmount(p.bookId);
    const [cx, cy, cz] = p.center;
    const [nx, ny, nz] = p.frontNormal;

    const px = cx + nx * pull;
    const py = cy + ny * pull;
    const pz = cz + nz * pull;

    // Book body
    this.dummy.position.set(px, py, pz);
    this.dummy.rotation.set(0, p.yaw, 0);
    this.dummy.scale.set(p.thickness, p.height, p.depth);
    this.dummy.updateMatrix();
    this.bodyMesh.setMatrixAt(idx, this.dummy.matrix);

    // Cream page block recessed slightly inside covers
    this.dummy.position.set(
      px - nx * (p.depth * 0.04),
      py + 0.002,
      pz - nz * (p.depth * 0.04),
    );
    this.dummy.scale.set(p.thickness, p.height, p.depth);
    this.dummy.updateMatrix();
    this.pagesMesh.setMatrixAt(idx, this.dummy.matrix);

    // Subtle brass spine band near upper third
    this.dummy.position.set(
      px + nx * (p.depth * 0.48),
      py + p.height * 0.28,
      pz + nz * (p.depth * 0.48),
    );
    this.dummy.scale.set(p.thickness, p.height * 0.14, p.depth * 0.12);
    this.dummy.updateMatrix();
    this.bandMesh.setMatrixAt(idx, this.dummy.matrix);

    // Color with gentle dimming for non-matching books when filters are active
    this.tempColor.set(p.cloth);
    if (this.matchingIds !== null && !this.matchingIds.has(p.bookId)) {
      this.tempColor.lerp(this.dimColor, 0.72);
    }
    this.bodyMesh.setColorAt(idx, this.tempColor);

    // Keep close-up spine overlay synced with pull-out
    const overlay = this.spineOverlays.get(p.bookId);
    if (overlay) {
      overlay.mesh.position.set(
        px + nx * (p.depth * 0.5 + 0.0018),
        py,
        pz + nz * (p.depth * 0.5 + 0.0018),
      );
    }
  }

  private rebuildInstances() {
    const count = this.placements.length;
    this.bodyMesh.count = count;
    this.pagesMesh.count = count;
    this.bandMesh.count = count;

    for (let i = 0; i < count; i += 1) {
      this.updateSingleInstance(i);
    }
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.pagesMesh.instanceMatrix.needsUpdate = true;
    this.bandMesh.instanceMatrix.needsUpdate = true;
    if (this.bodyMesh.instanceColor) {
      this.bodyMesh.instanceColor.needsUpdate = true;
    }
    this.bodyMesh.computeBoundingSphere();
    this.updateHighlightRim();
  }

  private updateHighlightRim() {
    const activeId = this.hoveredBookId ?? this.focusedBookId;
    if (!activeId) {
      this.highlightBox.visible = false;
      return;
    }
    const p = this.getPlacement(activeId);
    if (!p) {
      this.highlightBox.visible = false;
      return;
    }
    const pull = this.getPullAmount(p.bookId);
    const [cx, cy, cz] = p.center;
    const [nx, ny, nz] = p.frontNormal;
    this.highlightBox.visible = true;
    this.highlightBox.position.set(
      cx + nx * (pull + p.depth * 0.5 + 0.004),
      cy,
      cz + nz * (pull + p.depth * 0.5 + 0.004),
    );
    this.highlightBox.rotation.set(0, p.yaw, 0);
    this.highlightBox.scale.set(p.thickness + 0.008, p.height + 0.008, 0.005);
  }

  private syncSpineOverlays() {
    // Only allocate crisp title-label textures for books in the focused bay (or hovered/focused book),
    // keeping GPU texture memory tiny even for 1,700-book catalogs!
    const desired = new Set<string>();
    if (this.focusedBayId) {
      for (const p of this.placements) {
        if (p.address.bayId === this.focusedBayId && desired.size < MAX_SPINE_TEXTURES) {
          desired.add(p.bookId);
        }
      }
    }
    if (this.hoveredBookId) desired.add(this.hoveredBookId);
    if (this.focusedBookId) desired.add(this.focusedBookId);

    // Dispose overlays no longer needed
    for (const [bookId, overlay] of this.spineOverlays) {
      if (!desired.has(bookId) || !this.indexByBookId.has(bookId)) {
        this.group.remove(overlay.mesh);
        overlay.material.dispose();
        overlay.texture.dispose();
        this.spineOverlays.delete(bookId);
      }
    }

    // Create missing overlays
    for (const bookId of desired) {
      const p = this.getPlacement(bookId);
      if (!p) continue;
      const labelKey = JSON.stringify([p.card.title, p.card.author, p.cloth, p.foil, p.ink]);
      let overlay = this.spineOverlays.get(bookId);
      if (overlay && overlay.labelKey !== labelKey) {
        const texture = createSpineLabelTexture(p);
        overlay.texture.dispose();
        overlay.texture = texture;
        overlay.labelKey = labelKey;
        overlay.material.map = texture;
        overlay.material.needsUpdate = true;
      }
      if (!overlay) {
        const texture = createSpineLabelTexture(p);
        const material = new THREE.MeshStandardMaterial({
          map: texture,
          roughness: 0.58,
          metalness: 0.05,
        });
        const mesh = new THREE.Mesh(this.spinePlaneGeo, material);
        mesh.name = `SpineLabel_${bookId}`;
        mesh.scale.set(p.thickness * 0.96, p.height * 0.97, 1);
        mesh.rotation.set(0, p.yaw, 0);
        this.group.add(mesh);
        overlay = { bookId, labelKey, mesh, material, texture };
        this.spineOverlays.set(bookId, overlay);
      }
      const pull = this.getPullAmount(p.bookId);
      const [cx, cy, cz] = p.center;
      const [nx, ny, nz] = p.frontNormal;
      overlay.mesh.position.set(
        cx + nx * (pull + p.depth * 0.5 + 0.0018),
        cy,
        cz + nz * (pull + p.depth * 0.5 + 0.0018),
      );
      overlay.mesh.rotation.set(0, p.yaw, 0);
      overlay.mesh.scale.set(p.thickness * 0.96, p.height * 0.97, 1);
      overlay.material.opacity = this.matchingIds !== null && !this.matchingIds.has(bookId) ? 0.35 : 1;
      overlay.material.transparent = overlay.material.opacity < 1;
    }
  }

  /**
   * Projects a shelved book's 3D bounds to viewport CSS pixels for BookLaunchOrigin.
   */
  projectBookRect(
    bookId: string,
    camera: THREE.Camera,
    canvasRect: DOMRect,
  ): { left: number; top: number; width: number; height: number } | null {
    const p = this.getPlacement(bookId);
    if (!p || canvasRect.width <= 0 || canvasRect.height <= 0) return null;

    const hw = Math.max(p.thickness * 0.5, 0.03);
    const hh = p.height * 0.5;
    const hd = p.depth * 0.5;
    const [cx, cy, cz] = p.center;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const corner = new THREE.Vector3();

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          corner.set(cx + sx * hw, cy + sy * hh, cz + sz * hd).project(camera);
          if (corner.z < -1 || corner.z > 1) return null;
          const screenX = canvasRect.left + (corner.x * 0.5 + 0.5) * canvasRect.width;
          const screenY = canvasRect.top + (-corner.y * 0.5 + 0.5) * canvasRect.height;
          if (screenX < minX) minX = screenX;
          if (screenX > maxX) maxX = screenX;
          if (screenY < minY) minY = screenY;
          if (screenY > maxY) maxY = screenY;
        }
      }
    }

    const width = Math.max(24, maxX - minX);
    const height = Math.max(40, maxY - minY);
    if (
      maxX < canvasRect.left ||
      minX > canvasRect.right ||
      maxY < canvasRect.top ||
      minY > canvasRect.bottom
    ) {
      return null;
    }
    return {
      left: minX,
      top: minY,
      width,
      height,
    };
  }

  dispose() {
    for (const overlay of this.spineOverlays.values()) {
      this.group.remove(overlay.mesh);
      overlay.material.dispose();
      overlay.texture.dispose();
    }
    this.spineOverlays.clear();
    this.bodyGeo.dispose();
    this.pagesGeo.dispose();
    this.bandGeo.dispose();
    this.spinePlaneGeo.dispose();
    this.highlightBox.geometry.dispose();
    this.bodyMat.dispose();
    this.pagesMat.dispose();
    this.bandMat.dispose();
    this.highlightMat.dispose();
  }
}
