import { finishLabelGesture } from "./labelGesture";
import type { MarkHandlers } from "./PageMarks";
import { cachedHighlightRange, type PagePoint } from "./textHighlights";
import { finishDot, inkContact, highlightTap } from "./inkContact";
import { computeCappedScale, renderPageCanvas, type PageCrop } from "./pageScale";
import { visibleCrop } from "./pageDetail";
import * as THREE from "three";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import {
  TOOL_DEFAULTS,
  MAX_STROKE_POINTS,
  boundStrokePoints,
  clampNorm,
  generateStrokeId,
  eraseStrokesFromPages,
  hitTestStroke,
  renderStrokesOnCanvas,
  type AnnotationTool,
} from "./annotations";
import {
  clampMoveDelta,
  drawSelectionBox,
  expandHighlightGroup,
  hitTestBox,
  moveStroke,
  moveStrokesInPages,
  normalizeRect,
  pointInRect,
  sameSelection,
  selectionVisualBounds,
  type MarqueeBox,
  type MarkSelection,
} from "./markSelection";
import type { PDFAnnotationStroke } from "./api";
import { pageUvToDocument, readingSign, type ReadingDirection } from "./readingDirection";
import {
  BOOKMARK_FLAG,
  buildBookmarkFlags,
  computeInnerOf,
  createFlagMesh,
  isRightPage,
  measureInnerMargin,
  measureMarginTone,
  medianToneHex,
  projectFlagScreenBox,
  writeFlagMatrix,
  type FolioFlagItem,
} from "./folioAnalysis";
import { bookDims } from "./folio/book3d.js";
import { OpenBook } from "./folio/openbook.js";
import { Leaf } from "./folio/leaf.js";
import { firstInside, pageOf, pagesAt, spreadOf } from "./folio/leaves.js";
import {
  END_OF_SKIN,
  END_TINT,
  dressOpenBook,
  fitPages,
  edgesPicture,
  lightUniforms,
  openBookMaterials,
} from "./folio/bookmats.js";
import { bindingKind, bindingMaps, loadBindings } from "./folio/binding.js";
import { PaperMaps } from "./folio/papermaps.js";
import { applyPaper, reliefOf, resolvePaper } from "./folio/paper.js";
import { BookLight } from "./folio/booklight.js";
import { Lighting } from "./folio/lighting.js";
import { LampShow } from "./folio/lampshow.js";
import { Palette } from "./folio/palette.js";
import { canvasTexture, standInPage } from "./folio/textures.js";
import { seedOf } from "./folio/years.js";
import { Turning } from "./folio/turning.js";
import { DEG, READ_PITCH } from "./folio/reader-common.js";
import { NARC, STATIONS } from "./folio/block.js";
import { LV, NR } from "./folio/airleaf.js";
import { clamp, lerp, smoothDamp, smoothstep } from "./folio/anim.js";

export type FolioLightingPreset =
  | "daylight"
  | "sun"
  | "rain"
  | "lamp"
  | "oil"
  | "candle"
  | "fire"
  | "dark";

export type FolioBindingMaterial = "cloth" | "leather";
export type FolioPaperMood = "wove" | "bright" | "cream" | "aged" | "dark";

export interface FolioBookAppearance {
  material: FolioBindingMaterial;
  cloth: string;
  paper: FolioPaperMood;
  /** Camera viewing tilt in degrees: 0 = overhead top view (subtle 3D depth), 22 = classic desk angle. */
  tiltDeg: number;
  readingDirection: ReadingDirection;
}

export interface FolioBookmarkEntry {
  page: number;
  label?: string;
}

export interface FolioBookOptions extends MarkHandlers {
  deskSurface?: import("../library/deskTransition").DeskSurface;
  container: HTMLElement;
  bookId: string;
  bookTitle: string;
  pageCount: number;
  initialPage: number;
  lighting: FolioLightingPreset;
  appearance?: Partial<FolioBookAppearance>;
  zoom: number;
  fullQuality?: boolean;
  maxCanvasDim: number;
  maxCanvasPixels: number;
  onPageChange: (page: number) => void;
  onZoomChange?: (zoom: number) => void;
  onTiltChange?: (tiltDeg: number) => void;
  onCommitStroke?: (page: number, stroke: PDFAnnotationStroke) => void;
  onEraseStrokes?: (erased: ReadonlyMap<number, ReadonlySet<string>>) => void;
  onMoveStrokes?: (page: number, ids: ReadonlySet<string>, du: number, dv: number, aspect: number) => void;
  onSelectionChange?: (selection: MarkSelection | null) => void;
  onRenderError?: (message: string | null) => void;
  onWebGLUnavailable?: () => void;
}

interface InkLayerRecord {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  dirty: boolean;
}

interface PageJob {
  page: number;
  height: number;
  priority: number;
  visit: object;
  detail?: { crop: PageCrop; goal: string; leaf: Leaf; maxPixels: number };
}

interface PageRecord {
  tex: THREE.CanvasTexture | null;
  height: number;
  pending: number;
}

interface FitResult {
  pos: THREE.Vector3;
  scale: number;
  dist: number;
  need: number;
}

type BookDims = ReturnType<typeof bookDims>;
type PaperResolved = ReturnType<typeof resolvePaper>;

const ROOM_LIGHT_IDS = ["desk", "oil", "fire", "sun", "rain"] as const;
const EDGE_BEYOND_CM = 2.5;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;
const ZOOMED_THRESHOLD = 1.01;
const ZOOM_MAX_TEX_DIM = 3072;
const ZOOM_MAX_TEX_PIXELS = 8_000_000;
const MIN_TILT_DEG = 0;
const MAX_TILT_DEG = 32;
export const DEFAULT_TILT_DEG = 0;
export const FOLIO_VIEW_ANGLES: ReadonlyArray<{ label: string; tiltDeg: number }> = [
  { label: "Overhead", tiltDeg: 0 },
  { label: "Balanced", tiltDeg: 11 },
  { label: "Classic", tiltDeg: 22 },
];

// Keep a tiny 1-degree pitch even at 0° overhead so spine curves, page-edge stacks, and shadows retain 3D depth.
function tiltDegToPitchRad(tiltDeg: number): number {
  const clamped = clamp(Number.isFinite(tiltDeg) ? tiltDeg : DEFAULT_TILT_DEG, MIN_TILT_DEG, MAX_TILT_DEG);
  return -Math.max(1, clamped) * DEG;
}

export const FOLIO_CLOTH_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#5c1f22", label: "Morocco red" },
  { hex: "#1d2f52", label: "Navy" },
  { hex: "#1f4a3d", label: "Bottle green" },
  { hex: "#571f30", label: "Burgundy" },
  { hex: "#4a3560", label: "Aubergine" },
  { hex: "#6a4530", label: "Chestnut" },
  { hex: "#8f6b2e", label: "Ochre" },
  { hex: "#29292c", label: "Obsidian" },
];

export function pickDefaultCloth(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return FOLIO_CLOTH_SWATCHES[(h >>> 0) % FOLIO_CLOTH_SWATCHES.length]!.hex;
}

function paperSettingsForMood(mood: FolioPaperMood): Record<string, unknown> {
  switch (mood) {
    case "bright":
      return { type: "bright", shade: 0.14, surface: 0.56, sheen: 0.2, age: 0, wear: 0 };
    case "cream":
      return { type: "antique", shade: 0.72, surface: 0.78, sheen: 0.12, age: 0.08, wear: 0.05 };
    case "aged":
      return { type: "antique", shade: 0.84, surface: 0.84, sheen: 0.08, age: 0.45, wear: 0.3 };
    default:
      return { type: "wove" };
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function diveForInner(inner: number | null): number {
  if (inner == null) return 0.78;
  return lerp(0.22, 1, smoothstep(0.05, 0.09, inner));
}

function applyTurningMixin(target: object) {
  const props = Object.getOwnPropertyDescriptors(Turning.prototype);
  const filtered: PropertyDescriptorMap = {};
  for (const [key, desc] of Object.entries(props)) {
    if (key !== "constructor") filtered[key] = desc;
  }
  Object.defineProperties(target, filtered);
}

/**
 * Refined Folio 3D open-book engine wired to Shelf's authenticated bounded-Range PDFDocumentProxy.
 * Supports:
 * - Full 8 Folio room lighting modes (daylight, sun, rain, desk lamp, oil lamp, candle, fireside, night)
 * - Cloth/leather bindings & paper feel moods (zero extra asset downloads)
 * - Smooth damped cursor-centered wheel zoom, double-click zoom-to-line, drag-to-pan, & zoom-settled crisp re-renders
 * - Real 3D red paper bookmark flags curling above the head edge (click to jump)
 * - Background median aspect, inner gutter margin, and scan paper tone sampling
 * - Portrait single-page auto-fit (solo view)
 * - CompleteGPU/task/listener disposal with zero localStorage pollution
 */
export class FolioBookView {
  app!: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    cameraBase: THREE.Vector3;
    width: number;
    height: number;
    maxAniso: number;
    clock: number;
    isTouch: boolean;
    stepping: boolean;
    shared: { paper: PaperMaps; edges: THREE.Texture };
    lighting: Lighting;
    palette: Palette;
    shelf: { lampFrame: () => null };
    reader: FolioBookView;
    ui: {
      nudge: (edge: string) => void;
      restChrome: () => void;
      toast: (msg: string, ms?: number) => void;
      syncLight: (l: unknown) => void;
    };
    invalidate: () => void;
    clearPeek: () => void;
  };

  d: BookDims;
  model: OpenBook;
  root: THREE.Group;
  leafGroup: THREE.Group;
  pool: Leaf[] = [];
  leafOf = new Map<number, Leaf>();
  ends: Leaf[] = [];
  flights: Array<Record<string, unknown>> = [];
  lifted: Record<string, unknown> | null = null;
  fan: Record<string, unknown> | null = null;
  sheets: unknown[] = [];
  airSheets: unknown[] = [];
  hover = {
    side: 0,
    amount: 0,
    v: { v: 0 },
    target: 0,
    gu: 0.9,
    gv: 0,
    su: 0.9,
    sv: 0,
  };
  pointers = new Map<number, { x: number; y: number; t: number }>();
  gesture: Record<string, unknown> | null = null;
  raycaster = new THREE.Raycaster();
  solo = false;
  riding: unknown = null;
  active = true;
  phase: "opening" | "reading" | "closing" = "reading";
  openness = 1;
  s = 0;
  paperRes: PaperResolved;
  past: { seed: number; leaves: number; W: number; H: number; leather: boolean };
  light: BookLight;
  lightFrame = new THREE.Object3D();
  rigStale = false;
  lightStale = false;
  flew = false;
  reach = 0;
  jumpBlock: { edges: { mesh: THREE.Mesh } } | null = null;
  isOpen = true;

  get zoomed(): boolean {
    return this.zoomTarget > ZOOMED_THRESHOLD;
  }

  // Shelf integration state
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private deskSurface?: FolioBookOptions["deskSurface"];
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private lamps: LampShow;
  private paper: PaperMaps;
  private edges: THREE.Texture;
  private look: FolioBookAppearance;
  private bookId: string;
  private bookTitle: string;
  private doc: PDFDocumentProxy | null = null;
  private pages = new Map<number, PageRecord>();
  private placeholder: THREE.Texture;
  private blankPaper: THREE.Texture;
  private activeTasks = new Set<RenderTask>();
  private renderQueue: PageJob[] = [];
  private detailGoal = "";
  private detailTask?: RenderTask;
  private details = new Map<number, { leaf: Leaf; tex: THREE.CanvasTexture }>();
  private renderRunning = false;
  private visit: object = {};
  private annotations: Record<string, PDFAnnotationStroke[]> = {};
  private inkBase?: { page: number; canvas: HTMLCanvasElement };
  private readonly fullQuality: boolean;
  private readonly constrained: boolean;
  private readingRatio = 1;
  private motionRatio = 1;
  private motionScale = 1;
  private slowFrames = 0;
  private fastFrames = 0;
  private wasMoving = false;
  private activePage = 0;
  private bookmarks: FolioBookmarkEntry[] = [];
  private flags: FolioFlagItem[] = [];
  private flagMeshes = new Map<string, THREE.Mesh>();
  private hoveredFlagKey: string | null = null;
  private texH = 1400;
  private texMax = 2048;
  private maxCanvasDim: number;
  private maxCanvasPixels: number;
  private lightingPreset: FolioLightingPreset;
  private scanTone: string | null = null;
  private measuredInner: number | null = null;
  private targetDive = 0.78;
  private toneSamples: Array<[number, number, number]> = [];
  private innerSamples: Array<[number, number]> = [];

  // Damped zoom, pan & viewing tilt state (mirrors Folio reader-view.js)
  private zoomLevel = 1;
  private zoomTarget = 1;
  private zoomVel = { v: 0 };
  private pitch = READ_PITCH;
  private pitchTarget = READ_PITCH;
  private pitchVel = { v: 0 };
  private pan = new THREE.Vector2();
  private panTarget = new THREE.Vector2();
  private panVelX = { v: 0 };
  private panVelY = { v: 0 };
  private pinching = false;
  private zoomSettleAt = 0;
  private lastReportedZoom = 1;

  private jumpTarget: number | null = null;
  private onPageChange: (page: number) => void;
  private onZoomChange?: (zoom: number) => void;
  private onTiltChange?: (tiltDeg: number) => void;
  private marks: MarkHandlers;
  private highlightEnd?: PagePoint;
  private highlightPreview?: Record<string, PDFAnnotationStroke[]>;
  private onCommitStroke?: (page: number, stroke: PDFAnnotationStroke) => void;
  private onEraseStrokes?: FolioBookOptions["onEraseStrokes"];
  private onMoveStrokes?: FolioBookOptions["onMoveStrokes"];
  private onSelectionChange?: FolioBookOptions["onSelectionChange"];
  private selection: MarkSelection | null = null;
  private selectBox: MarqueeBox | null = null;
  private selectDrag: {
    page: number;
    ids: ReadonlySet<string>;
    startU: number;
    startV: number;
    du: number;
    dv: number;
    moved: boolean;
  } | null = null;
  private erasedStrokes = new Map<number, Set<string>>();
  private onRenderError?: (message: string | null) => void;
  private rafId = 0;
  private dirty = 8;
  private lastTime = 0;
  private disposed = false;
  private lifetime = new AbortController();

  // Native 3D ink overlays for the front and back of each leaf.
  private tool: AnnotationTool = "read";
  private toolWidth?: number;
  private inkColor: string = TOOL_DEFAULTS.pen.color;
  private inkLayers = new Map<number, InkLayerRecord>();
  private liveStroke: { contact: ReturnType<typeof inkContact>; page: number; stroke: PDFAnnotationStroke } | null = null;
  private lastErasedId: string | null = null;

  private pointerState: {
    pointerId: number;
    mode: "turn-pending" | "turn-drag" | "pan" | "tilt" | "ink" | "erase" | "text" | "select-box" | "select-drag";
    labelStart?: PagePoint;
    shiftKey?: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastT: number;
    vx: number;
    dir: 1 | -1;
    panStart: THREE.Vector2;
    tiltStartDeg: number;
    inkLeaf?: Leaf;
    inkFront?: boolean;
    inkPage?: number;
  } | null = null;

  private _plane = new THREE.Plane();
  private _hit = new THREE.Vector3();
  private _ndc = new THREE.Vector2();
  private _inv = new THREE.Matrix4();
  private _m = new THREE.Matrix4();
  private _v = new THREE.Vector3();
  private _e = new THREE.Euler();
  private _q = new THREE.Quaternion();
  private _P = new THREE.Vector3();
  private _T = new THREE.Vector3();
  private _U = new THREE.Vector3();
  private _N = new THREE.Vector3();
  private _W = new THREE.Vector3();
  private _at = { x: 0, z: 0, a: 0 };
  private _lamps: Record<string, unknown> | null = null;
  private currentFit: FitResult | null = null;

  declare syncLeaves: () => void;
  declare layStacks: () => boolean;
  declare updateFlights: (dt: number) => boolean;
  declare updateHover: (dt: number) => boolean;
  declare finishFlights: (force: boolean) => void;
  declare heading: (flight: Record<string, unknown>) => 1 | -1;
  declare turnRound: (flight: Record<string, unknown>) => boolean;
  declare turnOne: (dir: 1 | -1) => boolean;
  declare jump: (s1: number) => void;
  declare startDrag: (dir: 1 | -1, x: number, y: number, fromSwipe?: boolean) => boolean;
  declare updateDrag: (x: number, y: number) => void;
  declare releaseDrag: (cancel: boolean, vx?: number) => void;

  constructor(opts: FolioBookOptions) {
    this.fullQuality = !!opts.fullQuality;
    this.constrained = !this.fullQuality && (navigator.hardwareConcurrency <= 4 ||
      ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4);
    this.container = opts.container;
    this.bookId = opts.bookId;
    this.bookTitle = opts.bookTitle;
    this.maxCanvasDim = opts.maxCanvasDim;
    this.maxCanvasPixels = opts.maxCanvasPixels;
    this.lightingPreset = opts.lighting;
    this.zoomLevel = this.zoomTarget = clamp(opts.zoom || 1, MIN_ZOOM, MAX_ZOOM);
    this.lastReportedZoom = this.zoomLevel;
    this.onPageChange = opts.onPageChange;
    this.onZoomChange = opts.onZoomChange;
    this.onTiltChange = opts.onTiltChange;
    this.marks = { onInkTap: opts.onInkTap, onMoveLabel: opts.onMoveLabel, onHighlight: opts.onHighlight };
    this.onCommitStroke = opts.onCommitStroke;
    this.onEraseStrokes = opts.onEraseStrokes;
    this.onMoveStrokes = opts.onMoveStrokes;
    this.onSelectionChange = opts.onSelectionChange;
    this.onRenderError = opts.onRenderError;

    this.look = {
      material: opts.appearance?.material ?? "cloth",
      cloth: opts.appearance?.cloth ?? pickDefaultCloth(opts.bookId),
      paper: opts.appearance?.paper ?? "wove",
      tiltDeg: clamp(opts.appearance?.tiltDeg ?? DEFAULT_TILT_DEG, MIN_TILT_DEG, MAX_TILT_DEG),
      readingDirection: opts.appearance?.readingDirection === "rtl" ? "rtl" : "ltr",
    };
    this.pitch = this.pitchTarget = tiltDegToPitchRad(this.look.tiltDeg);

    this.deskSurface = opts.deskSurface;
    const renderer = opts.deskSurface?.renderer ?? new THREE.WebGLRenderer({
      antialias: !this.constrained,
      alpha: true,
      powerPreference: "high-performance",
    });
    if (opts.deskSurface) renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const maxAniso = Math.min(
      this.fullQuality ? 16 : this.constrained ? 2 : 8,
      typeof renderer.capabilities?.getMaxAnisotropy === "function"
        ? renderer.capabilities.getMaxAnisotropy()
        : 1,
    );

    const width = Math.max(1, this.container.clientWidth || 960);
    const height = Math.max(1, this.container.clientHeight || 640);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(18, width / height, 0.5, 450);
    camera.position.set(0, 0, 120);
    if (opts.deskSurface) scene.background = opts.deskSurface.backdrop;
    this.scene = scene;
    this.camera = camera;

    this.root = new THREE.Group();
    this.root.name = "folio-reader";
    scene.add(this.root);
    this.lightFrame.matrixAutoUpdate = false;

    const palette = new Palette();
    const paper = new PaperMaps(renderer, {
      aniso: maxAniso,
      changed: () => this.invalidate(),
      relief: reliefOf,
    });
    const edges = edgesPicture(maxAniso, () => this.invalidate());
    this.paper = paper;
    this.edges = edges;

    const self = this;
    const lighting = new Lighting({
      get reader() {
        return self;
      },
      shelf: { lampFrame: () => null },
      stage: null,
      ui: { toast: () => {}, syncLight: () => {} },
      invalidate: () => this.invalidate(),
    });
    // Never pollute localStorage with folio.light.v1 from Shelf's modal reader.
    lighting.save = () => {};
    lighting.store.room = null;
    lighting.store.dark = false;
    lighting.store.day = 1;
    lighting.at = 1;

    this.app = {
      renderer,
      scene,
      camera,
      cameraBase: new THREE.Vector3(0, 0, 120),
      width,
      height,
      maxAniso,
      clock: 0,
      isTouch:
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches,
      stepping: false,
      shared: { paper, edges },
      lighting,
      palette,
      shelf: { lampFrame: () => null },
      reader: this,
      ui: { nudge: () => {}, restChrome: () => {}, toast: () => {}, syncLight: () => {} },
      invalidate: () => this.invalidate(),
      clearPeek: () => {},
    };

    this.lamps = new LampShow(this.app);
    scene.add(this.lamps.group);

    this.model = new OpenBook(openBookMaterials(edges));
    this.leafGroup = new THREE.Group();
    this.model.group.add(this.leafGroup);
    this.root.add(this.model.group);

    for (let i = 0; i < 3; i += 1) {
      this.pool.push(new Leaf(paper));
    }
    this.ends = [0, 1].map((sd) => {
      const leaf = new Leaf(paper);
      leaf.u.leafTint.value.copy(END_TINT);
      leaf.u.paperSeed.value.set(0.31 + sd * 0.4, 0.77 - sd * 0.5);
      leaf.mesh.visible = false;
      this.leafGroup.add(leaf.mesh);
      return leaf;
    });

    this.light = new BookLight(this.app);
    this.d = bookDims(Math.max(1, opts.pageCount), 0.72, 1, 1);
    this.paperRes = resolvePaper(paperSettingsForMood(this.look.paper));
    this.past = {
      seed: seedOf({ id: opts.bookId, title: opts.bookTitle }),
      leaves: this.d.leaves,
      W: this.d.Wp,
      H: this.d.Hp,
      leather: this.look.material === "leather",
    };
    // Spread index ranges 0..d.leaves inclusive (d.leaves shows the final even page on the left).
    this.s = clamp(spreadOf(1, Math.max(1, opts.initialPage)), 0, this.d.leaves);

    this.placeholder = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: true }), {
      aniso: maxAniso,
    });
    this.blankPaper = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: false }), {
      aniso: 1,
    });

    this.setupBook();
    this.applyLightingPreset(opts.lighting, true);
    this.resize(width, height);

    void loadBindings(renderer, () => {
      if (!this.disposed) this.invalidate();
    }, this.lifetime.signal);
    renderer.domElement.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.dispose();
      opts.onWebGLUnavailable?.();
    }, { signal: this.lifetime.signal });
    void paper.use("wove");

    this.container.innerHTML = "";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    this.container.appendChild(renderer.domElement);

    this.bindEvents();
    this.lastTime = performance.now() / 1000;
    this.invalidate(10);
  }

  private setupBook() {
    this.model.use(this.d, null);
    // Center the open spread at (0, 0) instead of d.center (which is for the closed shelf book).
    this.model.group.position.set(0, 0, -this.d.tp / 2);
    this.reach = OpenBook.reach(this.d);
    this.d.dive = this.targetDive;
    this.applyAppearanceUniforms();
    this.layStacks();
    this.measureSoloMode();
    this.placeReadingPose();
    this.placeLightFrame();
    this.rigNow();
    this.model.relight(true);
    this.syncLeaves();
    this.rebuildFlagMeshes();
  }

  private applyAppearanceUniforms() {
    this.paperRes = resolvePaper(paperSettingsForMood(this.look.paper), {
      scanTone: this.scanTone,
    });
    this.past = {
      seed: seedOf({ id: this.bookId, title: this.bookTitle }),
      leaves: this.d.leaves,
      W: this.d.Wp,
      H: this.d.Hp,
      leather: this.look.material === "leather",
    };
    applyPaper(this.paper.u, this.paperRes, this.d.Wp, this.d.Hp);
    dressOpenBook(this.model.mats, {
      cloth: this.look.cloth,
      maps: bindingMaps(this.look),
      paper: this.paperRes,
      book: this.past,
    });
    for (const leaf of this.leafOf.values()) {
      this.ageLeaf(leaf);
    }
    this.ends.forEach((leaf, sd) => {
      leaf.u.leafTint.value.copy(this.paperRes.skin ? END_OF_SKIN : END_TINT);
      this.ageLeaf(leaf, sd ? -1 : this.d.leaves);
    });
    this.lightStale = true;
    this.invalidate(6);
  }

  // ---- Folio Turning mixin hooks ----
  sidesOf(k: number): [number | null, number | null] {
    if (k < 0) return [null, null];
    const from = this.d.from;
    const front = 2 * k + from;
    const back = front + 1;
    return [
      front >= firstInside(from) && front <= this.d.pages ? front : null,
      back >= firstInside(from) && back <= this.d.pages ? back : null,
    ];
  }

  leafWith(page: number): number {
    return Math.floor((page - this.d.from) / 2);
  }

  assignLeafTextures(leaf: Leaf) {
    leaf.u.readingRtl.value = this.look.readingDirection === "rtl" ? 1 : 0;
    const [front, back] = this.sidesOf(leaf.k ?? -1);
    const pic = (n: number | null) => (n ? this.pageTexture(n) : this.blankPaper);
    const ink = (n: number | null) => (n ? this.inkTexture(n) : null);
    leaf.setPages(pic(front), pic(back), ink(front), ink(back));
    this.ageLeaf(leaf);
  }

  private inkTexture(page: number): THREE.CanvasTexture | null {
    const strokes = this.annotations[String(page)];
    const hasLive = this.liveStroke?.page === page || this.highlightPreview?.[page];
    if ((!strokes || strokes.length === 0) && !hasLive) {
      const existing = this.inkLayers.get(page);
      if (existing) {
        existing.tex.dispose();
        existing.canvas.width = existing.canvas.height = 1;
        this.inkLayers.delete(page);
      }
      return null;
    }
    let layer = this.inkLayers.get(page);
    if (!layer) {
      const aspect = this.d.Wp / Math.max(0.1, this.d.Hp);
      const maxWidth = this.fullQuality ? this.maxCanvasDim : this.constrained ? 960 : 1400;
      // maxCanvasPixels is required by the options type, but prototype-based
      // harnesses may omit it; only apply the pixel budget when it is usable.
      const pixelWidth = Number.isFinite(this.maxCanvasPixels) && this.maxCanvasPixels > 0
        ? Math.floor(Math.sqrt(this.maxCanvasPixels * aspect))
        : Infinity;
      const width = Math.min(maxWidth, this.maxCanvasDim, Math.floor(this.maxCanvasDim * aspect), pixelWidth);
      const height = Math.max(1, Math.round(width / Math.max(0.25, aspect)));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.app.maxAniso || 4;
      tex.flipY = true;
      layer = { canvas, ctx, tex, dirty: true };
      this.inkLayers.set(page, layer);
    }
    return layer.tex;
  }

  private flushInkLayers() {
    for (const [page, layer] of this.inkLayers) {
      if (!layer.dirty) continue;
      const { ctx, canvas } = layer;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const drag = this.selectDrag?.page === page ? this.selectDrag : null;
      const box = this.selectBox?.page === page ? this.selectBox : null;
      const activeSel = this.tool === "select" && this.selection?.page === page && this.selection.ids.size > 0
        ? this.selection
        : null;
      const live = this.highlightPreview?.[page] ??
        (this.liveStroke?.page === page ? [this.liveStroke.stroke] : null);
      if (live && !drag && !box && !activeSel && this.inkBase?.page === page) {
        ctx.drawImage(this.inkBase.canvas, 0, 0);
      } else {
        const erased = this.erasedStrokes.get(page);
        const strokes = this.annotations[String(page)];
        const hidden = drag?.ids;
        const visible = erased || hidden
          ? strokes?.filter(stroke => !erased?.has(stroke.id) && !hidden?.has(stroke.id))
          : strokes;
        renderStrokesOnCanvas(ctx, canvas.width, canvas.height, visible);
        if (live && !drag && !box && !activeSel && strokes?.length) {
          // Keep only one temporary snapshot, even on heavily annotated books.
          const base = document.createElement("canvas");
          base.width = canvas.width;
          base.height = canvas.height;
          const snapshot = base.getContext("2d");
          if (snapshot) {
            snapshot.drawImage(canvas, 0, 0);
            this.inkBase = { page, canvas: base };
          }
        }
      }
      if (live) renderStrokesOnCanvas(ctx, canvas.width, canvas.height, live);
      const aspect = canvas.width / Math.max(1, canvas.height);
      if (drag) {
        const moved = (this.annotations[String(page)] ?? [])
          .filter(s => drag.ids.has(s.id))
          .map(s => moveStroke(s, drag.du, drag.dv, aspect));
        if (moved.length) {
          renderStrokesOnCanvas(ctx, canvas.width, canvas.height, moved);
          const bounds = selectionVisualBounds(moved, aspect);
          if (bounds) drawSelectionBox(ctx, canvas.width, canvas.height, bounds, "selection");
        }
      } else if (activeSel) {
        const selected = (this.annotations[String(page)] ?? []).filter(s => activeSel.ids.has(s.id));
        const bounds = selectionVisualBounds(selected, aspect);
        if (bounds) drawSelectionBox(ctx, canvas.width, canvas.height, bounds, "selection");
      }
      if (box) {
        drawSelectionBox(ctx, canvas.width, canvas.height,
          normalizeRect(box.startU, box.startV, box.curU, box.curV), "marquee");
      }
      // A live overlay is uploaded every frame. Rebuild its mip chain once
      // when the gesture ends, including cancellation and the last erase.
      const editing = !!live || !!this.erasedStrokes.get(page)?.size || !!drag || !!box;
      layer.tex.generateMipmaps = !editing;
      layer.tex.minFilter = editing ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
      layer.tex.needsUpdate = true;
      layer.dirty = false;
    }
  }

  private clearInkLayers() {
    this.inkBase = undefined;
    for (const layer of this.inkLayers.values()) {
      layer.tex.dispose();
      layer.canvas.width = layer.canvas.height = 1;
    }
    this.inkLayers.clear();
  }

  private markInkDirty(page: number) {
    const layer = this.inkLayers.get(page);
    if (layer) {
      layer.dirty = true;
    }
    if (!this.liveStroke) this.inkBase = undefined;
    if (!layer || !this.liveStroke) {
      const leaf = this.leafOf.get(this.leafWith(page));
      if (leaf) this.assignLeafTextures(leaf);
    }
    this.invalidate(1);
  }

  setTool(tool: AnnotationTool, color: string, width?: number) {
    if (this.disposed) return;
    const settling = this.hover.target || this.hoveredFlagKey || this.pointerState;
    if (tool !== "text" && this.pointerState?.mode === "text") this.pointerState = null;
    if (tool !== "select") {
      if (this.pointerState?.mode === "select-box" || this.pointerState?.mode === "select-drag") {
        this.pointerState = null;
      }
      const prevDragPage = this.selectDrag?.page;
      const prevBoxPage = this.selectBox?.page;
      const prevSelPage = this.selection?.page;
      this.selectDrag = null;
      this.selectBox = null;
      if (prevDragPage != null) this.markInkDirty(prevDragPage);
      if (prevBoxPage != null && prevBoxPage !== prevDragPage) this.markInkDirty(prevBoxPage);
      if (prevSelPage != null && prevSelPage !== prevDragPage && prevSelPage !== prevBoxPage) {
        this.markInkDirty(prevSelPage);
      }
    }
    this.tool = tool;
    if (tool !== "read") {
      this.hover.target = 0;
      this.hoveredFlagKey = null;
      if (this.pointerState?.mode === "turn-drag") this.releaseDrag(true);
      if (this.pointerState?.mode.startsWith("turn-")) this.pointerState = null;
    }
    this.toolWidth = width;
    this.inkColor = color;
    this.renderer.domElement.style.cursor =
      tool === "select" ? "default" : tool === "text" ? "text" : tool !== "read" ? "crosshair" : this.zoomed ? "grab" : "default";
    if (settling) this.invalidate(2);
  }

  setSelection(selection: MarkSelection | null) {
    if (this.disposed || sameSelection(this.selection, selection)) return;
    const prevPage = this.selection?.page;
    this.selection = selection;
    if (prevPage != null) this.markInkDirty(prevPage);
    if (selection && selection.page !== prevPage) this.markInkDirty(selection.page);
  }

  private emitSelection(selection: MarkSelection | null) {
    if (sameSelection(this.selection, selection)) return;
    this.setSelection(selection);
    this.onSelectionChange?.(selection);
  }

  ageLeaf(leaf: Leaf, k: number | null = leaf.k) {
    const years = this.paper.years;
    const was = leaf.past;
    const end = this.ends.includes(leaf);
    leaf.setPast(
      !this.disposed && (k != null || end) ? years.take(k, this.past, this.paperRes, 0, true) : null,
      this.paperRes.cockleK,
    );
    years.release(was);
  }

  dropPicked() {}
  turning(_fl: unknown) {}
  returning(_fl: unknown) {}
  noteTurn(_k: number) {}

  onSpreadChanged() {
    this.syncLeaves();
    this.prefetchSpread(this.s, 0);
    this.evictInkLayers();
    const current = pageOf(this.d.from, this.d.pages, this.s);
    // Intermediate leaves in a multi-page jump must not replace the requested page.
    if (!this.flights.length && (this.jumpTarget === null || this.s === this.jumpTarget)) this.onPageChange(current);
    this.lightStale = true;
    this.invalidate(6);
  }

  canTurn(): boolean {
    return !this.disposed && this.active && this.phase === "reading" && !this.fan;
  }

  // ---- Framing, solo portrait mode, zoom/pan, and lighting ----
  private hasTableLamp(): boolean {
    return this.lightingPreset === "candle" || this.lightingPreset === "oil" || this.lightingPreset === "lamp";
  }

  // fullFit always measures the whole spread. Zoom is relative to that fit
  // in both orientations, including the portrait turn-gesture threshold.
  private measureSoloMode() {
    this.solo = this.app.height > 1.05 * this.app.width;
  }

  private fullFit(): FitResult {
    const W = this.app.width;
    const H = this.app.height;
    const tanH = Math.tan((this.camera.fov * DEG) / 2);
    // Reserve generous top headroom when a candle/oil/banker's lamp stands above the book,
    // and room above the head edge for bookmark flags.
    const lampPad = this.hasTableLamp() ? Math.max(20, H * 0.065) : 0;
    const flagPad = this.flags.length > 0 ? 18 : 0;
    const padX = Math.max(W <= 640 ? 46 : 62, W * 0.065);
    const padTop = Math.max(26, H * 0.055) + lampPad + flagPad;
    const padBottom = Math.max(24, H * 0.05);
    const availW = Math.max(120, W - 2 * padX);
    const availH = Math.max(120, H - padTop - padBottom);
    const openW = 2 * (this.d.Wp + this.d.ov + this.reach) + 1.0;
    const projH = this.d.Hc * Math.cos(this.pitch) + this.d.tp * Math.abs(Math.sin(this.pitch)) * 0.9 + 1.4;
    const need = Math.max(
      projH / ((2 * tanH * availH) / H),
      openW / ((2 * tanH * (W / H) * availW) / W),
    );
    const effectiveZoom = Math.max(MIN_ZOOM, this.zoomLevel);
    const dist = need / effectiveZoom;
    const yCenterPx = (padTop + (H - padBottom)) / 2;
    const yOff = ((H / 2 - yCenterPx) / H) * 2 * tanH * dist;
    const pos = new THREE.Vector3(-this.pan.x, yOff - this.pan.y, this.app.cameraBase.z - dist);
    const fit: FitResult = { pos, scale: 1, dist, need };
    this.currentFit = fit;
    return fit;
  }

  private worldPerPx(z = this.zoomLevel): number {
    const fit = this.currentFit || this.fullFit();
    const dist = fit.need / Math.max(MIN_ZOOM, z);
    return (2 * Math.tan((this.camera.fov * DEG) / 2) * dist) / Math.max(1, this.app.height);
  }

  private clampPan() {
    const z = this.zoomTarget;
    if (z <= ZOOMED_THRESHOLD) {
      this.panTarget.set(0, 0);
      return;
    }
    const halfW = this.d.Wp + this.d.ov + this.reach;
    const halfH = this.d.Hc / 2 + 0.6;
    const limX = halfW * Math.max(0, 1 - 0.5 / z) + 1.0;
    const limY = halfH * Math.max(0, 1 - 0.5 / z) + 1.0;
    this.panTarget.x = clamp(this.panTarget.x, -limX, limX);
    this.panTarget.y = clamp(this.panTarget.y, -limY, limY);
  }

  private placeReadingPose() {
    const fit = this.fullFit();
    this.root.position.copy(fit.pos);
    this._e.set(this.pitch, 0, 0);
    this._q.setFromEuler(this._e);
    this.root.quaternion.copy(this._q);
    // Reflect the physical book, including turning leaves and bookmark flags.
    // The page shader compensates print/ink UVs so PDF content is never mirrored.
    this.root.scale.set(readingSign(this.look.readingDirection) * fit.scale, fit.scale, fit.scale);
  }

  private placeLightFrame() {
    const fit = this.currentFit || this.fullFit();
    this._e.set(this.pitch, 0, 0);
    this._q.setFromEuler(this._e);
    this.lightFrame.matrix
      .compose(fit.pos, this._q, this._v.set(readingSign(this.look.readingDirection) * fit.scale, fit.scale, fit.scale))
      .multiply(this._m.makeTranslation(0, 0, -this.d.tp / 2));
  }

  private rigNow() {
    const rig = this.light.read(this.lightFrame);
    if (!rig) return;
    this.model.setRig(rig);
    this.rigStale = true;
    this.invalidate();
  }

  private setTable() {
    const tableMat = this.model.mats.table;
    if (!tableMat) return;
    const u = tableMat.uniforms;
    this.app.palette.under(u);
    if (u.inRoom) u.inRoom.value = this.deskSurface ? 1 : 0;
    const here = smoothstep(0.6, 1, this.app.lighting.at);
    const dish = u.dish?.value as THREE.Vector4[] | undefined;
    if (!dish) return;
    dish.forEach((v, i) => {
      const l = this.app.lighting.slots?.[i];
      if (!l || !l.active || l.far || l.cone || !l.feet || here <= 0) {
        v.set(0, 0, 0, 0);
      } else {
        this._v.copy(l.feet[1]!).applyMatrix4(this._inv.copy(this.lightFrame.matrix).invert());
        v.set(this._v.x, this._v.y, l.foot, here * l.there);
      }
    });
  }

  lampFrame() {
    this.placeLightFrame();
    const fit = this.currentFit || this.fullFit();
    const halfW = this.d.Wp + this.d.ov + this.reach;
    const h = this.d.Hc / 2;
    const F = (this._lamps ||= {
      stand: new THREE.Vector3(0, 0, 1),
      center: new THREE.Vector3(),
      at: new THREE.Vector3(),
      aim: (_l: unknown, side: number, v: THREE.Vector3) =>
        v.set(-5 * side, -0.8 * (this.d.Hp / 2 + 3), -34).normalize(),
    });
    F.M = this.lightFrame.matrix;
    F.draw = this.model.group.matrixWorld;
    F.s = fit.scale;
    (F.center as THREE.Vector3).set(0, 0, this.d.tp * 0.5);
    F.rise = (l: { cone?: unknown; rise: number }) => (l.cone ? 34 : l.rise + 1.5);
    F.foot = (l: { cone?: unknown; foot: number }, side: number) => {
      const r = l.foot;
      if (l.cone) return (F.at as THREE.Vector3).set(side * 5, h + 2, -this.d.bt);
      return (F.at as THREE.Vector3).set(side * (halfW + 0.65 * r), h + 0.45 * r, -this.d.bt);
    };
    return F;
  }

  private computeTexHeight() {
    const fit = this.currentFit || this.fullFit();
    const onScreen =
      (this.d.Hp / (2 * Math.tan((this.camera.fov * DEG) / 2) * Math.max(10, fit.dist))) *
      this.app.height *
      this.readingRatio;
    const maxTex = Math.min(this.renderer.capabilities?.maxTextureSize || 2048, this.fullQuality ? this.maxCanvasDim : ZOOM_MAX_TEX_DIM);
    this.texMax = maxTex;
    this.texH = Math.round(this.fullQuality
      ? clamp(onScreen * 2, 2048, maxTex)
      : clamp(onScreen * 1.45, 960, Math.min(this.maxCanvasDim, maxTex, 1850)));
  }

  private dropDetail(page: number) {
    const piece = this.details.get(page);
    if (!piece) return;
    if (piece.leaf.close === piece.tex) piece.leaf.setClose(0, null);
    piece.tex.dispose();
    this.details.delete(page);
  }

  private clearDetails() {
    this.detailGoal = "";
    this.detailTask?.cancel();
    this.renderQueue = this.renderQueue.filter(job => !job.detail);
    for (const page of this.details.keys()) this.dropDetail(page);
  }

  // Once the camera rests, spend the zoom budget on visible paper. Keep the
  // ordinary page underneath during motion and if a detail render fails.
  private sharpenVisibleSpread() {
    if (!this.doc || this.disposed) return;
    const goal = [this.s, this.zoomTarget, this.panTarget.x, this.panTarget.y, this.pitchTarget,
      this.app.width, this.app.height, this.look.readingDirection].join("/");
    if (goal === this.detailGoal) return;
    this.detailGoal = goal;
    this.detailTask?.cancel();
    this.renderQueue = this.renderQueue.filter(job => !job.detail);
    const aspect = this.d.Wp / this.d.Hp;
    const want = Math.round(this.texH * Math.max(1, this.zoomLevel * 0.92));
    const full = computeCappedScale(aspect, 1, want, this.texMax, this.fullQuality ? this.maxCanvasPixels : ZOOM_MAX_TEX_PIXELS) ?? this.texH;
    const crops = new Map<number, { leaf: Leaf; crop: PageCrop }>();
    for (const page of Object.values(pagesAt(this.d.from, this.d.pages, this.s))) {
      if (!page) continue;
      const leaf = this.leafOf.get(this.leafWith(page));
      if (want > full * 1.08 && leaf?.resting) {
        const crop = visibleCrop(leaf.mesh, this.camera, leaf.side === 0, this.look.readingDirection);
        if (crop) crops.set(page, { leaf, crop });
      } else {
        this.requestPage(page, 0, want);
      }
    }
    for (const page of this.details.keys()) if (!crops.has(page)) this.dropDetail(page);
    const budget = this.fullQuality || this.constrained ? this.maxCanvasPixels : ZOOM_MAX_TEX_PIXELS;
    for (const [page, { leaf, crop }] of crops) {
      this.renderQueue.push({ page, height: want, priority: 1, visit: this.visit,
        detail: { crop, leaf, goal, maxPixels: Math.floor(budget / crops.size) } });
    }
    this.pumpRenderQueue();
  }

  // ---- Public API ----
  setDocument(doc: PDFDocumentProxy, pageCount: number, aspect: number, currentPage: number) {
    if (this.disposed) return;
    this.doc = doc;
    this.visit = {};
    this.renderQueue = [];
    this.toneSamples = [];
    this.innerSamples = [];
    this.scanTone = null;
    this.measuredInner = null;
    this.targetDive = 0.78;
    this.clearPageTextures();

    const safePages = Math.max(1, pageCount);
    const safeAspect = clamp(aspect || 0.72, 0.42, 2.2);
    this.d = bookDims(safePages, safeAspect, 1, 1);
    this.s = clamp(spreadOf(1, Math.max(1, currentPage)), 0, this.d.leaves);

    this.placeholder.dispose();
    this.blankPaper.dispose();
    this.placeholder = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: true }), {
      aniso: this.app.maxAniso,
    });
    this.blankPaper = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: false }), {
      aniso: 1,
    });

    this.setupBook();
    this.computeTexHeight();
    // Queue the visible spread first so both open pages render ahead of neighbours.
    this.prefetchSpread(this.s, 0);
    this.refreshAllLeafTextures();
    this.invalidate(10);
  }

  focusPage(page: number) {
    if (this.zoomTarget <= ZOOMED_THRESHOLD) return;
    const side = (page - this.d.from) % 2 === 0 ? 1 : -1;
    this.panTarget.x = readingSign(this.look.readingDirection) * side * this.d.Wp / 2;
    this.panTarget.y = Math.max(0, this.d.Hc / 2 - this.worldPerPx(this.zoomTarget) * this.app.height * .44);
    this.clampPan();
    this.invalidate(8);
  }

  goToPage(page: number) {
    if (this.disposed) return;
    const target = clamp(spreadOf(this.d.from, Math.max(1, page)), 0, this.d.leaves);
    this.focusPage(page);
    if (target === this.s && !this.flights.length && !this.fan) return;
    // Navigation keys and rails can reverse the current leaf before it lands.
    if (!this.fan && this.flights.length === 1 && this.flights[0]!.mode !== "drag") {
      const flight = this.flights[0]!;
      const dir = flight.dir as 1 | -1;
      if (target === this.s || target === this.s + dir) {
        const desired = target === this.s ? -dir : dir;
        if (this.heading(flight) !== desired) {
          this.turnRound(flight);
          return;
        }
        // A second request for the same spread can focus its other page.
        // Settle immediately so the active spread and reported page agree.
      }
    }
    this.jumpTarget = target;
    try {
      if (this.fan) this.updateFlights(Number(this.fan.total));
      this.finishFlights(true);
    } finally {
      this.jumpTarget = null;
    }
    if (target === this.s) return;
    if (prefersReducedMotion()) {
      this.s = target;
      this.onSpreadChanged();
      return;
    }
    const delta = target - this.s;
    if (Math.abs(delta) === 1) {
      this.turnOne(delta > 0 ? 1 : -1);
    } else {
      this.jump(target);
    }
    this.invalidate(8);
  }

  turnBy(delta: 1 | -1) {
    if (this.disposed || (delta > 0 && !this.flights.length && this.s >= spreadOf(this.d.from, this.d.pages))) return;
    if (prefersReducedMotion()) {
      const next = clamp(this.s + delta, 0, this.d.leaves);
      if (next !== this.s) {
        this.s = next;
        this.onSpreadChanged();
      }
      return;
    }
    this.turnOne(delta);
    this.invalidate(8);
  }

  setZoom(zoom: number, immediate = false) {
    if (this.disposed) return;
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(next - this.zoomTarget) < 0.002 && !immediate) return;
    this.zoomTarget = next;
    this.lastReportedZoom = next;
    this.clampPan();
    if (immediate || prefersReducedMotion()) {
      this.zoomLevel = next;
      this.pan.copy(this.panTarget);
      this.placeReadingPose();
      this.placeLightFrame();
      this.computeTexHeight();
    } else {
      this.zoomSettleAt = this.app.clock + 0.28;
    }
    this.invalidate(8);
  }

  resetView() {
    this.setZoom(1, false);
    this.panTarget.set(0, 0);
    this.onZoomChange?.(1);
    this.invalidate(8);
  }

  setTiltDeg(tiltDeg: number, immediate = false) {
    if (this.disposed) return;
    const nextDeg = clamp(
      Number.isFinite(tiltDeg) ? tiltDeg : DEFAULT_TILT_DEG,
      MIN_TILT_DEG,
      MAX_TILT_DEG,
    );
    this.look = { ...this.look, tiltDeg: nextDeg };
    const nextPitch = tiltDegToPitchRad(nextDeg);
    this.pitchTarget = nextPitch;
    if (immediate || prefersReducedMotion()) {
      this.pitch = nextPitch;
      this.pitchVel.v = 0;
      this.placeReadingPose();
      this.placeLightFrame();
      this.rigNow();
      this.lightStale = true;
    }
    this.invalidate(10);
  }

  setAppearance(appearance: Partial<FolioBookAppearance>) {
    if (this.disposed) return;
    const nextTilt = clamp(
      appearance.tiltDeg ?? this.look.tiltDeg,
      MIN_TILT_DEG,
      MAX_TILT_DEG,
    );
    const next: FolioBookAppearance = {
      material: appearance.material ?? this.look.material,
      cloth: appearance.cloth ?? this.look.cloth,
      paper: appearance.paper ?? this.look.paper,
      tiltDeg: nextTilt,
      readingDirection: appearance.readingDirection ?? this.look.readingDirection,
    };
    const visualChanged =
      next.material !== this.look.material ||
      next.cloth !== this.look.cloth ||
      next.paper !== this.look.paper;
    const tiltChanged = Math.abs(next.tiltDeg - this.look.tiltDeg) > 0.05;
    const directionChanged = next.readingDirection !== this.look.readingDirection;
    if (!visualChanged && !tiltChanged && !directionChanged) {
      return;
    }
    if (directionChanged) {
      // Resolve the old gesture before changing its coordinate system.
      if (this.pointerState?.mode === "turn-drag") this.releaseDrag(true);
      this.pointerState = null;
      this.liveStroke?.contact.stop();
      this.liveStroke = null;
      this.updateHighlight();
      this.finishFlights(true);
      this.hover.target = 0;
    }
    this.look = next;
    if (directionChanged) {
      this.measuredInner = null;
      this.innerSamples = [];
      this.refreshAllLeafTextures();
      this.placeReadingPose();
      this.placeLightFrame();
      this.lightStale = true;
      this.invalidate(8);
    }
    if (visualChanged) {
      this.applyAppearanceUniforms();
      if (this.app.lighting.store.dark !== (next.paper === "dark" || this.lightingPreset === "dark")) {
        this.applyLightingPreset(this.lightingPreset, false);
      }
    }
    if (tiltChanged) {
      this.setTiltDeg(next.tiltDeg, false);
    }
  }

  setBookmarks(bookmarks: FolioBookmarkEntry[]) {
    if (this.disposed || this.bookmarks === bookmarks) return;
    this.bookmarks = bookmarks;
    this.rebuildFlagMeshes();
    this.placeReadingPose();
    this.invalidate(6);
  }

  setAnnotations(pages: Record<string, PDFAnnotationStroke[]>) {
    if (this.disposed) return;
    const previous = this.annotations;
    if (pages === previous) return;
    this.annotations = pages;
    // History shares untouched arrays. Only repaint resident pages that changed.
    for (const [page, layer] of this.inkLayers) {
      if (previous[page] === pages[page]) continue;
      if (this.inkBase?.page === page) this.inkBase = undefined;
      layer.dirty = true;
    }
    for (const leaf of this.leafOf.values()) {
      if (this.sidesOf(leaf.k ?? -1).some(n => n && previous[n] !== pages[n])) {
        this.assignLeafTextures(leaf);
        this.invalidate(1);
      }
    }
  }

  setLighting(preset: FolioLightingPreset) {
    if (this.disposed || preset === this.lightingPreset) return;
    this.applyLightingPreset(preset, false);
  }

  private applyLightingPreset(preset: FolioLightingPreset, immediate: boolean) {
    this.lightingPreset = preset;
    const l = this.app.lighting;
    const wantsCandle = preset === "candle";
    const targetRoom: (typeof ROOM_LIGHT_IDS)[number] | null =
      preset === "sun"
        ? "sun"
        : preset === "rain"
          ? "rain"
          : preset === "lamp"
            ? "desk"
            : preset === "oil"
              ? "oil"
              : preset === "fire"
                ? "fire"
                : null;

    if (wantsCandle) {
      l.lightCandle(30);
    } else {
      l.snuffCandle();
    }
    for (const id of ROOM_LIGHT_IDS) {
      l.toggle(id, targetRoom === id);
    }
    // Clear fading inactive light props immediately so switching candle -> oil lamp or sun
    // never renders two fixtures overlapping on the same corner of the table.
    const keepId = wantsCandle ? "candle" : targetRoom;
    const sources = (l as unknown as {
      sources?: Record<
        string,
        { state: string; dim: number; level: number; fire: number; placed: boolean }
      >;
    }).sources;
    if (sources) {
      for (const [id, src] of Object.entries(sources)) {
        if (id !== keepId && src) {
          src.state = "off";
          src.dim = 0;
          src.level = 0;
          src.fire = 0;
          src.placed = false;
        }
      }
    }

    if (preset === "dark" || this.look.paper === "dark") {
      l.store.dark = true;
      l.store.day = 0.25;
      this.app.palette.set("dark", this.look, immediate);
    } else {
      l.store.dark = false;
      l.store.day =
        preset === "daylight"
          ? 1
          : preset === "sun"
            ? 0.72
            : preset === "rain"
              ? 0.52
              : preset === "lamp"
                ? 0.44
                : 0.24;
      this.app.palette.set(preset === "lamp" ? "desk" : "light", this.look, immediate);
    }

    l.at = 1;
    l.update(immediate ? 1 : 0.016);
    if (immediate) {
      lightUniforms.dusk.value = l.store.dark ? 1 : 0;
      this.app.palette.update(10, l.evening);
      this.container.style.backgroundColor = `#${this.app.palette.bg.getHexString()}`;
    }
    this.placeReadingPose();
    this.placeLightFrame();
    this.rigNow();
    this.lightStale = true;
    this.invalidate(10);
  }

  resize(width?: number, height?: number) {
    if (this.disposed) return;
    const w = Math.max(1, width ?? (this.container.clientWidth || 960));
    const h = Math.max(1, height ?? (this.container.clientHeight || 640));
    this.app.width = w;
    this.app.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Keep high-DPI text at normal reading sizes without allocating a
    // second oversized buffer when switching from the room to the desk.
    const dpr = window.devicePixelRatio || 1;
    this.readingRatio = this.fullQuality
      ? Math.min(dpr, Math.sqrt(this.maxCanvasPixels / (w * h)), (this.renderer.capabilities.maxTextureSize || this.maxCanvasDim) / Math.max(w, h))
      : Math.min(dpr, 2, Math.sqrt((this.constrained ? 2_100_000 : 4_200_000) / (w * h)));
    this.motionRatio = Math.min(this.readingRatio, Math.sqrt((this.constrained ? 640_000 : 1_500_000) / (w * h)));
    this.renderer.setDrawingBufferSize(w, h, this.readingRatio);
    this.measureSoloMode();
    this.clampPan();
    this.placeReadingPose();
    this.placeLightFrame();
    this.computeTexHeight();
    this.invalidate(6);
  }

  // ---- Bookmark paper flags ----
  private rebuildFlagMeshes() {
    for (const mesh of this.flagMeshes.values()) {
      if (mesh.parent) mesh.parent.remove(mesh);
    }
    this.flagMeshes.clear();
    this.flags = buildBookmarkFlags(this.bookmarks, this.d.from, this.d.pages, this.d.leaves);
    for (const flag of this.flags) {
      const mesh = createFlagMesh(flag);
      this.flagMeshes.set(flag.key, mesh);
      this.model.group.add(mesh);
    }
    this.updateBookmarkFlags(0);
  }

  private updateBookmarkFlags(dt: number): boolean {
    if (this.flags.length === 0) return false;
    let busy = false;
    const N = this.d.leaves;
    const { shape } = this.model;
    for (const flag of this.flags) {
      const mesh = this.flagMeshes.get(flag.key);
      if (!mesh) continue;
      const wantLift = this.hoveredFlagKey === flag.key ? BOOKMARK_FLAG.LIFT : 0;
      const curLift = (mesh.userData.lift as number) || 0;
      let nextLift = curLift;
      if (Math.abs(curLift - wantLift) > 0.002 && dt > 0) {
        nextLift = curLift + (wantLift - curLift) * (1 - Math.exp(-dt * 16));
        busy = true;
      } else {
        nextLift = wantLift;
      }
      mesh.userData.lift = nextLift;

      const leaf = this.leafOf.get(flag.k);
      if (leaf) {
        const P = leaf.P;
        const n = NARC + 1;
        let i = 1;
        while (i < NARC - 1 && STATIONS[i]! < flag.u) i += 1;
        const top = (NR - 1) * n;
        const readAt = (idx: number, out: THREE.Vector3) =>
          out.set(P[idx * 3]!, P[idx * 3 + 1]!, P[idx * 3 + 2]!);
        readAt(top + i, this._P);
        readAt(top + i + 1, this._T);
        readAt(top + i - 1, this._W);
        this._T.sub(this._W).normalize();
        let j = NR - 2;
        while (j > 0 && LV[NR - 1]! - LV[j]! < 0.02) j -= 1;
        readAt(j * n + i, this._W);
        this._U.copy(this._P).sub(this._W).normalize();
        this._N.crossVectors(this._T, this._U).normalize();
      } else {
        if (this.fan && flag.k >= (this.fan.kMin as number) && flag.k <= (this.fan.kMax as number)) {
          mesh.visible = false;
          continue;
        }
        const sd = flag.k < this.s ? 1 : 0;
        const count = sd ? this.s : N - this.s;
        const depth = sd
          ? (flag.k + 0.5) / Math.max(count, 0.5)
          : (N - flag.k - 0.5) / Math.max(count, 0.5);
        shape.at(
          sd,
          Math.min(depth, 1 - 0.05 / Math.max(0.06, shape.side[sd]?.h || 0.06)),
          flag.u * this.d.Wp,
          this._at,
        );
        this._P.set(this._at.x, this.d.Hp / 2, this._at.z);
        this._T.set(Math.cos(this._at.a), 0, Math.sin(this._at.a));
        this._U.set(0, 1, 0);
        this._N.crossVectors(this._T, this._U).normalize();
      }
      mesh.visible = true;
      writeFlagMatrix(
        mesh.matrix,
        this._P,
        this._T,
        this._U,
        this._N,
        nextLift,
        flag.front ? 1 : -1,
      );
      mesh.matrixWorldNeedsUpdate = true;
    }
    return busy;
  }

  private pickFlag(clientX: number, clientY: number): FolioFlagItem | null {
    if (this.flags.length === 0 || this.fan) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: { flag: FolioFlagItem; dist: number } | null = null;
    for (const flag of this.flags) {
      const mesh = this.flagMeshes.get(flag.key);
      if (!mesh || !mesh.visible || !mesh.parent) continue;
      mesh.updateWorldMatrix(true, false);
      const bx = projectFlagScreenBox(mesh.matrixWorld, this.camera, this.app.width, this.app.height);
      const pad = 6;
      if (x < bx.l - pad || x > bx.r + pad || y < bx.t - pad || y > bx.b) continue;
      const d = Math.hypot(x - (bx.l + bx.r) / 2, (y - (bx.t + bx.b) / 2) * 0.5) + bx.z * 4;
      if (!best || d < best.dist) best = { flag, dist: d };
    }
    return best?.flag ?? null;
  }

  // ---- Page analysis (gutter fold easing & scan tone detection) ----
  private sampleRenderedPage(canvas: HTMLCanvasElement, pageNum: number) {
    if (this.toneSamples.length < 3 && pageNum >= Math.min(3, Math.ceil(this.d.pages / 8))) {
      try {
        const tone = measureMarginTone(canvas);
        if (tone) {
          this.toneSamples.push(tone);
          if (this.toneSamples.length === 3) {
            const hex = medianToneHex(this.toneSamples);
            if (hex && hex !== this.scanTone) {
              this.scanTone = hex;
              this.applyAppearanceUniforms();
            }
          }
        }
      } catch {
        // Ignore cross-origin/tainted canvas errors gracefully.
      }
    }
    if (
      this.measuredInner == null &&
      this.innerSamples.length < 6 &&
      pageNum >= Math.min(3, Math.ceil(this.d.pages / 8)) &&
      !this.innerSamples.some(([p]) => p === pageNum)
    ) {
      try {
        const right = isRightPage(this.d.from, pageNum);
        const margin = measureInnerMargin(canvas, this.look.readingDirection === "rtl" ? !right : right);
        if (margin != null) {
          this.innerSamples.push([pageNum, margin]);
          if (this.innerSamples.length >= 2) {
            const nextInner = computeInnerOf(this.innerSamples);
            if (nextInner != null) {
              this.measuredInner = nextInner;
              this.targetDive = diveForInner(nextInner);
              this.invalidate(4);
            }
          }
        }
      } catch {
        // Skip inner margin sample if canvas read fails.
      }
    }
  }

  // ---- Page rendering (Shelf authenticated Range PDFDocumentProxy) ----
  private get previewHeight() {
    return this.constrained ? Math.min(800, this.texH) : this.texH;
  }

  private pageTexture(n: number): THREE.Texture {
    const rec = this.pages.get(n);
    if (rec?.tex) return rec.tex;
    this.requestPage(n, 3, this.previewHeight);
    return this.placeholder;
  }

  private requestPage(n: number, priority = 2, height = this.texH) {
    if (this.disposed || !this.doc) return;
    if (n < firstInside(this.d.from) || n > this.d.pages) return;
    let rec = this.pages.get(n);
    if (!rec) {
      rec = { tex: null, height: 0, pending: 0 };
      this.pages.set(n, rec);
    }
    const enough = height * 0.9;
    if (rec.height >= enough) return;
    const existing = this.renderQueue.find((j) => !j.detail && j.page === n);
    if (rec.pending >= enough) {
      if (existing) existing.priority = Math.min(existing.priority, priority);
      return;
    }
    rec.pending = height;
    if (existing) {
      existing.priority = Math.min(existing.priority, priority);
      existing.height = Math.max(existing.height, height);
    } else {
      this.renderQueue.push({ page: n, height, priority, visit: this.visit });
    }
    this.pumpRenderQueue();
  }

  private pumpRenderQueue() {
    if (this.renderRunning || this.disposed || !this.doc) return;
    const next = this.renderQueue.sort((a, b) => a.priority - b.priority).shift();
    if (!next) return;
    this.renderRunning = true;
    this.activePage = next.page;
    void this.renderPageJob(next)
      .catch((cause: unknown) => {
        if (next.detail || this.disposed || next.visit !== this.visit) return;
        const name = cause instanceof Error ? cause.name : "";
        if (name === "RenderingCancelledException" || name === "AbortException") return;
        this.onRenderError?.(
          cause instanceof Error ? cause.message : "Could not render this page.",
        );
      })
      .finally(() => {
        this.activePage = 0;
        this.renderRunning = false;
        if (!this.disposed && this.renderQueue.length > 0) {
          this.pumpRenderQueue();
        }
      });
  }

  private async renderPageJob(job: PageJob) {
    const doc = this.doc;
    if (!doc || this.disposed || job.visit !== this.visit) return;
    const { detail } = job;
    const stale = () => this.disposed || job.visit !== this.visit || (detail && (
      detail.goal !== this.detailGoal || this.leafOf.get(this.leafWith(job.page)) !== detail.leaf ||
      !detail.leaf.resting || this.sidesOf(detail.leaf.k ?? -1)[detail.leaf.side] !== job.page));
    const pdfPage = await doc.getPage(job.page);
    try {
      if (stale()) return;
      const aspect = this.d.Wp / this.d.Hp;
      const pageMaxDim = job.height > this.maxCanvasDim ? Math.max(this.maxCanvasDim, this.texMax) : this.maxCanvasDim;
      const pageMaxPixels = job.height > this.maxCanvasDim ? Math.max(this.maxCanvasPixels, ZOOM_MAX_TEX_PIXELS) : this.maxCanvasPixels;
      const { canvas, task } = renderPageCanvas(pdfPage, aspect, job.height,
        detail ? this.texMax : pageMaxDim, detail?.maxPixels ?? pageMaxPixels, detail?.crop);
      if (detail) this.detailTask = task;
      this.activeTasks.add(task);
      try {
        await task.promise;
      } finally {
        this.activeTasks.delete(task);
        if (task === this.detailTask) this.detailTask = undefined;
      }

      if (stale()) {
        canvas.width = canvas.height = 1;
        return;
      }

      // Always create a fresh CanvasTexture per rendered page so WebGL2 immutable texStorage2D
      // never overflows, then free the 2D canvas right after GPU upload.
      const tex = canvasTexture(canvas, { aniso: this.app.maxAniso });
      tex.onUpdate = () => {
        canvas.width = canvas.height = 1;
        tex.onUpdate = null;
      };
      if (detail) {
        this.dropDetail(job.page);
        detail.leaf.setClose(detail.leaf.side, tex, detail.crop);
        this.details.set(job.page, { leaf: detail.leaf, tex });
        this.invalidate(1);
        return;
      }

      this.sampleRenderedPage(canvas, job.page);

      const rec = this.pages.get(job.page) ?? { tex: null, height: 0, pending: 0 };
      this.pages.set(job.page, rec);
      if (rec.pending === job.height) rec.pending = 0;

      if (rec.tex) rec.tex.dispose();
      rec.tex = tex;
      rec.height = job.height;
      this.onRenderError?.(null);

      const leaf = this.leafOf.get(this.leafWith(job.page));
      if (leaf) this.assignLeafTextures(leaf);
      this.evictPages();
      if (leaf) this.invalidate(1);
    } finally {
      pdfPage.cleanup();
    }
  }

  private refreshAllLeafTextures() {
    for (const leaf of this.leafOf.values()) {
      this.assignLeafTextures(leaf);
    }
    this.invalidate(4);
  }

  private prefetchSpread(s: number, priority = 1) {
    const { left, right } = pagesAt(this.d.from, this.d.pages, s);
    const keepMin = (left ?? right ?? 1) - 4;
    const keepMax = (right ?? left ?? 1) + 4;
    // A long jump should not queue behind a complex offscreen PDF raster.
    if (this.activePage && (this.activePage < keepMin || this.activePage > keepMax) &&
        !this.leafOf.has(this.leafWith(this.activePage))) {
      const record = this.pages.get(this.activePage);
      if (record) record.pending = 0;
      for (const task of this.activeTasks) task.cancel();
    }
    this.renderQueue = this.renderQueue.filter(job => {
      if (job.detail) return job.page === left || job.page === right;
      if (job.page >= keepMin && job.page <= keepMax) return true;
      const record = this.pages.get(job.page);
      if (record) record.pending = 0;
      return false;
    });
    if (right) this.requestPage(right, priority);
    if (left) this.requestPage(left, priority);
    const preview = this.previewHeight;
    const next = pagesAt(this.d.from, this.d.pages, s + 1);
    if (next.left) this.requestPage(next.left, priority + 2, preview);
    if (next.right) this.requestPage(next.right, priority + 2, preview);
    const prev = pagesAt(this.d.from, this.d.pages, s - 1);
    if (prev.right) this.requestPage(prev.right, priority + 3, preview);
    if (prev.left) this.requestPage(prev.left, priority + 3, preview);
  }

  private evictPages() {
    this.evictInkLayers();
    if (this.pages.size <= 6) return;
    const { left, right } = pagesAt(this.d.from, this.d.pages, this.s);
    const lo = (left ?? right ?? 1) - 2;
    const hi = (right ?? left ?? 1) + 2;
    for (const [n, rec] of this.pages) {
      if ((n < lo || n > hi) && !this.leafOf.has(this.leafWith(n))) {
        rec.tex?.dispose();
        this.pages.delete(n);
      }
    }
  }

  private evictInkLayers() {
    // Keep every airborne page's ink until its turn settles.
    if (this.flights.length || this.lifted || this.fan) return;
    const { left, right } = pagesAt(this.d.from, this.d.pages, this.s);
    const lo = (left ?? right ?? 1) - 2;
    const hi = (right ?? left ?? 1) + 2;
    for (const [page, layer] of this.inkLayers) {
      if ((page >= lo && page <= hi) || this.liveStroke?.page === page) continue;
      layer.tex.dispose();
      layer.canvas.width = layer.canvas.height = 1;
      this.inkLayers.delete(page);
    }
    for (const leaf of this.leafOf.values()) {
      const [front, back] = this.sidesOf(leaf.k ?? -1);
      leaf.setInk(front ? this.inkLayers.get(front)?.tex ?? null : null, back ? this.inkLayers.get(back)?.tex ?? null : null);
    }
  }

  private clearPageTextures() {
    this.clearDetails();
    for (const task of this.activeTasks) {
      try {
        task.cancel();
      } catch {
        // Ignore already-settled tasks.
      }
    }
    this.activeTasks.clear();
    for (const rec of this.pages.values()) {
      rec.tex?.dispose();
    }
    this.pages.clear();
  }

  // ---- Pointer picking, hover peel, zoom, pan, double-click, and flags ----
  ndc(clientX: number, clientY: number): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    return this._ndc.set(x, y);
  }

  private hitPage(clientX: number, clientY: number, target?: Leaf): {
    leaf: Leaf;
    page: number;
    front: boolean;
    u: number;
    v: number;
    uvx: number;
  } | null {
    const meshes: THREE.Mesh[] = [];
    for (const leaf of this.leafOf.values()) {
      if (leaf.resting && (!target || leaf === target)) meshes.push(leaf.mesh);
    }
    if (meshes.length === 0) return null;
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    if (!hit || !hit.uv) return null;
    const leaf = hit.object.userData.leaf as Leaf | undefined;
    if (!leaf || leaf.k == null) return null;
    const front = leaf.side === 0;
    const sides = this.sidesOf(leaf.k);
    const page = front ? sides[0] : sides[1];
    if (!page) return null;
    const documentUV = pageUvToDocument(hit.uv.x, hit.uv.y, front, this.look.readingDirection);
    return {
      leaf,
      page,
      front,
      u: clampNorm(documentUV.u),
      v: clampNorm(documentUV.v),
      uvx: hit.uv.x,
    };
  }

  private updateHighlight(end?: PagePoint) {
    const previous = this.highlightEnd;
    this.highlightEnd = end;
    const live = this.liveStroke;
    const start = live?.stroke.points[0];
    this.highlightPreview = end && live && start && this.doc
      ? cachedHighlightRange(this.doc, { page: live.page, u: start[0]!, v: start[1]! }, end, live.stroke) ?? undefined
      : undefined;
    if (previous && previous.page !== end?.page) this.markInkDirty(previous.page);
    if (end) {
      if (live && live.page !== end.page) this.markInkDirty(live.page);
      this.markInkDirty(end.page);
    }
  }

  private tryEraseAt(page: number, u: number, v: number) {
    const list = this.annotations[String(page)];
    if (!list || list.length === 0) return;
    const id = hitTestStroke(list, u, v, (this.toolWidth ?? 0.036) / 2, this.erasedStrokes.get(page), this.d.Wp / this.d.Hp);
    if (id && id !== this.lastErasedId) {
      this.lastErasedId = id;
      const erased = this.erasedStrokes.get(page) ?? new Set<string>();
      erased.add(id);
      this.erasedStrokes.set(page, erased);
      this.markInkDirty(page);
    }
  }

  private finishEraseGesture(cancelled: boolean) {
    const erased = this.erasedStrokes;
    this.erasedStrokes = new Map();
    this.lastErasedId = null;
    if (!cancelled && erased.size > 0 && this.onEraseStrokes) {
      // Retain the visual result until React delivers the committed snapshot.
      this.annotations = eraseStrokesFromPages(this.annotations, erased);
      this.onEraseStrokes(erased);
    }
    for (const page of erased.keys()) this.markInkDirty(page);
  }

  bookPoint(clientX: number, clientY: number): { x: number; y: number } | null {
    this.model.group.updateWorldMatrix(true, false);
    this._inv.copy(this.model.group.matrixWorld).invert();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    this.raycaster.ray.applyMatrix4(this._inv);
    this._plane.set(this._v.set(0, 0, 1), -Math.max(this.model.shape.hL, this.model.shape.hR));
    if (!this.raycaster.ray.intersectPlane(this._plane, this._hit)) return null;
    return { x: this._hit.x, y: this._hit.y };
  }

  private hitEdge(clientX: number, clientY: number, bp = this.bookPoint(clientX, clientY)): 1 | -1 | 0 {
    if (!bp || Math.abs(bp.y) > this.d.Hp / 2 + 1.0) return 0;
    const halfW = this.d.Wp + this.d.ov + this.reach;
    const ax = Math.abs(bp.x);
    if (ax > this.d.Wp * 0.72 && ax < halfW + EDGE_BEYOND_CM) {
      return bp.x > 0 ? 1 : -1;
    }
    return 0;
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.disposed) return;
    const touch = this.pointers.get(e.pointerId);
    if (touch) {
      const other = this.pinching && [...this.pointers.values()].find(p => p !== touch);
      if (this.pinching && other && this.pointers.size === 2) {
        const before = Math.hypot(touch.x - other.x, touch.y - other.y);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        const rect = this.renderer.domElement.getBoundingClientRect();
        const x = (touch.x + other.x - rect.width) / 2 - rect.left;
        const y = (rect.height - touch.y - other.y) / 2 + rect.top;
        const next = clamp(this.zoomTarget * after / Math.max(1, before), MIN_ZOOM, MAX_ZOOM);
        const prevScale = this.worldPerPx(this.zoomTarget);
        const scale = this.worldPerPx(next);
        this.panTarget.x += x * (prevScale - scale) - (e.clientX - touch.x) * scale / 2;
        this.panTarget.y += y * (prevScale - scale) + (e.clientY - touch.y) * scale / 2;
        this.zoomTarget = next;
        this.clampPan();
        this.zoomSettleAt = this.app.clock + 0.25;
        this.invalidate(8);
      }
      touch.x = e.clientX;
      touch.y = e.clientY;
      if (this.pinching) return;
    }
    if (this.pointerState && e.pointerId === this.pointerState.pointerId) {
      const st = this.pointerState;
      const now = performance.now();
      const dt = Math.max(1, now - st.lastT);
      st.vx = ((e.clientX - st.lastX) / dt) * 1000;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      st.lastT = now;

      if (st.mode === "ink" && this.liveStroke && st.inkLeaf && st.inkPage != null) {
        this.liveStroke.contact.update(e);
        const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
        const samples = events.length > 0 ? events : [e];
        let added = false;
        // High keeps every coalesced sample. Other tiers always include the newest point.
        const count = this.fullQuality ? samples.length : Math.min(samples.length, this.constrained ? 2 : 6);
        for (let i = 1; i <= count; i++) {
          const ev = samples[Math.ceil(i * samples.length / count) - 1]!;
          const selecting = this.liveStroke.stroke.tool === "highlighter" && this.marks.onHighlight;
          const hit = this.hitPage(ev.clientX, ev.clientY, selecting ? undefined : st.inkLeaf);
          if (selecting && hit && i === count) this.updateHighlight({ page: hit.page, u: hit.u, v: hit.v });
          if (!hit || hit.leaf !== st.inkLeaf || hit.front !== st.inkFront || hit.page !== st.inkPage) {
            continue;
          }
          const pts = this.liveStroke.stroke.points;
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(hit.u - prev[0]!, hit.v - prev[1]!) >= 0.00025) {
            pts.push([hit.u, hit.v]);
            // Bound live memory even with coalesced pointer samples. Compact in
            // batches so long strokes continue to the pointer, without repeatedly
            // discarding the same part of the gesture on every event.
            if (pts.length >= MAX_STROKE_POINTS * 2) {
              this.liveStroke.stroke.points = boundStrokePoints(pts);
            }
            added = true;
          }
        }
        if (added) {
          this.markInkDirty(st.inkPage);
        }
        return;
      }

      if (st.mode === "select-drag" && this.selectDrag && st.inkLeaf) {
        const hit = this.hitPage(e.clientX, e.clientY, st.inkLeaf);
        if (hit && hit.leaf === st.inkLeaf && hit.front === st.inkFront && hit.page === this.selectDrag.page) {
          const aspect = this.d.Wp / this.d.Hp;
          const selected = (this.annotations[String(this.selectDrag.page)] ?? []).filter(s => this.selectDrag!.ids.has(s.id));
          const delta = clampMoveDelta(selected, hit.u - this.selectDrag.startU, hit.v - this.selectDrag.startV, aspect);
          this.selectDrag.du = delta.du;
          this.selectDrag.dv = delta.dv;
          if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) > 3) {
            this.selectDrag.moved = true;
          }
          this.markInkDirty(this.selectDrag.page);
        }
        return;
      }

      if (st.mode === "select-box" && this.selectBox && st.inkLeaf) {
        const hit = this.hitPage(e.clientX, e.clientY, st.inkLeaf);
        if (hit && hit.leaf === st.inkLeaf && hit.front === st.inkFront && hit.page === this.selectBox.page) {
          this.selectBox.curU = hit.u;
          this.selectBox.curV = hit.v;
          this.markInkDirty(this.selectBox.page);
        }
        return;
      }

      if (st.mode === "erase" && st.inkLeaf) {
        const hit = this.hitPage(e.clientX, e.clientY, st.inkLeaf);
        if (hit && hit.leaf === st.inkLeaf && hit.front === st.inkFront) {
          this.tryEraseAt(hit.page, hit.u, hit.v);
        }
        return;
      }

      if (st.mode === "tilt") {
        const nextTilt = clamp(st.tiltStartDeg + (e.clientY - st.startY) * 0.14, MIN_TILT_DEG, MAX_TILT_DEG);
        this.setTiltDeg(nextTilt, false);
        this.renderer.domElement.style.cursor = "ns-resize";
        return;
      }

      if (st.mode === "pan") {
        const wpp = this.worldPerPx(this.zoomTarget);
        this.panTarget.x = st.panStart.x - (e.clientX - st.startX) * wpp;
        this.panTarget.y = st.panStart.y + (e.clientY - st.startY) * wpp;
        this.clampPan();
        this.renderer.domElement.style.cursor = "grabbing";
        this.invalidate(4);
        return;
      }

      if (
        st.mode === "turn-pending" &&
        Math.hypot(e.clientX - st.startX, e.clientY - st.startY) > 6
      ) {
        st.mode = "turn-drag";
        this.startDrag(st.dir, st.startX, st.startY, false);
      }
      if (st.mode === "turn-drag") {
        this.updateDrag(e.clientX, e.clientY);
      }
      return;
    }

    if (this.tool === "select") {
      const hit = this.hitPage(e.clientX, e.clientY);
      if (hit) {
        const list = this.annotations[String(hit.page)] ?? [];
        const aspect = this.d.Wp / this.d.Hp;
        const pagePxH = this.d.Hp / Math.max(0.0001, this.worldPerPx());
        const pagePxW = pagePxH * aspect;
        if (this.selection?.page === hit.page && this.selection.ids.size > 0) {
          const box = selectionVisualBounds(list.filter(s => this.selection!.ids.has(s.id)), aspect);
          if (box && pointInRect(hit.u, hit.v, box, 8 / pagePxW, 8 / pagePxH)) {
            this.renderer.domElement.style.cursor = "move";
            return;
          }
        }
        if (hitTestStroke(list, hit.u, hit.v, 0.012, undefined, aspect)) {
          this.renderer.domElement.style.cursor = "move";
          return;
        }
      }
      this.renderer.domElement.style.cursor = "default";
      return;
    }

    if (this.tool !== "read") {
      this.renderer.domElement.style.cursor = this.tool === "text" ? "text" : "crosshair";
      return;
    }

    // Hover bookmark flag first (sticks out above the head edge).
    const flag = this.pickFlag(e.clientX, e.clientY);
    const nextFlagKey = flag ? flag.key : null;
    if (nextFlagKey !== this.hoveredFlagKey) {
      this.hoveredFlagKey = nextFlagKey;
      this.invalidate(6);
    }
    if (flag) {
      this.hover.target = 0;
      this.renderer.domElement.style.cursor = "pointer";
      return;
    }

    if (this.zoomed) {
      if (this.hover.target) this.invalidate();
      this.hover.target = 0;
      this.renderer.domElement.style.cursor = "grab";
      return;
    }

    const bp = this.bookPoint(e.clientX, e.clientY);
    const edge = this.hitEdge(e.clientX, e.clientY, bp);
    if (!edge || !bp) {
      if (this.hover.target !== 0) {
        this.hover.target = 0;
        this.invalidate(4);
      }
      this.renderer.domElement.style.cursor = "default";
      return;
    }

    const k = edge > 0 ? this.s : this.s - 1;
    if (k < 0 || k >= this.d.leaves) {
      if (this.hover.target) this.invalidate();
      this.hover.target = 0;
      this.renderer.domElement.style.cursor = "default";
      return;
    }
    this.hover.side = edge;
    this.hover.gu = clamp((bp.x * edge) / this.d.Wp, 0, 1);
    this.hover.gv = clamp(bp.y / this.d.Hp, -0.5, 0.5);
    this.hover.target = 1;
    this.renderer.domElement.style.cursor = "pointer";
    this.invalidate(4);
  };

  private onPointerDown = (e: PointerEvent) => {
    if (this.disposed || !this.canTurn()) return;

    if (this.pointerState?.mode === "ink" && !this.pointers.size && e.pointerType === "touch") return;
    if (e.pointerType === "touch") {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
      try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* Synthetic touch */ }
      if (this.pointers.size > 1) {
        if (this.pointerState?.mode === "turn-drag") this.releaseDrag(true);
        if (this.pointerState?.mode === "erase") this.finishEraseGesture(true);
        if (this.selectDrag) {
          const page = this.selectDrag.page;
          this.selectDrag = null;
          this.markInkDirty(page);
        }
        if (this.selectBox) {
          const page = this.selectBox.page;
          this.selectBox = null;
          this.markInkDirty(page);
        }
        const live = this.liveStroke;
        live?.contact.stop();
        this.liveStroke = null;
        this.updateHighlight();
        if (live) this.markInkDirty(live.page);
        this.pointerState = null;
        this.pinching = true;
        return;
      }
    }

    // Shift + drag (or middle-button drag) tilts smoothly between overhead top view and classic angle.
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      this.pointerState = {
        pointerId: e.pointerId,
        mode: "tilt",
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        lastT: performance.now(),
        vx: 0,
        dir: 1,
        panStart: this.panTarget.clone(),
        tiltStartDeg: this.look.tiltDeg,
      };
      this.renderer.domElement.style.cursor = "ns-resize";
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic capture failures.
      }
      return;
    }

    if (e.button !== 0) return;

    const flag = this.tool === "read" && this.pickFlag(e.clientX, e.clientY);
    if (flag) {
      this.finishFlights(true);
      this.goToPage(flag.page);
      return;
    }

    // Active 3D drawing, selection, or erasing tool: raycast straight onto the curved 3D page mesh.
    if (this.tool === "select") {
      const hit = this.hitPage(e.clientX, e.clientY);
      if (!hit) {
        if (!e.shiftKey) this.emitSelection(null);
        return;
      }
      e.preventDefault();
      const list = this.annotations[String(hit.page)] ?? [];
      const aspect = this.d.Wp / this.d.Hp;
      const pagePxH = this.d.Hp / Math.max(0.0001, this.worldPerPx());
      const pagePxW = pagePxH * aspect;
      const baseState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        lastT: performance.now(),
        vx: 0,
        dir: 1 as const,
        panStart: this.panTarget.clone(),
        tiltStartDeg: this.look.tiltDeg,
        inkLeaf: hit.leaf,
        inkFront: hit.front,
        inkPage: hit.page,
        shiftKey: e.shiftKey,
      };
      if (!e.shiftKey && this.selection?.page === hit.page && this.selection.ids.size > 0) {
        const box = selectionVisualBounds(list.filter(s => this.selection!.ids.has(s.id)), aspect);
        if (box && pointInRect(hit.u, hit.v, box, 8 / pagePxW, 8 / pagePxH)) {
          this.selectDrag = {
            page: hit.page, ids: this.selection.ids, startU: hit.u, startV: hit.v, du: 0, dv: 0, moved: false,
          };
          this.pointerState = { ...baseState, mode: "select-drag" };
          this.renderer.domElement.style.cursor = "grabbing";
          this.markInkDirty(hit.page);
          try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* Ignore */ }
          return;
        }
      }
      const hitId = hitTestStroke(list, hit.u, hit.v, 0.012, undefined, aspect);
      if (hitId) {
        const groupIds = expandHighlightGroup(list, hitId);
        if (e.shiftKey) {
          const next = new Set(this.selection?.page === hit.page ? this.selection.ids : []);
          const allSelected = [...groupIds].every(id => next.has(id));
          for (const id of groupIds) {
            if (allSelected) next.delete(id);
            else next.add(id);
          }
          this.emitSelection(next.size ? { page: hit.page, ids: next } : null);
          return;
        }
        this.emitSelection({ page: hit.page, ids: groupIds });
        this.selectDrag = {
          page: hit.page, ids: groupIds, startU: hit.u, startV: hit.v, du: 0, dv: 0, moved: false,
        };
        this.pointerState = { ...baseState, mode: "select-drag" };
        this.renderer.domElement.style.cursor = "grabbing";
        this.markInkDirty(hit.page);
        try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* Ignore */ }
        return;
      }
      this.selectBox = { page: hit.page, startU: hit.u, startV: hit.v, curU: hit.u, curV: hit.v };
      this.pointerState = { ...baseState, mode: "select-box" };
      try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* Ignore */ }
      return;
    }

    if (this.tool !== "read") {
      const hit = this.hitPage(e.clientX, e.clientY);
      if (hit) {
        e.preventDefault();
        if (this.tool === "eraser" || this.tool === "text") {
          if (this.tool === "eraser") {
            this.lastErasedId = null;
            this.tryEraseAt(hit.page, hit.u, hit.v);
          }
          this.pointerState = {
            pointerId: e.pointerId,
            mode: this.tool === "text" ? "text" : "erase",
            labelStart: this.tool === "text" ? { page: hit.page, u: hit.u, v: hit.v } : undefined,
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            lastT: performance.now(),
            vx: 0,
            dir: 1,
            panStart: this.panTarget.clone(),
            tiltStartDeg: this.look.tiltDeg,
            inkLeaf: hit.leaf,
            inkFront: hit.front,
            inkPage: hit.page,
          };
        } else {
          const defaults = TOOL_DEFAULTS[this.tool];
          const stroke: PDFAnnotationStroke = {
            id: generateStrokeId(),
            tool: this.tool,
            color: this.inkColor || defaults.color,
            width: this.toolWidth ?? defaults.width,
            opacity: defaults.opacity,
            points: [[hit.u, hit.v]],
          };
          this.liveStroke = { page: hit.page, stroke,
            contact: inkContact(stroke, e, () => this.markInkDirty(hit.page)) };
          this.markInkDirty(hit.page);
          this.pointerState = {
            pointerId: e.pointerId,
            mode: "ink",
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            lastT: performance.now(),
            vx: 0,
            dir: 1,
            panStart: this.panTarget.clone(),
            tiltStartDeg: this.look.tiltDeg,
            inkLeaf: hit.leaf,
            inkFront: hit.front,
            inkPage: hit.page,
          };
        }
        try {
          this.renderer.domElement.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic capture failures.
        }
      }
      // Even misses near a corner belong to the marking tool.
      return;
    }

    // Zoomed in: dragging anywhere pans smoothly instead of accidentally turning pages.
    if (this.zoomed) {
      this.pointerState = {
        pointerId: e.pointerId,
        mode: "pan",
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        lastT: performance.now(),
        vx: 0,
        dir: 1,
        panStart: this.panTarget.clone(),
        tiltStartDeg: this.look.tiltDeg,
      };
      this.renderer.domElement.style.cursor = "grabbing";
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic capture failures.
      }
      return;
    }

    const hit = this.hitPage(e.clientX, e.clientY);
    const dir: 1 | -1 | 0 = hit
      ? hit.uvx > 0.25
        ? hit.front
          ? 1
          : -1
        : 0
      : this.hitEdge(e.clientX, e.clientY);
    if (!dir || (dir > 0 && !this.flights.length && this.s >= spreadOf(this.d.from, this.d.pages))) {
      if (hit) this.marks.onInkTap?.(hit, this.d.Wp / this.d.Hp, undefined,
        { x: e.clientX, y: e.clientY, height: this.d.Hp / this.worldPerPx() });
      return;
    }

    this.pointerState = {
      pointerId: e.pointerId,
      mode: "turn-pending",
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastT: performance.now(),
      vx: 0,
      dir,
      panStart: this.panTarget.clone(),
      tiltStartDeg: this.look.tiltDeg,
    };
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic capture failures.
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (this.pointers.delete(e.pointerId) && this.pinching) {
      if (this.pointers.size === 1) {
        this.lastReportedZoom = this.zoomTarget;
        this.onZoomChange?.(this.zoomTarget);
      }
      if (!this.pointers.size) this.pinching = false;
      return;
    }
    if (this.disposed || !this.pointerState || e.pointerId !== this.pointerState.pointerId) return;
    const st = this.pointerState;
    if (st.mode === "ink" && e.type === "pointerup" &&
        (e.clientX !== st.lastX || e.clientY !== st.lastY)) this.onPointerMove(e);
    this.pointerState = null;
    try {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic release failures.
    }
    if (st.mode === "select-drag") {
      const drag = this.selectDrag;
      this.selectDrag = null;
      if (drag) {
        if (e.type === "pointerup" && drag.moved && (drag.du !== 0 || drag.dv !== 0)) {
          const aspect = this.d.Wp / this.d.Hp;
          this.annotations = moveStrokesInPages(this.annotations, drag.page, drag.ids, drag.du, drag.dv, aspect);
          this.onMoveStrokes?.(drag.page, drag.ids, drag.du, drag.dv, aspect);
        }
        this.markInkDirty(drag.page);
      }
      this.renderer.domElement.style.cursor = "move";
      this.invalidate(4);
      return;
    }
    if (st.mode === "select-box") {
      const box = this.selectBox;
      this.selectBox = null;
      if (box) {
        if (e.type === "pointerup") {
          if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) > 4) {
            const list = this.annotations[String(box.page)] ?? [];
            const hits = hitTestBox(list, box.startU, box.startV, box.curU, box.curV, this.d.Wp / this.d.Hp);
            const next = new Set(st.shiftKey && this.selection?.page === box.page ? this.selection.ids : []);
            for (const id of hits) next.add(id);
            this.emitSelection(next.size ? { page: box.page, ids: next } : null);
          } else if (!st.shiftKey) {
            this.emitSelection(null);
          }
        }
        this.markInkDirty(box.page);
      }
      this.renderer.domElement.style.cursor = "default";
      this.invalidate(4);
      return;
    }
    if (st.mode === "text") {
      const end = e.type === "pointerup" && this.hitPage(e.clientX, e.clientY);
      if (end && st.labelStart) {
        finishLabelGesture(this.marks, st.labelStart, end, this.d.Wp / this.d.Hp,
          Math.hypot(st.startX - e.clientX, st.startY - e.clientY),
          { x: st.startX, y: st.startY, height: this.d.Hp / this.worldPerPx() });
      }
      return;
    }
    if (st.mode === "ink") {
      const live = this.liveStroke;
      const end = this.highlightEnd;
      live?.contact.stop();
      this.liveStroke = null;
      this.updateHighlight();
      if (live) {
        if (e.type === "pointerup") {
          const { page, stroke } = live;
          const [u, v] = stroke.points[0]!;
          const start = { page, u: u!, v: v! };
          const aspect = this.d.Wp / this.d.Hp;
          const tapped = (!end || end.page === page) &&
            highlightTap(stroke, aspect, this.d.Hp / this.worldPerPx());
          if (!(tapped && this.marks.onInkTap?.(start, aspect, stroke))) {
            const lines = stroke.tool === "highlighter" && this.doc && this.marks.onHighlight &&
              cachedHighlightRange(this.doc, start, end ?? start, stroke);
            if (lines) this.marks.onHighlight?.(lines);
            else {
              finishDot(stroke);
              this.onCommitStroke?.(page, { ...stroke, points: boundStrokePoints(stroke.points) });
            }
          }
        }
        this.markInkDirty(live.page);
      }
      this.renderer.domElement.style.cursor = "crosshair";
      this.invalidate(4);
      return;
    }
    if (st.mode === "erase") {
      this.finishEraseGesture(e.type === "pointercancel");
      this.renderer.domElement.style.cursor = "crosshair";
      this.invalidate(4);
      return;
    }
    if (st.mode === "tilt") {
      this.onTiltChange?.(this.look.tiltDeg);
      this.renderer.domElement.style.cursor = this.zoomed ? "grab" : "default";
      this.invalidate(4);
      return;
    }
    if (e.type === "pointerup" && (st.mode === "pan" || st.mode === "turn-pending") &&
        Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 6) {
      const hit = this.hitPage(e.clientX, e.clientY);
      if (hit && this.marks.onInkTap?.(hit, this.d.Wp / this.d.Hp, undefined,
        { x: e.clientX, y: e.clientY, height: this.d.Hp / this.worldPerPx() })) {
        this.renderer.domElement.style.cursor = this.zoomed ? "grab" : "default";
        return;
      }
    }
    if (st.mode === "pan") {
      this.renderer.domElement.style.cursor = this.zoomed ? "grab" : "default";
      this.invalidate(4);
      return;
    }
    if (st.mode === "turn-drag") {
      this.releaseDrag(e.type === "pointercancel", st.vx * readingSign(this.look.readingDirection));
    } else if (e.type !== "pointercancel") {
      this.turnBy(st.dir);
    }
    this.invalidate(6);
  };

  private onContextMenu = (e: MouseEvent) => {
    if (this.tool !== "read") e.preventDefault();
  };

  private onDoubleClick = (e: MouseEvent) => {
    if (this.disposed || this.tool !== "read") return;
    if (this.zoomed) {
      this.resetView();
      return;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const relY = 0.5 - (e.clientY - rect.top) / Math.max(1, rect.height);
    const nextZoom = 1.85;
    const wpp = this.worldPerPx(1);
    this.panTarget.set(relX * this.app.width * wpp * 0.65, relY * this.app.height * wpp * 0.65);
    this.zoomTarget = nextZoom;
    this.lastReportedZoom = nextZoom;
    this.clampPan();
    this.zoomSettleAt = this.app.clock + 0.28;
    this.onZoomChange?.(nextZoom);
    this.invalidate(10);
  };

  private onWheel = (e: WheelEvent) => {
    if (this.disposed) return;
    e.preventDefault();
    const factor = Math.pow(1.0018, -e.deltaY);
    const next = clamp(this.zoomTarget * factor, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(next - this.zoomTarget) < 0.001) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = rect.height / 2 - (e.clientY - rect.top);
    const wpp0 = this.worldPerPx(this.zoomTarget);
    const wpp1 = this.worldPerPx(next);
    this.panTarget.x += cx * (wpp0 - wpp1);
    this.panTarget.y += cy * (wpp0 - wpp1);
    this.zoomTarget = next;
    this.clampPan();
    this.zoomSettleAt = this.app.clock + 0.25;
    const crossedZoom = (next > ZOOMED_THRESHOLD) !== (this.lastReportedZoom > ZOOMED_THRESHOLD);
    if (
      crossedZoom ||
      Math.abs(next - this.lastReportedZoom) >= 0.04 ||
      next === MIN_ZOOM ||
      next === MAX_ZOOM
    ) {
      const rounded = Number(next.toFixed(2));
      // Preserve sub-hundredth precision if rounding would drop back across the zoomed threshold.
      const reported = (next > ZOOMED_THRESHOLD) !== (rounded > ZOOMED_THRESHOLD) ? next : rounded;
      this.lastReportedZoom = reported;
      this.onZoomChange?.(reported);
    }
    this.invalidate(8);
  };

  private onPointerLeave = () => {
    let changed = false;
    if (this.hover.target !== 0) {
      this.hover.target = 0;
      changed = true;
    }
    if (this.hoveredFlagKey !== null) {
      this.hoveredFlagKey = null;
      changed = true;
    }
    this.renderer.domElement.style.cursor = "default";
    if (changed) this.invalidate(4);
  };

  private onWindowResize = () => this.resize();

  private bindEvents() {
    const el = this.renderer.domElement;
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("pointercancel", this.onPointerUp);
    el.addEventListener("pointerleave", this.onPointerLeave);
    el.addEventListener("contextmenu", this.onContextMenu);
    el.addEventListener("dblclick", this.onDoubleClick);
    el.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("resize", this.onWindowResize);
  }

  private unbindEvents() {
    const el = this.renderer.domElement;
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointerup", this.onPointerUp);
    el.removeEventListener("pointercancel", this.onPointerUp);
    el.removeEventListener("pointerleave", this.onPointerLeave);
    el.removeEventListener("contextmenu", this.onContextMenu);
    el.removeEventListener("dblclick", this.onDoubleClick);
    el.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("resize", this.onWindowResize);
  }

  // ---- Frame loop ----
  invalidate(frames = 2) {
    this.dirty = Math.max(this.dirty, frames);
    if (!this.disposed && !this.rafId) this.rafId = window.requestAnimationFrame(this.tick);
  }

  private lightFps = 0;
  private tick = () => {
    if (this.disposed) return;
    // Let a settled page sleep until input or an asset update invalidates it.
    this.rafId = 0;
    const now = performance.now() / 1000;
    const dt = clamp(now - this.lastTime, 0, this.wasMoving ? 0.09 : 0.05);
    this.lastTime = now;
    if (!this.dirty && !this.lightFps && !this.zoomSettleAt && !this.model.job &&
        !this.flights.length && !this.fan && (this.lifted || (!this.rigStale && !this.lightStale))) return;
    this.rafId = window.requestAnimationFrame(this.tick);
    this.app.clock += dt;

    // Smooth damped zoom, pan & camera viewing tilt.
    const nextZoom = smoothDamp(this.zoomLevel, this.zoomTarget, this.zoomVel, 0.12, dt);
    const nextPanX = smoothDamp(this.pan.x, this.panTarget.x, this.panVelX, 0.12, dt);
    const nextPanY = smoothDamp(this.pan.y, this.panTarget.y, this.panVelY, 0.12, dt);
    const nextPitch = smoothDamp(this.pitch, this.pitchTarget, this.pitchVel, 0.14, dt);
    const cameraMoved = (
      Math.abs(nextZoom - this.zoomLevel) > 1e-4 ||
      Math.abs(nextPanX - this.pan.x) > 1e-4 ||
      Math.abs(nextPanY - this.pan.y) > 1e-4 ||
      Math.abs(nextPitch - this.pitch) > 1e-4
    );
    if (cameraMoved) {
      this.zoomLevel = nextZoom;
      this.pan.set(nextPanX, nextPanY);
      this.pitch = nextPitch;
      this.placeReadingPose();
      this.placeLightFrame();
      this.rigNow();
      this.invalidate(2);
    }
    if (this.zoomSettleAt > 0 && this.app.clock >= this.zoomSettleAt) {
      this.zoomSettleAt = 0;
      this.computeTexHeight();
    }

    // Ease gutter fold depth toward measured inner margin so text never hides in the crease.
    if (typeof this.d.dive === "number" && Math.abs(this.d.dive - this.targetDive) > 0.004 && !this.fan) {
      this.d.dive += (this.targetDive - this.d.dive) * (1 - Math.exp(-dt * 7));
      if (Math.abs(this.d.dive - this.targetDive) <= 0.004) this.d.dive = this.targetDive;
      this.lightStale = true;
      this.invalidate(2);
    }

    const lightFps = this.lightFps = this.app.lighting.update(dt);
    const palMoved = this.app.palette.update(dt, this.app.lighting.evening);
    if (palMoved) {
      this.container.style.backgroundColor = `#${this.app.palette.bg.getHexString()}`;
      this.invalidate(2);
    }

    // A stationary lifted corner can sleep. Input wakes it via invalidate().
    const wasTurning = Boolean(this.flights.length || this.fan);
    const hadLift = Boolean(this.lifted);
    const hoverMoved = this.updateHover(dt) || hadLift !== Boolean(this.lifted);
    const flightMoved = this.updateFlights(dt);
    if (hoverMoved || flightMoved) {
      this.invalidate(2);
    }
    if (wasTurning || hoverMoved || flightMoved || this.rigStale || this.lightStale) {
      this.layStacks();
      this.syncLeaves();
    }
    if (wasTurning || (hadLift && !this.lifted)) this.evictInkLayers();
    if (this.updateBookmarkFlags(dt)) {
      this.invalidate(2);
    }

    if (this.rigStale || this.lightStale) {
      if (!(this.flights.length || this.lifted || this.fan)) {
        this.rigStale = false;
        this.lightStale = false;
        this.model.relight();
      }
    }
    if (this.model.job && !this.model.work(this.flights.length ? 2 : 5)) {
      this.invalidate(2);
    }

    // Reduce fill cost during motion only. Keep the full text textures for settling.
    const moving = !!(wasTurning || hoverMoved || cameraMoved || this.zoomSettleAt > 0 || this.pointerState);
    if (wasTurning && this.detailGoal) this.clearDetails();
    if (!moving && !this.lifted) this.sharpenVisibleSpread();
    // Adapt in coarse steps only after sustained pressure. Ignore wake-up
    // latency and hold the reading resolution whenever the camera settles.
    if (!this.fullQuality && moving && this.wasMoving) {
      this.slowFrames = dt > 0.032 ? this.slowFrames + 1 : 0;
      this.fastFrames = dt < 0.019 ? this.fastFrames + 1 : 0;
      if (this.slowFrames >= 4 || this.fastFrames >= 60) {
        this.motionScale = clamp(this.motionScale + (this.slowFrames ? -0.2 : 0.2), 0.6, 1);
        this.slowFrames = this.fastFrames = 0;
      }
    } else {
      this.slowFrames = this.fastFrames = 0;
    }
    this.wasMoving = moving;
    const ratio = !this.fullQuality && moving ? this.motionRatio * this.motionScale : this.readingRatio;
    if (this.renderer.getPixelRatio() !== ratio) {
      this.renderer.setDrawingBufferSize(this.app.width, this.app.height, ratio);
      this.invalidate(1);
    }
    if (this.dirty > 0 || lightFps > 0) {
      this.dirty = Math.max(0, this.dirty - 1);
      this.beforeRender();
      this.renderer.render(this.scene, this.camera);
    }
  };

  private beforeRender() {
    fitPages(this.paper);
    this.flushInkLayers();
    this.placeLightFrame();
    this.rigNow();
    this.setTable();
    this.app.lighting.beforeRender(this.renderer);
    this.lamps.update();
    if (this.sheets.length || this.flew) {
      this.model.fly(this.renderer, this.sheets);
    }
    this.flew = this.sheets.length > 0;
    const g = this.model.group;
    g.updateWorldMatrix(true, false);
    lightUniforms.eye.value
      .copy(this.camera.position)
      .applyMatrix4(this._inv.copy(g.matrixWorld).invert());
    lightUniforms.toWorld.value.setFromMatrix4(this._m.extractRotation(g.matrixWorld));
  }

  dispose() {
    this.liveStroke?.contact.stop();
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    window.cancelAnimationFrame(this.rafId);
    this.lifetime.abort();
    this.doc = null;
    this.unbindEvents();
    this.renderQueue = [];
    this.clearInkLayers();
    this.clearPageTextures();
    this.app.lighting.snuffCandle();
    for (const id of ROOM_LIGHT_IDS) {
      this.app.lighting.toggle(id, false);
    }
    for (const mesh of this.flagMeshes.values()) {
      if (mesh.parent) mesh.parent.remove(mesh);
    }
    this.flagMeshes.clear();
    this.placeholder.dispose();
    this.blankPaper.dispose();
    this.edges.dispose();
    this.model.dispose();
    this.lamps.dispose();
    this.app.lighting.dispose();
    this.paper.dispose();
    for (const { mesh, restMat, airMat } of [...this.pool, ...this.ends, ...this.leafOf.values()]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      for (const material of [...restMat, ...airMat]) material.dispose();
    }
    this.model.group.traverse((obj: THREE.Object3D) => {
      if (obj instanceof THREE.Mesh && !obj.userData?.flag) {
        obj.geometry?.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m?.dispose();
      }
    });
    if (this.deskSurface) this.deskSurface.restore();
    else this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

applyTurningMixin(FolioBookView.prototype);

export function createFolioBookView(opts: FolioBookOptions): FolioBookView | null {
  try {
    return new FolioBookView(opts);
  } catch {
    opts.deskSurface?.restore();
    opts.onWebGLUnavailable?.();
    return null;
  }
}
