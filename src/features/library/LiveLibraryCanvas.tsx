import { PUBLIC_SPACE } from "@/router/publicSpace";
import type { GraphicsTier } from "./graphicsSettings";
import type { ActionKey } from "./actionKey";
import { useEffect, useImperativeHandle, useRef, forwardRef } from "react";
import type { components } from "@/api/generated/schema";
import type { CameraPerspective } from "./cameraRig";
import type { BookPlacement, LibraryCatalogLayout } from "./layout";
import type { InteractiveVolume, RoomManifest } from "./manifest";
import { LibrarySceneController, type SceneHoverHint, type SceneMetrics, type WalkSpawnPose } from "./sceneController";
import type { Player, RoomAction } from "./roomControls";
import type { RoomPose } from "./navigation";
import type { PresenceEntry } from "./useRoomPresence";
import type { EmoteEvent } from "./emotes";
import type { ShelfEdgeLabelSpec } from "@/features/publicLibrary/publicCatalog";

type Member = components["schemas"]["Member"];

export interface LiveLibraryCanvasHandle {
  walkAround: (faceAisle?: boolean) => void;
  enterWalkView: (spawn: WalkSpawnPose) => void;
  interact: () => boolean;
  stopMoving: () => void;
  setStick: (x: number, z: number) => void;
  goRadio: () => void;
  goWhiteboard: () => void;
  updateWhiteboardCanvas: (canvas: HTMLCanvasElement | null, backgroundColor?: string) => void;
  applyWhiteboardSnapshot: (spaceId: string, snapshot: import("./whiteboardApi").WhiteboardSnapshot) => void;
  goToStairs: () => void;
  focusBay: (bayId: string, rowId?: string, immediate?: boolean) => void;
  focusBook: (placement: BookPlacement) => void;
  focusReader: (userId: string) => boolean;
  setFocusedBook: (bookId: string | null) => void;
  setCameraPerspective: (perspective: CameraPerspective, immediate?: boolean) => void;
  adjustThirdPersonZoom: (delta: number) => void;
  standUp: () => boolean;
  getHeldBookRect: () => ReturnType<LibrarySceneController["getHeldBookRect"]>;
  getBookScreenRect: (bookId: string) => { left: number; top: number; width: number; height: number } | null;
  getMetrics: () => SceneMetrics | null;
}

export interface LiveLibraryCanvasProps {
  guestMode?: boolean;
  shelfLabels?: readonly ShelfEdgeLabelSpec[];
  initialWalkSpawn?: WalkSpawnPose;
  spaceId: string;
  manifest: RoomManifest;
  layout: LibraryCatalogLayout;
  section: number;
  matchingBookIds: ReadonlySet<string> | null;
  scopeKey: string;
  roster: PresenceEntry[];
  player: Player;
  cameraTracks: ReadonlyMap<string, MediaStreamTrack>;
  noBonks?: boolean;
  onEmotePlayed?: (actorId: string, emote: EmoteEvent) => void;
  carriedBookId?: string;
  footsteps: boolean;
  onWalk: () => void;
  onAction: (action: RoomAction | null) => void;
  actionKey: ActionKey;
  panelOpen: boolean;
  onRadio?: () => void;
  onWhiteboard?: () => void;
  onPose?: (pose: RoomPose) => void;
  onStand: () => void;
  membersById: Readonly<Record<string, Member>>;
  hoveredBookId: string | null;
  focusedBookId: string | null;
  paused: boolean;
  reducedMotion: boolean;
  cameraPerspective: CameraPerspective;
  graphicsTier: GraphicsTier;
  mood?: import("./roomMood").Mood;
  debugVisible: boolean;
  bottomInsetPx: number;
  rightInsetPx: number;
  onSelectBay: (bayId: string | null) => void;
  onHoverBook: (bookId: string | null) => void;
  onHoverHint?: (hint: SceneHoverHint | null) => void;
  onSelectBook: (bookId: string, rect: { left: number; top: number; width: number; height: number } | null) => void;
  onSelectReader: (userId: string) => void;
  onInteractiveAction: (action: InteractiveVolume["action"], volumeId: string) => void;
  onDeskReady?: (surface: import("./deskTransition").DeskSurface) => void;
  onReady: () => void;
  onError: (message: string) => void;
  onContextLost: (permanent: boolean) => void;
}

export const LiveLibraryCanvas = forwardRef<LiveLibraryCanvasHandle, LiveLibraryCanvasProps>(
  function LiveLibraryCanvas(props, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const controllerRef = useRef<LibrarySceneController | null>(null);

    const callbacksRef = useRef(props);
    callbacksRef.current = props;

    useImperativeHandle(
      ref,
      () => ({
        walkAround: (faceAisle) => controllerRef.current?.walkAround(faceAisle),
        enterWalkView: (spawn) => controllerRef.current?.enterWalkView(spawn),
        goRadio: () => controllerRef.current?.goRadio(),
        goWhiteboard: () => controllerRef.current?.goWhiteboard(),
        updateWhiteboardCanvas: (canvas, bg) => controllerRef.current?.updateWhiteboardCanvas(canvas, bg),
        applyWhiteboardSnapshot: (spaceId, snapshot) => controllerRef.current?.applyWhiteboardSnapshot?.(spaceId, snapshot),
        goToStairs: () => controllerRef.current?.goToStairs(),
        interact: () => controllerRef.current?.interact() ?? false,
        stopMoving: () => controllerRef.current?.stopMoving(),
        setStick: (x, z) => controllerRef.current?.setStick(x, z),
        focusBay: (bayId, rowId, immediate) => controllerRef.current?.focusBay(bayId, rowId, immediate),
        focusBook: (placement) => controllerRef.current?.focusBook(placement),
        focusReader: (userId) => controllerRef.current?.focusReader(userId) ?? false,
        setFocusedBook: (bookId) => controllerRef.current?.setFocusedBook(bookId),
        setCameraPerspective: (perspective, immediate) => controllerRef.current?.setCameraPerspective?.(perspective, immediate),
        adjustThirdPersonZoom: (delta) => controllerRef.current?.adjustThirdPersonZoom?.(delta),
        standUp: () => controllerRef.current?.standUp() ?? false,
        getHeldBookRect: () => controllerRef.current?.getHeldBookRect() ?? null,
        getBookScreenRect: (bookId) => controllerRef.current?.getBookScreenRect(bookId) ?? null,
        getMetrics: () => controllerRef.current?.getMetrics() ?? null,
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      // Let the renderer request WebGL2 once. A separate capability probe
      // consumes another context on devices with a small GPU budget.
      let controller: LibrarySceneController;
      try {
        controller = new LibrarySceneController(container, props.manifest, {
          guestMode: props.guestMode,
          solo: props.spaceId === PUBLIC_SPACE,
          initialWalkSpawn: props.initialWalkSpawn,
          onRadio: () => callbacksRef.current.onRadio?.(),
          onWhiteboard: () => callbacksRef.current.onWhiteboard?.(),
          onPose: pose => callbacksRef.current.onPose?.(pose),
          onWalk: () => callbacksRef.current.onWalk(),
          onAction: action => callbacksRef.current.onAction(action),
          actionKey: () => callbacksRef.current.actionKey,
          onStand: () => callbacksRef.current.onStand(),
          onSelectBay: (bayId) => callbacksRef.current.onSelectBay(bayId),
          onHoverBook: (bookId) => callbacksRef.current.onHoverBook(bookId),
          onHoverHint: (hint) => callbacksRef.current.onHoverHint?.(hint),
          onSelectBook: (bookId, rect) => callbacksRef.current.onSelectBook(bookId, rect),
          onSelectReader: (userId) => callbacksRef.current.onSelectReader(userId),
          onInteractiveAction: (action, vol) => callbacksRef.current.onInteractiveAction(action, vol),
          onEmotePlayed: (actorId, emote) => callbacksRef.current.onEmotePlayed?.(actorId, emote),
          onDeskReady: surface => callbacksRef.current.onDeskReady?.(surface),
          onReady: () => callbacksRef.current.onReady(),
          onError: (msg) => callbacksRef.current.onError(msg),
          onContextLost: (perm) => callbacksRef.current.onContextLost(perm),
        }, {
          perspective: callbacksRef.current.cameraPerspective,
          graphicsTier: callbacksRef.current.graphicsTier,
        });
      } catch (err) {
        console.error("Could not initialize the 3D library", err);
        callbacksRef.current.onError("Could not start the 3D room. Check that WebGL 2 is available.");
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
      controllerRef.current?.setCameraTracks?.(props.cameraTracks);
    }, [props.cameraTracks, props.manifest]);

    useEffect(() => {
      controllerRef.current?.setWhiteboardSpace?.(props.spaceId);
    }, [props.manifest, props.spaceId]);

    useEffect(() => {
      controllerRef.current?.setShelfLabels?.(props.shelfLabels??[]);
    }, [props.manifest, props.shelfLabels]);

    useEffect(() => {
      controllerRef.current?.updateCatalog(props.layout, props.section, props.matchingBookIds);
    }, [props.layout, props.matchingBookIds, props.section]);

    useEffect(() => {
      controllerRef.current?.setCarriedBook(props.carriedBookId ? props.layout.byBookId.get(props.carriedBookId) : undefined);
    }, [props.carriedBookId, props.layout]);

    useEffect(() => {
      controllerRef.current?.updatePresence(props.scopeKey, props.roster, props.membersById, props.player, Boolean(props.noBonks));
    }, [props.membersById, props.noBonks, props.roster, props.scopeKey, props.player]);

    useEffect(() => {
      controllerRef.current?.setHoveredBook?.(props.hoveredBookId);
    }, [props.hoveredBookId]);

    useEffect(() => {
      controllerRef.current?.setFocusedBook(props.focusedBookId);
    }, [props.focusedBookId]);

    useEffect(() => {
      controllerRef.current?.setFootsteps?.(props.footsteps);
    }, [props.footsteps, props.manifest]);

    useEffect(() => {
      if (props.panelOpen) controllerRef.current?.stopMoving?.();
    }, [props.panelOpen]);

    useEffect(() => {
      controllerRef.current?.setPaused(props.paused);
    }, [props.paused, props.manifest]);

    useEffect(() => {
      controllerRef.current?.setReducedMotion(props.reducedMotion);
    }, [props.reducedMotion]);

    useEffect(() => {
      controllerRef.current?.setCameraPerspective?.(props.cameraPerspective);
    }, [props.cameraPerspective, props.manifest]);

    useEffect(() => {
      controllerRef.current?.setMood?.(props.mood ?? "Golden hour");
    }, [props.mood, props.manifest]);

    useEffect(() => {
      controllerRef.current?.setGraphicsTier?.(props.graphicsTier);
    }, [props.graphicsTier, props.manifest]);

    useEffect(() => {
      controllerRef.current?.setDebugVisible(props.debugVisible);
    }, [props.debugVisible]);

    useEffect(() => {
      controllerRef.current?.setBottomInset(props.bottomInsetPx, props.rightInsetPx);
    }, [props.bottomInsetPx, props.rightInsetPx]);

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
