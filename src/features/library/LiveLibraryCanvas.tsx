import { useEffect, useImperativeHandle, useRef, forwardRef } from "react";
import type { components } from "@/api/generated/schema";
import type { BookPlacement, LibraryCatalogLayout } from "./layout";
import type { InteractiveVolume, RoomManifest } from "./manifest";
import { LibrarySceneController, type SceneMetrics } from "./sceneController";
import type { PresenceEntry } from "./useRoomPresence";

type Member = components["schemas"]["Member"];

export interface LiveLibraryCanvasHandle {
  goToPreset: (presetId: string) => void;
  focusBay: (bayId: string) => void;
  focusBook: (placement: BookPlacement) => void;
  focusReader: (userId: string) => boolean;
  setFocusedBook: (bookId: string | null) => void;
  getBookScreenRect: (bookId: string) => { left: number; top: number; width: number; height: number } | null;
  getMetrics: () => SceneMetrics | null;
}

export interface LiveLibraryCanvasProps {
  manifest: RoomManifest;
  layout: LibraryCatalogLayout;
  section: number;
  matchingBookIds: ReadonlySet<string> | null;
  scopeKey: string;
  roster: PresenceEntry[];
  membersById: Readonly<Record<string, Member>>;
  focusedBookId: string | null;
  paused: boolean;
  reducedMotion: boolean;
  debugVisible: boolean;
  bottomInsetPx: number;
  onSelectBay: (bayId: string | null) => void;
  onHoverBook: (bookId: string | null) => void;
  onSelectBook: (bookId: string, rect: { left: number; top: number; width: number; height: number } | null) => void;
  onSelectReader: (userId: string) => void;
  onInteractiveAction: (action: InteractiveVolume["action"], volumeId: string) => void;
  onReady: () => void;
  onError: (message: string) => void;
  onContextLost: (permanent: boolean) => void;
}

function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export const LiveLibraryCanvas = forwardRef<LiveLibraryCanvasHandle, LiveLibraryCanvasProps>(
  function LiveLibraryCanvas(props, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const controllerRef = useRef<LibrarySceneController | null>(null);

    const callbacksRef = useRef({
      onSelectBay: props.onSelectBay,
      onHoverBook: props.onHoverBook,
      onSelectBook: props.onSelectBook,
      onSelectReader: props.onSelectReader,
      onInteractiveAction: props.onInteractiveAction,
      onReady: props.onReady,
      onError: props.onError,
      onContextLost: props.onContextLost,
    });
    callbacksRef.current = {
      onSelectBay: props.onSelectBay,
      onHoverBook: props.onHoverBook,
      onSelectBook: props.onSelectBook,
      onSelectReader: props.onSelectReader,
      onInteractiveAction: props.onInteractiveAction,
      onReady: props.onReady,
      onError: props.onError,
      onContextLost: props.onContextLost,
    };

    useImperativeHandle(
      ref,
      () => ({
        goToPreset: (presetId) => controllerRef.current?.goToPreset(presetId),
        focusBay: (bayId) => controllerRef.current?.focusBay(bayId),
        focusBook: (placement) => controllerRef.current?.focusBook(placement),
        focusReader: (userId) => controllerRef.current?.focusReader(userId) ?? false,
        setFocusedBook: (bookId) => controllerRef.current?.setFocusedBook(bookId),
        getBookScreenRect: (bookId) => controllerRef.current?.getBookScreenRect(bookId) ?? null,
        getMetrics: () => controllerRef.current?.getMetrics() ?? null,
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      if (!supportsWebGL()) {
        callbacksRef.current.onError("WebGL graphics are unavailable on this device.");
        return;
      }

      let controller: LibrarySceneController;
      try {
        controller = new LibrarySceneController(container, props.manifest, {
          onSelectBay: (bayId) => callbacksRef.current.onSelectBay(bayId),
          onHoverBook: (bookId) => callbacksRef.current.onHoverBook(bookId),
          onSelectBook: (bookId, rect) => callbacksRef.current.onSelectBook(bookId, rect),
          onSelectReader: (userId) => callbacksRef.current.onSelectReader(userId),
          onInteractiveAction: (action, vol) => callbacksRef.current.onInteractiveAction(action, vol),
          onReady: () => callbacksRef.current.onReady(),
          onError: (msg) => callbacksRef.current.onError(msg),
          onContextLost: (perm) => callbacksRef.current.onContextLost(perm),
        });
      } catch (err) {
        callbacksRef.current.onError(
          err instanceof Error ? err.message : "Could not initialize WebGL library view.",
        );
        return;
      }

      controllerRef.current = controller;
      return () => {
        controller.dispose();
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
      };
    }, [props.manifest]);

    useEffect(() => {
      controllerRef.current?.updateCatalog(props.layout, props.section, props.matchingBookIds);
    }, [props.layout, props.matchingBookIds, props.section]);

    useEffect(() => {
      controllerRef.current?.updatePresence(props.scopeKey, props.roster, props.membersById);
    }, [props.membersById, props.roster, props.scopeKey]);

    useEffect(() => {
      controllerRef.current?.setFocusedBook(props.focusedBookId);
    }, [props.focusedBookId]);

    useEffect(() => {
      controllerRef.current?.setPaused(props.paused);
    }, [props.paused]);

    useEffect(() => {
      controllerRef.current?.setReducedMotion(props.reducedMotion);
    }, [props.reducedMotion]);

    useEffect(() => {
      controllerRef.current?.setDebugVisible(props.debugVisible);
    }, [props.debugVisible]);

    useEffect(() => {
      controllerRef.current?.setBottomInset(props.bottomInsetPx);
    }, [props.bottomInsetPx]);

    return (
      <div
        ref={containerRef}
        className="library-canvas-host"
        data-testid="live-library-canvas-host"
      />
    );
  },
);

export default LiveLibraryCanvas;
