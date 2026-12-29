import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type {
  RoomManifest,
  ShelfRowManifest,
} from "@/features/library/manifest";
import type { ShelfEdgeLabelSpec } from "./publicCatalog";

const LABEL_CANVAS_W = 1024;
const LABEL_CANVAS_H = 156;
const LABEL_HEIGHT_M = 0.048;
const HOLDER_DEPTH_M = 0.006;
const TOP_LIP_DEPTH_M = 0.015;
const TOP_LIP_THICK_M = 0.0022;

interface LabelMeshEntry {
  group: THREE.Group;
  texture: THREE.CanvasTexture;
  faceMaterial: THREE.MeshStandardMaterial;
  geometries: THREE.BufferGeometry[];
}

function drawShelfEdgeCard(ctx: CanvasRenderingContext2D, text: string) {
  // Keep the full name in the UI and limit very long collection titles on the card.
  const chars = Array.from(text);
  const label = chars.length > 32 ? chars.slice(0, 31).join("") + "…" : text;
  // Crisp warm-ivory archival card insert (matching reference photo light card,
  // adapted to Shelf's warm walnut & brass library palette).
  const bg = ctx.createLinearGradient(0, 0, 0, LABEL_CANVAS_H);
  bg.addColorStop(0, "#fdfbf6");
  bg.addColorStop(0.55, "#faf5ea");
  bg.addColorStop(1, "#f2eadc");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, LABEL_CANVAS_W, LABEL_CANVAS_H);

  // Subtle top sheen + bottom lip shadow like a clean acrylic/brass shelf holder.
  const sheen = ctx.createLinearGradient(0, 0, 0, LABEL_CANVAS_H);
  sheen.addColorStop(0, "rgba(255,255,255,0.45)");
  sheen.addColorStop(0.18, "rgba(255,255,255,0.0)");
  sheen.addColorStop(0.84, "rgba(28,20,12,0.0)");
  sheen.addColorStop(1, "rgba(28,20,12,0.10)");
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, LABEL_CANVAS_W, LABEL_CANVAS_H);

  // Subtle gold outer border & fine inner hairline rule matching Shelf's brass hardware.
  ctx.strokeStyle = "#c49d52";
  ctx.lineWidth = 7;
  ctx.strokeRect(3.5, 3.5, LABEL_CANVAS_W - 7, LABEL_CANVAS_H - 7);

  ctx.strokeStyle = "rgba(176, 138, 66, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(13, 13, LABEL_CANVAS_W - 26, LABEL_CANVAS_H - 26);

  // Bold, high-contrast dark lettering with generous horizontal breathing room (zero clipping).
  ctx.fillStyle = "#120e0b";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const maxTextWidth = LABEL_CANVAS_W - 124;
  let fontSize = 98;
  const setFont = (size: number) => {
    ctx.font = `800 ${size}px "Plus Jakarta Sans", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  };
  setFont(fontSize);
  while (fontSize > 34 && ctx.measureText(label).width > maxTextWidth) {
    fontSize -= 2;
    setFont(fontSize);
  }
  ctx.fillText(label, LABEL_CANVAS_W * 0.5, LABEL_CANVAS_H * 0.52, maxTextWidth);
}

/**
 * Renders physical shelf-edge category holders clipped directly onto the front lip
 * of the wooden bookshelves in Shelf's 3D room.
 */
export class ShelfEdgeLabelRenderer {
  readonly group = new THREE.Group();
  private readonly brassMat: THREE.MeshStandardMaterial;
  private entries: LabelMeshEntry[] = [];
  private maxAnisotropy = 8;
  private lastKey = "";
  private manifest?: RoomManifest;
  private labels: readonly ShelfEdgeLabelSpec[] = [];

  constructor() {
    this.group.name = "ShelfEdgeLabels";
    this.brassMat = new THREE.MeshStandardMaterial({
      color: 0xc5a055,
      roughness: 0.36,
      metalness: 0.62,
    });
  }

  setMaxAnisotropy(maxAnisotropy: number) {
    const next = Math.max(1, Math.min(16, Math.floor(maxAnisotropy) || 1));
    if (this.maxAnisotropy === next) return;
    this.maxAnisotropy = next;
    if (this.manifest) this.setLabels(this.manifest, this.labels);
  }

  setLabels(manifest: RoomManifest, labels: readonly ShelfEdgeLabelSpec[]) {
    const key = JSON.stringify([this.maxAnisotropy, labels]);
    if (key === this.lastKey && manifest === this.manifest) return;
    this.lastKey = key;
    this.manifest = manifest;
    this.labels = labels;
    this.clearEntries();
    if (!labels.length) return;

    const rowById = new Map<string, ShelfRowManifest>();
    for (const bay of manifest.bays) {
      for (const row of bay.rows) rowById.set(row.id, row);
    }
    // Two draws per atlas, at most 2048 × 2028 texels even on High.
    const known = labels.filter(spec => rowById.has(spec.rowId));
    for (let i = 0; i < known.length; i += 26) {
      this.addAtlas(known.slice(i, i + 26), rowById);
    }
  }

  private addAtlas(specs: ShelfEdgeLabelSpec[], rowById: Map<string, ShelfRowManifest>) {
    const scale = this.maxAnisotropy > 8 ? 1 : this.maxAnisotropy > 4 ? 0.75 : 0.5;
    const columns = Math.min(specs.length, 2);
    const rows = Math.ceil(specs.length / columns);
    const canvas = document.createElement("canvas");
    canvas.width = columns * LABEL_CANVAS_W * scale;
    canvas.height = rows * LABEL_CANVAS_H * scale;
    const ctx = canvas.getContext("2d");
    const brass: THREE.BufferGeometry[] = [];
    const faces: THREE.BufferGeometry[] = [];
    for (const [index, spec] of specs.entries()) {
      const row = rowById.get(spec.rowId)!;
      const col = index % columns;
      const line = Math.floor(index / columns);
      if (ctx) {
        ctx.setTransform(scale, 0, 0, scale, col * LABEL_CANVAS_W * scale, line * LABEL_CANVAS_H * scale);
        drawShelfEdgeCard(ctx, spec.label);
      }
      // Use a constant card aspect matching the canvas (LABEL_CANVAS_W / LABEL_CANVAS_H)
      // clamped neatly inside the bay's inner width so typography never stretches or clips.
      const maxWidth = Math.max(0.24, row.usable_width * 0.72);
      const cardWidth = Math.min(
        maxWidth,
        LABEL_HEIGHT_M * (LABEL_CANVAS_W / LABEL_CANVAS_H),
      );
      const cardHeight = cardWidth * (LABEL_CANVAS_H / LABEL_CANVAS_W);

      const backing = new THREE.BoxGeometry(cardWidth + 0.008, cardHeight + 0.005, HOLDER_DEPTH_M);
      const clip = new THREE.BoxGeometry(cardWidth + 0.006, TOP_LIP_THICK_M, TOP_LIP_DEPTH_M)
        .translate(0, cardHeight * 0.5 + 0.0014, -TOP_LIP_DEPTH_M * 0.5 + HOLDER_DEPTH_M * 0.25);
      const face = new THREE.PlaneGeometry(cardWidth, cardHeight).translate(0, 0, HOLDER_DEPTH_M * 0.5 + 0.0006);
      const uv = face.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (col + uv.getX(i)) / columns, (rows - line - 1 + uv.getY(i)) / rows);
      }

      // Mount flush onto the front face of the wooden shelf board directly beneath the books.
      // From art/library/lib/shell.py:
      // - Upper shelves (r1..r4): board front is 17.5mm forward of row.start along front_normal;
      //   board thickness is 25mm below row.base_elevation.
      // - Bottom plinth (r0): plinth front is 35mm forward of row.start along front_normal.
      const frontLipOffset =
        (row.row_index === 0 ? 0.036 : 0.0185) + HOLDER_DEPTH_M * 0.5;
      const halfSpan = cardWidth * 0.5 + 0.02;
      const rawAlong = spec.centerFrac * row.usable_width;
      const along = THREE.MathUtils.clamp(
        rawAlong,
        halfSpan,
        Math.max(halfSpan, row.usable_width - halfSpan),
      );

      const [sx, sy, sz] = row.start;
      const [rx, ry, rz] = row.run_dir;
      const [nx, ny, nz] = row.front_normal;

      // Top of holder aligns right with the top of the wooden shelf board (sy - 0.001)
      // so the brass clip grips the shelf edge and the card hangs neatly across the front lip.
      const yCenter = sy - cardHeight * 0.5 - 0.0025;
      const transform = new THREE.Matrix4().makeRotationY(Math.atan2(nx, nz));
      transform.setPosition(
        sx + rx * along + nx * frontLipOffset,
        yCenter + ry * along + ny * frontLipOffset,
        sz + rz * along + nz * frontLipOffset,
      );
      brass.push(backing.applyMatrix4(transform), clip.applyMatrix4(transform));
      faces.push(face.applyMatrix4(transform));
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAnisotropy;
    const faceMaterial = new THREE.MeshStandardMaterial({
      map: texture,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0.26,
      roughness: 0.42,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const group = new THREE.Group();
    const frame = new THREE.Mesh(mergeGeometries(brass), this.brassMat);
    const cards = new THREE.Mesh(mergeGeometries(faces), faceMaterial);
    [...brass, ...faces].forEach(part => part.dispose());
    frame.receiveShadow = cards.receiveShadow = true;
    group.add(frame, cards);
    this.group.add(group);
    this.entries.push({ group, texture, faceMaterial, geometries: [frame.geometry, cards.geometry] });
  }

  private clearEntries() {
    for (const entry of this.entries) {
      this.group.remove(entry.group);
      entry.faceMaterial.dispose();
      entry.texture.dispose();
      for (const geo of entry.geometries) geo.dispose();
    }
    this.entries = [];
  }

  dispose() {
    this.clearEntries();
    this.brassMat.dispose();
    this.lastKey = "";
    this.manifest = undefined;
    this.labels = [];
  }
}
