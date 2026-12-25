import * as THREE from "three";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { renderStrokesOnCanvas } from "./annotations";
import type { PDFAnnotationStroke } from "./api";
import { bookDims } from "./folio/book3d.js";
import { OpenBook } from "./folio/openbook.js";
import { Leaf } from "./folio/leaf.js";
import { firstInside, leavesOf, pageOf, pagesAt, spreadOf } from "./folio/leaves.js";
import { END_OF_SKIN, END_TINT, dressOpenBook, edgesPicture, lightUniforms, openBookMaterials } from "./folio/bookmats.js";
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
import { clamp, lerp, smoothstep } from "./folio/anim.js";

export type FolioLightingPreset = "daylight" | "lamp" | "candle" | "dark";

export interface FolioBookOptions {
  container: HTMLElement;
  bookId: string;
  bookTitle: string;
  pageCount: number;
  initialPage: number;
  lighting: FolioLightingPreset;
  zoom: number;
  maxCanvasDim: number;
  maxCanvasPixels: number;
  onPageChange: (page: number) => void;
  onRenderError?: (message: string | null) => void;
  onWebGLUnavailable?: () => void;
}

interface PageRecord {
  tex: THREE.CanvasTexture | null;
  height: number;
  pending: number;
  annKey: string;
}

interface FitResult {
  pos: THREE.Vector3;
  scale: number;
  dist: number;
  need: number;
}

type BookDims = ReturnType<typeof bookDims>;
type PaperResolved = ReturnType<typeof resolvePaper>;

// Copy Folio's Turning physics methods onto a clean host prototype without duplicating them.
function applyTurningMixin(target: object) {
  const props = Object.getOwnPropertyDescriptors(Turning.prototype);
  const filtered: PropertyDescriptorMap = {};
  for (const [key, desc] of Object.entries(props)) {
    if (key !== "constructor") filtered[key] = desc;
  }
  Object.defineProperties(target, filtered);
}

const BOOK_CLOTH_PALETTE = [
  "#5c1f22",
  "#1d2f52",
  "#1f4a3d",
  "#571f30",
  "#4a3560",
  "#6a4530",
  "#2d5a8a",
  "#5f6b3a",
];

function pickCloth(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return BOOK_CLOTH_PALETTE[(h >>> 0) % BOOK_CLOTH_PALETTE.length]!;
}

function computeCappedScale(
  baseWidth: number,
  baseHeight: number,
  desiredScale: number,
  maxDim: number,
  maxPixels: number,
): number | null {
  if (
    !Number.isFinite(baseWidth) ||
    !Number.isFinite(baseHeight) ||
    !Number.isFinite(desiredScale) ||
    baseWidth <= 0 ||
    baseHeight <= 0 ||
    desiredScale <= 0
  ) {
    return null;
  }
  const maxDimScale = Math.min(maxDim / baseWidth, maxDim / baseHeight);
  const maxAreaScale = Math.sqrt(maxPixels / (baseWidth * baseHeight));
  const scale = Math.min(desiredScale, maxDimScale, maxAreaScale);
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Full Folio 3D open-book engine wired to Shelf's authenticated bounded-Range PDFDocumentProxy,
 * personal annotation overlay compositing, lighting presets, and strict resource disposal.
 */
export class FolioBookView {
  // Folio Turning mixin fields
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
  zoomed = false;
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

  // Shelf integration fields
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private lamps: LampShow;
  private paper: PaperMaps;
  private edges: THREE.Texture;
  private look: { cloth: string; material: string };
  private doc: PDFDocumentProxy | null = null;
  private pages = new Map<number, PageRecord>();
  private placeholder: THREE.Texture;
  private blankPaper: THREE.Texture;
  private activeTasks = new Set<RenderTask>();
  private renderQueue: Array<{
    page: number;
    height: number;
    priority: number;
    annKey: string;
    visit: object;
  }> = [];
  private renderRunning = false;
  private visit: object = {};
  private annotations: Record<string, PDFAnnotationStroke[]> = {};
  private annStamp = "0";
  private texH = 1400;
  private texMax = 2048;
  private maxCanvasDim: number;
  private maxCanvasPixels: number;
  private lightingPreset: FolioLightingPreset;
  private zoomLevel: number;
  private onPageChange: (page: number) => void;
  private onRenderError?: (message: string | null) => void;
  private rafId = 0;
  private dirty = 6;
  private lastTime = 0;
  private disposed = false;
  private dragState: {
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastT: number;
    vx: number;
    dir: 1 | -1;
    dragging: boolean;
  } | null = null;
  private _plane = new THREE.Plane();
  private _hit = new THREE.Vector3();
  private _ndc = new THREE.Vector2();
  private _inv = new THREE.Matrix4();
  private _m = new THREE.Matrix4();
  private _v = new THREE.Vector3();
  private _e = new THREE.Euler();
  private _q = new THREE.Quaternion();
  private _lamps: Record<string, unknown> | null = null;
  private currentFit: FitResult | null = null;

  // Turning mixin methods (attached via applyTurningMixin)
  declare syncLeaves: () => void;
  declare layStacks: () => boolean;
  declare updateFlights: (dt: number) => boolean;
  declare updateHover: (dt: number) => boolean;
  declare finishFlights: (force: boolean) => void;
  declare turnOne: (dir: 1 | -1) => boolean;
  declare jump: (s1: number) => void;
  declare startDrag: (dir: 1 | -1, x: number, y: number, fromSwipe?: boolean) => boolean;
  declare updateDrag: (x: number, y: number) => void;
  declare releaseDrag: (cancel: boolean, vx?: number) => void;

  constructor(opts: FolioBookOptions) {
    this.container = opts.container;
    this.maxCanvasDim = opts.maxCanvasDim;
    this.maxCanvasPixels = opts.maxCanvasPixels;
    this.lightingPreset = opts.lighting;
    this.zoomLevel = Math.max(0.75, Math.min(2.5, opts.zoom || 1));
    this.onPageChange = opts.onPageChange;
    this.onRenderError = opts.onRenderError;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const maxAniso = Math.min(
      8,
      typeof renderer.capabilities?.getMaxAnisotropy === "function"
        ? renderer.capabilities.getMaxAnisotropy()
        : 1,
    );

    const width = Math.max(1, this.container.clientWidth || 960);
    const height = Math.max(1, this.container.clientHeight || 640);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(18, width / height, 0.5, 400);
    camera.position.set(0, 0, 120);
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
      ui: {
        toast: () => {},
        syncLight: () => {},
      },
      invalidate: () => this.invalidate(),
    });
    // Start cleanly without mutating user's persisted Folio light prefs from other apps.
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
      ui: {
        nudge: () => {},
        restChrome: () => {},
        toast: () => {},
        syncLight: () => {},
      },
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
    this.look = { cloth: pickCloth(opts.bookId), material: "cloth" };
    this.paperRes = resolvePaper({ type: "wove" });
    this.d = bookDims(Math.max(1, opts.pageCount), 0.72, 1, 1);
    this.past = {
      seed: seedOf({ id: opts.bookId, title: opts.bookTitle }),
      leaves: this.d.leaves,
      W: this.d.Wp,
      H: this.d.Hp,
      leather: false,
    };
    this.s = clamp(spreadOf(1, Math.max(1, opts.initialPage)), 0, this.d.leaves - 1);

    this.placeholder = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: true }), {
      aniso: maxAniso,
    });
    this.blankPaper = canvasTexture(standInPage(this.d.Wp / this.d.Hp, { lines: false }), {
      aniso: 1,
    });

    this.setupBook();
    this.applyLightingPreset(opts.lighting, true);
    this.resize(width, height);

    // Load cloth/leather normal maps & wove paper fibres asynchronously.
    void loadBindings(renderer, () => {
      if (!this.disposed) this.invalidate();
    });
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
    this.tick();
  }

  private setupBook() {
    this.model.use(this.d, null);
    // Center the open book on x=0, y=0 (d.center is for the closed book on the shelf).
    this.model.group.position.set(0, 0, -this.d.tp / 2);
    this.reach = OpenBook.reach(this.d);
    this.d.dive = 0.72;
    this.past = {
      ...this.past,
      leaves: this.d.leaves,
      W: this.d.Wp,
      H: this.d.Hp,
      leather: bindingKind(this.look) === "leather",
    };

    applyPaper(this.paper.u, this.paperRes, this.d.Wp, this.d.Hp);
    dressOpenBook(this.model.mats, {
      cloth: this.look.cloth,
      maps: bindingMaps(this.look),
      paper: this.paperRes,
      book: this.past,
    });
    this.ends.forEach((leaf, sd) => {
      leaf.u.leafTint.value.copy(this.paperRes.skin ? END_OF_SKIN : END_TINT);
      this.ageLeaf(leaf, sd ? -1 : this.d.leaves);
    });
    this.layStacks();
    this.placeReadingPose();
    this.placeLightFrame();
    this.rigNow();
    this.model.relight(true);
    this.syncLeaves();
  }

  // ---- Folio Turning mixin hooks ----
  isOpen = true;
  get isOpenFlag() {
    return !this.disposed;
  }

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
    const [front, back] = this.sidesOf(leaf.k ?? -1);
    const pic = (n: number | null) => (n ? this.pageTexture(n) : this.blankPaper);
    leaf.setPages(pic(front), pic(back), null, null);
    this.ageLeaf(leaf);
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
    const current = pageOf(this.d.from, this.d.pages, this.s);
    this.onPageChange(current);
    this.lightStale = true;
    this.invalidate(6);
  }

  canTurn(): boolean {
    return !this.disposed && this.active && this.phase === "reading" && !this.fan;
  }

  // ---- Framing & lighting ----
  private fullFit(): FitResult {
    const W = this.app.width;
    const H = this.app.height;
    const tanH = Math.tan((this.camera.fov * DEG) / 2);
    const padX = Math.max(48, W * 0.08);
    const padY = Math.max(36, H * 0.08);
    const availW = Math.max(120, W - 2 * padX);
    const availH = Math.max(120, H - 2 * padY);
    const openW = 2 * (this.d.Wp + this.d.ov + this.reach) + 1.0;
    const projH = this.d.Hc * Math.cos(READ_PITCH) + this.d.tp * 0.4 + 1.6;
    const need = Math.max(
      projH / ((2 * tanH * availH) / H),
      openW / ((2 * tanH * (W / H) * availW) / W),
    );
    const dist = need / this.zoomLevel;
    const pos = new THREE.Vector3(0, 0, this.app.cameraBase.z - dist);
    const fit: FitResult = { pos, scale: 1, dist, need };
    this.currentFit = fit;
    return fit;
  }

  private placeReadingPose() {
    const fit = this.fullFit();
    this.root.position.copy(fit.pos);
    this._e.set(READ_PITCH, 0, 0);
    this._q.setFromEuler(this._e);
    this.root.quaternion.copy(this._q);
    this.root.scale.setScalar(fit.scale);
  }

  private placeLightFrame() {
    const fit = this.currentFit || this.fullFit();
    this._e.set(READ_PITCH, 0, 0);
    this._q.setFromEuler(this._e);
    this.lightFrame.matrix
      .compose(fit.pos, this._q, this._v.setScalar(fit.scale))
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
      return (F.at as THREE.Vector3).set(side * (halfW + 0.82 * r), h + 0.68 * r, -this.d.bt);
    };
    return F;
  }

  private computeTexHeight() {
    const fit = this.currentFit || this.fullFit();
    const onScreen =
      (this.d.Hp / (2 * Math.tan((this.camera.fov * DEG) / 2) * fit.dist)) *
      this.app.height *
      this.renderer.getPixelRatio();
    const maxTex = Math.min(
      this.renderer.capabilities?.maxTextureSize || 2048,
      this.maxCanvasDim,
    );
    this.texMax = maxTex;
    this.texH = Math.round(clamp(onScreen * 1.5, 960, Math.min(maxTex, 1800)));
  }

  // ---- Public API ----
  setDocument(doc: PDFDocumentProxy, pageCount: number, aspect: number, currentPage: number) {
    if (this.disposed) return;
    this.doc = doc;
    this.visit = {};
    this.renderQueue = [];
    this.clearPageTextures();

    const safePages = Math.max(1, pageCount);
    const safeAspect = clamp(aspect || 0.72, 0.42, 2.2);
    this.d = bookDims(safePages, safeAspect, 1, 1);
    this.s = clamp(spreadOf(1, Math.max(1, currentPage)), 0, Math.max(0, this.d.leaves - 1));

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
    // Queue the visible spread's pages at highest priority before attaching leaf textures.
    this.prefetchSpread(this.s, 0);
    this.refreshAllLeafTextures();
    this.invalidate(10);
  }

  goToPage(page: number) {
    if (this.disposed) return;
    const target = clamp(spreadOf(this.d.from, Math.max(1, page)), 0, Math.max(0, this.d.leaves - 1));
    if (target === this.s) return;
    this.finishFlights(true);
    const delta = target - this.s;
    if (Math.abs(delta) === 1) {
      this.turnOne(delta > 0 ? 1 : -1);
    } else {
      this.jump(target);
    }
    this.invalidate(8);
  }

  turnBy(delta: 1 | -1) {
    if (this.disposed) return;
    this.turnOne(delta);
    this.invalidate(8);
  }

  setZoom(zoom: number) {
    if (this.disposed) return;
    const next = Math.max(0.75, Math.min(2.5, zoom));
    if (Math.abs(next - this.zoomLevel) < 0.001) return;
    this.zoomLevel = next;
    this.placeReadingPose();
    this.placeLightFrame();
    this.computeTexHeight();
    this.invalidate(8);
  }

  setAnnotations(pages: Record<string, PDFAnnotationStroke[]>) {
    if (this.disposed) return;
    this.annotations = pages;
    const nextStamp = JSON.stringify(
      Object.entries(pages)
        .filter(([, list]) => list.length > 0)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([k, list]) => [k, list.length, list[list.length - 1]?.id ?? ""]),
    );
    if (nextStamp === this.annStamp) return;
    this.annStamp = nextStamp;
    if (this.doc) {
      this.prefetchSpread(this.s, 1);
    }
  }

  setLighting(preset: FolioLightingPreset) {
    if (this.disposed || preset === this.lightingPreset) return;
    this.applyLightingPreset(preset, false);
  }

  private applyLightingPreset(preset: FolioLightingPreset, immediate: boolean) {
    this.lightingPreset = preset;
    const l = this.app.lighting;
    if (preset === "daylight") {
      l.snuffCandle();
      l.toggle("desk", false);
      l.store.dark = false;
      l.store.day = 1;
      this.app.palette.set("light", this.look, immediate);
    } else if (preset === "lamp") {
      l.snuffCandle();
      l.store.dark = false;
      l.store.day = 0.28;
      l.toggle("desk", true);
      this.app.palette.set("light", this.look, immediate);
    } else if (preset === "candle") {
      l.toggle("desk", false);
      l.store.dark = false;
      l.store.day = 0.22;
      l.lightCandle(30);
      this.app.palette.set("light", this.look, immediate);
    } else {
      l.snuffCandle();
      l.toggle("desk", false);
      l.store.dark = true;
      l.store.day = 0.25;
      this.app.palette.set("dark", this.look, immediate);
    }
    l.at = 1;
    l.update(immediate ? 1 : 0.016);
    if (immediate) {
      lightUniforms.dusk.value = preset === "dark" ? 1 : 0;
      this.app.palette.update(10, l.evening);
      this.container.style.backgroundColor = `#${this.app.palette.bg.getHexString()}`;
    }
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
    this.renderer.setSize(w, h);
    this.placeReadingPose();
    this.placeLightFrame();
    this.computeTexHeight();
    this.invalidate(6);
  }

  // ---- Page rendering (Shelf authenticated Range PDFDocumentProxy) ----
  private annKeyForPage(pageNum: number): string {
    const strokes = this.annotations[String(pageNum)];
    if (!strokes || strokes.length === 0) return "";
    return `${strokes.length}:${strokes[strokes.length - 1]?.id ?? ""}`;
  }

  private pageTexture(n: number): THREE.Texture {
    const rec = this.pages.get(n);
    if (rec?.tex) return rec.tex;
    this.requestPage(n, 3);
    return this.placeholder;
  }

  private requestPage(n: number, priority = 2, height = this.texH) {
    if (this.disposed || !this.doc) return;
    if (n < firstInside(this.d.from) || n > this.d.pages) return;
    const annKey = this.annKeyForPage(n);
    let rec = this.pages.get(n);
    if (!rec) {
      rec = { tex: null, height: 0, pending: 0, annKey: "" };
      this.pages.set(n, rec);
    }
    const enough = height * 0.9;
    if (rec.annKey === annKey && (rec.height >= enough || rec.pending >= enough)) {
      return;
    }
    rec.pending = height;
    const existing = this.renderQueue.find((j) => j.page === n);
    if (existing) {
      existing.priority = Math.min(existing.priority, priority);
      existing.height = height;
      existing.annKey = annKey;
    } else {
      this.renderQueue.push({ page: n, height, priority, annKey, visit: this.visit });
    }
    this.pumpRenderQueue();
  }

  private pumpRenderQueue() {
    if (this.renderRunning || this.disposed || !this.doc) return;
    const next = this.renderQueue.sort((a, b) => a.priority - b.priority).shift();
    if (!next) return;
    this.renderRunning = true;
    void this.renderPageJob(next)
      .catch((cause: unknown) => {
        if (this.disposed || next.visit !== this.visit) return;
        const name = cause instanceof Error ? cause.name : "";
        if (name === "RenderingCancelledException" || name === "AbortException") return;
        this.onRenderError?.(
          cause instanceof Error ? cause.message : "Could not render this page.",
        );
      })
      .finally(() => {
        this.renderRunning = false;
        if (!this.disposed && this.renderQueue.length > 0) {
          this.pumpRenderQueue();
        }
      });
  }

  private async renderPageJob(job: {
    page: number;
    height: number;
    annKey: string;
    visit: object;
  }) {
    const doc = this.doc;
    if (!doc || this.disposed || job.visit !== this.visit) return;
    const pdfPage = await doc.getPage(job.page);
    try {
      if (this.disposed || job.visit !== this.visit) return;
      const vp1 = pdfPage.getViewport({ scale: 1 });
      const boxW = Math.round(job.height * (this.d.Wp / this.d.Hp));
      const boxH = Math.round(job.height);
      const desiredScale = Math.min(boxW / Math.max(1, vp1.width), boxH / Math.max(1, vp1.height));
      const scale = computeCappedScale(
        vp1.width,
        vp1.height,
        desiredScale,
        this.maxCanvasDim,
        this.maxCanvasPixels,
      );
      if (scale === null) {
        throw new Error("This PDF page has invalid dimensions and cannot be rendered.");
      }
      const vp = pdfPage.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(this.maxCanvasDim, Math.max(1, boxW));
      canvas.height = Math.min(this.maxCanvasDim, Math.max(1, boxH));
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const ox = Math.round((canvas.width - vp.width) / 2);
      const oy = Math.round((canvas.height - vp.height) / 2);
      ctx.save();
      ctx.translate(ox, oy);
      const task = pdfPage.render({ canvasContext: ctx, viewport: vp, canvas });
      this.activeTasks.add(task);
      try {
        await task.promise;
      } finally {
        this.activeTasks.delete(task);
      }
      ctx.restore();

      if (this.disposed || job.visit !== this.visit) {
        canvas.width = canvas.height = 1;
        return;
      }

      const strokes = this.annotations[String(job.page)];
      if (strokes && strokes.length > 0) {
        renderStrokesOnCanvas(ctx, canvas.width, canvas.height, strokes);
      }

      const rec = this.pages.get(job.page) ?? { tex: null, height: 0, pending: 0, annKey: "" };
      this.pages.set(job.page, rec);
      if (rec.pending === job.height) rec.pending = 0;

      // Always create a fresh CanvasTexture per rendered page so Three.js WebGL2 never hits
      // immutable texStorage2D overflow, then free the 2D canvas once uploaded to the GPU.
      const tex = canvasTexture(canvas, { aniso: this.app.maxAniso });
      tex.onUpdate = () => {
        canvas.width = canvas.height = 1;
        tex.onUpdate = null;
      };
      if (rec.tex) rec.tex.dispose();
      rec.tex = tex;
      rec.height = job.height;
      rec.annKey = job.annKey;
      this.onRenderError?.(null);

      const leaf = this.leafOf.get(this.leafWith(job.page));
      if (leaf) this.assignLeafTextures(leaf);
      this.evictPages();
      this.invalidate(4);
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
    this.renderQueue = this.renderQueue.filter((j) => j.page >= keepMin && j.page <= keepMax);
    if (right) this.requestPage(right, priority);
    if (left) this.requestPage(left, priority);
    const next = pagesAt(this.d.from, this.d.pages, s + 1);
    if (next.left) this.requestPage(next.left, priority + 2);
    if (next.right) this.requestPage(next.right, priority + 2);
    const prev = pagesAt(this.d.from, this.d.pages, s - 1);
    if (prev.right) this.requestPage(prev.right, priority + 3);
    if (prev.left) this.requestPage(prev.left, priority + 3);
  }

  private evictPages() {
    if (this.pages.size <= 10) return;
    const { left, right } = pagesAt(this.d.from, this.d.pages, this.s);
    const lo = (left ?? right ?? 1) - 4;
    const hi = (right ?? left ?? 1) + 4;
    for (const [n, rec] of this.pages) {
      if (n < lo || n > hi) {
        if (!this.leafOf.has(this.leafWith(n))) {
          rec.tex?.dispose();
          this.pages.delete(n);
        }
      }
    }
  }

  private clearPageTextures() {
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

  // ---- Pointer picking & turning (Folio corner peel + drag) ----
  ndc(clientX: number, clientY: number): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    return this._ndc.set(x, y);
  }

  bookPoint(clientX: number, clientY: number): { x: number; y: number } | null {
    this.model.group.updateWorldMatrix(true, false);
    this._inv.copy(this.model.group.matrixWorld).invert();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    this.raycaster.ray.applyMatrix4(this._inv);
    this._plane.set(this._v.set(0, 0, 1), -Math.max(this.model.shape.hL, this.model.shape.hR));
    if (!this.raycaster.ray.intersectPlane(this._plane, this._hit)) return null;
    if (Math.abs(this._hit.y) > this.d.Hp * 0.62 || Math.abs(this._hit.x) > this.d.Wp * 1.18) {
      return null;
    }
    return { x: this._hit.x, y: this._hit.y };
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.disposed) return;
    if (this.dragState && e.pointerId === this.dragState.pointerId) {
      const now = performance.now();
      const dt = Math.max(1, now - this.dragState.lastT);
      const dx = e.clientX - this.dragState.lastX;
      this.dragState.vx = (dx / dt) * 1000;
      this.dragState.lastX = e.clientX;
      this.dragState.lastT = now;
      if (!this.dragState.dragging && Math.hypot(e.clientX - this.dragState.startX, e.clientY - this.dragState.startY) > 6) {
        this.dragState.dragging = true;
        this.startDrag(this.dragState.dir, this.dragState.startX, this.dragState.startY, false);
      }
      if (this.dragState.dragging) {
        this.updateDrag(e.clientX, e.clientY);
      }
      return;
    }
    const bp = this.bookPoint(e.clientX, e.clientY);
    if (!bp || Math.abs(bp.x) < this.d.Wp * 0.58) {
      if (this.hover.target !== 0) {
        this.hover.target = 0;
        this.invalidate(4);
      }
      return;
    }
    const dir = bp.x > 0 ? 1 : -1;
    const k = dir > 0 ? this.s : this.s - 1;
    if (k < 0 || k >= this.d.leaves) {
      this.hover.target = 0;
      return;
    }
    this.hover.side = dir;
    this.hover.gu = clamp((bp.x * dir) / this.d.Wp, 0, 1);
    this.hover.gv = clamp(bp.y / this.d.Hp, -0.5, 0.5);
    this.hover.target = 1;
    this.renderer.domElement.style.cursor = "pointer";
    this.invalidate(4);
  };

  private onPointerDown = (e: PointerEvent) => {
    if (this.disposed || e.button !== 0 || !this.canTurn()) return;
    const bp = this.bookPoint(e.clientX, e.clientY);
    if (!bp || Math.abs(bp.x) < this.d.Wp * 0.15) return;
    const dir: 1 | -1 = bp.x >= 0 ? 1 : -1;
    this.dragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastT: performance.now(),
      vx: 0,
      dir,
      dragging: false,
    };
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors.
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (this.disposed || !this.dragState || e.pointerId !== this.dragState.pointerId) return;
    const st = this.dragState;
    this.dragState = null;
    try {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer release errors.
    }
    if (st.dragging) {
      this.releaseDrag(e.type === "pointercancel", st.vx);
    } else if (e.type !== "pointercancel") {
      this.turnOne(st.dir);
    }
    this.invalidate(6);
  };

  private onPointerLeave = () => {
    if (this.hover.target !== 0) {
      this.hover.target = 0;
      this.renderer.domElement.style.cursor = "default";
      this.invalidate(4);
    }
  };

  private onWindowResize = () => this.resize();

  private bindEvents() {
    const el = this.renderer.domElement;
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("pointercancel", this.onPointerUp);
    el.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("resize", this.onWindowResize);
  }

  private unbindEvents() {
    const el = this.renderer.domElement;
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointerup", this.onPointerUp);
    el.removeEventListener("pointercancel", this.onPointerUp);
    el.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("resize", this.onWindowResize);
  }

  // ---- Frame loop ----
  invalidate(frames = 2) {
    this.dirty = Math.max(this.dirty, frames);
  }

  private tick = () => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.tick);
    const now = performance.now() / 1000;
    const dt = clamp(now - this.lastTime, 0, 0.05);
    this.lastTime = now;
    this.app.clock += dt;

    const lightFps = this.app.lighting.update(dt);
    const palMoved = this.app.palette.update(dt, this.app.lighting.evening);
    if (palMoved) {
      this.container.style.backgroundColor = `#${this.app.palette.bg.getHexString()}`;
      this.invalidate(2);
    }

    const hoverMoved = this.updateHover(dt);
    const flightMoved = this.updateFlights(dt);
    if (hoverMoved || flightMoved) {
      this.invalidate(2);
    }
    this.layStacks();
    this.syncLeaves();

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

    if (this.dirty > 0 || lightFps > 0 || this.app.lighting.active.length > 0) {
      this.dirty = Math.max(0, this.dirty - 1);
      this.beforeRender();
      this.renderer.render(this.scene, this.camera);
    }
  };

  private beforeRender() {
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
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    window.cancelAnimationFrame(this.rafId);
    this.unbindEvents();
    this.renderQueue = [];
    this.clearPageTextures();
    this.app.lighting.snuffCandle();
    this.app.lighting.toggle("desk", false);
    this.placeholder.dispose();
    this.blankPaper.dispose();
    this.edges.dispose();
    this.paper.near.dispose();
    this.paper.far.dispose();
    this.paper.cockle.dispose();
    this.model.group.traverse((obj: THREE.Object3D) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m?.dispose();
      }
    });
    this.renderer.dispose();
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
    opts.onWebGLUnavailable?.();
    return null;
  }
}

export { lerp };
