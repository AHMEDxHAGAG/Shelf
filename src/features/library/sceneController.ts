import {transitionMood,type Mood} from "./roomMood";
import type { GraphicsTier } from "./graphicsSettings";
import { radioModel } from "./radioModel";
import { LibraryWhiteboard } from "./whiteboardModel";
import type { ActionKey } from "./actionKey";
import { createRoomEnclosure } from "./roomEnclosure";
import { CarriedBook } from "./carriedBook";
import * as THREE from "three";
import { openDeskAisles, optimizeRoom, roomLoader } from "./roomLoader";
import { enhanceSurfaces, lightFloor, RoomLamps } from "./roomLighting";
import type { components } from "@/api/generated/schema";
import { atmosphere, deskBookCamera, interior, readingCamera } from "./atmosphere";
import {
  ThirdPersonCameraRig,
  clampPitchForPerspective,
  defaultThirdPersonDistance,
  firstPersonEyePosition,
  type CameraPerspective,
} from "./cameraRig";
import {
  computeRoomPixelRatio,
  getGraphicsProfile,
  type GraphicsProfile,
} from "./graphicsSettings";
import { RoomControls, type Player, type RoomAction } from "./roomControls";
import { RoomHints } from "./roomHints";
import { createBookSounds } from "@/lib/audio";
import garden from "./garden.json";
import { floorY, stairAxes, type RoomPose } from "./navigation";
import { LibraryBookRenderer } from "./bookRenderer";
import type { BookPlacement, LibraryCatalogLayout } from "./layout";
import type { CameraSpec, InteractiveVolume, RoomManifest, SeatAnchor } from "./manifest";
import { LibraryReaderManager } from "./readerManager";
import type { EmoteEvent } from "./emotes";
import { firstVisibleHit, roomOcclusionDistance } from "./picking";
import type { PresenceEntry } from "./useRoomPresence";
import type { ShelfEdgeLabelSpec } from "@/features/publicLibrary/publicCatalog";
import { ShelfEdgeLabelRenderer } from "@/features/publicLibrary/shelfLabels";

type Member = components["schemas"]["Member"];

export interface SceneHoverHint {
  label: string;
  sublabel?: string;
}

export interface WalkSpawnPose {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  upper?: boolean;
}

export interface SceneCallbacks {
  guestMode?: boolean;
  solo?: boolean;
  initialWalkSpawn?: WalkSpawnPose;
  onRadio?: () => void;
  onWhiteboard?: () => void;
  onPose?: (pose: RoomPose) => void;
  onStand?: () => void;
  onWalk?: () => void;
  onAction?: (action: RoomAction | null) => void;
  actionKey?: () => ActionKey;
  onSelectBay: (bayId: string | null) => void;
  onHoverBook: (bookId: string | null) => void;
  onHoverHint?: (hint: SceneHoverHint | null) => void;
  onSelectBook: (bookId: string, rect: { left: number; top: number; width: number; height: number } | null) => void;
  onSelectReader: (userId: string) => void;
  onInteractiveAction: (action: InteractiveVolume["action"], volumeId: string) => void;
  onEmotePlayed?: (actorId: string, emote: EmoteEvent) => void;
  onContextLost: (permanent: boolean) => void;
  onDeskReady?: (surface: import("./deskTransition").DeskSurface) => void;
  onReady: () => void;
  onError: (message: string) => void;
}

export interface SceneMetrics {
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  fps: number;
  activeView: string;
  perspective: CameraPerspective;
  graphicsTier: GraphicsTier;
  pixelRatio: number;
  bufferWidth: number;
  bufferHeight: number;
  cameraDistance: number;
  cameraColliding: boolean;
}

export interface SceneControllerOptions {
  perspective?: CameraPerspective;
  graphicsTier?: GraphicsTier;
}

interface CameraGoal {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startFov: number;
  endFov: number;
  elapsed: number;
  duration: number;
}

const DRAG_THRESHOLD_PX = 8;
const CAMERA_MOVE_DURATION_S = 0.48;
const MAX_CONTEXT_LOSSES = 2;

let cachedRoomScene: THREE.Group | null = null;
let inflightRoomScene: Promise<THREE.Group> | null = null;

function loadRoomModel(url: string, anisotropy: number): Promise<THREE.Group> {
  if (cachedRoomScene) return Promise.resolve(cachedRoomScene.clone(true));
  if (!inflightRoomScene) {
    const loader = roomLoader();
    inflightRoomScene = Promise.all([
      loader.loadAsync(url),
      new THREE.TextureLoader().loadAsync("/library/floor-light.webp").catch(() => null),
    ])
      .then(([gltf, floor]) => {
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = !obj.name.includes("plank") && !obj.name.includes("rug") && !obj.name.includes("subfloor");
            obj.receiveShadow = true;
            if (obj.material instanceof THREE.MeshStandardMaterial) {
              if (/leather|plank/.test(obj.material.name)) obj.material.roughness *= .82;
              if (/desk_top/.test(obj.material.name)) obj.material.color.setHex(0xe0b687);
            }
            // GLTFLoader tolerates image decode errors, leaving an unpainted
            // white PBR material. Keep the room usable on constrained devices.
            const mat = obj.material;
            if (mat instanceof THREE.MeshStandardMaterial && !mat.map && mat.color.getHex() === 0xffffff) {
              if (/rug|runner/.test(mat.name)) mat.color.set("#843d39");
              else if (/plaster|paper/.test(mat.name)) mat.color.set("#d6b38a");
              else if (/leather/.test(mat.name)) mat.color.set("#683828");
              else mat.color.set("#77462f");
            }
          }
        });
        openDeskAisles(gltf.scene);
        if (floor) lightFloor(gltf.scene, floor, anisotropy);
        cachedRoomScene = gltf.scene;
        return cachedRoomScene.clone(true);
      })
      .finally(() => {
        inflightRoomScene = null;
      });
  }
  return inflightRoomScene.then((g) => g.clone(true));
}

// Limit drawing buffers on high-DPI displays. Reading and inspecting a
// shelf get a larger budget than continuous walking, scaled by the graphics tier.
export function roomPixelRatio(
  width: number,
  height: number,
  dpr: number,
  moving: boolean,
  graphicsTier: GraphicsTier = "medium",
  memory = typeof navigator !== "undefined"
    ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    : undefined,
) {
  return computeRoomPixelRatio(width, height, dpr, moving, graphicsTier, memory);
}

export class LibrarySceneController {
  private readonly container: HTMLElement;
  private readonly manifest: RoomManifest;
  private readonly callbacks: SceneCallbacks;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly activeCamera: THREE.PerspectiveCamera;
  private readonly carriedBook = new CarriedBook(true);
  private readonly carryScene = new THREE.Scene();
  private readonly carryCamera = new THREE.PerspectiveCamera(62, 16 / 9, 0.05, 4);
  private carriedCoverKey?: string;
  private carriedBookId?: string;
  private walkYaw = 0;
  private walkPitch = 0;
  private cameraPerspective: CameraPerspective;
  private cameraInputPending = false;
  private lastTrackpadAt = -Infinity;
  private readonly thirdPersonRig = new ThirdPersonCameraRig();
  private lastCameraDistance = 0;
  private lastCameraColliding = false;
  private graphicsTier: GraphicsTier;
  private graphicsProfile: GraphicsProfile;
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private fillLight!: THREE.DirectionalLight;
  private winLight!: THREE.PointLight;
  private roomAction: RoomAction | null = null;
  private standPose?: RoomPose;

  private roomModel?: THREE.Group;
  private restoreSurfaces?: () => void;
  private readonly roomRoot = new THREE.Group();
  private readonly enclosure = createRoomEnclosure();
  private readonly whiteboard: LibraryWhiteboard;
  private whiteboardSpaceId?: string;
  private readonly pickVolumesGroup = new THREE.Group();
  private readonly debugGroup = new THREE.Group();
  private readonly bookRenderer = new LibraryBookRenderer();
  private readonly shelfLabels = new ShelfEdgeLabelRenderer();
  private controls?: RoomControls;
  private readonly footsteps = createBookSounds();
  private unlockAudio = () => this.footsteps.prepare();
  private readonly hints: RoomHints;
  private climbStarted = 0;

  setFootsteps(enabled: boolean) { this.footsteps.setEnabled(enabled); }

  goRadio() {
    this.walkAround();
    this.controls?.openRadio();
  }

  goWhiteboard() {
    this.walkAround();
    if (this.controls) this.controls.openWhiteboard();
    else this.callbacks.onWhiteboard?.();
  }

  setWhiteboardSpace(spaceId: string) {
    if (this.callbacks.guestMode || this.callbacks.solo) return;
    if (this.whiteboardSpaceId === spaceId) return;
    this.whiteboardSpaceId = spaceId;
    void this.whiteboard.loadSpaceBoard(spaceId);
  }

  setShelfLabels(labels: readonly ShelfEdgeLabelSpec[]) {
    this.shelfLabels.setLabels(this.manifest, labels);
    this.needsRender = true;
  }

  enterWalkView(spawn: WalkSpawnPose) {
    const upper = Boolean(spawn.upper);
    this.walkYaw = Math.atan2(-Math.sin(spawn.yaw), -Math.cos(spawn.yaw));
    this.walkPitch = THREE.MathUtils.clamp(spawn.pitch, -1.41, 1.18);
    this.activeCamera.zoom = 1;
    this.zoomOffset.set(0, 0);
    this.activeViewId = "walking";
    this.focusedBayId = null;
    this.focusedRowId = undefined;
    this.cameraGoal = null;
    this.setRailObscuringHidden(false);
    this.readerManager?.setFocusedBay(null);
    this.bookRenderer.setHighlightState({
      hoveredBookId: this.hoveredBookId,
      focusedBookId: this.focusedBookId,
      focusedBayId: null,
    });
    this.standPose = { x: spawn.x, z: spawn.z, yaw: spawn.yaw, zone: upper ? "gallery" : "stacks" };
    this.controls?.spawnAtShelf({ x: spawn.x, z: spawn.z }, spawn.yaw, upper);
    this.placeWalkingCamera();
    this.updateCameraProjection();
    this.reportAction();
    this.callbacks.onWalk?.();
    this.needsRender = true;
  }

  updateWhiteboardCanvas(canvas: HTMLCanvasElement | null, backgroundColor?: string) {
    if (!canvas) this.whiteboard.resetToWelcome();
    else this.whiteboard.updateFromCanvas(canvas, backgroundColor);
  }

  applyWhiteboardSnapshot(spaceId: string, snapshot: import("./whiteboardApi").WhiteboardSnapshot) {
    void this.whiteboard.applySnapshot(spaceId, snapshot);
  }

  goToStairs() {
    this.walkAround();
    const x = this.controls?.pose?.x ?? 0;
    this.controls?.takeStairs(stairAxes.reduce((a,b) => Math.abs(x-a) <= Math.abs(x-b) ? a : b));
  }
  private player?: Player;
  private readonly disposeSky: () => void;
  private readonly fog = new THREE.Fog(0x40291c, 8, 38);
  private readerManager: LibraryReaderManager | null = null;
  private cameraTracks: ReadonlyMap<string, MediaStreamTrack> = new Map();
  private catalog?: LibraryCatalogLayout;
  private lastBooks: BookPlacement[] = [];
  private visualKey?: string;
  private lastPresence: {
    scopeKey: string;
    roster: PresenceEntry[];
    membersById: Readonly<Record<string, Member>>;
    noBonks?: boolean;
  } | null = null;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly currentTarget = new THREE.Vector3();
  private currentFov = 42;
  private activeViewId = "shelf";
  private activeSeat: SeatAnchor | null = null;
  private wasPdfReading = false;
  private backdrop?: THREE.WebGLRenderTarget;
  private deskStartedAt: number | null = null;
  private focusedBayId: string | null = null;
  private focusedRowId?: string;
  private hoveredBookId: string | null = null;
  private focusedBookId: string | null = null;
  private hoveredHintKey: string | null = null;
  private lastHoverPickTs = 0;
  private cameraGoal: CameraGoal | null = null;
  private railMeshes: THREE.Object3D[] = [];

  private bottomInsetPx = 0;
  private rightInsetPx = 0;
  private reducedMotion = false;
  private paused = false;
  private debugVisible = false;
  private disposed = false;
  private needsRender = true;
  private rafId: number | null = null;
  private lastFrameTs = 0;
  private frameTimes: number[] = [];
  private walkingUntil = 0;
  private lastMotion = -Infinity;
  private wasPulling = false;
  private readonly lamps: RoomLamps;
  private contextLossCount = 0;

  // Pointer drag vs tap tracking
  private activePointerId: number | null = null;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerLastPos = { x: 0, y: 0 };
  private pointerMoved = false;
  private readonly fingers = new Map<number, THREE.Vector2>();
  private pinchStart = 0;
  private pinchZoom = 1;
  private pinchOrbitDistance = 2.35;
  private pinchOrigin = new THREE.Vector2();
  private zoomOffset = new THREE.Vector2();

  private resizeObserver: ResizeObserver;
  private readonly boundPointerDown: (e: PointerEvent) => void;
  private readonly boundPointerMove: (e: PointerEvent) => void;
  private readonly boundPointerUp: (e: PointerEvent) => void;
  private readonly boundPointerCancel: (e: PointerEvent) => void;
  private readonly boundPointerLeave: () => void;
  private readonly boundWheel: (e: WheelEvent) => void;
  private readonly boundContextLost: (e: Event) => void;
  private readonly boundContextRestored: () => void;

  constructor(
    container: HTMLElement,
    manifest: RoomManifest,
    callbacks: SceneCallbacks,
    options?: SceneControllerOptions,
  ) {
    this.bookRenderer.onChange = () => { this.needsRender = true; };
    this.container = container;
    this.hints = new RoomHints(container);
    this.manifest = manifest;
    this.callbacks = callbacks;
    this.cameraPerspective = options?.perspective ?? "third-person";
    this.graphicsTier = options?.graphicsTier ?? "low";
    this.graphicsProfile = getGraphicsProfile(this.graphicsTier);
    this.thirdPersonRig.desiredDistance = defaultThirdPersonDistance(container.clientWidth || 1280);
    this.thirdPersonRig.currentDistance = this.thirdPersonRig.desiredDistance;

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: true,
      powerPreference: "default",
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = .98;
    this.renderer.shadowMap.enabled = true;
    // The shadow map contains architecture, furniture and the catalog. Readers
    // have moving contact decals and never leave silhouettes in this cache.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = "library-webgl-canvas";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    this.container.appendChild(this.renderer.domElement);
    container.addEventListener("pointerdown", this.unlockAudio);
    window.addEventListener("keydown", this.unlockAudio);
    this.bookRenderer.setGraphicsProfile(
      this.graphicsProfile,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.shelfLabels.setMaxAnisotropy(
      Math.min(this.graphicsProfile.maxAnisotropy, this.renderer.capabilities.getMaxAnisotropy()),
    );

    this.disposeSky = atmosphere(this.scene);

    this.activeCamera = new THREE.PerspectiveCamera(54, 16 / 9, 0.06, 120);
    this.carriedBook.visible = false;
    this.carriedBook.scale.setScalar(0.88);
    this.carriedBook.rotation.set(-0.20, -0.19, -0.08);
    this.carryScene.add(this.carriedBook, new THREE.HemisphereLight(0xffead6, 0x9b7560, 1.35));
    const carryKey = new THREE.DirectionalLight(0xffeedb, 1.1);
    carryKey.position.set(-0.4, 1, 2);
    this.carryScene.add(carryKey);
    this.setupLighting();
    this.applyLightFinish();
    this.lamps = new RoomLamps(this.scene, manifest);
    this.lamps.setProfile(
      this.graphicsProfile.dynamicPointLights,
      !this.graphicsProfile.dedicatedWindowLight,
    );

    this.roomRoot.name = "LibraryRoomRoot";
    this.whiteboard = new LibraryWhiteboard(
      Math.min(this.graphicsProfile.maxAnisotropy, this.renderer.capabilities.getMaxAnisotropy()),
      () => { this.needsRender = true; },
      () => { this.renderer.shadowMap.needsUpdate = true; },
    );
    this.roomRoot.add(this.enclosure, radioModel(), this.whiteboard.group);
    void this.whiteboard.init(this.callbacks.guestMode ? undefined : this.whiteboardSpaceId);
    this.pickVolumesGroup.name = "LibraryPickVolumes";
    this.debugGroup.name = "LibraryDebugOverlay";
    this.debugGroup.visible = false;

    this.scene.add(this.roomRoot, this.bookRenderer.group, this.shelfLabels.group, this.pickVolumesGroup, this.debugGroup);
    this.buildPickVolumes();
    this.buildDebugOverlay();
    if (this.callbacks.initialWalkSpawn) {
      this.enterWalkView(this.callbacks.initialWalkSpawn);
    } else if (manifest.bays[0]) {
      this.focusBay(manifest.bays[0].id, undefined, true);
    }

    this.boundPointerDown = this.handlePointerDown.bind(this);
    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);
    this.boundPointerCancel = this.handlePointerCancel.bind(this);
    this.boundPointerLeave = this.handlePointerLeave.bind(this);
    this.boundWheel = this.handleWheel.bind(this);
    this.boundContextLost = this.handleContextLost.bind(this);
    this.boundContextRestored = this.handleContextRestored.bind(this);

    const dom = this.renderer.domElement;
    dom.addEventListener("pointerdown", this.boundPointerDown);
    dom.addEventListener("pointermove", this.boundPointerMove);
    dom.addEventListener("pointerup", this.boundPointerUp);
    dom.addEventListener("pointercancel", this.boundPointerCancel);
    dom.addEventListener("pointerleave", this.boundPointerLeave);
    dom.addEventListener("wheel", this.boundWheel, { passive: false });
    dom.addEventListener("webglcontextlost", this.boundContextLost);
    dom.addEventListener("webglcontextrestored", this.boundContextRestored);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
    this.handleResize();

    this.startLoop();
    void this.loadAssets();
  }

  private setupLighting() {
    const profile = this.graphicsProfile;
    // Warm moody ambient hemisphere matching W.png / D.png / P.png palette without double-lighting
    this.hemiLight = new THREE.HemisphereLight(0xffe7ce, 0xbc8060, profile.hemiIntensity);
    this.scene.add(this.hemiLight);

    // Primary soft warm directional key from front-west (matching Light_Key in lighting.py)
    this.keyLight = new THREE.DirectionalLight(0xffeace, 1.72);
    this.keyLight.position.set(2.5, 9.5, 13.5);
    this.keyLight.target.position.set(6.5, 0.4, 5.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
    this.keyLight.shadow.camera.near = 1;
    this.keyLight.shadow.camera.far = 36;
    this.keyLight.shadow.camera.left = -12;
    this.keyLight.shadow.camera.right = 14;
    this.keyLight.shadow.camera.top = 12;
    this.keyLight.shadow.camera.bottom = -12;
    this.keyLight.shadow.bias = -0.0003;
    this.keyLight.shadow.normalBias = 0.032;
    this.scene.add(this.keyLight, this.keyLight.target);

    // Gentle east/stack fill keeping rear walnut stacks & upper gallery readable
    this.fillLight = new THREE.DirectionalLight(0xeee3dd, profile.fillIntensity);
    this.fillLight.position.set(14.5, 8.2, 8.5);
    this.fillLight.target.position.set(6.5, 1.6, 0.5);
    this.scene.add(this.fillLight, this.fillLight.target);

    // Warm stained-glass window interior bounce (pooled into RoomLamps on Low)
    const winPos = this.manifest.landmarks.stained_glass_center;
    this.winLight = new THREE.PointLight(0xffcb8c, 5.0, 11.0, 1.6);
    this.winLight.position.set(winPos[0] + 0.9, winPos[1], winPos[2]);
    this.winLight.visible = profile.dedicatedWindowLight;
    this.scene.add(this.winLight);
  }

  private mood: Mood = "Golden hour";
  private fadeMood?: (dt:number)=>boolean;
  setMood(mood:Mood) {
    this.mood=mood;
    this.fadeMood=transitionMood(this.scene,this.hemiLight,this.keyLight,this.fillLight,this.winLight,mood,this.graphicsTier==="high");
    this.needsRender=true;
  }

  private applyLightFinish() {
    const high = this.graphicsTier === "high";
    // AgX rolls off the bright opal fixtures like the Blender reference.
    // Lower ambient bounce separates the lit tables from the darker stacks.
    this.renderer.toneMapping = high ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = high ? .92 : .98;
    this.scene.environmentIntensity = high ? .28 : .65;
    this.hemiLight.color.setHex(high ? 0xffeddc : 0xffe7ce);
    this.hemiLight.groundColor.setHex(high ? 0x985a38 : 0xbc8060);
    this.keyLight.color.setHex(high ? 0xffddb0 : 0xffeace);
    this.keyLight.intensity = high ? 2.15 : 1.72;
    this.keyLight.shadow.radius = high ? 4 : 1;
    this.fillLight.color.setHex(high ? 0xd5e4ff : 0xeee3dd);
    this.winLight.intensity = high ? 9 : 5;
    this.setMood(this.mood);
    this.restoreSurfaces?.();
    this.restoreSurfaces = high && this.roomModel
      ? enhanceSurfaces(this.roomModel, Math.min(this.graphicsProfile.maxAnisotropy, this.renderer.capabilities.getMaxAnisotropy()))
      : undefined;
  }

  setGraphicsTier(tier: GraphicsTier) {
    if (this.graphicsTier === tier) return;
    this.graphicsTier = tier;
    const profile = getGraphicsProfile(tier);
    this.graphicsProfile = profile;
    this.applyLightFinish();

    this.hemiLight.intensity = profile.hemiIntensity;
    this.fillLight.intensity = profile.fillIntensity;
    this.winLight.visible = profile.dedicatedWindowLight;
    this.lamps.setProfile(profile.dynamicPointLights, !profile.dedicatedWindowLight);

    if (this.keyLight.shadow.mapSize.x !== profile.shadowMapSize) {
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
      this.keyLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      this.renderer.shadowMap.needsUpdate = true;
    }

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.bookRenderer.setGraphicsProfile(profile, maxAniso);
    this.shelfLabels.setMaxAnisotropy(Math.min(profile.maxAnisotropy, maxAniso));
    this.readerManager?.setLodDistances(profile.readerLodEnterM, profile.readerLodExitM);
    this.applyDrawingBufferSize(this.walkingUntil !== 0);
    this.reportAction();
    this.needsRender = true;
  }

  getCameraPerspective(): CameraPerspective {
    return this.cameraPerspective;
  }

  setCameraPerspective(perspective: CameraPerspective, immediate = false) {
    if (this.cameraPerspective === perspective) return;
    this.cameraPerspective = perspective;
    this.walkPitch = clampPitchForPerspective(this.walkPitch, perspective);
    if (this.readerManager) {
      this.readerManager.localCameraPerspective = perspective;
      if (this.player?.firstPerson && this.player.looking) {
        this.readerManager.firstPerson = perspective === "first-person" ? this.player.id : null;
      }
      if (perspective === "first-person") this.readerManager.localAvatarOpacity = 0;
    }
    if (this.activeViewId === "walking" && (!this.player?.firstPerson || this.player.looking)) {
      const pose = this.controls?.pose ?? this.standPose;
      if (pose) {
        if (perspective === "first-person") {
          if (pose.seat === undefined) {
            this.controls?.turn(Math.atan2(-Math.sin(this.walkYaw), -Math.cos(this.walkYaw)));
          }
          const eye = firstPersonEyePosition(pose, this.walkYaw, this.walkPitch);
          const flat = Math.cos(this.walkPitch);
          const target = eye.clone().add(
            new THREE.Vector3(-Math.sin(this.walkYaw) * flat, Math.sin(this.walkPitch), -Math.cos(this.walkYaw) * flat),
          );
          this.lastCameraDistance = 0;
          this.lastCameraColliding = false;
          this.transitionToCamera({
            id: "walking",
            label: "First person",
            type: "persp",
            position: eye.toArray(),
            target: target.toArray(),
            fov: 62,
          }, immediate || this.reducedMotion ? 0 : 0.34);
        } else {
          const res = this.thirdPersonRig.update({
            pose,
            yaw: this.walkYaw,
            pitch: this.walkPitch,
            dt: 0,
            reducedMotion: true,
            colliders: this.roomRoot,
            immediate: true,
          });
          this.lastCameraDistance = res.currentDistance;
          this.lastCameraColliding = res.colliding;
          if (this.readerManager) this.readerManager.localAvatarOpacity = res.avatarOpacity;
          this.transitionToCamera({
            id: "walking",
            label: "Third person",
            type: "persp",
            position: res.position.toArray(),
            target: res.target.toArray(),
            fov: res.fov,
          }, immediate || this.reducedMotion ? 0 : 0.34);
        }
      }
    }
    this.needsRender = true;
  }

  adjustThirdPersonZoom(delta: number) {
    if (this.cameraPerspective !== "third-person") return;
    this.thirdPersonRig.adjustDistance(delta);
    this.lastMotion = performance.now();
    if (this.activeViewId === "walking") this.placeWalkingCamera(0, false);
    this.needsRender = true;
  }

  private applyDrawingBufferSize(moving: boolean) {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;
    const ratio = roomPixelRatio(width, height, window.devicePixelRatio, moving, this.graphicsTier);
    this.renderer.setDrawingBufferSize(width, height, ratio);
  }

  private async loadAssets() {
    try {
      const room = await loadRoomModel(this.manifest.assets.room_glb, this.renderer.capabilities.getMaxAnisotropy());
      if (this.disposed) return;

      optimizeRoom(room);
      this.roomModel = room;
      this.applyLightFinish();
      this.roomRoot.add(room);
      this.renderer.shadowMap.needsUpdate = true;
      this.railMeshes = [];
      room.traverse((obj) => {
        if (obj.name.startsWith("GalleryRail_") || (obj.userData.name ?? obj.name) === "Shell.rail_cap_main") {
          this.railMeshes.push(obj);
        }
      });

      this.readerManager = new LibraryReaderManager({
        manifest: this.manifest,
        roomRoot: this.roomRoot,
        host: this.container,
        onEmotePlayed: (actorId, emote) => this.callbacks.onEmotePlayed?.(actorId, emote),
        onFurnitureChange: () => {
          this.thirdPersonRig.invalidateCollisionCache();
          this.renderer.shadowMap.needsUpdate = true;
        },
        onNeedsRender: () => {
          this.needsRender = true;
        },
      });
      this.readerManager.setCameraTracks(this.cameraTracks);
      this.readerManager.setReducedMotion(this.reducedMotion);
      this.readerManager.localCameraPerspective = this.cameraPerspective;
      this.readerManager.setLodDistances(this.graphicsProfile.readerLodEnterM, this.graphicsProfile.readerLodExitM);
      this.scene.add(this.readerManager.group);
      await this.readerManager.init();
      if (this.disposed) return;

      this.controls = new RoomControls(this.container, this.manifest, this.readerManager, {
        guestMode: this.callbacks.guestMode || this.callbacks.solo,
        publish: pose => {
          if (pose.seat !== undefined && pose.seat !== this.standPose?.seat && !this.player?.firstPerson) {
            this.walkYaw = Math.atan2(-Math.sin(pose.yaw), -Math.cos(pose.yaw));
            this.walkPitch = -0.24;
          }
          this.standPose = pose;
          this.callbacks.onPose?.(pose);
        },
        radio: this.callbacks.onRadio,
        whiteboard: this.callbacks.onWhiteboard,
        stand: () => this.callbacks.onStand?.(),
        sync: () => this.syncReaders(),
        bayFocused: () => this.focusedBayId !== null,
        isThirdPerson: () => this.cameraPerspective === "third-person",
        walkView: (faceAisle) => this.walkAround(faceAisle),
        actionKey: this.callbacks.actionKey,
        shelf: id => {
          if (this.controls?.pose?.seat === undefined) this.focusBay(id);
          this.callbacks.onSelectBay(id);
        },
        orientView: (yaw, pitch) => {
          this.walkYaw = Math.atan2(-Math.sin(yaw), -Math.cos(yaw));
          this.walkPitch = clampPitchForPerspective(pitch, this.cameraPerspective);
        },
        footstep: soft => this.footsteps.footstep(soft),
        climb: (x, upper) => {
          this.walkYaw = upper ? Math.atan2(x - 16.4, 2.03) : -Math.PI;
          this.walkPitch = clampPitchForPerspective(-.22, this.cameraPerspective);
          const pos = this.controls!.pose!;
          this.climbStarted = this.reducedMotion ? 0 : performance.now();
          if (this.cameraPerspective === "third-person") {
            const res = this.thirdPersonRig.update({
              pose: pos,
              yaw: this.walkYaw,
              pitch: this.walkPitch,
              dt: 0,
              reducedMotion: true,
              colliders: this.roomRoot,
              immediate: true,
            });
            this.transitionToCamera({
              id: "walking",
              label: "Stairs",
              type: "persp",
              fov: res.fov,
              position: res.position.toArray(),
              target: res.target.toArray(),
            }, 1.15);
          } else {
            const y = floorY(pos) + 1.638;
            this.transitionToCamera({
              id: "walking", label: "Stairs", type: "persp", fov: 62,
              position: [x, y, pos.z], target: [x - Math.sin(this.walkYaw) * .976, y - .218, pos.z - Math.cos(this.walkYaw) * .976],
            }, 1.15);
          }
        },
        readView: seat => {
          this.activeSeat = seat;
          if (!seat) { this.walkAround(); return; }
          this.setRailObscuringHidden(false);
          this.readerManager?.setFocusedBay(null);
          this.activeViewId = "reading";
          this.focusedBayId = null;
          this.transitionToCamera(this.wasPdfReading ? deskBookCamera(seat, this.activeCamera.aspect) : readingCamera(seat));
        },
      });
      if (this.callbacks.initialWalkSpawn) {
        this.enterWalkView(this.callbacks.initialWalkSpawn);
      } else if (this.focusedBayId) {
        this.spawnAtShelf();
      }
      this.controls.pause(this.paused || this.contextLost);
      this.readerManager.catalog = this.catalog?.byBookId;
      this.readerManager.setBooks(this.lastBooks);
      if (this.lastPresence) {
        this.syncReaders();
      }
      if (this.callbacks.initialWalkSpawn) {
        // Re-apply spawn after initial sync so the room opens facing the stocked shelves.
        this.enterWalkView(this.callbacks.initialWalkSpawn);
      }

      this.needsRender = true;
      this.callbacks.onReady();
    } catch (err) {
      if (this.disposed) return;
      this.callbacks.onError(err instanceof Error ? err.message : "Could not load 3D library.");
    }
  }

  private buildPickVolumes() {
    const invisibleMat = new THREE.MeshBasicMaterial({ visible: false });

    // Bay pick volumes (prioritized in overview)
    for (const bay of this.manifest.bays) {
      const min = bay.bounds.min;
      const max = bay.bounds.max;
      const w = Math.max(0.1, max[0] - min[0]);
      const h = Math.max(0.1, max[1] - min[1]);
      const d = Math.max(0.1, max[2] - min[2]);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), invisibleMat);
      mesh.position.set((min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5);
      mesh.userData = { pickKind: "bay", bayId: bay.id };
      this.pickVolumesGroup.add(mesh);
    }

    // Interactive room landmark pick volumes (Globe, Lecterns, Lit Desks)
    for (const item of this.manifest.interactives) {
      const min = item.bounds.min;
      const max = item.bounds.max;
      const w = Math.max(0.15, max[0] - min[0]);
      const h = Math.max(0.15, max[1] - min[1]);
      const d = Math.max(0.15, max[2] - min[2]);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), invisibleMat);
      mesh.position.set((min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5);
      mesh.userData = { pickKind: "interactive", action: item.action, volumeId: item.id };
      this.pickVolumesGroup.add(mesh);
    }
  }

  private buildDebugOverlay() {
    // Dev-only markers for bays, seats (green), stands (gold), and interactives (cyan)
    const seatGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.04, 16);
    const seatMat = new THREE.MeshBasicMaterial({ color: 0x34d399, wireframe: true });
    for (const seat of this.manifest.seats) {
      const m = new THREE.Mesh(seatGeo, seatMat);
      m.position.set(seat.position[0], seat.seat_surface_y, seat.position[2]);
      this.debugGroup.add(m);
    }

    const standGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.04, 16);
    const standMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true });
    for (const stand of this.manifest.stands) {
      const m = new THREE.Mesh(standGeo, standMat);
      m.position.set(stand.position[0], stand.floor_y + 0.04, stand.position[2]);
      this.debugGroup.add(m);
    }

    const bayMat = new THREE.LineBasicMaterial({ color: 0x60a5fa });
    for (const bay of this.manifest.bays) {
      const min = bay.bounds.min;
      const max = bay.bounds.max;
      const box = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), bayMat);
      edges.position.set((min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5);
      this.debugGroup.add(edges);
      box.dispose();
    }
  }

  setDebugVisible(visible: boolean) {
    this.debugVisible = visible;
    this.debugGroup.visible = visible;
    if (visible) {
      this.container.dataset.metrics = JSON.stringify(this.getMetrics());
    } else {
      delete this.container.dataset.metrics;
    }
    this.needsRender = true;
  }

  standUp(): boolean {
    const stood = this.controls?.standUp() ?? false;
    if (stood) this.needsRender = true;
    return stood;
  }

  setReducedMotion(reduced: boolean) {
    this.reducedMotion = reduced;
    this.readerManager?.setReducedMotion(reduced);
    if (reduced && this.cameraGoal) {
      this.finishCameraGoal();
    }
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.controls?.pause(paused || this.contextLost);
    if (paused && this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this.lastFrameTs = 0;
    } else if (!paused) {
      if (!this.disposed && this.rafId === null) this.startLoop();
      this.needsRender = true;
    }
  }

  setBottomInset(px: number, right = 0) {
    if (Math.abs(this.bottomInsetPx - px) < 1 && this.rightInsetPx === right) return;
    this.rightInsetPx = right;
    this.bottomInsetPx = Math.max(0, px);
    // Measuring a newly opened sheet must not snap a moving camera to its destination.
    if (this.focusedBayId) this.focusBay(this.focusedBayId, this.focusedRowId, !this.cameraGoal);
    this.updateCameraProjection();
    this.needsRender = true;
  }

  private catalogSection = -1;
  private catalogMatches: ReadonlySet<string> | null = null;

  updateCatalog(layout: LibraryCatalogLayout, section: number, matchingIds: ReadonlySet<string> | null) {
    const changed = this.catalog !== layout || this.catalogSection !== section;
    if (!changed && this.catalogMatches === matchingIds) return;
    this.catalogSection = section;
    this.catalogMatches = matchingIds;
    this.catalog = layout;
    if (this.readerManager) this.readerManager.catalog = layout.byBookId;
    const placements = changed ? layout.getSectionPlacements(section) : this.lastBooks;
    this.bookRenderer.setPlacements(placements, matchingIds);
    if (this.lastBooks !== placements) this.renderer.shadowMap.needsUpdate = true;
    this.lastBooks = placements;
    if (changed) this.readerManager?.setBooks(placements);
    this.needsRender = true;
  }

  updatePresence(scopeKey: string, roster: PresenceEntry[], membersById: Readonly<Record<string, Member>>, player?: Player, noBonks = false) {
    const pickedUp = player?.carrying && !this.player?.carrying;
    const changedLook = Boolean(player?.looking) !== Boolean(this.player?.looking);
    const leavingDesk = this.player?.firstPerson && !player?.firstPerson;
    // Audio signalling and lease renewals do not change any pixels. Ignore
    // server echoes of our own pose, which the walk controller already owns.
    const visualKey = JSON.stringify([scopeKey, noBonks, player && [player.id, player.slot, player.reading,
      player.firstPerson, player.looking, player.carrying, player.pdfReading],
      roster.map(e => {
        const profile = membersById[e.user_id]?.profile;
        const p = e.user_id !== player?.id && e.pose;
        return [e.user_id, e.slot, e.state, profile?.avatar_url, profile?.display_name,
          p && [p.x,p.z,p.zone,p.yaw,p.seat,p.stair,p.carrying,p.book_id],
          e.message, e.message_until, !!e.message_until && Date.parse(e.message_until) > Date.parse(player?.serverTime ?? ""),
          e.typing_until, !!e.typing_until && Date.parse(e.typing_until) > Date.parse(player?.serverTime ?? ""), e.emote?.id, e.no_bonks];
      })]);
    this.player = player;
    this.lastPresence = { scopeKey, roster, membersById, noBonks };
    if (visualKey === this.visualKey) return;
    this.visualKey = visualKey;
    this.syncReaders();
    this.needsRender = true;
    if (changedLook && player?.firstPerson && this.activeSeat && !player.pdfReading) {
      if (player.looking) {
        this.activeViewId = "walking";
        this.cameraGoal = null;
        const direction = this.activeCamera.getWorldDirection(new THREE.Vector3());
        this.walkYaw = Math.atan2(-direction.x,-direction.z);
        this.walkPitch = clampPitchForPerspective(Math.asin(direction.y), this.cameraPerspective);
        this.placeWalkingCamera(0, true);
      } else {
        this.activeViewId = "reading";
        this.transitionToCamera(readingCamera(this.activeSeat), .35);
      }
    }
    if ((pickedUp || leavingDesk) && !player?.firstPerson && this.controls?.pose?.seat === undefined) {
      this.walkAround(Boolean(pickedUp));
    }
  }

  private syncReaders() {
    if (!this.lastPresence || !this.readerManager) return;
    const player = this.player;
    let { roster } = this.lastPresence;
    if (player && this.controls) {
      if (player.slot !== null && !roster.some(e => e.user_id === player.id)) {
        roster = [...roster, { user_id: player.id, slot: player.slot, state: "browsing" }];
      }
      roster = this.controls.sync(player, roster);
    }
    this.readerManager.setEmotePreferences(player?.id ?? null, Boolean(this.lastPresence.noBonks));
    this.readerManager.syncPresence({ ...this.lastPresence, roster, serverTime: player?.serverTime ?? null });
    this.readerManager.firstPerson = player?.firstPerson && !(player.looking && this.cameraPerspective === "third-person")
      ? player.id : null;
    this.readerManager.localBrowsingViewer = player?.id ?? null;
    this.reportAction();
    if (this.activeViewId === "walking" && !player?.firstPerson && !this.cameraGoal) this.placeWalkingCamera();
    const nextPdfReading = Boolean(player?.pdfReading);
    if (this.wasPdfReading !== nextPdfReading) {
      if (!nextPdfReading) {
        this.backdrop?.dispose();
        this.backdrop = undefined;
      }
      this.wasPdfReading = nextPdfReading;
      this.deskStartedAt = nextPdfReading ? performance.now() : null;
      this.readerManager.pdfReading = nextPdfReading;
      if (this.activeSeat && player?.firstPerson) {
        if (nextPdfReading) this.transitionToCamera(deskBookCamera(this.activeSeat, this.activeCamera.aspect), 0.6);
        else this.transitionToCamera(readingCamera(this.activeSeat));
      }
    }
    this.needsRender = true;
  }

  setCarriedBook(placement: BookPlacement | undefined) {
    this.carriedBookId = placement?.bookId;
    const key = placement ? JSON.stringify([placement.bookId, placement.card.title, placement.card.book_size, placement.card.cover?.public_url]) : undefined;
    if (key === this.carriedCoverKey) return;
    this.carriedCoverKey = key;
    this.carriedBook.setCover(placement, () => { this.needsRender = true; });
    this.needsRender = true;
  }

  interact() { return this.controls?.interact() ?? false; }
  stopMoving() { this.controls?.stop(); }
  setCameraTracks(tracks: ReadonlyMap<string, MediaStreamTrack>) {
    this.cameraTracks = tracks;
    this.readerManager?.setCameraTracks(tracks);
  }
  setStick(x: number, z: number) { this.controls?.setStick(x, z); }

  private reportAction() {
    const action = this.controls?.action ?? null;
    if (action !== this.roomAction) {
      this.roomAction = action;
      this.callbacks.onAction?.(action);
    }
    if (this.controls && this.activeViewId === "walking") {
      this.bookRenderer.setNearbyBays(
        this.controls.nearbyShelves
          .filter(s => s.distance <= this.graphicsProfile.nearbySpineRange)
          .slice(0, this.graphicsProfile.nearbySpineBays)
          .map(s => s.bay.id),
      );
    }
  }

  setFocusedBook(bookId: string | null) {
    this.focusedBookId = bookId;
    this.bookRenderer.setHighlightState({
      hoveredBookId: this.hoveredBookId,
      focusedBookId: this.focusedBookId,
      focusedBayId: this.focusedBayId,
    });
    this.needsRender = true;
  }

  setHoveredBook(bookId: string | null) {
    if (this.hoveredBookId === bookId) return;
    this.hoveredBookId = bookId;
    this.bookRenderer.setHighlightState({
      hoveredBookId: this.hoveredBookId,
      focusedBookId: this.focusedBookId,
      focusedBayId: this.focusedBayId,
    });
    this.needsRender = true;
  }

  getHeldBookRect() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (this.cameraPerspective === "third-person" && this.player?.id) {
      return this.readerManager?.getCarriedBookRect(this.player.id, this.activeCamera, rect) ?? null;
    }
    return this.carriedBook.coverRect(this.carryCamera, rect);
  }

  getBookScreenRect(bookId: string) {
    return this.bookRenderer.projectBookRect(
      bookId,
      this.activeCamera,
      this.renderer.domElement.getBoundingClientRect(),
    );
  }

  getMetrics(): SceneMetrics {
    const avgMs = this.frameTimes.length
      ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
      : 16.6;
    const canvas = this.renderer.domElement;
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      textures: this.renderer.info.memory.textures,
      geometries: this.renderer.info.memory.geometries,
      fps: Math.round(1000 / Math.max(1, avgMs)),
      activeView: this.activeViewId,
      perspective: this.cameraPerspective,
      graphicsTier: this.graphicsTier,
      pixelRatio: Number(this.renderer.getPixelRatio().toFixed(3)),
      bufferWidth: canvas.width,
      bufferHeight: canvas.height,
      cameraDistance: Number(this.lastCameraDistance.toFixed(2)),
      cameraColliding: this.lastCameraColliding,
    };
  }

  walkAround(faceAisle = false) {
    if (this.activeViewId === "walking" || this.player?.firstPerson) return;
    const bay = faceAisle ? this.manifest.bays.find(b => b.id === this.focusedBayId) : undefined;
    const bearing = bay ? this.controls?.deskBearing : undefined;
    const gaze = this.activeCamera.getWorldDirection(new THREE.Vector3());
    if (bearing !== undefined) gaze.set(Math.sin(bearing), 0, Math.cos(bearing));
    else if (bay) gaze.fromArray(bay.front_normal);
    this.walkYaw = Math.atan2(-gaze.x, -gaze.z);
    this.walkPitch = clampPitchForPerspective(bay ? -0.24 : Math.asin(gaze.y), this.cameraPerspective);
    this.activeCamera.zoom = 1;
    this.zoomOffset.set(0, 0);
    this.activeViewId = "walking";
    if (this.hoveredBookId) this.callbacks.onHoverBook(null);
    this.hoveredBookId = null;
    this.emitHoverHint(null);
    this.focusedBayId = null;
    this.setRailObscuringHidden(false);
    this.readerManager?.setFocusedBay(null);
    this.bookRenderer.setHighlightState({
      hoveredBookId: this.hoveredBookId,
      focusedBookId: this.focusedBookId,
      focusedBayId: null,
    });
    this.cameraGoal = null;
    const pose = this.controls?.pose ?? this.standPose;
    if (pose) this.thirdPersonRig.invalidateCollisionCache();
    this.placeWalkingCamera(0, true);
    this.controls?.turn(Math.atan2(gaze.x, gaze.z));
    this.updateCameraProjection();
    this.reportAction();
    this.callbacks.onWalk?.();
  }

  private placeWalkingCamera(dt = 0, immediate = false) {
    if (this.climbStarted && this.cameraGoal) return;
    const pose = this.controls?.pose ?? this.standPose;
    if (!pose) return;
    const camera = this.activeCamera;
    this.bookRenderer.setVisibleRowCoverFloor(pose.zone === "gallery" ? "upper" : "lower");
    const useThirdPerson = this.cameraPerspective === "third-person" &&
      !(this.player?.firstPerson && !this.player.looking);
    if (useThirdPerson) {
      const res = this.thirdPersonRig.update({
        pose,
        yaw: this.walkYaw,
        pitch: this.walkPitch,
        dt,
        reducedMotion: this.reducedMotion,
        colliders: this.roomRoot,
        immediate,
      });
      camera.position.copy(res.position);
      this.currentTarget.copy(res.target);
      camera.lookAt(this.currentTarget);
      this.currentFov = res.fov;
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
      this.lastCameraDistance = res.currentDistance;
      this.lastCameraColliding = res.colliding;
      if (this.readerManager) this.readerManager.localAvatarOpacity = res.avatarOpacity;
      this.needsRender = true;
      return;
    }

    firstPersonEyePosition(pose, this.walkYaw, this.walkPitch, camera.position);
    const flat = Math.cos(this.walkPitch);
    this.currentTarget.copy(camera.position).add(
      new THREE.Vector3(-Math.sin(this.walkYaw) * flat, Math.sin(this.walkPitch), -Math.cos(this.walkYaw) * flat),
    );
    camera.lookAt(this.currentTarget);
    this.currentFov = 62;
    camera.fov = this.currentFov;
    camera.updateProjectionMatrix();
    this.lastCameraDistance = 0;
    this.lastCameraColliding = false;
    this.needsRender = true;
  }

  private spawnAtShelf() {
    const point = this.cameraGoal?.endPos ?? this.activeCamera.position;
    const target = this.cameraGoal?.endTarget ?? this.currentTarget;
    const yaw = Math.atan2(target.x - point.x, target.z - point.z);
    const upper = this.manifest.bays.find(b => b.id === this.focusedBayId)?.level === "upper";
    this.standPose = { x: point.x, z: point.z, yaw, zone: upper ? "gallery" : "stacks" };
    this.controls?.spawnAtShelf(point, yaw, upper);
    this.reportAction();
  }

  focusBay(bayId: string, rowId?: string, immediate = false) {
    const bay = this.manifest.bays.find((b) => b.id === bayId);
    if (!bay) return;
    const entering = this.focusedBayId !== bay.id;
    this.emitHoverHint(null);
    this.climbStarted = 0;
    this.controls?.stop();
    this.activeViewId = `bay:${bay.id}`;
    this.focusedBayId = bay.id;
    this.focusedRowId = rowId;
    this.setRailObscuringHidden(bay.obstructed_by_rail);
    this.readerManager?.setFocusedBay(bay.id);
    this.bookRenderer.setVisibleRowCoverFloor(bay.level === "upper" ? "upper" : "lower");
    this.bookRenderer.setHighlightState({
      hoveredBookId: this.hoveredBookId,
      focusedBookId: this.focusedBookId,
      focusedBayId: bay.id,
    });
    // Default to Row 1 (topmost shelf) and frame up close right inside the bay
    // (clear in front of any foreground lectern/furniture like L1).
    const sortedRows = [...bay.rows].sort((a, b) => b.start[1] - a.start[1]);
    const row = bay.rows.find(candidate => candidate.id === rowId) ?? sortedRows[0];
    this.focusedRowId = row?.id;
    const center = new THREE.Vector3().fromArray(bay.camera.target);
    const bayMinY = bay.bounds.min[1];
    const bayMaxY = bay.bounds.max[1];
    const bayMidY = (bayMinY + bayMaxY) * 0.5;
    center.y = row
      ? THREE.MathUtils.clamp(row.start[1] + row.clear_height * 0.42, bayMinY + 0.24, bayMaxY - 0.14)
      : bayMidY;
    const normal = new THREE.Vector3().fromArray(bay.front_normal).normalize();
    const right = new THREE.Vector3(normal.z, 0, -normal.x);
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const aspect = width / height;
    const fov = 44;
    const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
    const tanHalfH = tanHalfV * aspect;
    const rightInset = Math.min(width * 0.48, Math.max(0, this.rightInsetPx));
    const topPad = 68;
    const bottomPad = Math.max(68, this.bottomInsetPx);
    const visibleWidthFrac = Math.max(0.45, (width - rightInset - 44) / width);
    const visibleHeightFrac = Math.max(0.5, (height - topPad - bottomPad) / height);
    const span = (row?.usable_width ?? Math.max(...bay.rows.map(r => r.usable_width))) + 0.42;
    const vertical = row ? Math.max(row.clear_height * 2.55, 0.88) : Math.max(0.95, (bayMaxY - bayMinY) * 0.58);
    const distForHeight = (vertical * 0.5) / (tanHalfV * visibleHeightFrac);
    const distForWidth = (span * 0.5) / (tanHalfH * visibleWidthFrac);
    const distance = THREE.MathUtils.clamp(Math.max(distForHeight, distForWidth) * 1.04, 1.38, 1.62);
    // updateCameraProjection() already applies perspCamera.setViewOffset for rightInsetPx,
    // so targeting the bay center frames Row 1 symmetrically to the left of the Bay sheet.
    const framedTarget = center.clone();
    const framedPosition = framedTarget
      .clone()
      .addScaledVector(normal, distance)
      .addScaledVector(right, distance * 0.02);
    this.transitionToCamera({
      id: `bay:${bay.id}`,
      label: bay.label,
      type: "persp",
      position: framedPosition.toArray(),
      target: framedTarget.toArray(),
      // Keep the first and last books reachable in portrait without moving behind furniture.
      fov: Math.max(fov, THREE.MathUtils.radToDeg(2 * Math.atan(span / (2 * distance * aspect * visibleWidthFrac)))),
    }, immediate ? 0 : CAMERA_MOVE_DURATION_S);
    if (entering && !this.player?.firstPerson) this.spawnAtShelf();
  }

  focusBook(placement: BookPlacement) {
    this.focusBay(placement.address.bayId, placement.address.rowId);
    this.setFocusedBook(placement.bookId);
  }

  focusReader(userId: string): boolean {
    const target = this.readerManager?.head(userId);
    if (!target || this.player?.firstPerson) return false;
    this.walkAround();
    const direction = target.sub(this.activeCamera.position).normalize();
    if (direction.lengthSq() > 0) {
      this.walkYaw = Math.atan2(-direction.x, -direction.z);
      this.walkPitch = Math.asin(direction.y);
      this.placeWalkingCamera();
    }
    return true;
  }

  private setRailObscuringHidden(hidden: boolean) {
    for (const mesh of this.railMeshes) {
      if (mesh.visible === hidden) this.renderer.shadowMap.needsUpdate = true;
      mesh.visible = !hidden;
    }
  }

  private applyCameraImmediate(spec: CameraSpec) {
    this.currentTarget.set(spec.target[0], spec.target[1], spec.target[2]);
    this.activeCamera.zoom = 1;
    this.zoomOffset.set(0, 0);
    this.currentFov = spec.fov ?? 42;
    this.activeCamera.position.fromArray(spec.position);
    this.activeCamera.lookAt(this.currentTarget);
    this.updateCameraProjection();
    this.needsRender = true;
  }

  private transitionToCamera(spec: CameraSpec, duration = CAMERA_MOVE_DURATION_S) {
    spec = { ...spec, position: interior(new THREE.Vector3().fromArray(spec.position)).toArray() };
    if (this.reducedMotion || duration === 0) {
      this.cameraGoal = null;
      this.applyCameraImmediate(spec);
      return;
    }
    const startPos = this.activeCamera.position.clone();
    const startTarget = this.currentTarget.clone();
    this.activeCamera.zoom = 1;
    this.zoomOffset.set(0, 0);
    this.cameraGoal = {
      startPos,
      endPos: new THREE.Vector3(spec.position[0], spec.position[1], spec.position[2]),
      startTarget,
      endTarget: new THREE.Vector3(spec.target[0], spec.target[1], spec.target[2]),
      startFov: this.currentFov,
      endFov: spec.fov ?? 42,
      elapsed: 0,
      duration,
    };
    this.needsRender = true;
  }

  private finishCameraGoal() {
    if (!this.cameraGoal) return;
    const g = this.cameraGoal;
    this.climbStarted = 0;
    this.activeCamera.position.copy(g.endPos);
    this.currentTarget.copy(g.endTarget);
    this.currentFov = g.endFov;
    this.activeCamera.lookAt(this.currentTarget);
    this.cameraGoal = null;
    // A short movement can end before the perspective transition does.
    // Settle on the current pose instead of the transition's stale endpoint.
    if (this.activeViewId === "walking") this.cameraInputPending = true;
    this.updateCameraProjection();
    this.needsRender = true;
  }

  private updateCameraProjection() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;

    const aspect = width / height;
    const [left, top] = this.sheetOffset(width, height);
    const x = left + this.zoomOffset.x;
    const y = top + this.zoomOffset.y;
    if (x || y) this.activeCamera.setViewOffset(width, height, x, y, width, height);
    else this.activeCamera.clearViewOffset();

    this.carryCamera.aspect = aspect;
    this.carryCamera.updateProjectionMatrix();
    this.activeCamera.aspect = aspect;
    this.activeCamera.fov = this.currentFov;
    this.activeCamera.updateProjectionMatrix();
  }

  private handleResize() {
    if (this.renderer.domElement.parentNode !== this.container) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;
    this.walkingUntil = 0;
    this.applyDrawingBufferSize(false);
    this.updateCameraProjection();
    if (this.focusedBayId) this.focusBay(this.focusedBayId, this.focusedRowId);
    this.needsRender = true;
  }

  private setPointerNdcFromEvent(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private sheetOffset(width: number, height: number): [number, number] {
    if (this.focusedBayId && this.rightInsetPx > 0 && width > this.rightInsetPx + 220)
      return [this.rightInsetPx * .5, 0];
    if (this.focusedBayId && this.bottomInsetPx > 0 && height > this.bottomInsetPx + 120)
      return [0, this.bottomInsetPx * .42];
    return [0, 0];
  }

  private pinchCenter(a: THREE.Vector2, b: THREE.Vector2) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const [left, top] = this.sheetOffset(rect.width, rect.height);
    return new THREE.Vector2(
      (a.x + b.x - rect.width) / 2 - rect.left + left,
      (a.y + b.y - rect.height) / 2 - rect.top + top,
    );
  }

  private resetPinch() {
    this.pinchStart = 0;
    if (this.fingers.size !== 2) return;
    const [a, b] = Array.from(this.fingers.values());
    this.pinchStart = Math.max(1, a!.distanceTo(b!));
    this.pinchZoom = this.activeCamera.zoom;
    this.pinchOrbitDistance = this.thirdPersonRig?.desiredDistance ?? 2.35;
    this.pinchOrigin = this.pinchCenter(a!, b!).add(this.zoomOffset);
  }

  private rotateView(dx: number, dy: number) {
    const now = performance.now();
    this.cameraGoal = null;
    this.lastMotion = now;
    const thirdPerson = this.cameraPerspective === "third-person";
    this.walkYaw -= dx * (thirdPerson ? 0.0045 : 0.004);
    this.walkPitch = clampPitchForPerspective(this.walkPitch - dy * .004, this.cameraPerspective);
    if (thirdPerson) this.thirdPersonRig.markManualOrbit(now);
    // Input may arrive much faster than the display. Resolve collisions once per frame.
    this.cameraInputPending = true;
    this.needsRender = true;
  }

  private handleWheel(e: WheelEvent) {
    if (this.paused || this.contextLost || this.activeViewId !== "walking" || this.focusedBayId ||
        this.controls?.climbing || this.climbStarted || (this.player?.firstPerson && !this.player.looking) ||
        e.defaultPrevented || e.metaKey || e.altKey) return;
    const { deltaMode, deltaX: dx, deltaY: dy } = e;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;

    // WheelEvent has no device type. Preserve line/page wheels and common
    // pixel detents, but keep an ongoing smooth gesture on the same axes.
    const now = performance.now();
    const detent = dx === 0 && (dy % 100 === 0 || dy % 120 === 0);
    const swipe = deltaMode === 0 && !e.ctrlKey && (!detent || now - this.lastTrackpadAt < 160);
    if (swipe) {
      e.preventDefault();
      this.lastTrackpadAt = now;
      this.rotateView(dx, dy);
    } else if (dy && this.cameraPerspective === "third-person") {
      e.preventDefault();
      const pixels = deltaMode === 0 ? dy : dy * 36;
      this.thirdPersonRig.adjustDistance(THREE.MathUtils.clamp(pixels * (e.ctrlKey ? .012 : .0022), -.45, .45));
      this.lastMotion = now;
      this.cameraInputPending = true;
      this.needsRender = true;
    }
  }

  private handlePointerDown(e: PointerEvent) {
    if (this.paused || this.contextLost || e.button !== 0 || (this.player?.firstPerson && !this.player.looking)) return;
    if (e.pointerType === "touch") {
      this.fingers.set(e.pointerId, new THREE.Vector2(e.clientX, e.clientY));
      if (this.fingers.size >= 2) {
        this.activePointerId = null;
        this.pointerMoved = true;
        this.resetPinch();
        if (this.renderer.domElement.hasPointerCapture?.(e.pointerId) === false) {
          try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        }
        return;
      }
    }
    this.activePointerId = e.pointerId;
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.pointerLastPos = { x: e.clientX, y: e.clientY };
    this.pointerMoved = false;
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture.
    }
  }

  private handlePointerMove(e: PointerEvent) {
    if (this.paused || this.contextLost || (this.player?.firstPerson && !this.player.looking)) return;
    const finger = this.fingers.get(e.pointerId);
    if (finger) {
      finger.set(e.clientX, e.clientY);
      if (this.fingers.size === 2 && this.pinchStart > 0) {
        const points = Array.from(this.fingers.values());
        const ratio = points[0]!.distanceTo(points[1]!) / this.pinchStart;
        if (!this.focusedBayId && this.activeViewId === "walking" && this.cameraPerspective === "third-person") {
          this.thirdPersonRig.setDistance(this.pinchOrbitDistance / Math.max(0.25, ratio));
          this.lastMotion = performance.now();
          this.cameraInputPending = true;
          this.needsRender = true;
          return;
        }
        // Change the lens only. Moving the eye can push it through shelves.
        this.activeCamera.zoom = THREE.MathUtils.clamp(this.pinchZoom * ratio, 1, 2.5);
        // Keep the book between the fingers in place, including when the
        // shelf panel shifts the centre of the visible scene.
        const zoom = this.activeCamera.zoom;
        this.zoomOffset.copy(this.pinchOrigin).multiplyScalar(zoom / this.pinchZoom)
          .sub(this.pinchCenter(points[0]!, points[1]!));
        const dx = this.container.clientWidth * (zoom - 1) / 2;
        const dy = this.container.clientHeight * (zoom - 1) / 2;
        this.zoomOffset.x = THREE.MathUtils.clamp(this.zoomOffset.x, -dx, dx);
        this.zoomOffset.y = THREE.MathUtils.clamp(this.zoomOffset.y, -dy, dy);
        this.updateCameraProjection();
        this.needsRender = true;
        return;
      }
    }
    if (this.activePointerId === e.pointerId) {
      const totalDx = e.clientX - this.pointerDownPos.x;
      const totalDy = e.clientY - this.pointerDownPos.y;
      if (!this.pointerMoved && Math.hypot(totalDx, totalDy) > DRAG_THRESHOLD_PX) {
        this.pointerMoved = true;
        this.climbStarted = 0;
        // User drag immediately cancels any older camera move.
        this.cameraGoal = null;
      }
      if (this.pointerMoved) {
        const dx = e.clientX - this.pointerLastPos.x;
        const dy = e.clientY - this.pointerLastPos.y;
        this.walkAround();
        if (this.controls?.climbing) return;
        this.rotateView(dx, dy);
        this.pointerLastPos = { x: e.clientX, y: e.clientY };
      }
      return;
    }

    // Hover feedback (for mouse pointers when not dragging)
    if (e.pointerType !== "mouse" || this.player?.firstPerson) return;

    if (this.focusedBayId) {
      this.setPointerNdcFromEvent(e);
      this.raycaster.setFromCamera(this.pointerNdc, this.activeCamera);
      this.emitHoverHint(null);
      const hit = this.pickVisibleBook();
      const hitBookId = hit?.instanceId !== undefined
        ? this.bookRenderer.getBookIdFromInstance(hit.instanceId)
        : null;
      if (hitBookId !== this.hoveredBookId) {
        this.hoveredBookId = hitBookId;
        this.bookRenderer.setHighlightState({
          hoveredBookId: this.hoveredBookId,
          focusedBookId: this.focusedBookId,
          focusedBayId: this.focusedBayId,
        });
        this.renderer.domElement.style.cursor = hitBookId ? "pointer" : "grab";
        this.callbacks.onHoverBook(hitBookId);
        this.needsRender = true;
      }
      return;
    }

    // Throttled overview / preset hover picking for avatars, interactive furniture, and bays
    const now = performance.now();
    if (now - this.lastHoverPickTs < 45) return;
    this.lastHoverPickTs = now;

    this.setPointerNdcFromEvent(e);
    this.raycaster.setFromCamera(this.pointerNdc, this.activeCamera);

    // In public guest mode, let visitors hover individual books directly while walking.
    if (this.callbacks.guestMode) {
      const bookHit = this.pickVisibleBook();
      const hitBookId = bookHit?.instanceId !== undefined
        ? this.bookRenderer.getBookIdFromInstance(bookHit.instanceId)
        : null;
      if (hitBookId !== this.hoveredBookId) {
        this.hoveredBookId = hitBookId;
        this.bookRenderer.setHighlightState({
          hoveredBookId: this.hoveredBookId,
          focusedBookId: this.focusedBookId,
          focusedBayId: this.focusedBayId,
        });
        this.callbacks.onHoverBook(hitBookId);
        this.needsRender = true;
      }
      if (hitBookId) {
        this.renderer.domElement.style.cursor = "pointer";
        this.emitHoverHint(null);
        return;
      }
    }

    // Overview / preset hover picking for avatars, interactive furniture, and bays
    // Only check line of sight if the ray would actually hit a control.
    let obstruction: number | undefined;
    const limit = () => obstruction ??= roomOcclusionDistance(this.raycaster, this.roomRoot);
    const excludeSelf = this.cameraPerspective === "third-person" && !this.player?.firstPerson
      ? this.player?.id ?? null
      : null;
    const candidate = this.readerManager ? this.readerManager.pick(this.raycaster, excludeSelf) : null;
    const readerHit = candidate && candidate.distance <= limit() + .002 ? candidate : null;
    if (readerHit) {
      const uid = this.readerManager?.getUserIdFromHit(readerHit.object);
      if (uid) {
        const memberName = this.lastPresence?.membersById[uid]?.profile.display_name ?? "Library member";
        const entry = this.lastPresence?.roster.find((r) => r.user_id === uid);
        const canHand = Boolean(this.player?.carrying && !this.player.reading && uid !== this.player?.id);
        const carriedTitle = canHand && this.carriedBookId ? this.catalog?.byBookId.get(this.carriedBookId)?.card.title : undefined;
        this.renderer.domElement.style.cursor = "pointer";
        this.emitHoverHint({
          label: memberName,
          sublabel: canHand
            ? (carriedTitle ? `Offer “${carriedTitle}”` : "Offer carried book")
            : entry?.state === "reading" ? "Reading in library" : "Browsing library",
        });
        return;
      }
    }

    if (!this.callbacks.guestMode && !this.callbacks.solo) {
      this.whiteboard.group.updateWorldMatrix(true, true);
      const wbHover = firstVisibleHit(this.raycaster.intersectObject(this.whiteboard.group, true));
      if (wbHover && wbHover.distance <= limit() + .012) {
        this.renderer.domElement.style.cursor = "pointer";
        this.emitHoverHint({
          label: "Whiteboard",
          sublabel: "Open Excalidraw · tablet pressure supported",
        });
        return;
      }
    }

    this.pickVolumesGroup.updateWorldMatrix(true, true);
    const volumeHit = this.raycaster
      .intersectObjects(this.pickVolumesGroup.children, false)
      .find((hit) => hit.object.visible && hit.distance <= limit() + 0.002);
    if (volumeHit) {
      const hitData = volumeHit.object.userData as {
        pickKind?: string;
        bayId?: string;
        action?: InteractiveVolume["action"];
        volumeId?: string;
      };
      if (hitData.pickKind === "interactive" && hitData.volumeId) {
        const item = this.manifest.interactives.find((v) => v.id === hitData.volumeId);
        if (item) {
          const actionHint =
            item.action === "spaces"
              ? "Switch space"
              : item.action === "search"
                ? "Search catalog"
                : item.action === "study"
                  ? "Study timer"
                  : item.action === "people"
                    ? "View readers"
                    : "Open";
          this.renderer.domElement.style.cursor = "pointer";
          this.emitHoverHint({ label: item.label, sublabel: actionHint });
          return;
        }
      }
      if (hitData.pickKind === "bay" && hitData.bayId) {
        const bay = this.manifest.bays.find((b) => b.id === hitData.bayId);
        if (bay) {
          this.renderer.domElement.style.cursor = "pointer";
          this.emitHoverHint({ label: bay.label, sublabel: "Inspect shelf bay" });
          return;
        }
      }
    }

    this.renderer.domElement.style.cursor = "grab";
    this.emitHoverHint(null);
  }

  private emitHoverHint(hint: SceneHoverHint | null) {
    const key = hint ? `${hint.label}|${hint.sublabel ?? ""}` : null;
    if (key === this.hoveredHintKey) return;
    this.hoveredHintKey = key;
    this.callbacks.onHoverHint?.(hint);
  }

  private handlePointerLeave() {
    this.renderer.domElement.style.cursor = "grab";
    this.emitHoverHint(null);
    if (this.hoveredBookId) {
      this.hoveredBookId = null;
      this.bookRenderer.setHighlightState({
        hoveredBookId: null,
        focusedBookId: this.focusedBookId,
        focusedBayId: this.focusedBayId,
      });
      this.callbacks.onHoverBook(null);
      this.needsRender = true;
    }
  }

  private handlePointerUp(e: PointerEvent) {
    if (this.fingers.delete(e.pointerId)) this.resetPinch();
    if (this.activePointerId !== e.pointerId) return;
    try {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore.
    }
    this.activePointerId = null;
    if (!this.paused && !this.contextLost && !this.pointerMoved && !this.player?.firstPerson) {
      this.handleTap(e);
    }
  }

  private handlePointerCancel(e: PointerEvent) {
    if (this.fingers.delete(e.pointerId)) this.resetPinch();
    if (this.activePointerId === e.pointerId) {
      this.activePointerId = null;
      this.pointerMoved = false;
    }
  }

  private pickVisibleBook(): THREE.Intersection | null {
    this.bookRenderer.group.updateWorldMatrix(true, true);
    const book = firstVisibleHit(this.raycaster.intersectObject(this.bookRenderer.pickTarget, false));
    // Empty shelf space is the common case. Only trace the room and avatars
    // when a book might actually be under the pointer.
    if (!book) return null;
    const roomDistance = roomOcclusionDistance(this.raycaster, this.roomRoot);
    if (book.distance > roomDistance + .002) return null;
    const excludeSelf = this.cameraPerspective === "third-person" && !this.player?.firstPerson
      ? this.player?.id ?? null
      : null;
    const candidate = this.readerManager?.pick(this.raycaster, excludeSelf);
    const readerHit = candidate && candidate.distance <= roomDistance + .002 ? candidate : null;
    return readerHit && readerHit.distance + .002 < book.distance ? null : book;
  }

  private handleTap(e: PointerEvent) {
    this.setPointerNdcFromEvent(e);
    this.raycaster.setFromCamera(this.pointerNdc, this.activeCamera);

    // In public guest mode, let visitors hover individual books directly while walking.
    if (this.callbacks.guestMode) {
      const bookHit = this.pickVisibleBook();
      const hitBookId = bookHit?.instanceId !== undefined
        ? this.bookRenderer.getBookIdFromInstance(bookHit.instanceId)
        : null;
      if (hitBookId !== this.hoveredBookId) {
        this.hoveredBookId = hitBookId;
        this.bookRenderer.setHighlightState({
          hoveredBookId: this.hoveredBookId,
          focusedBookId: this.focusedBookId,
          focusedBayId: this.focusedBayId,
        });
        this.callbacks.onHoverBook(hitBookId);
        this.needsRender = true;
      }
      if (hitBookId) {
        this.renderer.domElement.style.cursor = "pointer";
        this.emitHoverHint(null);
        return;
      }
    }

    // Compare visible books and readers together, behind the nearest rendered room surface.
    const roomDistance = roomOcclusionDistance(this.raycaster, this.roomRoot);
    this.bookRenderer.group.updateWorldMatrix(true, true);
    const bookHit = firstVisibleHit(
      this.raycaster.intersectObject(this.bookRenderer.pickTarget, false), roomDistance,
    );
    const excludeSelf = this.cameraPerspective === "third-person" && !this.player?.firstPerson
      ? this.player?.id ?? null
      : null;
    const candidate = this.readerManager?.pick(this.raycaster, excludeSelf);
    const readerHit = candidate && candidate.distance <= roomDistance + .002 ? candidate : null;
    if (readerHit && (!bookHit || readerHit.distance < bookHit.distance)) {
      const uid = this.readerManager?.getUserIdFromHit(readerHit.object);
      if (uid) {
        this.callbacks.onSelectReader(uid);
        return;
      }
    }
    if (bookHit?.instanceId !== undefined) {
      const bookId = this.bookRenderer.getBookIdFromInstance(bookHit.instanceId);
      if (bookId) {
        this.callbacks.onSelectBook(bookId, this.getBookScreenRect(bookId));
        return;
      }
    }

    // 3. Check whiteboard, bays & interactive room landmarks (globe, lecterns, lit desks)
    if (!this.callbacks.guestMode && !this.callbacks.solo) {
      this.whiteboard.group.updateWorldMatrix(true, true);
      const wbHit = firstVisibleHit(
        this.raycaster.intersectObject(this.whiteboard.group, true),
        roomDistance + 0.01,
      );
      if (wbHit) {
        this.callbacks.onWhiteboard?.();
        return;
      }
    }

    this.pickVolumesGroup.updateWorldMatrix(true, true);
    // Proxy materials are intentionally invisible; only rendered room depth bounds them.
    const volumeHit = this.raycaster.intersectObjects(this.pickVolumesGroup.children, false)
      .find((hit) => hit.distance <= roomDistance + 0.002 && hit.object.visible);
    if (volumeHit) {
      const hitData = volumeHit.object.userData as {
        pickKind?: string;
        bayId?: string;
        action?: InteractiveVolume["action"];
        volumeId?: string;
      };
      if (hitData.pickKind === "bay" && hitData.bayId) {
        if (this.controls?.pose?.seat === undefined) this.focusBay(hitData.bayId);
        this.callbacks.onSelectBay(hitData.bayId);
        return;
      }
      if (hitData.pickKind === "interactive" && hitData.action && hitData.volumeId) {
        this.callbacks.onInteractiveAction(hitData.action, hitData.volumeId);
        return;
      }
    }
    if (Number.isFinite(roomDistance)) {
      const point = this.raycaster.ray.at(roomDistance, new THREE.Vector3());
      const upper = this.controls?.pose?.zone === "gallery";
      const stairs = stairAxes.find(x => Math.abs(point.x - x) <= garden.stairs.width / 2 &&
        point.z >= garden.stairs.top && point.z <= garden.stairs.bottom);
      if (stairs && point.y < 3.1) {
        this.controls?.takeStairs(stairs);
        return;
      }
      // Low furniture is a destination too. Route to its nearest clear edge.
      if (upper ? point.y >= 2.19 && point.y < 3.35 && point.z <= 0 :
          point.y < 1.12 && point.x >= 0 && point.x <= 18.8 && point.z >= 0 && point.z <= 13.2) {
        this.controls?.tap(point);
      }
    }
  }

  private contextLost = false;
  private restoreTimer?: number;

  private handleContextLost(event: Event) {
    event.preventDefault();
    this.contextLost = true;
    this.controls?.pause(true);
    this.activePointerId = null;
    this.fingers.clear();
    this.contextLossCount += 1;
    const permanent = this.contextLossCount >= MAX_CONTEXT_LOSSES;
    this.callbacks.onContextLost(permanent);
    window.clearTimeout(this.restoreTimer);
    if (!permanent) {
      this.restoreTimer = window.setTimeout(() => {
        if (!this.disposed && this.contextLost) this.callbacks.onContextLost(true);
      }, 8000);
    }
  }

  private handleContextRestored() {
    window.clearTimeout(this.restoreTimer);
    this.contextLost = false;
    this.controls?.pause(this.paused);
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.needsRender = true;
    this.callbacks.onReady();
  }

  // Preserve the actual desk/lap once on the GPU. During a private session
  // Folio renders on the same canvas while the room simulation is suspended.
  private shareDesk() {
    if (!this.callbacks.onDeskReady) return;
    const renderer = this.renderer;
    const canvas = renderer.domElement;
    const style = canvas.style.cssText;
    const ratio = renderer.getPixelRatio();
    const tone = renderer.toneMapping;
    this.backdrop?.dispose();
    const frame = new THREE.WebGLRenderTarget(canvas.width, canvas.height, {
      colorSpace: THREE.SRGBColorSpace, samples: 0,
    });
    renderer.setRenderTarget(frame);
    renderer.render(this.scene, this.activeCamera);
    renderer.setRenderTarget(null);
    this.backdrop = frame;
    this.callbacks.onDeskReady({
      renderer, backdrop: frame.texture,
      restore: () => {
        if (this.disposed) return;
        this.container.prepend(canvas);
        renderer.toneMapping = tone;
        renderer.setPixelRatio(ratio);
        canvas.style.cssText = style;
        this.handleResize();
      },
    });
  }

  private startLoop() {
    let animated = true;
    const tick = (now: number) => {
      if (this.disposed) return;
      try {
        renderFrame(now);
      } catch (error) {
        // Animation callbacks run outside React's error boundaries. Stop once
        // and hand control to the existing retry / catalog fallback.
        console.error("Library frame failed", error);
        this.setPaused(true);
        this.callbacks.onError("The 3D room stopped rendering. Retry or browse the catalog.");
        return;
      }
      if (!this.paused && !this.disposed) this.rafId = requestAnimationFrame(tick);
    };
    const renderFrame = (now: number) => {
      if (this.contextLost || this.paused || this.renderer.domElement.parentNode !== this.container || document.visibilityState === "hidden") {
        this.lastFrameTs = now;
        return;
      }

      const frameInterval = this.lastFrameTs > 0 ? now - this.lastFrameTs : 0;
      // Keep the input check cheap at display rate. Poll idle avatar timers
      // at 12 Hz, waking immediately on input, asset loads and presence updates.
      const idle = !animated && !this.needsRender && !this.cameraGoal && !this.walkingUntil &&
        !this.controls?.hasMovementInput && this.activePointerId === null;
      if (frameInterval > 0 && frameInterval < (idle ? 80 : 15)) return;
      const dt = frameInterval > 0 ? Math.min(.1, frameInterval / 1000) : .016;
      this.lastFrameTs = now;

      if (this.fadeMood) {
        if (!this.fadeMood(this.reducedMotion ? 1 : dt)) this.fadeMood = undefined;
        this.needsRender=true;
      }
      if (this.cameraGoal) {
        // Camera and hands share one clock even when WebGL drops frames.
        this.cameraGoal.elapsed = this.deskStartedAt === null
          ? this.cameraGoal.elapsed + dt
          : Math.max(0, (now - this.deskStartedAt) / 1000);
        const rawT = Math.min(1, this.cameraGoal.elapsed / this.cameraGoal.duration);
        // Smooth cubic ease-out, zero overshoot
        const t = this.climbStarted ? THREE.MathUtils.smoothstep(rawT,0,1) : 1 - (1 - rawT) ** 3;
        this.activeCamera.position.lerpVectors(this.cameraGoal.startPos, this.cameraGoal.endPos, t);
        this.currentTarget.lerpVectors(this.cameraGoal.startTarget, this.cameraGoal.endTarget, t);
        this.currentFov = THREE.MathUtils.lerp(this.cameraGoal.startFov, this.cameraGoal.endFov, t);
        this.activeCamera.lookAt(this.currentTarget);
        this.updateCameraProjection();
        this.needsRender = true;
        if (rawT >= 1) this.finishCameraGoal();
      }

      const input = this.cameraInputPending && this.activeViewId === "walking";
      this.cameraInputPending = false;
      if (input && this.cameraPerspective === "first-person" && !this.player?.firstPerson) {
        this.controls?.turn(Math.atan2(-Math.sin(this.walkYaw), -Math.cos(this.walkYaw)));
      }
      const moved = this.activeViewId === "walking" && !this.climbStarted && this.controls?.step(this.activeCamera, dt);
      const activePose = this.controls?.pose ?? this.standPose;
      if (this.activeViewId === "walking" && !this.cameraGoal && !this.climbStarted) {
        if (moved && this.cameraPerspective === "third-person" && activePose && this.controls?.isAutoPathing) {
          this.walkYaw = this.thirdPersonRig.steerYawBehind(this.walkYaw, activePose.yaw, dt, now, this.reducedMotion);
        }
        if (input || moved || (this.cameraPerspective === "third-person" && activePose && this.thirdPersonRig.isSettling(activePose))) {
          this.placeWalkingCamera(dt);
          if (moved) this.reportAction();
        }
      }
      this.carriedBook.visible = Boolean(
        this.player?.carrying &&
        !this.player.firstPerson &&
        this.activeViewId === "walking" &&
        this.cameraPerspective === "first-person",
      );
      if (this.carriedBook.visible) {
        const sway = this.reducedMotion || !moved ? 0 : Math.sin(now / 100) * 0.006;
        const y = -0.21 + sway;
        if (this.carriedBook.position.y !== y) this.needsRender = true;
        this.carriedBook.placeInView(this.activeCamera.aspect, y);
      }
      const pulling = this.bookRenderer.animate(dt, this.reducedMotion);
      if (this.wasPulling && !pulling) this.renderer.shadowMap.needsUpdate = true;
      if (pulling || this.wasPulling) this.needsRender = true;
      this.wasPulling = pulling;

      const deskProgress = this.deskStartedAt === null ? undefined
        : this.cameraGoal ? this.cameraGoal.elapsed / this.cameraGoal.duration : 1;
      if (this.readerManager?.update(dt, deskProgress)) {
        this.needsRender = true;
      }

      const motionWindowMs = Math.max(320, Math.min(2000, frameInterval * 1.8));
      const activelyExploring = this.activeViewId === "walking" && (
        Boolean(moved) ||
        this.activePointerId !== null ||
        Boolean(this.controls?.hasMovementInput) ||
        now - this.lastMotion < motionWindowMs
      );
      const inMotion = this.walkingUntil !== 0;
      if (activelyExploring) this.walkingUntil = now + Math.max(350, motionWindowMs);
      else if (now >= this.walkingUntil || this.activeViewId !== "walking") this.walkingUntil = 0;
      if (inMotion !== (this.walkingUntil !== 0)) {
        const ratio = roomPixelRatio(
          this.container.clientWidth,
          this.container.clientHeight,
          window.devicePixelRatio,
          this.walkingUntil !== 0,
          this.graphicsTier,
        );
        if (this.renderer.getPixelRatio() !== ratio) {
          this.renderer.setPixelRatio(ratio);
          this.needsRender = true;
        }
      }

      animated = this.needsRender;
      if (this.needsRender) {
        this.readerManager?.setView(
          this.activeCamera,
          this.activeViewId === "walking" && this.cameraPerspective === "first-person" && this.walkPitch < -.82,
        );
        this.lamps.update(this.activeCamera.position);
        this.scene.fog = this.fog;
        this.bookRenderer.updateRowCovers(this.activeCamera, this.renderer.domElement.height);
        this.renderer.render(this.scene, this.activeCamera);
        // The hands and book have their own depth buffer so a nearby shelf cannot clip through them.
        if (this.carriedBook.visible) {
          this.renderer.autoClear = false;
          this.renderer.info.autoReset = false;
          this.renderer.clearDepth();
          this.renderer.render(this.carryScene, this.carryCamera);
          this.renderer.info.autoReset = true;
          this.renderer.autoClear = true;
        }
        if (this.deskStartedAt !== null && !this.cameraGoal) {
          this.deskStartedAt = null;
          this.shareDesk();
        }
        this.controls?.project(this.activeCamera);
        this.readerManager?.projectEmotes(this.activeCamera);
        if (this.controls) this.hints.update(this.activeCamera, this.controls, this.activeViewId === "walking",
          this.focusedRowId && this.focusedBayId ? this.lastBooks.filter(p => p.address.rowId === this.focusedRowId) : [],
          book => this.callbacks.onSelectBook(book.bookId, this.getBookScreenRect(book.bookId)),
          !!this.cameraGoal || !!this.player?.firstPerson || !!this.hoveredBookId,
          Boolean(this.callbacks.guestMode), Boolean(this.callbacks.solo));
        // Track frame intervals, not the CPU time spent submitting GPU work.
        if (frameInterval > 0) {
          this.frameTimes.push(frameInterval);
          if (this.frameTimes.length > 30) this.frameTimes.shift();
        }
        if (this.debugVisible) {
          this.container.dataset.metrics = JSON.stringify(this.getMetrics());
        }
        this.needsRender = false;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.restoreTimer);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    dom.removeEventListener("pointerdown", this.boundPointerDown);
    dom.removeEventListener("pointermove", this.boundPointerMove);
    dom.removeEventListener("pointerup", this.boundPointerUp);
    dom.removeEventListener("pointercancel", this.boundPointerCancel);
    dom.removeEventListener("pointerleave", this.boundPointerLeave);
    dom.removeEventListener("wheel", this.boundWheel);
    dom.removeEventListener("webglcontextlost", this.boundContextLost);
    dom.removeEventListener("webglcontextrestored", this.boundContextRestored);

    this.enclosure.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        object.material.map?.dispose();
        object.material.dispose();
      }
    });
    const radio = this.roomRoot.getObjectByName("Radio");
    if (radio instanceof THREE.Mesh) { radio.geometry.dispose(); radio.material.dispose(); }
    this.whiteboard.dispose();
    this.carriedBook.dispose();
    this.bookRenderer.dispose();
    this.shelfLabels.dispose();
    this.readerManager?.dispose();

    this.pickVolumesGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this.debugGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });

    this.container.removeEventListener("pointerdown", this.unlockAudio);
    window.removeEventListener("keydown", this.unlockAudio);
    this.footsteps.dispose();
    this.hints.dispose();
    this.controls?.dispose();
    this.backdrop?.dispose();
    this.restoreSurfaces?.();
    this.disposeSky();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
