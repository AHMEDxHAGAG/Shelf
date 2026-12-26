import * as THREE from "three";
import { getInitials } from "@/ui/Avatar";

const FACE_SIZE = 256;
const MAX_CACHED_TEXTURES = 24;

// Warm, legible archival palette for initials fallback portraits (matches Shelf's library tones)
const FALLBACK_PALETTE: ReadonlyArray<{ bg: string; fg: string; ring: string }> = [
  { bg: "#265346", fg: "#faf4e8", ring: "#d4af68" },
  { bg: "#6c2e28", fg: "#faf4e8", ring: "#e0b878" },
  { bg: "#2d3c56", fg: "#faf4e8", ring: "#c8b282" },
  { bg: "#5b4827", fg: "#faf4e8", ring: "#e4c98a" },
  { bg: "#4a2c44", fg: "#faf4e8", ring: "#ddb98c" },
  { bg: "#374f38", fg: "#faf4e8", ring: "#d7bc7a" },
];

function paletteForName(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
  }
  return FALLBACK_PALETTE[Math.abs(h) % FALLBACK_PALETTE.length]!;
}

/**
 * Draw crisp initials portrait on a 256x256 canvas matching reader.glb PortraitUV orientation.
 */
function drawInitialsCanvas(displayName: string, seed: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = FACE_SIZE;
  canvas.height = FACE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const tone = paletteForName(seed || displayName);
  // Soft radial paper-toned background
  const grad = ctx.createRadialGradient(
    FACE_SIZE * 0.45,
    FACE_SIZE * 0.38,
    FACE_SIZE * 0.08,
    FACE_SIZE * 0.5,
    FACE_SIZE * 0.5,
    FACE_SIZE * 0.65,
  );
  grad.addColorStop(0, tone.bg);
  grad.addColorStop(1, "#181512");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, FACE_SIZE, FACE_SIZE);

  // Subtle brass inner framing ring
  ctx.strokeStyle = tone.ring;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(FACE_SIZE * 0.5, FACE_SIZE * 0.5, FACE_SIZE * 0.41, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // High-contrast serif initials
  const initials = getInitials(displayName || "?");
  ctx.fillStyle = tone.fg;
  ctx.font = `600 ${initials.length > 1 ? 92 : 108}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials, FACE_SIZE * 0.5, FACE_SIZE * 0.52);

  return canvas;
}

/**
 * Draw a square center-cropped member photo preserving aspect ratio.
 */
function drawCroppedPhotoCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = FACE_SIZE;
  canvas.height = FACE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (sw <= 0 || sh <= 0) return canvas;

  const side = Math.min(sw, sh);
  const sx = (sw - side) * 0.5;
  const sy = (sh - side) * 0.5;

  ctx.fillStyle = "#1b1815";
  ctx.fillRect(0, 0, FACE_SIZE, FACE_SIZE);
  ctx.drawImage(img, sx, sy, side, side, 0, 0, FACE_SIZE, FACE_SIZE);
  return canvas;
}

function makeFaceTextureFromCanvas(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // glTF 2.0 UVs use top-left origin (v=0 at top of head, v=1 at chin),
  // matching HTML canvas row 0 at top when flipY = false.
  tex.flipY = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

interface CacheEntry {
  key: string;
  texture: THREE.CanvasTexture;
  refs: number;
  lastUsed: number;
}

/**
 * Bounded LRU face texture cache keyed by account + space + member + avatar URL + displayName.
 * Always yields an immediate initials texture before the first visible frame (never the sample fox),
 * then upgrades to the real center-cropped profile picture if readable as a WebGL texture.
 */
export class MemberFaceTextureCache {
  private entries = new Map<string, CacheEntry>();
  private generation = 0;

  private buildKey(scope: string, userId: string, displayName: string, avatarUrl: string | null): string {
    return `${scope}\0${userId}\0${avatarUrl ?? ""}\0${displayName}`;
  }

  private evictIfNeeded() {
    if (this.entries.size <= MAX_CACHED_TEXTURES) return;
    const candidates = [...this.entries.values()]
      .filter((e) => e.refs <= 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of candidates) {
      if (this.entries.size <= MAX_CACHED_TEXTURES) break;
      entry.texture.dispose();
      this.entries.delete(entry.key);
    }
  }

  /**
   * Acquires a face texture synchronously (starting with crisp initials) and asynchronously
   * upgrades it in-place if a CORS-readable profile photo loads cleanly.
   */
  acquire(params: {
    scope: string;
    userId: string;
    displayName: string;
    avatarUrl: string | null;
    onTextureUpdated?: () => void;
  }): { key: string; texture: THREE.CanvasTexture; release: () => void } {
    const key = this.buildKey(params.scope, params.userId, params.displayName, params.avatarUrl);
    const existing = this.entries.get(key);
    if (existing) {
      existing.refs += 1;
      existing.lastUsed = Date.now();
      return {
        key,
        texture: existing.texture,
        release: () => this.release(key),
      };
    }

    // Immediate crisp initials fallback — never flashes sample fox.
    const initialCanvas = drawInitialsCanvas(params.displayName, params.userId);
    const texture = makeFaceTextureFromCanvas(initialCanvas);
    const entry: CacheEntry = {
      key,
      texture,
      refs: 1,
      lastUsed: Date.now(),
    };
    this.entries.set(key, entry);
    this.evictIfNeeded();

    const url = params.avatarUrl;
    if (url && (url.startsWith("/api/v1/avatars/") || url.startsWith("https://"))) {
      const reqGen = this.generation;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      img.onload = () => {
        if (this.generation !== reqGen) return;
        const live = this.entries.get(key);
        if (!live || live.texture !== texture) return;
        try {
          const cropped = drawCroppedPhotoCanvas(img);
          // Verify canvas is not tainted before handing to WebGL.
          cropped.getContext("2d")?.getImageData(0, 0, 1, 1);
          live.texture.image = cropped;
          live.texture.needsUpdate = true;
          params.onTextureUpdated?.();
        } catch {
          // Keep crisp initials fallback if cross-origin image cannot be read by WebGL.
        }
      };
      img.onerror = () => {
        // Keep initials fallback silently.
      };
      img.src = url;
    }

    return {
      key,
      texture,
      release: () => this.release(key),
    };
  }

  private release(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastUsed = Date.now();
    this.evictIfNeeded();
  }

  invalidateAll() {
    this.generation += 1;
    for (const entry of this.entries.values()) {
      entry.texture.dispose();
    }
    this.entries.clear();
  }
}
