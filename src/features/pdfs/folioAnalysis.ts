import * as THREE from "three";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { makeSkin } from "./folio/binding.js";
import { onRight } from "./folio/leaves.js";

/**
 * Folio-faithful PDF geometry & paper analysis (median aspect across interior pages,
 * scan paper tone detection, and inner gutter margin estimation) plus paper bookmark flags.
 */

const metricsCache = new WeakMap<PDFDocumentProxy, ReturnType<typeof measureBook>>();

export function sampleBookMetrics(doc: PDFDocumentProxy) {
  let metrics = metricsCache.get(doc);
  if (!metrics) {
    metrics = measureBook(doc);
    metricsCache.set(doc, metrics);
  }
  return metrics;
}

async function measureBook(
  doc: PDFDocumentProxy,
): Promise<{ aspect: number; scanTone: string | null; inner: number | null }> {
  const n = Math.max(1, doc.numPages);
  // Sample up to 7 pages across the book so an odd-sized cover page 1 never warps the book proportions.
  const shapePages =
    n < 4
      ? [1]
      : Array.from(
          new Set([0.12, 0.25, 0.38, 0.5, 0.62, 0.75, 0.88].map((k) => Math.round(1 + k * (n - 1)))),
        );
  const shapes: Array<[number, number]> = [];
  for (const p of shapePages) {
    try {
      const page = await doc.getPage(p);
      try {
        const vp = page.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0 && Number.isFinite(vp.width) && Number.isFinite(vp.height)) {
          shapes.push([vp.width, vp.height]);
        }
      } finally {
        page.cleanup();
      }
    } catch {
      // Skip unreadable sample page; keep best-effort metrics.
    }
  }
  shapes.sort((a, b) => a[0] / a[1] - b[0] / b[1]);
  const medianShape: [number, number] =
    shapes.length > 0 ? shapes[shapes.length >> 1]! : [0.72, 1];
  const aspect = Math.max(0.42, Math.min(2.2, medianShape[0] / medianShape[1]));
  return { aspect, scanTone: null, inner: null };
}

export function measureMarginTone(canvas: HTMLCanvasElement): [number, number, number] | null {
  const w = 40;
  const h = Math.max(8, Math.round((w * canvas.height) / Math.max(1, canvas.width)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const ring: Array<[number, number, number]> = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const fx = x / w;
      const fy = y / h;
      const inMargin =
        (fx > 0.05 && fx < 0.11) ||
        (fx > 0.89 && fx < 0.95) ||
        (fy > 0.04 && fy < 0.08) ||
        (fy > 0.92 && fy < 0.96);
      if (!inMargin) continue;
      const o = (y * w + x) * 4;
      ring.push([px[o] ?? 255, px[o + 1] ?? 255, px[o + 2] ?? 255]);
    }
  }
  c.width = c.height = 1;
  if (ring.length === 0) return null;
  ring.sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2]));
  const top = ring.slice(0, Math.max(1, Math.floor(ring.length * 0.5)));
  return [
    top.reduce((s, p) => s + p[0], 0) / top.length,
    top.reduce((s, p) => s + p[1], 0) / top.length,
    top.reduce((s, p) => s + p[2], 0) / top.length,
  ];
}

export function medianToneHex(samples: Array<[number, number, number]>): string | null {
  if (samples.length === 0) return null;
  const mid = Math.floor(samples.length / 2);
  const channels = ([0, 1, 2] as const).map((ch) =>
    samples
      .map((p) => p[ch])
      .sort((a, b) => a - b)[mid]!,
  );
  return `#${channels.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
}

export function measureInnerMargin(canvas: HTMLCanvasElement, right: boolean): number | null {
  const w = 160;
  const h = Math.max(40, Math.round((w * canvas.height) / Math.max(1, canvas.width)));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const R = 7;
  const y0 = Math.round(0.08 * h);
  const y1 = Math.round(0.92 * h);
  const ink = new Float32Array(w);
  const L = new Float32Array(h);
  for (let i = 0; i < w; i += 1) {
    const col = right ? i : w - 1 - i;
    for (let y = 0; y < h; y += 1) {
      const o = (y * w + col) * 4;
      L[y] = 0.3 * (px[o] ?? 255) + 0.59 * (px[o + 1] ?? 255) + 0.11 * (px[o + 2] ?? 255);
    }
    let count = 0;
    for (let y = y0; y < y1; y += 1) {
      let paper = 0;
      for (let j = Math.max(0, y - R); j <= Math.min(h - 1, y + R); j += 1) {
        if (L[j]! > paper) paper = L[j]!;
      }
      if (paper > 60 && L[y]! < 0.86 * paper) count += 1;
    }
    ink[i] = count / Math.max(1, y1 - y0);
  }
  c.width = c.height = 1;
  const at = (i: number) =>
    ((ink[Math.max(0, i - 1)] ?? 0) + (ink[i] ?? 0) + (ink[Math.min(w - 1, i + 1)] ?? 0)) / 3;
  const inside = Array.from({ length: Math.floor(w / 2) }, (_, i) => at(Math.floor(w / 4) + i)).sort(
    (a, b) => a - b,
  );
  const usual = inside[inside.length >> 1] ?? 0;
  if (usual < 0.06) return null;
  const least = 0.4 * usual;
  for (let i = 1; i < w / 3; i += 1) {
    if (at(i) > least && (at(i + 1) + at(i + 2) + at(i + 3)) / 3 > least) {
      return i / w;
    }
  }
  return 1 / 3;
}

export function computeInnerOf(samples: Array<[number, number]>): number | null {
  if (samples.length < 2) return null;
  const sides = [1, 0].map((odd) => {
    const vals = samples
      .filter(([n]) => n % 2 === odd)
      .map(([, m]) => m)
      .sort((a, b) => a - b);
    return vals.length >= 1 ? vals[vals.length >> 1]! : 1 / 3;
  });
  return Math.round(Math.min(...sides) * 1000) / 1000;
}

export function isRightPage(from: number, page: number): boolean {
  return onRight(from, page);
}

// ------------------------------------------------------------------ bookmark flags (Folio markers.js geometry)
export const BOOKMARK_FLAG = { W: 0.95, H: 1.5, STUCK: 0.5, LIFT: 0.55 };
const FLAG_TONES = ["#d3252e", "#bd1d27", "#e03a36"];
const PHI = 0.6180339887;

export interface FolioFlagItem {
  key: string;
  k: number;
  page: number;
  spread: number;
  label: string;
  tone: string;
  front: boolean;
  u: number;
}

const flagSlot = (k: number) => 0.3 + 0.58 * ((((k + 1) * PHI + 0.5) % 1 + 1) % 1);

export function buildBookmarkFlags(
  bookmarks: Array<{ page: number; label?: string }>,
  from: number,
  pages: number,
  leaves: number,
): FolioFlagItem[] {
  const seen = new Set<number>();
  const out: FolioFlagItem[] = [];
  for (const bm of bookmarks) {
    if (!Number.isFinite(bm.page) || bm.page < 1 || bm.page > pages) continue;
    const spread = Math.max(0, Math.min(leaves, Math.floor((bm.page - from + 1) / 2)));
    if (seen.has(spread)) continue;
    seen.add(spread);
    const k = spread < leaves ? spread : Math.max(0, leaves - 1);
    out.push({
      key: `b${spread}`,
      k,
      page: bm.page,
      spread,
      label: bm.label || `Page ${bm.page}`,
      tone: FLAG_TONES[0]!,
      front: spread < leaves,
      u: flagSlot(k),
    });
  }
  [...out].sort((a, b) => a.u - b.u).forEach((f, i) => {
    f.tone = FLAG_TONES[i % FLAG_TONES.length]!;
  });
  return out.sort((a, b) => a.k - b.k);
}

let cachedFlagGeo: THREE.BufferGeometry | null = null;
const cachedFlagMats = new Map<string, THREE.ShaderMaterial>();

function getFlagGeometry(): THREE.BufferGeometry {
  if (cachedFlagGeo) return cachedFlagGeo;
  const { W, H, STUCK } = BOOKMARK_FLAG;
  const R = 0.15;
  const COLS = 4;
  const ys = [-STUCK, 0, 0.3, 0.6, 0.9, 1.15];
  for (let i = 0; i <= 5; i += 1) {
    ys.push(H - R + R * Math.sin((i / 5) * (Math.PI / 2)));
  }
  const curl = (y: number) => 0.13 * Math.pow(Math.max(0, y) / H, 2.2);
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  ys.forEach((y, j) => {
    const over = Math.max(0, y - (H - R));
    const half = W / 2 - R + Math.sqrt(Math.max(0, R * R - over * over));
    const slope = (curl(y + 0.01) - curl(y - 0.01)) / 0.02;
    const len = Math.hypot(1, slope);
    for (let i = 0; i <= COLS; i += 1) {
      const u = (i / COLS) * 2 - 1;
      pos.push(u * half, y, curl(y) + 0.02 * u * u * Math.min(1, Math.max(0, y)));
      nor.push(-0.05 * u, -slope / len, 1 / len);
      if (i > 0 && j > 0) {
        const a = j * (COLS + 1) + i;
        idx.push(a - COLS - 2, a - COLS - 1, a, a - COLS - 2, a, a - 1);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  cachedFlagGeo = g;
  return g;
}

export function createFlagMesh(flag: FolioFlagItem): THREE.Mesh {
  let mat = cachedFlagMats.get(flag.tone);
  if (!mat) {
    mat = makeSkin({ color: flag.tone, rough: 0.6, byThePage: true });
    mat.side = THREE.DoubleSide;
    cachedFlagMats.set(flag.tone, mat);
  }
  const mesh = new THREE.Mesh(getFlagGeometry(), mat);
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = 3;
  mesh.userData.flag = flag;
  mesh.userData.lift = 0;
  return mesh;
}

export function writeFlagMatrix(
  out: THREE.Matrix4,
  P: THREE.Vector3,
  T: THREE.Vector3,
  U: THREE.Vector3,
  N: THREE.Vector3,
  lift = 0,
  side = 1,
): THREE.Matrix4 {
  const off = 0.014 * side;
  return out.set(
    T.x, U.x, N.x * side, P.x + U.x * lift + N.x * off,
    T.y, U.y, N.y * side, P.y + U.y * lift + N.y * off,
    T.z, U.z, N.z * side, P.z + U.z * lift + N.z * off,
    0, 0, 0, 1,
  );
}

const _flagCorner = new THREE.Vector3();
export function projectFlagScreenBox(
  matrixWorld: THREE.Matrix4,
  camera: THREE.Camera,
  width: number,
  height: number,
): { l: number; r: number; t: number; b: number; z: number } {
  let l = Infinity;
  let r = -Infinity;
  let t = Infinity;
  let b = -Infinity;
  let z = 0;
  for (const [x, y] of [
    [-BOOKMARK_FLAG.W / 2, 0],
    [BOOKMARK_FLAG.W / 2, 0],
    [-BOOKMARK_FLAG.W / 2, BOOKMARK_FLAG.H],
    [BOOKMARK_FLAG.W / 2, BOOKMARK_FLAG.H],
  ]) {
    _flagCorner.set(x!, y!, 0).applyMatrix4(matrixWorld).project(camera);
    const sx = (_flagCorner.x * 0.5 + 0.5) * width;
    const sy = (-_flagCorner.y * 0.5 + 0.5) * height;
    l = Math.min(l, sx);
    r = Math.max(r, sx);
    t = Math.min(t, sy);
    b = Math.max(b, sy);
    z += _flagCorner.z / 4;
  }
  return { l, r, t, b, z };
}
