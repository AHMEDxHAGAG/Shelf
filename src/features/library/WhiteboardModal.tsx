import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Excalidraw,
  exportToCanvas,
  getSceneVersion,
  newElementWith,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { Download, Hand, PenTool, Trash2, X } from "lucide-react";
import {
  PRESSURE_CURVE_LABEL,
  WHITEBOARD_BOARD_COLOR,
  WHITEBOARD_CANVAS_WIDTH,
  applyPressureCurve,
  clearWhiteboardState,
  hasVariablePressure,
  loadWhiteboardPreferences,
  loadWhiteboardState,
  resamplePressures,
  saveWhiteboardPreferences,
  saveWhiteboardState,
  type PressureCurve,
} from "./whiteboardStore";
import "./whiteboard.css";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

if (typeof window !== "undefined" && !window.EXCALIDRAW_ASSET_PATH) {
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";
}

type ExcalidrawProps = React.ComponentProps<typeof Excalidraw>;
type ExcalidrawAPI = Parameters<NonNullable<ExcalidrawProps["excalidrawAPI"]>>[0];
type SceneElements = ReturnType<ExcalidrawAPI["getSceneElements"]>;
type AppState = ReturnType<ExcalidrawAPI["getAppState"]>;
type BinaryFiles = ReturnType<ExcalidrawAPI["getFiles"]>;

interface FreeDrawElementLike {
  id: string;
  type: string;
  isDeleted?: boolean;
  points: readonly (readonly [number, number])[];
  pressures?: readonly number[];
  simulatePressure?: boolean;
}

export interface WhiteboardModalProps {
  spaceId: string;
  spaceName: string;
  onClose: () => void;
  onBoardUpdate: (canvas: HTMLCanvasElement | null, backgroundColor: string) => void;
}

const PRESSURE_CURVES: readonly PressureCurve[] = ["soft", "natural", "firm"];

export function WhiteboardModal({
  spaceId,
  spaceName,
  onClose,
  onBoardUpdate,
}: WhiteboardModalProps) {
  const apiRef = useRef<ExcalidrawAPI | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const pressureFillRef = useRef<HTMLSpanElement>(null);
  const pressureLabelRef = useRef<HTMLSpanElement>(null);
  const pressureChipRef = useRef<HTMLDivElement>(null);

  const [prefs, setPrefs] = useState(loadWhiteboardPreferences);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const [confirmClear, setConfirmClear] = useState(false);
  const [penDetected, setPenDetected] = useState(false);
  const [elementCount, setElementCount] = useState(() => {
    const saved = loadWhiteboardState(spaceId);
    return (
      saved?.elements.filter(
        (el) => el && typeof el === "object" && (el as { isDeleted?: boolean }).isDeleted !== true,
      ).length ?? 0
    );
  });

  // Track raw hardware samples for the active freedraw stroke.
  const activeStrokeRef = useRef<{
    pointerType: string;
    samples: number[];
    preIds: Set<string>;
  } | null>(null);
  const lastVersionRef = useRef<number>(-1);
  const saveTimerRef = useRef<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const onBoardUpdateRef = useRef(onBoardUpdate);
  onBoardUpdateRef.current = onBoardUpdate;

  const initialData = useMemo(() => {
    const saved = loadWhiteboardState(spaceId);
    const liveElements = saved?.elements ?? [];
    return {
      elements: liveElements as NonNullable<ExcalidrawProps["initialData"]> extends infer D
        ? D extends { elements?: infer E }
          ? E
          : never
        : never,
      appState: {
        viewBackgroundColor: saved?.backgroundColor ?? WHITEBOARD_BOARD_COLOR,
        currentItemStrokeColor: "#1f2937",
        currentItemStrokeWidth: 2,
        penMode: prefs.penMode,
        penDetected: false,
      },
      files: (saved?.files ?? {}) as BinaryFiles,
      scrollToContent: liveElements.length > 0,
    };
    // Intentionally loaded once per spaceId mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId]);

  const setPressureReadout = useCallback(
    (active: boolean, pointerType: string, pressure: number, tiltX = 0, tiltY = 0) => {
      const chip = pressureChipRef.current;
      const fill = pressureFillRef.current;
      const label = pressureLabelRef.current;
      if (chip) chip.dataset.active = active && pointerType === "pen" ? "true" : "false";
      if (fill) fill.style.width = `${Math.round(Math.max(0, Math.min(1, pressure)) * 100)}%`;
      if (label) {
        if (pointerType === "pen") {
          const pct = Math.round(Math.max(0, Math.min(1, pressure)) * 100);
          const tilt =
            Math.abs(tiltX) > 2 || Math.abs(tiltY) > 2 ? ` · ${Math.round(tiltX)}°/${Math.round(tiltY)}°` : "";
          label.textContent = `Pen · ${pct}%${tilt}`;
        } else if (pointerType === "touch") {
          label.textContent = "Touch";
        } else if (active) {
          label.textContent = "Mouse · auto";
        } else {
          label.textContent = "Stylus ready";
        }
      }
    },
    [],
  );

  const flushPreview = useCallback(async () => {
    const api = apiRef.current;
    if (!api) return;
    const liveElements = api.getSceneElements().filter((el) => !el.isDeleted);
    const appState = api.getAppState();
    const bg = appState.viewBackgroundColor || WHITEBOARD_BOARD_COLOR;
    if (liveElements.length === 0) {
      onBoardUpdateRef.current(null, bg);
      return;
    }
    try {
      const canvas = await exportToCanvas({
        elements: liveElements,
        appState: {
          viewBackgroundColor: bg,
          exportWithDarkMode: false,
          exportBackground: true,
        },
        files: api.getFiles(),
        maxWidthOrHeight: WHITEBOARD_CANVAS_WIDTH,
      });
      onBoardUpdateRef.current(canvas, bg);
    } catch {
      // Keep the existing 3D texture if preview rendering fails.
    }
  }, []);

  const flushSave = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const liveElements = api.getSceneElements().filter((el) => !el.isDeleted);
    const bg = api.getAppState().viewBackgroundColor || WHITEBOARD_BOARD_COLOR;
    if (liveElements.length === 0) {
      clearWhiteboardState(spaceId);
      return;
    }
    saveWhiteboardState(spaceId, {
      backgroundColor: bg,
      elements: [...liveElements],
      files: api.getFiles() as Record<string, unknown>,
    });
  }, [spaceId]);

  const handleClose = useCallback(() => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    flushSave();
    void flushPreview();
    onClose();
  }, [flushPreview, flushSave, onClose]);

  const handleChange = useCallback(
    (elements: SceneElements, appState: AppState) => {
      const version = getSceneVersion(elements);
      if (version === lastVersionRef.current) return;
      lastVersionRef.current = version;

      const count = elements.filter((el) => !el.isDeleted).length;
      setElementCount(count);

      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        flushSave();
      }, 380);

      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        void flushPreview();
      }, 650);

      if (appState.penDetected) setPenDetected(true);
    },
    [flushPreview, flushSave],
  );

  // Capture raw stylus telemetry & samples without interfering with Excalidraw input handling.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "pen") {
        setPenDetected(true);
      }
      setPressureReadout(true, event.pointerType, event.pressure, event.tiltX, event.tiltY);

      const api = apiRef.current;
      if (!api || api.getAppState().activeTool.type !== "freedraw") {
        activeStrokeRef.current = null;
        return;
      }

      const samples: number[] = [];
      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      if (events.length > 0) {
        for (const sub of events) samples.push(sub.pressure);
      } else {
        samples.push(event.pressure);
      }
      activeStrokeRef.current = {
        pointerType: event.pointerType,
        samples,
        preIds: new Set(api.getSceneElements().map((el) => el.id)),
      };
    };

    const onMove = (event: PointerEvent) => {
      const stroke = activeStrokeRef.current;
      const isDown = event.buttons > 0;
      if (event.pointerType === "pen" || isDown) {
        setPressureReadout(isDown, event.pointerType, event.pressure, event.tiltX, event.tiltY);
      }
      if (!stroke || !isDown) return;

      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      if (events.length > 0) {
        for (const sub of events) stroke.samples.push(sub.pressure);
      } else {
        stroke.samples.push(event.pressure);
      }
    };

    const onUp = (event: PointerEvent) => {
      setPressureReadout(false, event.pointerType, 0);
      const stroke = activeStrokeRef.current;
      activeStrokeRef.current = null;
      const api = apiRef.current;
      if (!stroke || !api || stroke.pointerType !== "pen") return;

      const curve = prefsRef.current.pressureCurve;
      const variable = hasVariablePressure(stroke.samples);
      if (!variable && curve === "natural") return;

      // Wait one microtask/frame so Excalidraw commits the finished freedraw element.
      window.setTimeout(() => {
        const currentApi = apiRef.current;
        if (!currentApi) return;
        const elements = currentApi.getSceneElements();
        let newest: FreeDrawElementLike | undefined;
        for (let i = elements.length - 1; i >= 0; i -= 1) {
          const el = elements[i] as unknown as FreeDrawElementLike;
          if (!el.isDeleted && el.type === "freedraw" && !stroke.preIds.has(el.id)) {
            newest = el;
            break;
          }
        }
        if (!newest || newest.points.length < 2) return;

        // Rescues strokes whose initial pointerdown hit 0.5 (causing Excalidraw to set
        // simulatePressure: true) and applies the selected Soft/Firm hardware curve.
        const needsRescue = newest.simulatePressure === true && variable;
        if (!needsRescue && curve === "natural") return;

        const basePressures =
          !newest.simulatePressure && newest.pressures && newest.pressures.length === newest.points.length
            ? newest.pressures
            : resamplePressures(stroke.samples, newest.points.length);
        const calibrated = basePressures.map((p) => applyPressureCurve(p, curve));

        const updated = elements.map((el) => {
          if (el.id !== newest!.id) return el;
          return newElementWith(el as Parameters<typeof newElementWith>[0], {
            simulatePressure: false,
            pressures: calibrated,
          } as Parameters<typeof newElementWith>[1]);
        });
        currentApi.updateScene({ elements: updated });
      }, 0);
    };

    host.addEventListener("pointerdown", onDown, { capture: true });
    host.addEventListener("pointermove", onMove, { capture: true });
    window.addEventListener("pointerup", onUp, { capture: true });
    window.addEventListener("pointercancel", onUp, { capture: true });
    return () => {
      host.removeEventListener("pointerdown", onDown, { capture: true });
      host.removeEventListener("pointermove", onMove, { capture: true });
      window.removeEventListener("pointerup", onUp, { capture: true });
      window.removeEventListener("pointercancel", onUp, { capture: true });
    };
  }, [setPressureReadout]);

  // Escape closes whiteboard only when Excalidraw has no inner modal/menu open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
      const appState = apiRef.current?.getAppState();
      if (appState?.openDialog || appState?.openMenu || appState?.openPopup) return;
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleClose]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    };
  }, []);

  const handleTogglePenMode = () => {
    setPrefs((prev) => {
      const next = { ...prev, penMode: !prev.penMode };
      saveWhiteboardPreferences(next);
      apiRef.current?.updateScene({
        appState: { penMode: next.penMode, penDetected: next.penMode || penDetected },
      });
      return next;
    });
  };

  const handleSetCurve = (curve: PressureCurve) => {
    setPrefs((prev) => {
      const next = { ...prev, pressureCurve: curve };
      saveWhiteboardPreferences(next);
      return next;
    });
  };

  const handleExportPng = async () => {
    const api = apiRef.current;
    if (!api) return;
    const liveElements = api.getSceneElements().filter((el) => !el.isDeleted);
    if (liveElements.length === 0) return;
    const bg = api.getAppState().viewBackgroundColor || WHITEBOARD_BOARD_COLOR;
    const canvas = await exportToCanvas({
      elements: liveElements,
      appState: {
        viewBackgroundColor: bg,
        exportWithDarkMode: false,
        exportBackground: true,
      },
      files: api.getFiles(),
      maxWidthOrHeight: 2048,
    });
    const url = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = url;
    link.download = `${spaceName.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase() || "shelf"}-whiteboard.png`;
    link.click();
  };

  const handleClear = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    apiRef.current?.resetScene();
    clearWhiteboardState(spaceId);
    setElementCount(0);
    onBoardUpdateRef.current(null, WHITEBOARD_BOARD_COLOR);
  };

  return (
    <div
      className="whiteboard-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${spaceName} whiteboard`}
      data-testid="whiteboard-modal"
    >
      <div className="whiteboard-frame">
        <header className="whiteboard-header">
          <div className="whiteboard-title-group">
            <PenTool size={16} className="shrink-0 text-[#d8b878]" aria-hidden="true" />
            <h2 className="whiteboard-title truncate">Whiteboard</h2>
            <div
              ref={pressureChipRef}
              className="whiteboard-pressure-chip"
              data-active="false"
              title="Live graphic tablet stylus pressure and tilt readout"
              aria-live="off"
            >
              <span ref={pressureLabelRef}>Stylus ready</span>
              <span className="whiteboard-pressure-bar" aria-hidden="true">
                <span
                  ref={pressureFillRef}
                  className="whiteboard-pressure-fill"
                  style={{ width: "0%" }}
                />
              </span>
            </div>
          </div>

          <div className="whiteboard-controls">
            <div
              className="whiteboard-curve-group whiteboard-hide-mobile"
              role="group"
              aria-label="Stylus pressure curve"
              title="Adjust how strongly pen pressure maps to stroke width"
            >
              {PRESSURE_CURVES.map((curve) => (
                <button
                  key={curve}
                  type="button"
                  className="whiteboard-curve-btn"
                  aria-pressed={prefs.pressureCurve === curve}
                  onClick={() => handleSetCurve(curve)}
                >
                  {PRESSURE_CURVE_LABEL[curve]}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="whiteboard-tool-btn"
              aria-pressed={prefs.penMode}
              onClick={handleTogglePenMode}
              title="Palm rejection: draw only with stylus while touch pans and zooms"
            >
              <Hand size={14} aria-hidden="true" />
              <span className="whiteboard-hide-mobile">Pen mode</span>
            </button>

            <button
              type="button"
              className="whiteboard-tool-btn"
              onClick={() => void handleExportPng()}
              disabled={elementCount === 0}
              title="Download whiteboard as PNG"
            >
              <Download size={14} aria-hidden="true" />
              <span className="whiteboard-hide-mobile">PNG</span>
            </button>

            <button
              type="button"
              className="whiteboard-tool-btn"
              onClick={handleClear}
              onBlur={() => setConfirmClear(false)}
              disabled={elementCount === 0}
              title={confirmClear ? "Click again to erase the board" : "Clear board"}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>{confirmClear ? "Confirm clear" : "Clear"}</span>
            </button>

            <button
              type="button"
              className="whiteboard-tool-btn"
              data-primary="true"
              onClick={handleClose}
              aria-label="Close whiteboard"
            >
              <X size={15} aria-hidden="true" />
              <span>Done</span>
            </button>
          </div>
        </header>

        <div ref={hostRef} className="whiteboard-canvas-host">
          <Excalidraw
            excalidrawAPI={(api) => {
              apiRef.current = api;
            }}
            initialData={initialData}
            theme="light"
            onChange={handleChange}
            UIOptions={{
              canvasActions: {
                loadScene: false,
                export: { saveFileToDisk: true },
                clearCanvas: true,
                changeViewBackgroundColor: true,
                saveToActiveFile: false,
                toggleTheme: false,
              },
            }}
          />
        </div>

        <footer className="whiteboard-footer-note">
          <span>
            Excalidraw · Freedraw uses hardware stylus pressure (Wacom, Huion, XP-Pen, Surface, Apple Pencil)
          </span>
          <span>Saved in this browser for {spaceName} · Mirrored onto the 3D room whiteboard</span>
        </footer>
      </div>
    </div>
  );
}

export default WhiteboardModal;
