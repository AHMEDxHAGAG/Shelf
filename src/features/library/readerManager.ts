import { CarriedBook } from "./carriedBook";
import type { CameraPerspective } from "./cameraRig";
import { LibraryEmoteAnimator } from "./emoteAnimator";
import type { EmoteEvent } from "./emotes";
import type { RoomPose } from "./navigation";
import { bindReach, reachTarget, standYaw } from "./readerReach";
import type { BookPlacement } from "./layout";
import { floorY } from "./navigation";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { components } from "@/api/generated/schema";
import { AvatarVideo } from "./avatarVideo";
import { MemberFaceTextureCache } from "./avatarTexture";
import { ReaderPoseCache } from "./readerLod";
import { isWorldVisible } from "./picking";
import type { RoomManifest, SeatAnchor, StandAnchor } from "./manifest";
import type { PresenceEntry, PresenceState } from "./useRoomPresence";

type Member = components["schemas"]["Member"];

const FPS = 30;
// Authored animation ranges from art/reader/build.py:
// 0..45: standing rest (0) -> reach (24) -> standing rest (45)
// 60..105: seated with OpenBook (60) -> gentle look down (84) -> seated rest (105)
// 120..144: looping 2-step walk cycle (frame 144 === frame 120)
const BROWSE_REST_S = 0;
const BROWSE_END_S = 45 / FPS; // 1.5s
const READ_REST_S = 60 / FPS; // 2.0s
const READ_END_S = 104.5 / FPS; // clamped strictly below 105 so it never wraps to frame 0!
const WALK_START_FRAME = 120;
const WALK_END_FRAME = 144;
const WALK_DURATION_S = (WALK_END_FRAME - WALK_START_FRAME) / FPS; // 0.8s
const WALK_SPEED_MPS = 2.65;
const STRIDE_LENGTH_M = 1.45;

const TRANSITION_HALF_S = 0.22;

interface ReaderTemplate {
  scene: THREE.Group;
  clip: THREE.AnimationClip | null;
  baseClip?: THREE.AnimationClip | null;
  walkClip?: THREE.AnimationClip | null;
}

function resolveTemplateClips(template: ReaderTemplate): {
  baseClip: THREE.AnimationClip | null;
  walkClip: THREE.AnimationClip | null;
} {
  if (template.baseClip !== undefined) {
    return { baseClip: template.baseClip, walkClip: template.walkClip ?? null };
  }
  const clip = template.clip;
  if (!clip) {
    template.baseClip = null;
    template.walkClip = null;
    return { baseClip: null, walkClip: null };
  }
  if (clip.duration >= (WALK_END_FRAME - 0.5) / FPS) {
    template.baseClip = THREE.AnimationUtils.subclip(clip, "base", 0, 105, FPS);
    template.walkClip = THREE.AnimationUtils.subclip(clip, "walk", WALK_START_FRAME, WALK_END_FRAME, FPS);
  } else {
    template.baseClip = clip;
    template.walkClip = null;
  }
  return { baseClip: template.baseClip, walkClip: template.walkClip };
}

const IDENTITY_QUAT = new THREE.Quaternion();

interface ActiveReader {
  pose?: RoomPose;
  carriedBook?: CarriedBook;
  coverPlacement?: BookPlacement;
  grip?: THREE.Object3D;
  stride: number;
  walkPhase: number;
  walkWeight: number;
  baseTime: number;
  poseArm: ReturnType<typeof bindReach>;
  userId: string;
  slot: number;
  state: PresenceState;
  root: THREE.Group;
  model: THREE.Group;
  headNode: THREE.Object3D | null;
  coatNode: THREE.Object3D | null;
  armsNode: THREE.Object3D | null;
  openBookNode: THREE.Object3D | null;
  openBookRestPos: THREE.Vector3;
  openBookRestQuat: THREE.Quaternion;
  pdfDive: number;
  mixer: THREE.AnimationMixer | null;
  action: THREE.AnimationAction | null;
  walkAction: THREE.AnimationAction | null;
  faceMaterial: THREE.MeshStandardMaterial | null;
  faceRelease: (() => void) | null;
  faceKey: string | null;
  portrait?: THREE.Texture;
  video?: AvatarVideo;
  contactShadow: THREE.Mesh;
  // Acting timing: hold -> occasional accent -> hold (per ACTING.md / LOOK_MOTION.md)
  accentActive: boolean;
  accentProgress: number;
  nextAccentAt: number;
  headGlancePhase: number;
  // Smooth fade-out / teleport / fade-in transition on mode change
  transition: null | {
    phase: "out" | "in" | "sit" | "stand";
    from?: THREE.Vector3;
    yaw?: number;
    elapsed: number;
    targetState: PresenceState;
    targetSlot: number;
  };
  distantPose: THREE.Group | null;
  distantState: PresenceState | null;
  distant: boolean;
  currentOpacity: number;
  fadeMaterials: THREE.Material[];
}

function stableHash(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(12, 8, 5, 0.58)");
    grad.addColorStop(0.55, "rgba(12, 8, 5, 0.24)");
    grad.addColorStop(1, "rgba(12, 8, 5, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

let cachedTemplate: ReaderTemplate | null = null;
let inflightTemplate: Promise<ReaderTemplate> | null = null;

function loadReaderTemplate(url: string): Promise<ReaderTemplate> {
  if (cachedTemplate) return Promise.resolve(cachedTemplate);
  if (!inflightTemplate) {
    const loader = new GLTFLoader();
    inflightTemplate = loader
      .loadAsync(url)
      .then((gltf) => {
        const clip = gltf.animations[0] ?? null;
        // Strip the embedded sample fox texture from template immediately so it can never flash
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = false;
            obj.receiveShadow = true;
            const mat = obj.material;
            if (mat instanceof THREE.MeshStandardMaterial && (obj.name === "Face" || mat.name === "ProfileFace")) {
              if (mat.map) {
                mat.map.dispose();
                mat.map = null;
              }
              mat.roughness = 0.55;
              mat.metalness = 0.0;
              mat.needsUpdate = true;
            }
          }
        });
        cachedTemplate = { scene: gltf.scene, clip };
        return cachedTemplate;
      })
      .finally(() => {
        inflightTemplate = null;
      });
  }
  return inflightTemplate;
}

/**
 * Manages one shared 3D ShelfReader asset cloned per online member, with each member's
 * own flat 2D profile image, grounded seat/stand placement, chair pull-back,
 * conflicting desk prop suppression, and staggered hold-accent-hold acting.
 */
export class LibraryReaderManager {
  firstPerson: string | null = null;
  localBrowsingViewer: string | null = null;
  localCameraPerspective: CameraPerspective = "third-person";
  localAvatarOpacity = 1;
  pdfReading = false;
  readonly group = new THREE.Group();

  private lodEnterDistanceSq = 3.3 ** 2;
  private lodExitDistanceSq = 2.7 ** 2;

  private readonly manifest: RoomManifest;
  private readonly roomRoot: THREE.Object3D;
  private cameraTracks: ReadonlyMap<string, MediaStreamTrack> = new Map();
  private readonly faceCache = new MemberFaceTextureCache();
  private readonly poseCache = new ReaderPoseCache();
  private readonly shadowGeo: THREE.PlaneGeometry;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly onFurnitureChange?: () => void;
  private readonly onNeedsRender: () => void;
  private readonly emoteAnimator: LibraryEmoteAnimator;

  private template: ReaderTemplate | null = null;
  private readers = new Map<string, ActiveReader>();
  private occupiedSeats = new Map<number, string>();
  private targets = new Map<number, THREE.Vector3>();
  private focusedBayId: string | null = null;
  private latestRoster: PresenceEntry[] = [];
  private latestMembersById: Readonly<Record<string, Member>> = {};
  private scopeKey = "";
  private reducedMotion = false;
  private clockSeconds = 0;
  private disposed = false;

  // Original local positions of movable Windsor chairs so we restore them cleanly when vacated
  private chairNodes = new Map<string, { node: THREE.Object3D; restWorld: THREE.Vector3; parentInv: THREE.Matrix4 }>();
  private propNodes = new Map<string, THREE.Object3D>();
  private seatBySlot = new Map<number, SeatAnchor>();
  private standBySlot = new Map<number, StandAnchor>();

  constructor(params: {
    manifest: RoomManifest;
    roomRoot: THREE.Object3D;
    host?: HTMLElement | null;
    onEmotePlayed?: (actorId: string, emote: EmoteEvent) => void;
    onNeedsRender: () => void;
    onFurnitureChange?: () => void;
  }) {
    this.onFurnitureChange = params.onFurnitureChange;
    this.manifest = params.manifest;
    this.roomRoot = params.roomRoot;
    this.onNeedsRender = params.onNeedsRender;
    this.emoteAnimator = new LibraryEmoteAnimator({
      host: params.host,
      onEmotePlayed: params.onEmotePlayed,
    });
    this.group.name = "LiveReaders";
    this.group.add(this.emoteAnimator.fxGroup);

    this.shadowGeo = new THREE.PlaneGeometry(0.68, 0.68);
    this.shadowTex = createContactShadowTexture();
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });

    for (const seat of this.manifest.seats) this.seatBySlot.set(seat.slot, seat);
    for (const stand of this.manifest.stands) {
      this.standBySlot.set(stand.slot, stand);
    }

    this.indexRoomFurniture();
  }

  private indexRoomFurniture() {
    this.roomRoot.updateWorldMatrix(true, true);
    const chairIds = new Set(this.manifest.seats.filter((s) => s.kind === "windsor").map((s) => s.node_name));
    const propIds = new Set(this.manifest.seats.flatMap((s) => s.conflicting_props));

    this.roomRoot.traverse((obj) => {
      const name = obj.userData.name ?? obj.name;
      if (chairIds.has(name)) {
        const restWorld = new THREE.Vector3();
        obj.getWorldPosition(restWorld);
        const parentInv = new THREE.Matrix4();
        if (obj.parent) {
          parentInv.copy(obj.parent.matrixWorld).invert();
        }
        this.chairNodes.set(name, { node: obj, restWorld, parentInv });
      }
      if (propIds.has(name)) {
        this.propNodes.set(name, obj);
      }
    });
    for (const id of chairIds) {
      if (!this.chairNodes.has(id)) throw new Error("Missing chair " + id);
    }
    for (const id of propIds) {
      if (!this.propNodes.has(id)) throw new Error("Missing desk prop " + id);
    }
  }

  async init(): Promise<void> {
    const tpl = await loadReaderTemplate(this.manifest.assets.reader_glb);
    if (this.disposed) return;
    this.template = tpl;
    this.reconcileRoster();
    this.onNeedsRender();
  }

  setReducedMotion(reduced: boolean) {
    this.reducedMotion = reduced;
    this.emoteAnimator.setReducedMotion(reduced);
    if (reduced) {
      for (const reader of this.readers.values()) {
        if (reader.walkWeight > 0) {
          reader.walkWeight = 0;
          this.setPoseTime(reader, reader.state === "reading" ? READ_REST_S : BROWSE_REST_S);
        }
      }
      this.onNeedsRender();
    }
  }

  setEmotePreferences(viewerId: string | null, noBonks: boolean) {
    this.emoteAnimator.setViewerPreferences(viewerId, noBonks);
  }

  setLodDistances(enterM: number, exitM: number) {
    const nextEnterSq = Math.max(1, enterM) ** 2;
    const nextExitSq = Math.max(0.8, Math.min(enterM, exitM)) ** 2;
    if (this.lodEnterDistanceSq === nextEnterSq && this.lodExitDistanceSq === nextExitSq) return;
    this.lodEnterDistanceSq = nextEnterSq;
    this.lodExitDistanceSq = nextExitSq;
    this.onNeedsRender();
  }

  projectEmotes(camera: THREE.Camera) {
    this.emoteAnimator.project(camera, (userId) => this.head(userId));
  }

  catalog?: ReadonlyMap<string, BookPlacement>;
  setBooks(books: readonly BookPlacement[]) {
    const previous = this.targets;
    this.targets = new Map();
    for (const stand of this.manifest.stands) {
      const target = reachTarget(stand, books);
      if (target) this.targets.set(stand.slot, target);
    }
    for (const reader of this.readers.values()) {
      if (reader.state === "browsing" && reader.accentActive) {
        const before = previous.get(reader.slot);
        const after = this.targets.get(reader.slot);
        if (before && after ? before.equals(after) : before === after) continue;
        reader.poseArm(undefined, 0);
        if (reader.headNode) reader.headNode.rotation.y = 0;
        this.setPoseTime(reader, BROWSE_REST_S);
        reader.accentActive = false;
        reader.nextAccentAt = this.clockSeconds + 3;
      }
    }
  }

  private blocksFocusedBay(reader: ActiveReader): boolean {
    if (!this.focusedBayId || reader.state !== "browsing") return false;
    if (reader.pose) {
      const bay = this.manifest.bays.find((b) => b.id === this.focusedBayId);
      if (!bay) return false;
      const dx = Math.max(bay.bounds.min[0] - reader.pose.x, 0, reader.pose.x - bay.bounds.max[0]);
      const dz = Math.max(bay.bounds.min[2] - reader.pose.z, 0, reader.pose.z - bay.bounds.max[2]);
      return Math.hypot(dx, dz) <= 1.6;
    }
    const stand = this.standBySlot.get(reader.slot);
    return stand?.bay_id === this.focusedBayId;
  }

  setFocusedBay(bayId: string | null) {
    if (this.focusedBayId === bayId) return;
    this.focusedBayId = bayId;
    for (const reader of this.readers.values()) {
      reader.root.visible = !this.blocksFocusedBay(reader);
    }
    this.onNeedsRender();
  }

  syncPresence(params: {
    scopeKey: string;
    roster: PresenceEntry[];
    membersById: Readonly<Record<string, Member>>;
    serverTime?: string | null;
  }) {
    if (this.scopeKey !== params.scopeKey) {
      this.scopeKey = params.scopeKey;
      this.clearAllReaders();
      this.faceCache.invalidateAll();
    }
    this.emoteAnimator.reset(params.scopeKey);
    this.latestRoster = params.roster;
    this.latestMembersById = params.membersById;
    this.reconcileRoster();
    if (this.emoteAnimator.syncRoster(params.roster, params.serverTime ?? null, (id) => this.readers.get(id))) {
      this.onNeedsRender();
    }
  }

  // Three raycasts hidden meshes too. Reject entire avatars outside the ray
  // before visiting their many animated parts and morph targets.
  pick(ray: THREE.Raycaster, excludeUserId?: string | null) {
    const sphere = new THREE.Sphere(new THREE.Vector3(), 1.65);
    const hits: THREE.Intersection[] = [];
    this.group.updateWorldMatrix(true, false);
    for (const reader of this.readers.values()) {
      if (!reader.root.visible) continue;
      if (excludeUserId && reader.userId === excludeUserId) continue;
      reader.root.getWorldPosition(sphere.center);
      sphere.center.y += .85;
      if (!ray.ray.intersectsSphere(sphere)) continue;
      reader.root.updateWorldMatrix(false, true);
      reader.root.traverseVisible(node => {
        if (node instanceof THREE.Mesh) node.raycast(ray, hits);
      });
    }
    return hits.sort((a,b) => a.distance-b.distance).find(hit => isWorldVisible(hit.object));
  }

  getUserIdFromHit(object: THREE.Object3D | null): string | null {
    if (object && !isWorldVisible(object)) return null;
    let cur: THREE.Object3D | null = object;
    while (cur) {
      if (typeof cur.userData.readerUserId === "string") {
        return cur.userData.readerUserId;
      }
      cur = cur.parent;
    }
    return null;
  }

  private createReaderClone(entry: PresenceEntry, slot: number): ActiveReader | null {
    if (!this.template) return null;
    const userId = entry.user_id;
    const root = new THREE.Group();
    root.name = `Reader_${userId}`;
    root.userData.readerUserId = userId;

    const model = this.template.scene.clone(true);
    let faceMaterial: THREE.MeshStandardMaterial | null = null;
    let headNode: THREE.Object3D | null = null;
    let coatNode: THREE.Object3D | null = null;
    let openBookNode: THREE.Object3D | null = null;
    const fadeMaterials: THREE.Material[] = [];

    model.traverse((obj) => {
      obj.userData.readerUserId = userId;
      if (obj.name === "Head") headNode = obj;
      if (obj.name === "Coat") coatNode = obj;
      if (obj.name === "OpenBook") openBookNode = obj;
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = true;
        const srcMat = obj.material;
        if (srcMat instanceof THREE.MeshStandardMaterial) {
          if (obj.name === "Face" || srcMat.name === "ProfileFace") {
            const fm = srcMat.clone();
            fm.name = `ProfileFace_${userId}`;
            fm.roughness = 0.52;
            fm.metalness = 0.0;
            // Subtle warm self-illumination keeps faces clearly legible even in moody library light
            fm.emissive = new THREE.Color(0xffffff);
            fm.emissiveIntensity = 0.16;
            obj.material = fm;
            faceMaterial = fm;
            fadeMaterials.push(fm);
          } else {
            // Clone lightweight material for independent fade transitions while sharing immutable geometry
            const cloned = srcMat.clone();
            obj.material = cloned;
            fadeMaterials.push(cloned);
          }
        }
      }
    });

    const contactShadow = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.004;
    root.add(contactShadow);
    root.add(model);

    const poseArm = bindReach(model);
    const armsNode = model.getObjectByName("ReaderArms") ?? null;
    const grip = armsNode?.children.find(node => (node.userData.name ?? node.name) === "Mitten.001");
    const openBookRestPos = openBookNode
      ? (openBookNode as THREE.Object3D).position.clone()
      : new THREE.Vector3(0, 0.8, 0.353);
    const openBookRestQuat = openBookNode
      ? (openBookNode as THREE.Object3D).quaternion.clone()
      : new THREE.Quaternion();
    const { baseClip, walkClip } = resolveTemplateClips(this.template);
    let mixer: THREE.AnimationMixer | null = null;
    let action: THREE.AnimationAction | null = null;
    let walkAction: THREE.AnimationAction | null = null;
    if (baseClip) {
      mixer = new THREE.AnimationMixer(model);
      action = mixer.clipAction(baseClip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      action.paused = true;
      if (walkClip) {
        walkAction = mixer.clipAction(walkClip);
        walkAction.setLoop(THREE.LoopRepeat, Infinity);
        walkAction.play();
        walkAction.paused = true;
        walkAction.setEffectiveWeight(0);
        walkAction.enabled = false;
      }
    }

    const seed = stableHash(userId);
    const active: ActiveReader = {
      stride: 0,
      walkPhase: 0,
      walkWeight: 0,
      baseTime: entry.state === "reading" ? READ_REST_S : BROWSE_REST_S,
      poseArm,
      userId,
      slot,
      state: entry.state,
      root,
      model,
      headNode,
      coatNode,
      armsNode,
      grip,
      openBookNode,
      openBookRestPos,
      openBookRestQuat,
      pdfDive: 0,
      mixer,
      action,
      walkAction,
      faceMaterial,
      faceRelease: null,
      faceKey: null,
      contactShadow,
      accentActive: false,
      accentProgress: 0,
      nextAccentAt: this.clockSeconds + 3.5 + ((seed % 700) / 100),
      headGlancePhase: (seed % 628) / 100,
      transition: null,
      distantPose: null,
      distantState: null,
      distant: false,
      currentOpacity: 1,
      fadeMaterials,
    };

    this.applyMemberFace(active);
    this.syncCamera(active);
    this.placeReaderImmediate(active, entry.state, slot);
    this.group.add(root);
    return active;
  }

  setCameraTracks(tracks: ReadonlyMap<string, MediaStreamTrack>) {
    this.cameraTracks = tracks;
    for (const reader of this.readers.values()) this.syncCamera(reader);
  }

  private syncCamera(reader: ActiveReader) {
    const material = reader.faceMaterial;
    const track = this.cameraTracks.get(reader.userId);
    if (!material || !reader.portrait || reader.video?.track === track) return;
    material.map = material.emissiveMap = reader.portrait;
    material.needsUpdate = true;
    reader.video?.dispose();
    reader.video = track ? new AvatarVideo(track) : undefined;
    this.onNeedsRender();
  }

  private applyMemberFace(reader: ActiveReader) {
    if (!reader.faceMaterial) return;
    const member = this.latestMembersById[reader.userId];
    const displayName = member?.profile.display_name ?? "Reader";
    const avatarUrl = member?.profile.avatar_url ?? null;
    const desiredKey = `${this.scopeKey}\0${reader.userId}\0${avatarUrl ?? ""}\0${displayName}`;
    if (reader.faceKey === desiredKey) return;

    reader.faceRelease?.();
    const handle = this.faceCache.acquire({
      scope: this.scopeKey,
      userId: reader.userId,
      displayName,
      avatarUrl,
      onTextureUpdated: () => this.onNeedsRender(),
    });
    reader.faceRelease = handle.release;
    reader.faceKey = desiredKey;
    reader.portrait = handle.texture;
    if (reader.video && reader.faceMaterial.map instanceof THREE.VideoTexture) return;
    reader.faceMaterial.map = handle.texture;
    reader.faceMaterial.emissiveMap = handle.texture;
    reader.faceMaterial.needsUpdate = true;
  }

  private isReaderWalking(reader: ActiveReader): boolean {
    if (this.reducedMotion || reader.state !== "browsing") return false;
    if (reader.walkWeight > 0.005) return true;
    if (!reader.pose) return false;
    const dx = reader.pose.x - reader.root.position.x;
    const dz = reader.pose.z - reader.root.position.z;
    return Math.hypot(dx, dz) > 0.002;
  }

  private applyPose(reader: ActiveReader, baseTime: number, walkWeight = 0) {
    reader.baseTime = baseTime;
    if (!reader.mixer || !reader.action) return;
    const w = reader.walkAction && !this.reducedMotion ? THREE.MathUtils.clamp(walkWeight, 0, 1) : 0;
    reader.action.enabled = true;
    reader.action.paused = true;
    reader.action.time = baseTime;
    reader.action.setEffectiveWeight(1 - w);
    if (reader.walkAction) {
      const wrapped = ((reader.walkPhase % WALK_DURATION_S) + WALK_DURATION_S) % WALK_DURATION_S;
      reader.walkAction.enabled = w > 0;
      reader.walkAction.paused = true;
      reader.walkAction.time = wrapped;
      reader.walkAction.setEffectiveWeight(w);
    }
    reader.mixer.update(0);
  }

  private setPoseTime(reader: ActiveReader, timeSeconds: number) {
    reader.walkWeight = 0;
    this.applyPose(reader, timeSeconds, 0);
  }

  private placeReaderImmediate(reader: ActiveReader, state: PresenceState, slot: number) {
    reader.poseArm(undefined, 0);
    reader.state = state;
    reader.slot = slot;
    reader.accentActive = false;
    reader.accentProgress = 0;

    if (state === "reading") {
      const seat = this.seatBySlot.get(slot);
      if (seat) {
        reader.root.position.set(seat.position[0], seat.position[1], seat.position[2]);
        reader.root.rotation.set(0, seat.facing_yaw, 0);
        if (reader.coatNode) {
          reader.model.position.y = seat.kind === "sofa" ? seat.hip_lift_y : seat.kind === "wingback" ? seat.hip_lift_y * 0.45 : 0;
        }
      }
      reader.root.visible = true;
      this.setPoseTime(reader, READ_REST_S);
    } else {
      const stand = this.standBySlot.get(slot);
      if (stand) {
        // Preserve validated >=0.90 m standing anchor separation while turning slightly in a
        // relaxed browsing stance so adjacent readers never crowd or overlap.
        reader.root.position.set(stand.position[0], stand.position[1], stand.position[2]);
        reader.root.rotation.set(0, standYaw(stand), 0);
      }
      if (reader.pose) {
        reader.root.position.set(reader.pose.x, floorY(reader.pose), reader.pose.z);
        reader.root.rotation.y = reader.pose.yaw;
      }
      reader.root.visible = !this.blocksFocusedBay(reader);
      reader.model.position.y = 0;
      this.setPoseTime(reader, BROWSE_REST_S);
    }
  }

  private applyReaderOpacity(reader: ActiveReader, opacity: number) {
    const clamped = Math.max(0.02, Math.min(1, opacity));
    if (Math.abs(reader.currentOpacity - clamped) < 0.005) return;
    reader.currentOpacity = clamped;
    const isTransparent = clamped < 0.99;
    for (const mat of reader.fadeMaterials) {
      mat.transparent = isTransparent;
      mat.depthWrite = !isTransparent;
      mat.opacity = clamped;
      mat.needsUpdate = true;
    }
    reader.contactShadow.visible = clamped > 0.25;
  }

  private reconcileRoster() {
    if (!this.template) return;

    const presentIds = new Set<string>();
    const nextOccupiedSeats = new Map<number, string>();

    // Resolve concurrent choices in stable member order on every client.
    const ordered = [...this.latestRoster].sort((a,b) =>
      Number(b.pose?.seat !== undefined) - Number(a.pose?.seat !== undefined) || (a.slot ?? Infinity) - (b.slot ?? Infinity));
    for (const member of ordered) {
      const seated = member.state === "reading" || member.pose?.seat !== undefined;
      const desired = member.pose?.seat ?? member.slot;
      const slot = seated && desired != null && nextOccupiedSeats.has(desired)
        ? this.manifest.seats.find(s => !nextOccupiedSeats.has(s.slot))?.slot ?? null
        : seated ? desired : member.slot;
      if (member.slot == null) continue;
      const entry: PresenceEntry = { ...member, slot, state: seated ? "reading" : "browsing" };
      // Legacy overflow members with slot === null stay in accessible people list without double seating.
      if (entry.slot === null || entry.slot === undefined || entry.slot < 0 || entry.slot >= (seated ? this.manifest.seats.length : this.manifest.stands.length)) {
        continue;
      }
      presentIds.add(entry.user_id);
      if (entry.state === "reading") {
        nextOccupiedSeats.set(entry.slot, entry.user_id);
      }

      const existing = this.readers.get(entry.user_id);
      if (!existing) {
        const created = this.createReaderClone(entry, entry.slot);
        if (created) {
          this.readers.set(entry.user_id, created);
          if (!seated && member.pose) {
            created.pose = member.pose;
            created.root.position.set(member.pose.x, floorY(member.pose), member.pose.z);
            created.root.rotation.y = member.pose.yaw;
          }
        }
      } else {
        existing.pose = seated ? undefined : member.pose;
        this.applyMemberFace(existing);
        const stateChanged = existing.state !== entry.state || existing.slot !== entry.slot;
        const alreadyTransitioningToTarget =
          existing.transition !== null &&
          existing.transition.targetState === entry.state &&
          existing.transition.targetSlot === entry.slot;
        if (!stateChanged && existing.transition && existing.transition.phase !== "in") {
          this.placeReaderImmediate(existing, entry.state, entry.slot);
          existing.transition = null;
          this.applyReaderOpacity(existing, 1);
        }
        if (stateChanged && !alreadyTransitioningToTarget) {
          if (this.reducedMotion) {
            existing.transition = null;
            this.applyReaderOpacity(existing, 1);
            this.placeReaderImmediate(existing, entry.state, entry.slot);
          } else {
            const destination = seated ? this.seatBySlot.get(entry.slot)?.position : undefined;
            const nearby = destination
              ? existing.root.position.distanceTo(new THREE.Vector3(...destination)) < 1.5
              : member.pose && Math.hypot(existing.root.position.x-member.pose.x, existing.root.position.z-member.pose.z) < 1.5;
            existing.transition = {
              phase: nearby && existing.state !== entry.state ? (seated ? "sit" : "stand") : "out",
              from: existing.root.position.clone(),
              yaw: existing.root.rotation.y,
              elapsed: 0,
              targetState: entry.state,
              targetSlot: entry.slot,
            };
          }
        }
      }
    }

    // Remove departed / offline users cleanly
    for (const [userId, reader] of this.readers) {
      if (!presentIds.has(userId)) {
        this.disposeReader(reader);
        this.readers.delete(userId);
      }
    }

    const changed = this.occupiedSeats.size !== nextOccupiedSeats.size ||
      [...nextOccupiedSeats.keys()].some(slot => !this.occupiedSeats.has(slot));
    this.occupiedSeats = nextOccupiedSeats;
    if (changed) {
      this.syncChairPositionsAndDeskProps();
      this.onFurnitureChange?.();
    }
    this.onNeedsRender();
  }

  move(userId: string, pose: RoomPose) {
    const reader = this.readers.get(userId);
    if (!reader) return;
    reader.pose = pose;
    if (
      userId === this.localBrowsingViewer &&
      pose.seat === undefined &&
      (this.localCameraPerspective === "first-person" || this.reducedMotion)
    ) {
      reader.root.rotation.y = pose.yaw;
    }
    reader.root.visible = !this.blocksFocusedBay(reader);
  }

  getCarriedBookRect(userId: string, camera: THREE.Camera, viewport: DOMRect) {
    const reader = this.readers.get(userId);
    if (!reader?.carriedBook?.parent) return null;
    return reader.carriedBook.coverRect(camera, viewport);
  }

  head(userId: string) {
    const reader = this.readers.get(userId);
    if (!reader?.root.visible) return null;
    return reader.root.position.clone().add(new THREE.Vector3(0, reader.state === "reading" ? 1.42 : 1.72, 0));
  }

  private applyPdfDivePose(reader: ActiveReader, t: number) {
    const e = THREE.MathUtils.smoothstep(t, 0, 1);
    if (reader.armsNode) {
      if (e > 0.001) {
        reader.armsNode.position.set(0, -0.14 * e, -0.24 * e);
        reader.armsNode.visible = e < 0.72;
      } else {
        reader.armsNode.position.set(0, 0, 0);
        reader.armsNode.visible = true;
      }
    }
    if (reader.openBookNode) {
      reader.openBookNode.visible = e < .999;
      const lap = !this.seatBySlot.get(reader.slot)?.desk_id;
      if (e > 0.001) {
        reader.openBookNode.position.set(
          reader.openBookRestPos.x,
          THREE.MathUtils.lerp(reader.openBookRestPos.y, lap ? .66 : 0.742, e),
          THREE.MathUtils.lerp(reader.openBookRestPos.z, lap ? .29 : 0.495, e),
        );
        reader.openBookNode.quaternion.copy(reader.openBookRestQuat).slerp(IDENTITY_QUAT, e);
        const flatScale = THREE.MathUtils.lerp(1, 1.18, e);
        reader.openBookNode.scale.set(flatScale, 1, flatScale);
      } else {
        reader.openBookNode.position.copy(reader.openBookRestPos);
        reader.openBookNode.quaternion.copy(reader.openBookRestQuat);
        reader.openBookNode.scale.set(1, 1, 1);
      }
    }
  }

  private syncChairPositionsAndDeskProps() {
    const hiddenProps = new Set<string>();

    for (const [slot, seat] of this.seatBySlot) {
      const isOccupied = this.occupiedSeats.has(slot);
      if (seat.kind === "windsor") {
        const chairInfo = this.chairNodes.get(seat.node_name);
        if (chairInfo) {
          const targetWorld = isOccupied
            ? new THREE.Vector3(
                seat.occupied_chair_position[0],
                seat.occupied_chair_position[1],
                seat.occupied_chair_position[2],
              )
            : chairInfo.restWorld;
          const localPos = targetWorld.clone().applyMatrix4(chairInfo.parentInv);
          chairInfo.node.position.copy(localPos);
        }
      }
      if (isOccupied) {
        for (const propName of seat.conflicting_props) {
          hiddenProps.add(propName);
        }
      }
    }

    for (const [propName, node] of this.propNodes) {
      node.visible = !hiddenProps.has(propName);
    }
  }

  /** Home/wide views use merged rest poses; close portraits keep the authored animation. */
  setView(camera: THREE.Camera, showLegs = false): boolean {
    let changed = false;
    const worldPosition = new THREE.Vector3();
    for (const reader of this.readers.values()) {
      reader.root.getWorldPosition(worldPosition);
      const firstPerson = this.firstPerson === reader.userId;
      const isLocalViewer = reader.userId === this.localBrowsingViewer;
      const thirdPersonLocal = isLocalViewer && !firstPerson && this.localCameraPerspective === "third-person";
      const ownAvatarHidden = isLocalViewer && !firstPerson && (
        this.localCameraPerspective === "first-person" || this.localAvatarOpacity < 0.08
      );
      if (reader.headNode) reader.headNode.visible = !firstPerson && !ownAvatarHidden;
      if (thirdPersonLocal && !reader.transition) {
        this.applyReaderOpacity(reader, this.localAvatarOpacity);
      } else if (isLocalViewer && !firstPerson && !reader.transition && reader.currentOpacity < 0.99) {
        this.applyReaderOpacity(reader, 1);
      }
      const carrying = Boolean(reader.pose?.carrying && reader.state === "browsing" && !ownAvatarHidden);
      if (carrying && reader.grip) {
        if (!reader.carriedBook) {
          reader.carriedBook = new CarriedBook();
          reader.carriedBook.position.set(-0.022, -0.09, 0.06);
          reader.carriedBook.rotation.set(0.25, Math.PI * 0.5, -0.15);
          reader.carriedBook.scale.setScalar(0.83);
        }
        const placement = this.catalog?.get(reader.pose?.book_id ?? "");
        if (placement !== reader.coverPlacement) {
          reader.coverPlacement = placement;
          reader.carriedBook.setCover(placement, this.onNeedsRender);
        }
        if (!reader.carriedBook.parent) reader.grip.add(reader.carriedBook);
      } else {
        reader.carriedBook?.removeFromParent();
      }
      if (!firstPerson && reader.pdfDive > 0) {
        reader.pdfDive = 0;
        this.applyPdfDivePose(reader, 0);
      }
      const walking = this.isReaderWalking(reader);
      const emoting = this.emoteAnimator.isEmoting(reader.userId);
      const distant = !firstPerson && !thirdPersonLocal && !carrying && !emoting && !reader.transition && !walking && (camera instanceof THREE.OrthographicCamera
        ? (camera.right - camera.left) / camera.zoom > 8
        : camera.position.distanceToSquared(worldPosition) > (reader.distant ? this.lodExitDistanceSq : this.lodEnterDistanceSq));
      if (distant && (!reader.distantPose || reader.distantState !== reader.state)) {
        if (reader.distantPose) reader.root.remove(reader.distantPose);
        reader.poseArm(undefined, 0);
        this.setPoseTime(reader, reader.state === "reading" ? READ_REST_S : BROWSE_REST_S);
        if (reader.headNode) reader.headNode.rotation.y = 0;
        reader.accentActive = false;
        reader.distantPose = this.poseCache.create(reader.model, reader.state, reader.faceMaterial);
        reader.distantState = reader.state;
        reader.root.add(reader.distantPose);
        changed = true;
      }
      if (reader.distant !== distant) changed = true;
      reader.distant = distant;
      // Keep the authored walk cycle and shoes. Hide the head, arms and book
      // that would obstruct the first-person lens and duplicate the hands.
      const legsOnly = showLegs && ownAvatarHidden && reader.state === "browsing";
      if (Boolean(reader.model.userData.legsOnly) !== legsOnly) {
        reader.model.userData.legsOnly = legsOnly;
        for (const node of (reader.model.getObjectByName("ShelfReader") ?? reader.model).children) {
          node.visible = !legsOnly || /^(Coat|Shoe|Thigh|Shin|Knee)/.test(node.name);
        }
      }
      reader.model.visible = !distant && (!ownAvatarHidden || legsOnly);
      if (reader.distantPose) {
        reader.distantPose.visible = distant && !ownAvatarHidden;
        reader.distantPose.position.copy(reader.model.position);
      }
    }
    return changed;
  }

  /**
   * Advances staggered hold-accent-hold acting and state fade transitions.
   * Returns true if visual state changed and a frame render is needed.
   */
  update(deltaSeconds: number, deskProgress?: number): boolean {
    if (this.readers.size === 0) return false;
    const dt = Math.min(0.1, Math.max(0, deltaSeconds));
    this.clockSeconds += dt;
    let dirty = false;

    for (const reader of this.readers.values()) {
      if (reader.video && reader.faceMaterial && reader.portrait &&
          reader.video.update(reader.faceMaterial, reader.portrait)) dirty = true;

      // 1. State transition fade-out -> move -> fade-in
      if (reader.transition) {
        dirty = true;
        reader.transition.elapsed += dt;
        const transition = reader.transition;
        if (transition.phase === "sit" || transition.phase === "stand") {
          const seat = this.seatBySlot.get(transition.targetSlot);
          const sitting = transition.phase === "sit";
          const t = THREE.MathUtils.smoothstep(transition.elapsed, 0, .42);
          const destination = sitting && seat ? new THREE.Vector3(...seat.position)
            : reader.pose ? new THREE.Vector3(reader.pose.x,floorY(reader.pose),reader.pose.z) : transition.from!;
          const yaw = (sitting ? seat?.facing_yaw : reader.pose?.yaw) ?? transition.yaw!;
          const angle = yaw - transition.yaw!;
          reader.root.position.lerpVectors(transition.from!,destination,t);
          reader.root.rotation.y = transition.yaw! + Math.atan2(Math.sin(angle),Math.cos(angle))*t;
          // The authored clip bridges standing rest (45) and seated rest (60).
          if (sitting && reader.walkWeight > 0) {
            reader.walkWeight *= Math.exp(-18 * dt);
            if (reader.walkWeight < 0.005) reader.walkWeight = 0;
          } else {
            reader.walkWeight = 0;
          }
          this.applyPose(reader, THREE.MathUtils.lerp(BROWSE_END_S, READ_REST_S, sitting ? t : 1 - t), reader.walkWeight);
          if (t === 1) {
            this.placeReaderImmediate(reader,transition.targetState,transition.targetSlot);
            reader.transition = null;
          }
          continue;
        }
        const frac = Math.min(1, reader.transition.elapsed / TRANSITION_HALF_S);
        if (reader.transition.phase === "out") {
          this.applyReaderOpacity(reader, 1 - frac);
          if (frac >= 1) {
            this.placeReaderImmediate(reader, reader.transition.targetState, reader.transition.targetSlot);
            reader.transition = {
              phase: "in",
              elapsed: 0,
              targetState: reader.transition.targetState,
              targetSlot: reader.transition.targetSlot,
            };
          }
        } else {
          this.applyReaderOpacity(reader, frac);
          if (frac >= 1) {
            this.applyReaderOpacity(reader, 1);
            reader.transition = null;
          }
        }
        continue;
      }

      if (reader.pose && reader.state === "browsing") {
        const { x, z, yaw } = reader.pose;
        const root = reader.root;
        const target = new THREE.Vector3(x, floorY(reader.pose), z);
        const d = root.position.distanceTo(target);
        const angle = Math.atan2(Math.sin(yaw - root.rotation.y), Math.cos(yaw - root.rotation.y));
        const moving = d > 0.001;
        if (moving || Math.abs(angle) > 0.001 || reader.walkWeight > 0.001 || reader.model.position.y !== 0) {
          let step = 0;
          if (d > 0.0001) {
            // The local walk has already integrated speed and collision this frame.
            // Only network poses need interpolation between samples.
            step = reader.userId === this.localBrowsingViewer ? d : Math.min(d, dt * WALK_SPEED_MPS);
            if (d > 4 || d <= step || this.reducedMotion) root.position.copy(target);
            else root.position.lerp(target, step / d);
          }
          root.rotation.y += angle * (this.reducedMotion ? 1 : 1 - Math.exp(-15 * dt));

          if (this.reducedMotion) {
            reader.walkWeight = 0;
            reader.model.position.y = 0;
            if (reader.distantPose) reader.distantPose.position.y = 0;
            this.applyPose(reader, BROWSE_REST_S, 0);
          } else {
            const velocity = dt > 0 ? step / dt : 0;
            const targetWeight = moving ? THREE.MathUtils.clamp(velocity / (WALK_SPEED_MPS * 0.72), 0.35, 1) : 0;
            const blendRate = targetWeight > reader.walkWeight ? 14 : 11;
            reader.walkWeight += (targetWeight - reader.walkWeight) * (1 - Math.exp(-blendRate * dt));
            if (!moving && reader.walkWeight < 0.004) reader.walkWeight = 0;

            if (step > 0 && d <= 4) {
              reader.stride += step * 8;
              reader.walkPhase = (reader.walkPhase + (step / STRIDE_LENGTH_M) * WALK_DURATION_S) % WALK_DURATION_S;
            }
            reader.model.position.y = 0;
            if (reader.distantPose) reader.distantPose.position.y = 0;
            reader.poseArm(undefined, 0);
            this.applyPose(reader, BROWSE_REST_S, reader.walkWeight);
          }
          dirty = true;
        }
        continue;
      }

      if (this.firstPerson === reader.userId && reader.state === "reading") {
        const wantDive = this.pdfReading ? 1 : 0;
        if (Math.abs(reader.pdfDive - wantDive) > 0.001) {
          if (this.reducedMotion) {
            reader.pdfDive = wantDive;
          } else if (this.pdfReading && deskProgress !== undefined) {
            reader.pdfDive = Math.min(1, deskProgress * 1.2);
          } else {
            const rate = wantDive > reader.pdfDive ? 2.0 : 2.8;
            reader.pdfDive =
              wantDive > reader.pdfDive
                ? Math.min(1, reader.pdfDive + dt * rate)
                : Math.max(0, reader.pdfDive - dt * rate);
          }
          reader.accentActive = false;
          this.setPoseTime(reader, READ_REST_S);
          this.applyPdfDivePose(reader, reader.pdfDive);
          dirty = true;
        } else if (reader.pdfDive > 0.001) {
          this.applyPdfDivePose(reader, reader.pdfDive);
        }
        if (reader.pdfDive > 0.001) continue;
      }

      if (this.reducedMotion || reader.distant || !reader.root.visible) continue;
      if (this.emoteAnimator.isEmoting(reader.userId)) continue;

      // 2. Hold -> occasional accent -> hold (no continuous bobbing!)
      if (!reader.accentActive) {
        if (this.clockSeconds >= reader.nextAccentAt) {
          reader.accentActive = true;
          reader.accentProgress = 0;
          dirty = true;
        }
        continue;
      }

      dirty = true;
      if (reader.state === "reading") {
        // Play frames 60..104.5 (1.48s) gentle downward glance at open book, clamped strictly to seated range
        const duration = READ_END_S - READ_REST_S;
        reader.accentProgress += dt;
        const t = Math.min(duration, reader.accentProgress);
        this.setPoseTime(reader, READ_REST_S + t);
        if (reader.accentProgress >= duration) {
          reader.accentActive = false;
          this.setPoseTime(reader, READ_REST_S);
          const stagger = 9 + ((stableHash(reader.userId + String(Math.floor(this.clockSeconds))) % 800) / 100);
          reader.nextAccentAt = this.clockSeconds + stagger;
        }
      } else {
        // Browsing: if facing a bay with real books, play reach (frames 0..45);
        // if facing an empty bay, play a restrained searching head turn instead of grabbing thin air!
        const target = this.targets.get(reader.slot);
        if (target) {
          const duration = BROWSE_END_S - BROWSE_REST_S;
          reader.accentProgress += dt;
          const t = Math.min(duration, reader.accentProgress);
          this.setPoseTime(reader, BROWSE_REST_S + t);
          reader.poseArm(target, t);
          if (reader.accentProgress >= duration) {
            reader.accentActive = false;
            reader.poseArm(undefined, 0);
            this.setPoseTime(reader, BROWSE_REST_S);
            const stagger = 7 + ((stableHash(reader.userId + String(Math.floor(this.clockSeconds))) % 900) / 100);
            reader.nextAccentAt = this.clockSeconds + stagger;
          }
        } else {
          // Curious searching glance across empty shelves (1.6s eased turn and return)
          const duration = 1.6;
          reader.accentProgress += dt;
          const u = Math.min(1, reader.accentProgress / duration);
          const yawOffset = Math.sin(u * Math.PI * 2) * 0.22;
          if (reader.headNode) {
            reader.headNode.rotation.y = yawOffset;
          }
          if (reader.accentProgress >= duration) {
            reader.accentActive = false;
            if (reader.headNode) reader.headNode.rotation.y = 0;
            const stagger = 8 + ((stableHash(reader.userId + String(Math.floor(this.clockSeconds))) % 800) / 100);
            reader.nextAccentAt = this.clockSeconds + stagger;
          }
        }
      }
    }

    if (this.emoteAnimator.update(dt, (id) => this.readers.get(id))) {
      dirty = true;
    }

    return dirty;
  }

  private disposeReader(reader: ActiveReader) {
    this.emoteAnimator.removeReader(reader.userId, reader);
    this.group.remove(reader.root);
    reader.mixer?.stopAllAction();
    reader.video?.dispose();
    reader.faceRelease?.();
    reader.carriedBook?.dispose();
    for (const mat of reader.fadeMaterials) {
      mat.dispose();
    }
  }

  private clearAllReaders() {
    for (const reader of this.readers.values()) {
      this.disposeReader(reader);
    }
    this.readers.clear();
    if (this.occupiedSeats.size) {
      this.occupiedSeats.clear();
      this.syncChairPositionsAndDeskProps();
      if (!this.disposed) this.onFurnitureChange?.();
    }
  }

  dispose() {
    this.disposed = true;
    this.clearAllReaders();
    this.emoteAnimator.dispose();
    this.faceCache.invalidateAll();
    this.poseCache.dispose();
    this.shadowGeo.dispose();
    this.shadowTex.dispose();
    this.shadowMat.dispose();
  }
}
