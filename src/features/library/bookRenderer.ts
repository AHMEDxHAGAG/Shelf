import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { BookPlacement } from "./layout";

const MAX_INSTANCES = 2048;
const SWING_HOVER_TARGET = 0.92;
const SWING_FOCUS_TARGET = 1.0;
const DISPLAY_YAW_RAD = THREE.MathUtils.degToRad(78);
const ROW_COVER_HEIGHT = 320;
const SWING_YAW_RAD = THREE.MathUtils.degToRad(66);
const SWING_TILT_X_RAD = THREE.MathUtils.degToRad(3.2);
const SWING_LIFT_M = 0.016;
const SPINE_LABEL_WIDTH = 160;
const SPINE_LABEL_HEIGHT = 896;
const COVER_CANVAS_HEIGHT = 1024;
const MAX_SPINE_TEXTURES = 96;

function coverCanvasDims(placement: BookPlacement, height: number): { width: number; height: number } {
  const aspect = Math.max(0.55, Math.min(0.85, placement.depth / Math.max(0.05, placement.height)));
  return {
    width: Math.round(height * aspect),
    height,
  };
}

interface SpineOverlay {
  bookId: string;
  labelKey: string;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  texture: THREE.CanvasTexture;
}

function configureCrispTexture(texture: THREE.Texture, anisotropy: number) {
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.max(1, Math.min(16, anisotropy));
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(" ");
        let trimmed = rest;
        while (trimmed.length > 3 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(trimmed === rest ? trimmed : `${trimmed.trimEnd()}…`);
        return lines;
      }
    }
  }
  if (current) {
    let trimmed = current;
    while (trimmed.length > 3 && ctx.measureText(trimmed).width > maxWidth) {
      trimmed = trimmed.slice(0, -1);
    }
    lines.push(trimmed === current ? trimmed : `${trimmed.trimEnd()}…`);
  }
  return lines;
}

export function createTypographicCoverTexture(
  placement: BookPlacement,
  anisotropy: number,
  height = COVER_CANVAS_HEIGHT,
): THREE.CanvasTexture {
  const { width: canvasW, height: canvasH } = coverCanvasDims(placement, COVER_CANVAS_HEIGHT);
  const size = coverCanvasDims(placement, height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(size.width / canvasW, size.height / canvasH);
    // Rich woven bookcloth base with subtle spine-hinge crease on left edge
    ctx.fillStyle = placement.cloth;
    ctx.fillRect(0, 0, canvasW, canvasH);

    const hinge = ctx.createLinearGradient(0, 0, canvasW, 0);
    hinge.addColorStop(0, "rgba(0,0,0,0.42)");
    hinge.addColorStop(0.05, "rgba(255,255,255,0.12)");
    hinge.addColorStop(0.08, "rgba(0,0,0,0.22)");
    hinge.addColorStop(0.11, "rgba(255,255,255,0.06)");
    hinge.addColorStop(0.18, "rgba(0,0,0,0)");
    hinge.addColorStop(0.94, "rgba(0,0,0,0)");
    hinge.addColorStop(1, "rgba(0,0,0,0.24)");
    ctx.fillStyle = hinge;
    ctx.fillRect(0, 0, canvasW, canvasH);

    const vignette = ctx.createRadialGradient(
      canvasW * 0.54,
      canvasH * 0.44,
      64,
      canvasW * 0.54,
      canvasH * 0.5,
      canvasH * 0.72,
    );
    vignette.addColorStop(0, "rgba(255,250,240,0.07)");
    vignette.addColorStop(1, "rgba(0,0,0,0.28)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Editorial double-rule brass border
    const leftPad = Math.round(canvasW * 0.11);
    const rightPad = Math.round(canvasW * 0.07);
    const topPad = 48;
    const bottomPad = 48;
    const frameW = canvasW - leftPad - rightPad;
    const frameH = canvasH - topPad - bottomPad;

    ctx.strokeStyle = placement.foil;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 3;
    ctx.strokeRect(leftPad, topPad, frameW, frameH);
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(leftPad + 14, topPad + 14, frameW - 28, frameH - 28);
    ctx.globalAlpha = 1;

    // Centered serif title + foil rule + author
    const centerX = leftPad + frameW * 0.5;
    const maxTextWidth = frameW - 72;
    const rawTitle = placement.card.title.trim() || "Untitled";
    ctx.fillStyle = placement.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    let fontSize = 62;
    ctx.font = `700 ${fontSize}px Georgia, "Times New Roman", serif`;
    let titleLines = wrapCanvasText(ctx, rawTitle, maxTextWidth, 4);
    if (titleLines.length >= 4 || rawTitle.length > 34) {
      fontSize = 48;
      ctx.font = `700 ${fontSize}px Georgia, "Times New Roman", serif`;
      titleLines = wrapCanvasText(ctx, rawTitle, maxTextWidth, 5);
    }

    const lineHeight = fontSize * 1.24;
    const blockStartY = canvasH * 0.38 - ((titleLines.length - 1) * lineHeight) / 2;
    titleLines.forEach((line, i) => {
      ctx.fillText(line, centerX, blockStartY + i * lineHeight);
    });

    const dividerY = blockStartY + titleLines.length * lineHeight + 32;
    ctx.fillStyle = placement.foil;
    ctx.globalAlpha = 0.78;
    ctx.fillRect(centerX - 48, dividerY, 96, 3);
    ctx.globalAlpha = 1;

    const rawAuthor = placement.card.author?.trim() ?? "";
    if (rawAuthor) {
      ctx.fillStyle = placement.ink;
      ctx.globalAlpha = 0.88;
      ctx.font = '600 28px system-ui, -apple-system, sans-serif';
      const authorLines = wrapCanvasText(ctx, rawAuthor, maxTextWidth, 2);
      authorLines.forEach((line, i) => {
        ctx.fillText(line, centerX, dividerY + 52 + i * 38);
      });
      ctx.globalAlpha = 1;
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  configureCrispTexture(texture, anisotropy);
  return texture;
}

function createHardcoverArtTexture(
  image: HTMLImageElement,
  placement: BookPlacement,
  anisotropy: number,
  height = COVER_CANVAS_HEIGHT,
): THREE.CanvasTexture | null {
  const natW = image.naturalWidth || image.width;
  const natH = image.naturalHeight || image.height;
  if (!natW || !natH) return null;
  const { width: canvasW, height: canvasH } = coverCanvasDims(placement, height);
  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = placement.cloth;
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Aspect-preserving object-fit: cover crop matching the exact physical book board aspect
  const targetRatio = canvasW / canvasH;
  const srcRatio = natW / natH;
  let sx = 0;
  let sy = 0;
  let sw = natW;
  let sh = natH;
  if (srcRatio > targetRatio) {
    sw = natH * targetRatio;
    sx = (natW - sw) * 0.5;
  } else {
    sh = natW / targetRatio;
    sy = (natH - sh) * 0.5;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvasW, canvasH);

  // Subtle physical hardcover spine-hinge groove & soft edge vignette
  const hinge = ctx.createLinearGradient(0, 0, canvasW, 0);
  hinge.addColorStop(0, "rgba(0,0,0,0.34)");
  hinge.addColorStop(0.035, "rgba(255,255,255,0.12)");
  hinge.addColorStop(0.06, "rgba(0,0,0,0.20)");
  hinge.addColorStop(0.085, "rgba(255,255,255,0.06)");
  hinge.addColorStop(0.14, "rgba(0,0,0,0)");
  hinge.addColorStop(0.95, "rgba(0,0,0,0)");
  hinge.addColorStop(1, "rgba(0,0,0,0.16)");
  ctx.fillStyle = hinge;
  ctx.fillRect(0, 0, canvasW, canvasH);

  try {
    // Verify canvas is not CORS-tainted before turning it into a WebGL texture
    ctx.getImageData(0, 0, 1, 1);
  } catch {
    return null;
  }

  const texture = new THREE.CanvasTexture(canvas);
  configureCrispTexture(texture, anisotropy);
  return texture;
}

function createSpineLabelTexture(placement: BookPlacement, anisotropy: number): THREE.CanvasTexture {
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
    ctx.fillRect(10, 30, SPINE_LABEL_WIDTH - 20, 5);
    ctx.fillRect(10, 44, SPINE_LABEL_WIDTH - 20, 3);
    ctx.fillRect(10, SPINE_LABEL_HEIGHT - 47, SPINE_LABEL_WIDTH - 20, 3);
    ctx.fillRect(10, SPINE_LABEL_HEIGHT - 35, SPINE_LABEL_WIDTH - 20, 5);
    ctx.globalAlpha = 1;

    // Vertical spine title (handles Latin, Arabic/RTL, and long titles via clipping)
    ctx.save();
    ctx.translate(SPINE_LABEL_WIDTH * 0.5, SPINE_LABEL_HEIGHT * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = placement.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const maxTextWidth = SPINE_LABEL_HEIGHT - 134;
    const rawTitle = placement.card.title.trim() || "Untitled";
    let displayTitle = rawTitle;
    ctx.font = '700 54px Georgia, "Times New Roman", serif';
    if (ctx.measureText(displayTitle).width > maxTextWidth) {
      ctx.font = '700 44px Georgia, "Times New Roman", serif';
    }
    while (displayTitle.length > 4 && ctx.measureText(`${displayTitle}…`).width > maxTextWidth) {
      displayTitle = displayTitle.slice(0, -1);
    }
    if (displayTitle !== rawTitle) {
      displayTitle = `${displayTitle.trimEnd()}…`;
    }
    ctx.fillText(displayTitle, 0, -20);

    const rawAuthor = placement.card.author?.trim() ?? "";
    if (rawAuthor) {
      ctx.font = '600 34px system-ui, -apple-system, sans-serif';
      ctx.globalAlpha = 1;
      let authorLine = rawAuthor;
      while (authorLine.length > 3 && ctx.measureText(`${authorLine}…`).width > maxTextWidth) {
        authorLine = authorLine.slice(0, -1);
      }
      if (authorLine !== rawAuthor) authorLine = `${authorLine.trimEnd()}…`;
      ctx.fillText(authorLine, 0, 30);
    }
    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  configureCrispTexture(texture, anisotropy);
  return texture;
}

export function loadBookCover(
  placement: BookPlacement,
  anisotropy: number,
  height: number,
  isCurrent: () => boolean,
  apply: (texture: THREE.Texture) => void,
) {
  const url = placement.card.cover?.public_url;
  if (!url || typeof Image === "undefined") return;
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    if (!isCurrent()) return;
    const texture = createHardcoverArtTexture(image, placement, anisotropy, height);
    if (texture) apply(texture);
  };
  image.src = url;
}

function rowKey(p: BookPlacement) {
  const { section, bayId, rowId } = p.address;
  return JSON.stringify([section, bayId, rowId]);
}

function rowEndsByKey(placements: readonly BookPlacement[]) {
  const rows = new Map<string, BookPlacement>();
  for (const placement of placements) {
    const key = rowKey(placement);
    const existing = rows.get(key);
    if (!existing || placement.address.slotIndex > existing.address.slotIndex) rows.set(key, placement);
  }
  return rows;
}

export function getRowEndBookIds(placements: readonly BookPlacement[]) {
  return new Set([...rowEndsByKey(placements).values()].map(p => p.bookId));
}

function displayWidth(p: BookPlacement) {
  return p.depth * Math.sin(DISPLAY_YAW_RAD) + p.thickness * Math.cos(DISPLAY_YAW_RAD);
}

// On a packed shelf, narrow the spines just enough to fit a display copy.
// Keep the catalog addresses unchanged and use the same geometry for picking.
function fitDisplayCopies(placements: BookPlacement[]) {
  const ends = rowEndsByKey(placements);
  const spacing = new Map<string, { origin: number; ratio: number }>();
  for (const p of placements) {
    if (p.address.slotIndex !== 0 || p.remainingWidth === undefined) continue;
    const key = rowKey(p);
    const last = ends.get(key)!;
    if (last.remainingWidth === undefined || !last.address.slotIndex) continue;
    const span = p.remainingWidth - last.remainingWidth;
    const usable = p.remainingWidth - displayWidth(last) - 0.008;
    if (span > usable && usable > 0) spacing.set(key, { origin: p.remainingWidth, ratio: usable / span });
  }
  if (!spacing.size) return placements;
  return placements.map(p => {
    const fit = spacing.get(rowKey(p));
    if (!fit || p.remainingWidth === undefined) return p;
    const inset = (fit.origin - p.remainingWidth) * (1 - fit.ratio);
    const [x, y, z] = p.center;
    const [dx, , dz] = p.runDir;
    return {
      ...p,
      center: [x - dx * inset, y, z - dz * inset] as BookPlacement["center"],
      thickness: p.thickness * fit.ratio,
    };
  });
}

type CoverMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;

/** Renders instanced spines and separate artwork for row ends and book previews. */
export class LibraryBookRenderer {
  readonly group = new THREE.Group();

  private readonly bodyGeo: THREE.BufferGeometry;
  private readonly pulls = new Map<string, number>();
  private readonly coverMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0x261d14,
    emissiveIntensity: 0.16,
    roughness: 0.42,
    metalness: 0.03,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly cover = new THREE.Mesh(new THREE.PlaneGeometry(), this.coverMat);
  private coverKey?: string;
  private rowEnds = new Set<string>();
  private readonly rowCovers = new Map<string, { key: string; mesh: CoverMesh }>();
  private coverRequestId = 0;
  private maxAnisotropy = 4;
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
  private readonly tempEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly tempQuat = new THREE.Quaternion();
  private readonly coverRotQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    Math.PI / 2,
  );
  private readonly tempOffset = new THREE.Vector3();
  private readonly dimColor = new THREE.Color("#2a221b");

  onChange?: () => void;

  constructor() {
    this.group.name = "LiveCatalogBooks";

    const boards = [-.455,.455].map(x => new RoundedBoxGeometry(.09,1,1,1,.022).translate(x,0,0));
    const binding = new RoundedBoxGeometry(1,1,.08,1,.038).translate(0,0,.46);
    this.bodyGeo = mergeGeometries([...boards,binding])!;
    for (const part of [...boards,binding]) part.dispose();
    this.cover.visible = false;
    this.group.add(this.cover);
    this.pagesGeo = new THREE.BoxGeometry(0.83, 0.95, 0.895);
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

  setMaxAnisotropy(maxAnisotropy: number) {
    const next = Math.max(1, Math.min(16, Math.floor(maxAnisotropy) || 1));
    if (this.maxAnisotropy === next) return;
    this.maxAnisotropy = next;
    if (this.coverMat.map) {
      this.coverMat.map.anisotropy = next;
      this.coverMat.map.needsUpdate = true;
    }
    for (const overlay of this.spineOverlays.values()) {
      overlay.texture.anisotropy = next;
      overlay.texture.needsUpdate = true;
    }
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
    this.placements = fitDisplayCopies(placements.slice(0, MAX_INSTANCES));
    this.matchingIds = matchingIds;
    this.indexByBookId.clear();
    for (let i = 0; i < this.placements.length; i += 1) {
      this.indexByBookId.set(this.placements[i]!.bookId, i);
    }
    this.rowEnds = getRowEndBookIds(this.placements);
    this.syncRowCovers();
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
      if (!this.pulls.has(id)) this.pulls.set(id, 0);
    }
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.pagesMesh.instanceMatrix.needsUpdate = true;
    this.bandMesh.instanceMatrix.needsUpdate = true;
    this.updateHighlightRim();
    if (bayChanged || hoverChanged || focusChanged) {
      this.syncSpineOverlays();
    }
  }

  animate(dt: number, reduced: boolean) {
    let changed = false;
    for (const [id, progress] of this.pulls) {
      const idx = this.indexByBookId.get(id);
      if (idx === undefined) { this.pulls.delete(id); continue; }
      const target = id === this.focusedBookId ? SWING_FOCUS_TARGET : id === this.hoveredBookId ? SWING_HOVER_TARGET : 0;
      if (progress === target) {
        if (target === 0) this.pulls.delete(id);
        continue;
      }
      const value = THREE.MathUtils.damp(progress, target, 12, dt);
      this.pulls.set(id, reduced || Math.abs(value - target) < 0.001 ? target : value);
      this.updateSingleInstance(idx);
      changed = true;
    }
    if (changed) {
      this.bodyMesh.instanceMatrix.needsUpdate = true;
      this.pagesMesh.instanceMatrix.needsUpdate = true;
      this.bandMesh.instanceMatrix.needsUpdate = true;
      this.bodyMesh.boundingSphere = null;
      this.updateHighlightRim();
    }
    return changed;
  }

  private getSwingProgress(bookId: string) {
    return this.pulls.get(bookId) ?? 0;
  }

  private computeBookTransform(p: BookPlacement, t: number) {
    const clamped = THREE.MathUtils.clamp(t, 0, 1);
    const pullFrac = THREE.MathUtils.smoothstep(Math.min(1, clamped * 1.5), 0, 1);
    const swingFrac = THREE.MathUtils.smoothstep(clamped, 0.22, 1);
    const [cx, cy, cz] = p.center;
    const [nx, ny, nz] = p.frontNormal;
    let forward = (p.depth * 0.96 + 0.055) * pullFrac;
    let shift = (p.address.slotIndex === 0 ? 0.068 : p.address.slotIndex === 1 ? 0.036 : 0.018) * swingFrac;
    let yaw = SWING_YAW_RAD * swingFrac;
    if (this.rowEnds.has(p.bookId)) {
      // Rest the display copy on the board with its spine next to the last
      // upright book. Only pull it into the aisle when it is being inspected.
      const halfDepth = (p.depth * Math.cos(DISPLAY_YAW_RAD) + p.thickness * Math.sin(DISPLAY_YAW_RAD)) / 2;
      shift = Math.max(0, (displayWidth(p) - p.thickness) / 2 + 0.005);
      forward = THREE.MathUtils.lerp(p.depth / 2 - halfDepth, p.depth + 0.065, pullFrac);
      yaw = DISPLAY_YAW_RAD + 0.12 * swingFrac;
    }
    const px = cx + nx * forward + nz * shift;
    const py = cy + ny * forward + SWING_LIFT_M * pullFrac;
    const pz = cz + nz * forward - nx * shift;
    this.tempEuler.set(SWING_TILT_X_RAD * swingFrac, p.yaw - yaw, 0, "YXZ");
    this.tempQuat.setFromEuler(this.tempEuler);
    return { px, py, pz, quat: this.tempQuat };
  }

  private updateSingleInstance(idx: number) {
    const p = this.placements[idx];
    if (!p) return;
    const t = this.getSwingProgress(p.bookId);
    const { px, py, pz, quat } = this.computeBookTransform(p, t);

    // Book body
    this.dummy.position.set(px, py, pz);
    this.dummy.quaternion.copy(quat);
    this.dummy.scale.set(p.thickness, p.height, p.depth);
    this.dummy.updateMatrix();
    this.bodyMesh.setMatrixAt(idx, this.dummy.matrix);

    // Cream page block recessed slightly inside covers
    this.tempOffset.set(0, 0, -p.depth * 0.027).applyQuaternion(quat);
    this.dummy.position.set(px + this.tempOffset.x, py + this.tempOffset.y, pz + this.tempOffset.z);
    this.dummy.quaternion.copy(quat);
    this.dummy.scale.set(p.thickness, p.height, p.depth);
    this.dummy.updateMatrix();
    this.pagesMesh.setMatrixAt(idx, this.dummy.matrix);

    // Subtle brass spine band near upper third
    this.tempOffset.set(0, p.height * 0.28, p.depth * 0.48).applyQuaternion(quat);
    this.dummy.position.set(px + this.tempOffset.x, py + this.tempOffset.y, pz + this.tempOffset.z);
    this.dummy.quaternion.copy(quat);
    this.dummy.scale.set(p.thickness, p.height * 0.38, p.depth * 0.88);
    this.dummy.updateMatrix();
    this.bandMesh.setMatrixAt(idx, this.dummy.matrix);

    // Color with gentle dimming for non-matching books when filters are active
    this.tempColor.set(p.cloth);
    if (this.matchingIds !== null && !this.matchingIds.has(p.bookId)) {
      this.tempColor.lerp(this.dimColor, 0.72);
    }
    this.bodyMesh.setColorAt(idx, this.tempColor);

    const rowCover = this.rowCovers.get(p.bookId);
    if (rowCover) this.positionCover(rowCover.mesh, p, px, py, pz, quat);

    // Keep close-up spine overlay locked to the swinging volume
    const overlay = this.spineOverlays.get(p.bookId);
    if (overlay) {
      this.tempOffset.set(0, 0, p.depth * 0.5 + 0.0018).applyQuaternion(quat);
      overlay.mesh.position.set(
        px + this.tempOffset.x,
        py + this.tempOffset.y,
        pz + this.tempOffset.z,
      );
      overlay.mesh.quaternion.copy(quat);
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
    this.cover.visible = false;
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
    const t = this.getSwingProgress(p.bookId);
    const { px, py, pz, quat } = this.computeBookTransform(p, t);

    this.highlightBox.visible = t < 0.2 && !this.rowEnds.has(activeId);
    this.tempOffset.set(0, p.height * 0.49, p.depth * 0.5 + 0.004).applyQuaternion(quat);
    this.highlightBox.position.set(
      px + this.tempOffset.x,
      py + this.tempOffset.y,
      pz + this.tempOffset.z,
    );
    this.highlightBox.quaternion.copy(quat);
    this.highlightBox.scale.set(p.thickness, 0.004, 0.005);

    if (this.rowCovers.has(activeId)) return;

    const coverKey = this.artworkKey(p);
    if (coverKey !== this.coverKey) {
      this.coverKey = coverKey;
      const request = ++this.coverRequestId;
      this.paintCover(this.cover, p, COVER_CANVAS_HEIGHT, () => this.coverRequestId === request);
    }
    this.cover.visible = true;
    this.positionCover(this.cover, p, px, py, pz, quat);
  }

  private artworkKey(p: BookPlacement) {
    return JSON.stringify([p.bookId, p.card.cover?.public_url, p.card.title, p.card.author, p.cloth, p.foil, p.ink]);
  }

  private paintCover(mesh: CoverMesh, p: BookPlacement, height: number, isCurrent: () => boolean) {
    const material = mesh.material;
    const replace = (map: THREE.Texture) => {
      material.map?.dispose();
      material.map = map;
      material.needsUpdate = true;
      this.onChange?.();
    };
    replace(createTypographicCoverTexture(p, this.maxAnisotropy, height));
    loadBookCover(p, this.maxAnisotropy, height, isCurrent, replace);
  }

  private syncRowCovers() {
    for (const [id, entry] of this.rowCovers) {
      const p = this.getPlacement(id);
      if (p && this.rowEnds.has(id) && entry.key === this.artworkKey(p)) continue;
      this.group.remove(entry.mesh);
      entry.mesh.material.map?.dispose();
      entry.mesh.material.dispose();
      this.rowCovers.delete(id);
    }
    for (const id of this.rowEnds) {
      const p = this.getPlacement(id);
      if (!p) continue;
      let entry = this.rowCovers.get(id);
      if (!entry) {
        const mesh = new THREE.Mesh(this.cover.geometry, this.coverMat.clone());
        mesh.name = `RowEndCover_${id}`;
        mesh.material.map = null;
        entry = { key: this.artworkKey(p), mesh };
        this.rowCovers.set(id, entry);
        this.group.add(mesh);
        this.paintCover(mesh, p, ROW_COVER_HEIGHT, () => this.rowCovers.get(id)?.mesh === mesh);
      }
      entry.mesh.material.color.set(this.matchingIds && !this.matchingIds.has(id) ? 0x908478 : 0xffffff);
    }
  }

  private positionCover(mesh: CoverMesh, p: BookPlacement, px: number, py: number, pz: number, quat: THREE.Quaternion) {
    mesh.receiveShadow = true;
    this.tempOffset.set(p.thickness * 0.5 + 0.0008, 0, 0).applyQuaternion(quat);
    mesh.position.set(
      px + this.tempOffset.x,
      py + this.tempOffset.y,
      pz + this.tempOffset.z,
    );
    mesh.quaternion.copy(quat).multiply(this.coverRotQuat);
    mesh.scale.set(p.depth * 0.992, p.height * 0.994, 1);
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
        const texture = createSpineLabelTexture(p, this.maxAnisotropy);
        overlay.texture.dispose();
        overlay.texture = texture;
        overlay.labelKey = labelKey;
        overlay.material.map = texture;
        overlay.material.needsUpdate = true;
      }
      if (!overlay) {
        const texture = createSpineLabelTexture(p, this.maxAnisotropy);
        const material = new THREE.MeshStandardMaterial({
          map: texture,
          roughness: 0.56,
          metalness: 0.06,
          toneMapped: true,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const mesh = new THREE.Mesh(this.spinePlaneGeo, material);
        mesh.name = `SpineLabel_${bookId}`;
        mesh.receiveShadow = true;
        mesh.scale.set(p.thickness * 0.96, p.height * 0.97, 1);
        this.group.add(mesh);
        overlay = { bookId, labelKey, mesh, material, texture };
        this.spineOverlays.set(bookId, overlay);
      }
      const t = this.getSwingProgress(p.bookId);
      const { px, py, pz, quat } = this.computeBookTransform(p, t);
      this.tempOffset.set(0, 0, p.depth * 0.5 + 0.0018).applyQuaternion(quat);
      overlay.mesh.position.set(
        px + this.tempOffset.x,
        py + this.tempOffset.y,
        pz + this.tempOffset.z,
      );
      overlay.mesh.quaternion.copy(quat);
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
    const { px, py, pz, quat } = this.computeBookTransform(p, this.getSwingProgress(bookId));
    const origin = new THREE.Vector3(px, py, pz);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const corner = new THREE.Vector3();

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          corner.set(sx * hw, sy * hh, sz * hd).applyQuaternion(quat).add(origin).project(camera);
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
    this.rowEnds.clear();
    this.syncRowCovers();
    this.coverKey = undefined;
    this.coverRequestId += 1;
    this.coverMat.map?.dispose();
    this.coverMat.dispose();
    this.cover.geometry.dispose();
    this.bodyMesh.dispose();
    this.pagesMesh.dispose();
    this.bandMesh.dispose();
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
