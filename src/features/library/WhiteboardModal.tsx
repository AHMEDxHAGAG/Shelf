import "./excalidrawAssets";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  exportToCanvas,
  newElementWith,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { Download, Hand, PenTool, ShieldCheck, Trash2, X } from "lucide-react";
import {
  clearSpaceWhiteboard,
  fetchSpaceWhiteboard,
  patchSpaceWhiteboard,
  type WhiteboardSnapshot,
} from "./whiteboardApi";
import {
  PRESSURE_CURVE_LABEL,
  WHITEBOARD_BOARD_COLOR,
  WHITEBOARD_CANVAS_WIDTH,
  applyPressureCurve,
  clearWhiteboardState,
  collectDirtyUpserts,
  guardUnauthorizedElementChanges,
  hasVariablePressure,
  loadWhiteboardPreferences,
  loadWhiteboardState,
  mergeRemoteWhiteboardElements,
  resamplePressures,
  saveWhiteboardPreferences,
  saveWhiteboardState,
  toElementInput,
  type PressureCurve,
  type SharedElementRecord,
} from "./whiteboardStore";
import "./whiteboard.css";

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
  currentUserId: string;
  initialCanDeleteAny?: boolean;
  onClose: () => void;
  onBoardUpdate: (canvas: HTMLCanvasElement | null, backgroundColor: string) => void;
  onSnapshot?: (snapshot: WhiteboardSnapshot) => void;
}

type SyncStatus = "loading" | "synced" | "syncing" | "offline";

const PRESSURE_CURVES: readonly PressureCurve[] = ["soft", "natural", "firm"];
const POLL_INTERVAL_MS = 1_400;
const IDLE_POLL_INTERVAL_MS = 5_000;
const UNCHANGED_POLLS_BEFORE_IDLE = 4;
const SYNC_DEBOUNCE_MS = 280;
const PREVIEW_DEBOUNCE_MS = 650;

function getAllElements(api: ExcalidrawAPI): readonly Record<string, unknown>[] {
  const full =
    typeof api.getSceneElementsIncludingDeleted === "function"
      ? api.getSceneElementsIncludingDeleted()
      : api.getSceneElements();
  return full as unknown as readonly Record<string, unknown>[];
}

function recordMapFromSnapshot(snapshot: WhiteboardSnapshot): Map<string, SharedElementRecord> {
  const map = new Map<string, SharedElementRecord>();
  for (const rec of snapshot.elements) {
    map.set(rec.id, rec);
  }
  return map;
}

export function WhiteboardModal({
  spaceId,
  spaceName,
  currentUserId,
  initialCanDeleteAny = false,
  onClose,
  onBoardUpdate,
  onSnapshot,
}: WhiteboardModalProps) {
  const apiRef = useRef<ExcalidrawAPI | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const pressureFillRef = useRef<HTMLSpanElement>(null);
  const pressureLabelRef = useRef<HTMLSpanElement>(null);
  const pressureChipRef = useRef<HTMLDivElement>(null);

  const [prefs, setPrefs] = useState(loadWhiteboardPreferences);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const [canDeleteAny, setCanDeleteAny] = useState(initialCanDeleteAny);
  const canDeleteAnyRef = useRef(canDeleteAny);
  canDeleteAnyRef.current = canDeleteAny;

  const [syncStatus, setSyncStatus] = useState<SyncStatus>("loading");
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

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

  // Authoritative server tracking so edits merge safely and non-editor+ deletes revert cleanly.
  const hydratedRef = useRef(false);
  const serverRevisionRef = useRef<string | null>(null);
  const serverBgRef = useRef<string>(WHITEBOARD_BOARD_COLOR);
  const serverRecordsRef = useRef<Map<string, SharedElementRecord>>(new Map());
  const isApplyingRemoteRef = useRef(false);
  const syncChainRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);

  // Track raw hardware samples for the active freedraw stroke.
  const activeStrokeRef = useRef<{
    pointerType: string;
    samples: number[];
    preIds: Set<string>;
  } | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const resumePollingRef = useRef<(() => void) | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const onBoardUpdateRef = useRef(onBoardUpdate);
  onBoardUpdateRef.current = onBoardUpdate;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, 3_200);
  }, []);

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
    // Intentionally loaded once per spaceId mount; server hydration replaces via updateScene.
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
            Math.abs(tiltX) > 2 || Math.abs(tiltY) > 2
              ? ` · ${Math.round(tiltX)}°/${Math.round(tiltY)}°`
              : "";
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

  const persistLocalCache = useCallback(
    (snapshot: WhiteboardSnapshot) => {
      const activeElements = snapshot.elements.filter((el) => !el.is_deleted).map((el) => el.data);
      if (activeElements.length === 0) {
        clearWhiteboardState(spaceId);
      } else {
        saveWhiteboardState(spaceId, {
          backgroundColor: snapshot.background_color || WHITEBOARD_BOARD_COLOR,
          elements: activeElements,
          files: {},
        });
      }
    },
    [spaceId],
  );

  const applyServerSnapshot = useCallback(
    (snapshot: WhiteboardSnapshot, replaceAll = false) => {
      if (!mountedRef.current || snapshot.unchanged) return;
      resumePollingRef.current?.();
      serverRevisionRef.current = snapshot.revision;
      serverBgRef.current = snapshot.background_color || WHITEBOARD_BOARD_COLOR;
      serverRecordsRef.current = recordMapFromSnapshot(snapshot);
      canDeleteAnyRef.current = snapshot.can_delete_any;
      setCanDeleteAny(snapshot.can_delete_any);
      persistLocalCache(snapshot);
      onSnapshotRef.current?.(snapshot);

      const api = apiRef.current;
      if (!api) return;

      const appState = api.getAppState();
      const protectedIds = new Set<string>();
      const editingId = (appState as { editingTextElement?: { id?: string } | null }).editingTextElement?.id;
      const newId = (appState as { newElement?: { id?: string } | null }).newElement?.id;
      if (!replaceAll && !snapshot.reset) {
        if (editingId) protectedIds.add(editingId);
        if (newId) protectedIds.add(newId);
      }

      const localElements = replaceAll ? [] : getAllElements(api);
      const merged = mergeRemoteWhiteboardElements(
        localElements,
        snapshot.elements as SharedElementRecord[],
        protectedIds,
        currentUserId,
        snapshot.can_delete_any,
        replaceAll || snapshot.reset === true,
      );

      const liveCount = merged.filter((el) => el.isDeleted !== true).length;
      setElementCount(liveCount);

      isApplyingRemoteRef.current = true;
      try {
        api.updateScene({
          elements: merged as unknown as Parameters<ExcalidrawAPI["updateScene"]>[0]["elements"],
          appState: {
            viewBackgroundColor: serverBgRef.current,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      } finally {
        isApplyingRemoteRef.current = false;
      }

      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        void flushPreview();
      }, 150);
    },
    [currentUserId, flushPreview, persistLocalCache],
  );

  const flushSync = useCallback((): Promise<void> => {
    const run = async () => {
      if (!mountedRef.current || !hydratedRef.current) return;
      const api = apiRef.current;
      if (!api) return;

      const currentElements = getAllElements(api);
      const { unauthorizedIds, sanitizedElements } = guardUnauthorizedElementChanges(
        currentElements,
        serverRecordsRef.current,
        currentUserId,
        canDeleteAnyRef.current,
      );
      if (unauthorizedIds.length > 0) {
        isApplyingRemoteRef.current = true;
        try {
          api.updateScene({
            elements: sanitizedElements as unknown as Parameters<ExcalidrawAPI["updateScene"]>[0]["elements"],
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        } finally {
          isApplyingRemoteRef.current = false;
        }
        showNotice("Only editors and owners can delete or edit other members' items.");
      }

      const upserts = collectDirtyUpserts(
        sanitizedElements,
        serverRecordsRef.current,
        currentUserId,
        canDeleteAnyRef.current,
      );
      const bg = api.getAppState().viewBackgroundColor || WHITEBOARD_BOARD_COLOR;
      const bgChanged =
        canDeleteAnyRef.current && bg.toLowerCase() !== serverBgRef.current.toLowerCase();

      if (upserts.length === 0 && !bgChanged) return;

      resumePollingRef.current?.();
      setSyncStatus("syncing");
      try {
        const snapshot = await patchSpaceWhiteboard(spaceId, {
          ...(bgChanged ? { background_color: bg } : {}),
          ...(upserts.length > 0 ? { upserts } : {}),
        });
        if (!mountedRef.current || !snapshot) return;
        applyServerSnapshot(snapshot, false);
        setSyncStatus("synced");
        if (snapshot.rejected_ids && snapshot.rejected_ids.length > 0) {
          showNotice("Only editors and owners can delete or edit other members' items.");
        }
      } catch {
        if (!mountedRef.current) return;
        setSyncStatus("offline");
      }
    };
    syncChainRef.current = syncChainRef.current.then(run, run);
    return syncChainRef.current;
  }, [applyServerSnapshot, currentUserId, showNotice, spaceId]);

  const scheduleSync = useCallback(() => {
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void flushSync();
    }, SYNC_DEBOUNCE_MS);
  }, [flushSync]);

  // Initial server hydration + live polling while modal is open.
  useEffect(() => {
    mountedRef.current = true;
    hydratedRef.current = false;
    const controller = new AbortController();
    let pollTimer: number | null = null;
    let cancelled = false;
    let unchangedPolls = 0;

    const schedulePoll = (immediate = false) => {
      if (cancelled) return;
      const idle = unchangedPolls >= UNCHANGED_POLLS_BEFORE_IDLE;
      pollTimer = window.setTimeout(async () => {
        pollTimer = null;
        if (cancelled) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          schedulePoll();
          return;
        }
        try {
          const revision = serverRevisionRef.current;
          const snapshot = await fetchSpaceWhiteboard(
            spaceId,
            revision ?? undefined,
            controller.signal,
          );
          // A PATCH or clear can complete while this GET is outstanding.
          if (cancelled || revision !== serverRevisionRef.current) return;
          if (!snapshot) {
            unchangedPolls = 0;
            return;
          }
          if (snapshot.unchanged) {
            unchangedPolls += 1;
          } else {
            if (snapshot.reset) showNotice("The board was cleared.");
            applyServerSnapshot(snapshot, snapshot.reset === true);
          }
          setSyncStatus("synced");
        } catch {
          unchangedPolls = 0;
          if (!cancelled) setSyncStatus("offline");
        } finally {
          schedulePoll();
        }
      }, immediate ? 0 : idle ? IDLE_POLL_INTERVAL_MS : POLL_INTERVAL_MS);
    };

    const resumePolling = (immediate = false) => {
      const wasIdle = unchangedPolls >= UNCHANGED_POLLS_BEFORE_IDLE;
      unchangedPolls = 0;
      // A null timer means hydration or a poll is already in flight.
      if (pollTimer !== null && (immediate || wasIdle)) {
        window.clearTimeout(pollTimer);
        schedulePoll(immediate);
      }
    };
    resumePollingRef.current = resumePolling;
    const refresh = () => {
      if (document.visibilityState !== "hidden") resumePolling(true);
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);

    void (async () => {
      try {
        const snapshot = await fetchSpaceWhiteboard(spaceId, undefined, controller.signal);
        if (cancelled) return;
        hydratedRef.current = true;
        if (snapshot) {
          applyServerSnapshot(snapshot, true);
          setSyncStatus("synced");
        } else {
          setSyncStatus("offline");
        }
      } catch {
        if (cancelled) return;
        hydratedRef.current = true;
        setSyncStatus("offline");
      } finally {
        schedulePoll();
      }
    })();

    return () => {
      cancelled = true;
      resumePollingRef.current = null;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      mountedRef.current = false;
      controller.abort();
      if (pollTimer !== null) window.clearTimeout(pollTimer);
    };
  }, [applyServerSnapshot, showNotice, spaceId]);

  const handleClose = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    void flushSync();
    void flushPreview();
    onClose();
  }, [flushPreview, flushSync, onClose]);

  const handleChange = useCallback(
    (elements: SceneElements, appState: AppState) => {
      if (isApplyingRemoteRef.current) return;

      const api = apiRef.current;
      const fullElements = api ? getAllElements(api) : (elements as unknown as readonly Record<string, unknown>[]);

      // Guard non-editor+ deletions/edits immediately in the UI so items stay visible.
      if (hydratedRef.current && !canDeleteAnyRef.current && serverRecordsRef.current.size > 0) {
        const { unauthorizedIds, sanitizedElements } = guardUnauthorizedElementChanges(
          fullElements,
          serverRecordsRef.current,
          currentUserId,
          false,
        );
        if (unauthorizedIds.length > 0 && api) {
          isApplyingRemoteRef.current = true;
          try {
            api.updateScene({
              elements: sanitizedElements as unknown as Parameters<ExcalidrawAPI["updateScene"]>[0]["elements"],
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          } finally {
            isApplyingRemoteRef.current = false;
          }
          showNotice("Only editors and owners can delete or edit other members' items.");
          return;
        }
      }

      const count = fullElements.filter((el) => toElementInput(el)?.is_deleted !== true).length;
      setElementCount(count);

      if (hydratedRef.current) scheduleSync();

      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        void flushPreview();
      }, PREVIEW_DEBOUNCE_MS);

      if (appState.penDetected) setPenDetected(true);
    },
    [currentUserId, flushPreview, scheduleSync, showNotice],
  );

  // Ensure live typing inside Excalidraw's WYSIWYG textarea syncs rapidly for everyone.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onInput = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLTextAreaElement &&
        target.classList.contains("excalidraw-wysiwyg") &&
        hydratedRef.current
      ) {
        scheduleSync();
      }
    };
    host.addEventListener("input", onInput, { capture: true });
    return () => host.removeEventListener("input", onInput, { capture: true });
  }, [scheduleSync]);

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
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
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

  const handleClear = async () => {
    if (!canDeleteAnyRef.current) {
      showNotice("Only editors and owners can clear the board.");
      return;
    }
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    setSyncStatus("syncing");
    try {
      const snapshot = await clearSpaceWhiteboard(spaceId);
      if (!mountedRef.current) return;
      if (snapshot) {
        applyServerSnapshot(snapshot, true);
        onBoardUpdateRef.current(null, WHITEBOARD_BOARD_COLOR);
        setSyncStatus("synced");
        showNotice("Board cleared for everyone.");
      }
    } catch {
      if (!mountedRef.current) return;
      setSyncStatus("offline");
      showNotice("Could not clear the board right now.");
    }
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
            <span
              className="whiteboard-sync-chip whiteboard-hide-mobile"
              data-status={syncStatus}
              aria-live="polite"
            >
              {syncStatus === "loading"
                ? "Connecting…"
                : syncStatus === "syncing"
                  ? "Syncing…"
                  : syncStatus === "offline"
                    ? "Offline"
                    : "Live for all"}
            </span>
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

            {canDeleteAny && (
              <button
                type="button"
                className="whiteboard-tool-btn"
                onClick={() => void handleClear()}
                onBlur={() => setConfirmClear(false)}
                disabled={elementCount === 0}
                title={confirmClear ? "Click again to erase the board for everyone" : "Clear board for everyone"}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>{confirmClear ? "Confirm clear" : "Clear"}</span>
              </button>
            )}

            <button
              type="button"
              className="whiteboard-tool-btn"
              data-primary="true"
              onClick={handleClose}
              aria-label="Close whiteboard"
            >
              <X size={20} aria-hidden="true" />
              <span className="whiteboard-hide-mobile">Done</span>
            </button>
          </div>
        </header>

        <div ref={hostRef} className="whiteboard-canvas-host">
          {notice && (
            <div className="whiteboard-notice" role="status" aria-live="polite">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>{notice}</span>
            </div>
          )}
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
                clearCanvas: false,
                changeViewBackgroundColor: canDeleteAny,
                saveToActiveFile: false,
                toggleTheme: false,
              },
            }}
          />
        </div>

        <footer className="whiteboard-footer-note">
          <span>
            Excalidraw · Everything typed or drawn shows live for everyone in {spaceName}
          </span>
          <span>
            {canDeleteAny
              ? "Editor+ access · You can delete any item or clear the board"
              : "You can edit or delete your own items · Editors & owners can delete anything"}
          </span>
        </footer>
      </div>
    </div>
  );
}

export default WhiteboardModal;
