import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  Moon,
  Sun,
  Lamp,
  Flame,
  X,
} from "lucide-react";
import * as THREE from "three";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { onSessionInvalidated } from "@/api/client";
import { Button } from "@/ui";
import { PDFJS_DOCUMENT_OPTIONS, type EditionPDF } from "./api";
import { createBoundedRangeScheduler, createEditionPdfFetcher } from "./rangeTransport";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type LightingPreset = "daylight" | "lamp" | "candle" | "dark";

export interface PrivatePdfReaderModalProps {
  spaceId: string;
  bookId: string;
  editionId: string;
  bookTitle: string;
  pdf: EditionPDF;
  initialPage?: number | null;
  onSyncPage?: (page: number) => Promise<boolean | void> | boolean | void;
  onClose: () => void;
}

const MAX_CANVAS_DIM = 2048;
const MAX_CANVAS_PIXELS = 4_000_000;

const LIGHTING: Record<
  LightingPreset,
  { bg: number; ambient: number; ambientIntensity: number; key: number; keyIntensity: number; invert: boolean }
> = {
  daylight: { bg: 0xede7dc, ambient: 0xfffaf0, ambientIntensity: 1.05, key: 0xffffff, keyIntensity: 0.75, invert: false },
  lamp: { bg: 0x26211c, ambient: 0xffd7a3, ambientIntensity: 0.85, key: 0xffc67a, keyIntensity: 0.95, invert: false },
  candle: { bg: 0x1a130e, ambient: 0xffae66, ambientIntensity: 0.72, key: 0xff9244, keyIntensity: 0.95, invert: false },
  dark: { bg: 0x141517, ambient: 0xd9e0ea, ambientIntensity: 0.9, key: 0xffffff, keyIntensity: 0.55, invert: true },
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isCancelledRenderError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return cause.name === "RenderingCancelledException" || cause.name === "AbortException";
}

function createCurvedPageGeometry(side: "left" | "right", width: number, height: number): THREE.PlaneGeometry {
  const geom = new THREE.PlaneGeometry(width, height, 28, 6);
  const pos = geom.attributes.position;
  if (!pos) return geom;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const u = side === "left" ? (width / 2 - x) / width : (x + width / 2) / width;
    const clamped = Math.max(0, Math.min(1, u));
    const z = Math.sin(clamped * Math.PI) * 0.16 - (1 - clamped) * (1 - clamped) * 0.14;
    pos.setZ(i, z);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

export function computeCappedScale(
  baseWidth: number,
  baseHeight: number,
  desiredScale: number,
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
  const maxDimScale = Math.min(MAX_CANVAS_DIM / baseWidth, MAX_CANVAS_DIM / baseHeight);
  const maxAreaScale = Math.sqrt(MAX_CANVAS_PIXELS / (baseWidth * baseHeight));
  const scale = Math.min(desiredScale, maxDimScale, maxAreaScale);
  if (!Number.isFinite(scale) || scale <= 0) {
    return null;
  }
  return scale;
}

function clearCanvas(canvas: HTMLCanvasElement | null, fillStyle = "#1b1916") {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = fillStyle;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

export default function PrivatePdfReaderModal({
  spaceId,
  bookId,
  editionId,
  bookTitle,
  pdf,
  initialPage,
  onSyncPage,
  onClose,
}: PrivatePdfReaderModalProps) {
  const startPage = Math.max(
    1,
    Math.min(pdf.page_count, (initialPage ?? 1) + pdf.printed_page_offset),
  );
  const initialLogicalPage = Math.max(1, startPage - pdf.printed_page_offset);

  const [page, setPage] = useState(startPage);
  const [numPages, setNumPages] = useState(pdf.page_count);
  const [mode, setMode] = useState<"3d" | "2d">(() => (prefersReducedMotion() ? "2d" : "3d"));
  const [lighting, setLighting] = useState<LightingPreset>("daylight");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [sceneReady, setSceneReady] = useState(0);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const docRef = useRef<PDFDocumentProxy | null>(null);
  const mount3DRef = useRef<HTMLDivElement | null>(null);
  const canvas2DRef = useRef<HTMLCanvasElement | null>(null);
  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeTasksRef = useRef<Set<RenderTask>>(new Set());
  const renderSerialRef = useRef(0);
  const renderChainRef = useRef<Promise<void>>(Promise.resolve());

  const onSyncPageRef = useRef(onSyncPage);
  onSyncPageRef.current = onSyncPage;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const hasNavigatedRef = useRef(false);
  const lastSyncedRef = useRef<{ pdfId: string; page: number } | null>({
    pdfId: pdf.id,
    page: initialLogicalPage,
  });

  const threeStateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    ambient: THREE.AmbientLight;
    keyLight: THREE.DirectionalLight;
    leftTex: THREE.CanvasTexture;
    rightTex: THREE.CanvasTexture;
    dispose: () => void;
  } | null>(null);

  const cancelActiveRenders = useCallback(async () => {
    const tasks = Array.from(activeTasksRef.current);
    for (const task of tasks) {
      try {
        task.cancel();
      } catch {
        // Task may have already settled.
      }
    }
    await Promise.allSettled(tasks.map((task) => task.promise));
    activeTasksRef.current.clear();
  }, []);

  const purgeVisualResources = useCallback(() => {
    const state = threeStateRef.current;
    threeStateRef.current = null;
    if (state) {
      state.dispose();
    }
    clearCanvas(leftCanvasRef.current);
    clearCanvas(rightCanvasRef.current);
    clearCanvas(canvas2DRef.current);
  }, []);

  // Save previous focus, focus the modal, and restore focus on close/unmount.
  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && document.contains(prev)) {
        prev.focus();
      }
    };
  }, []);

  // Close and purge memory immediately if the Shelf session changes or expires.
  useEffect(() => onSessionInvalidated(() => onCloseRef.current()), []);

  // Load PDF document via authenticated bounded Range transport pinned to pdf.id.
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    setLoading(true);
    setError(null);
    setRenderError(null);

    const chunkSize = Math.min(512 * 1024, Math.max(64 * 1024, pdf.max_chunk_bytes));
    const transport = new pdfjsLib.PDFDataRangeTransport(pdf.byte_size, null);

    const handleFatalAccessFailure = (cause: Error) => {
      if (!active) return;
      active = false;
      controller.abort();
      void cancelActiveRenders();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      purgeVisualResources();
      setLoading(false);
      setError(cause.message || "Your access to this private PDF ended or the stream was interrupted.");
    };

    const scheduler = createBoundedRangeScheduler({
      byteSize: pdf.byte_size,
      maxChunkBytes: pdf.max_chunk_bytes,
      fetchChunk: createEditionPdfFetcher({
        spaceId,
        bookId,
        editionId,
        pdfId: pdf.id,
        byteSize: pdf.byte_size,
      }),
      target: transport,
      signal: controller.signal,
      onFatalError: handleFatalAccessFailure,
    });

    transport.requestDataRange = (begin: number, end: number) => {
      scheduler.requestDataRange(begin, end);
    };

    loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: chunkSize,
      ...PDFJS_DOCUMENT_OPTIONS,
    });

    void loadingTask.promise
      .then((doc) => {
        if (!active || controller.signal.aborted) {
          void doc.cleanup();
          void loadingTask?.destroy().catch(() => {});
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        handleFatalAccessFailure(
          cause instanceof Error ? cause : new Error("Could not open this private PDF."),
        );
      });

    return () => {
      active = false;
      controller.abort();
      scheduler.abort();
      void cancelActiveRenders();
      const doc = docRef.current;
      docRef.current = null;
      if (doc) void doc.cleanup();
      if (loadingTask) void loadingTask.destroy().catch(() => {});
      purgeVisualResources();
    };
  }, [spaceId, bookId, editionId, pdf.id, pdf.byte_size, pdf.max_chunk_bytes, cancelActiveRenders, purgeVisualResources]);

  // Debounced Shelf reading progress sync — uses stable ref and deduplicates saved page.
  useEffect(() => {
    if (loading || error || !hasNavigatedRef.current) return;
    const syncFn = onSyncPageRef.current;
    if (!syncFn) return;
    const logicalPage = Math.max(1, page - pdf.printed_page_offset);
    if (
      lastSyncedRef.current &&
      lastSyncedRef.current.pdfId === pdf.id &&
      lastSyncedRef.current.page === logicalPage
    ) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const activeSync = onSyncPageRef.current;
      if (!activeSync || cancelled) return;
      void Promise.resolve(activeSync(logicalPage))
        .then((result) => {
          if (cancelled) return;
          if (result === false) {
            setSyncError("Could not save your reading page.");
            return;
          }
          lastSyncedRef.current = { pdfId: pdf.id, page: logicalPage };
          setSyncError(null);
        })
        .catch(() => {
          if (!cancelled) {
            setSyncError("Could not save your reading page.");
          }
        });
    }, 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [page, pdf.id, pdf.printed_page_offset, loading, error]);

  // Capture Escape at window level so it closes only this reader modal and never bubbles to parent dialog.
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onCloseRef.current();
      } else if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        hasNavigatedRef.current = true;
        setPage((p) => Math.min(numPages, p + (mode === "3d" ? 2 : 1)));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        hasNavigatedRef.current = true;
        setPage((p) => Math.max(1, p - (mode === "3d" ? 2 : 1)));
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onWindowKeyDown, { capture: true });
  }, [mode, numPages]);

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusables = getFocusableElements(dialogRef.current);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey) {
      if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  // Set up & explicitly dispose Three.js 3D open-book scene whenever 3D container is mounted.
  useEffect(() => {
    if (mode !== "3d" || error || !mount3DRef.current) return;
    const container = mount3DRef.current;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "default" });
    } catch {
      setMode("2d");
      return;
    }

    const leftCanvas = document.createElement("canvas");
    const rightCanvas = document.createElement("canvas");
    leftCanvas.width = 768;
    leftCanvas.height = 1024;
    rightCanvas.width = 768;
    rightCanvas.height = 1024;
    leftCanvasRef.current = leftCanvas;
    rightCanvasRef.current = rightCanvas;

    const leftTex = new THREE.CanvasTexture(leftCanvas);
    const rightTex = new THREE.CanvasTexture(rightCanvas);
    leftTex.colorSpace = THREE.SRGBColorSpace;
    rightTex.colorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    const width = Math.max(1, container.clientWidth || 800);
    const height = Math.max(1, container.clientHeight || 600);
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 50);
    camera.position.set(0, 0.35, 5.2);
    camera.lookAt(0, 0, 0);

    const preset = LIGHTING[lighting];
    scene.background = new THREE.Color(preset.bg);
    const ambient = new THREE.AmbientLight(preset.ambient, preset.ambientIntensity);
    const keyLight = new THREE.DirectionalLight(preset.key, preset.keyIntensity);
    keyLight.position.set(2.5, 4.0, 4.5);
    scene.add(ambient, keyLight);

    const bookGroup = new THREE.Group();
    const pageW = 1.65;
    const pageH = 2.25;
    const coverGeo = new THREE.BoxGeometry(pageW * 2 + 0.16, pageH + 0.14, 0.08);
    const coverMat = new THREE.MeshStandardMaterial({ color: 0x3b2c22, roughness: 0.82 });
    const coverMesh = new THREE.Mesh(coverGeo, coverMat);
    coverMesh.position.set(0, 0, -0.17);

    const leftGeo = createCurvedPageGeometry("left", pageW, pageH);
    const rightGeo = createCurvedPageGeometry("right", pageW, pageH);
    const leftMat = new THREE.MeshStandardMaterial({ map: leftTex, roughness: 0.88, metalness: 0.0 });
    const rightMat = new THREE.MeshStandardMaterial({ map: rightTex, roughness: 0.88, metalness: 0.0 });

    const leftMesh = new THREE.Mesh(leftGeo, leftMat);
    leftMesh.position.set(-pageW / 2 - 0.01, 0, 0);
    const rightMesh = new THREE.Mesh(rightGeo, rightMat);
    rightMesh.position.set(pageW / 2 + 0.01, 0, 0);

    bookGroup.add(coverMesh, leftMesh, rightMesh);
    bookGroup.rotation.x = -0.14;
    scene.add(bookGroup);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const onResize = () => {
      const w = Math.max(1, container.clientWidth || 800);
      const h = Math.max(1, container.clientHeight || 600);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    let frameId = 0;
    const animate = () => {
      frameId = window.requestAnimationFrame(animate);
      renderer.render(scene, camera);
    };
    animate();

    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", onResize);
      coverGeo.dispose();
      coverMat.dispose();
      leftGeo.dispose();
      rightGeo.dispose();
      leftMat.dispose();
      rightMat.dispose();
      leftTex.dispose();
      rightTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      leftCanvasRef.current = null;
      rightCanvasRef.current = null;
    };

    threeStateRef.current = {
      renderer,
      scene,
      camera,
      ambient,
      keyLight,
      leftTex,
      rightTex,
      dispose,
    };
    setSceneReady((n) => n + 1);

    return () => {
      threeStateRef.current = null;
      dispose();
    };
  }, [mode, error]);

  // Update 3D lighting when preset changes.
  useEffect(() => {
    const state = threeStateRef.current;
    if (!state) return;
    const preset = LIGHTING[lighting];
    state.scene.background = new THREE.Color(preset.bg);
    state.ambient.color.setHex(preset.ambient);
    state.ambient.intensity = preset.ambientIntensity;
    state.keyLight.color.setHex(preset.key);
    state.keyLight.intensity = preset.keyIntensity;
  }, [lighting, sceneReady]);

  // Serialized, cancellable PDF.js rendering to 3D spread textures or 2D canvas.
  useEffect(() => {
    const doc = docRef.current;
    if (!doc || loading || error) return;

    const runId = ++renderSerialRef.current;
    const invert = LIGHTING[lighting].invert;

    const renderSinglePage = async (
      pageNumber: number,
      targetCanvas: HTMLCanvasElement,
      desiredScale: number,
    ) => {
      if (runId !== renderSerialRef.current) return;
      const ctx = targetCanvas.getContext("2d");
      if (!ctx) return;

      if (pageNumber < 1 || pageNumber > doc.numPages) {
        targetCanvas.width = 768;
        targetCanvas.height = 1024;
        ctx.fillStyle = invert ? "#1d1f22" : "#f7f3ea";
        ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
        return;
      }

      const pdfPage = await doc.getPage(pageNumber);
      try {
        if (runId !== renderSerialRef.current) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const cappedScale = computeCappedScale(baseViewport.width, baseViewport.height, desiredScale);
        if (cappedScale === null) {
          throw new Error("This PDF page has invalid dimensions and cannot be rendered.");
        }
        const viewport = pdfPage.getViewport({ scale: cappedScale });

        const canvasW = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.floor(viewport.width)));
        const canvasH = Math.min(MAX_CANVAS_DIM, Math.max(1, Math.floor(viewport.height)));
        targetCanvas.width = canvasW;
        targetCanvas.height = canvasH;
        ctx.save();
        ctx.fillStyle = "#faf6ee";
        ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

        const task = pdfPage.render({ canvasContext: ctx, viewport, canvas: targetCanvas });
        activeTasksRef.current.add(task);
        try {
          await task.promise;
        } finally {
          activeTasksRef.current.delete(task);
        }

        if (runId === renderSerialRef.current && invert) {
          ctx.globalCompositeOperation = "difference";
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
        }
        ctx.restore();
      } finally {
        pdfPage.cleanup();
      }
    };

    const run = async () => {
      await cancelActiveRenders();
      if (runId !== renderSerialRef.current) return;
      setRenderError(null);

      if (mode === "3d") {
        const leftCanvas = leftCanvasRef.current;
        const rightCanvas = rightCanvasRef.current;
        const state = threeStateRef.current;
        if (!leftCanvas || !rightCanvas || !state) return;
        const leftPage = page % 2 === 0 ? page : Math.max(1, page);
        const rightPage = leftPage + 1;
        await renderSinglePage(leftPage, leftCanvas, 1.5);
        await renderSinglePage(rightPage, rightCanvas, 1.5);
        if (runId === renderSerialRef.current && threeStateRef.current === state) {
          state.leftTex.needsUpdate = true;
          state.rightTex.needsUpdate = true;
        }
      } else if (canvas2DRef.current) {
        await renderSinglePage(page, canvas2DRef.current, 1.4);
      }
    };

    renderChainRef.current = renderChainRef.current
      .catch(() => {})
      .then(run)
      .catch((cause: unknown) => {
        if (runId !== renderSerialRef.current || isCancelledRenderError(cause)) return;
        setRenderError(cause instanceof Error ? cause.message : "Could not render this page.");
      });

    return () => {
      renderSerialRef.current += 1;
      void cancelActiveRenders();
    };
  }, [page, mode, lighting, loading, error, sceneReady, cancelActiveRenders]);

  const step = mode === "3d" ? 2 : 1;

  const navigate = (delta: number) => {
    hasNavigatedRef.current = true;
    setPage((p) => Math.max(1, Math.min(numPages, p + delta)));
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Private PDF reader: ${bookTitle}`}
      onKeyDown={handleDialogKeyDown}
      className="fixed inset-0 z-50 flex flex-col bg-[#1b1916] text-[#f5efe6]"
    >
      <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold">{bookTitle}</div>
          <div className="truncate text-xs text-white/65">
            {pdf.original_filename} · Private to this space
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {(
            [
              ["daylight", Sun, "Daylight"],
              ["lamp", Lamp, "Lamp"],
              ["candle", Flame, "Candle"],
              ["dark", Moon, "Dark pages"],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLighting(id)}
              title={label}
              aria-label={label}
              className={`rounded-lg p-1.5 text-xs transition ${
                lighting === id ? "bg-white/20 text-white" : "text-white/65 hover:bg-white/10"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setMode((m) => (m === "3d" ? "2d" : "3d"))}
            className="text-xs text-white/90 hover:bg-white/10"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{mode === "3d" ? "2D mode" : "3D book"}</span>
          </Button>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={() => onCloseRef.current()}
            aria-label="Close reader"
            className="rounded-lg p-1.5 text-white/80 hover:bg-white/10"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {!error && mode === "3d" ? (
          <div
            ref={mount3DRef}
            data-testid="pdf-reader-3d-mount"
            className="h-full w-full"
          />
        ) : null}

        {!error && mode === "2d" ? (
          <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
            <canvas
              ref={canvas2DRef}
              data-testid="pdf-reader-2d-canvas"
              className="max-h-full max-w-full rounded shadow-2xl"
            />
          </div>
        ) : null}

        {loading && !error ? (
          <div className="absolute inset-0 flex items-center justify-center bg-[#1b1916]/85 text-sm text-white/75">
            Streaming private PDF…
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="max-w-md rounded-xl border border-red-400/30 bg-red-950/50 p-4 text-center text-sm text-red-100"
          >
            {error}
          </div>
        ) : null}

        {renderError && !error ? (
          <div
            role="alert"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg border border-amber-400/40 bg-amber-950/80 px-3 py-1.5 text-xs text-amber-100"
          >
            {renderError}
          </div>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-center gap-4 border-t border-white/10 px-4 py-2.5 text-xs">
        <Button
          size="sm"
          variant="ghost"
          disabled={page <= 1 || Boolean(error)}
          onClick={() => navigate(-step)}
          className="text-white/90 hover:bg-white/10"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          <span>Previous</span>
        </Button>
        <span className="tabular-nums text-white/80">
          Page {page} of {numPages}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={page >= numPages || Boolean(error)}
          onClick={() => navigate(step)}
          className="text-white/90 hover:bg-white/10"
        >
          <span>Next</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
        {syncError ? (
          <span role="status" className="text-amber-300">
            {syncError}
          </span>
        ) : null}
      </footer>
    </div>
  );
}
