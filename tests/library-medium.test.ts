// @vitest-environment node
import { CarriedBook } from "@/features/library/carriedBook";
import { roomLoader } from "@/features/library/roomLoader";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { LibraryBookRenderer } from "@/features/library/bookRenderer";
import { LibraryReaderManager } from "@/features/library/readerManager";
import { LibrarySceneController, roomPixelRatio } from "@/features/library/sceneController";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import { firstVisibleHit, roomOcclusionDistance } from "@/features/library/picking";

const manifest = validateRoomManifest(JSON.parse(readFileSync("public/library/manifest.json", "utf8")));
const card = { id: "book", title: "Before", author: "Author", cover: null, version: "1", readers: [] };
beforeEach(() => {
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1 }));
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
});
afterEach(() => vi.unstubAllGlobals());

it("refreshes edited label metadata and colors in the shared spine atlas and releases slots when cleared", () => {
  const renderer = new LibraryBookRenderer();
  const p = buildLibraryCatalogLayout([card], manifest).placements[0]!;
  renderer.setPlacements([p], null);
  renderer.setHighlightState({ hoveredBookId: null, focusedBookId: null, focusedBayId: p.address.bayId });
  expect(renderer.hasSpineLabel("book")).toBe(true);
  expect(renderer.spineLabelCount).toBe(1);
  let rev = renderer.spineAtlasRevision;
  for (const edit of [{ card: { ...card, title: "After" } }, { card: { ...card, title: "After", author: "New Author" } }, { cloth: "#ff0000", ink: "#00ff00", foil: "#0000ff" }]) {
    Object.assign(p, edit);
    renderer.setPlacements([p], null);
    expect(renderer.spineAtlasRevision).toBeGreaterThan(rev);
    rev = renderer.spineAtlasRevision;
  }
  renderer.setPlacements([p], null);
  expect(renderer.spineAtlasRevision).toBe(rev);
  renderer.setPlacements([], null);
  expect(renderer.spineLabelCount).toBe(0);
  expect(renderer.spineAtlasMesh.visible).toBe(false);
  const texDispose = vi.spyOn(renderer["spineAtlasTexture"], "dispose");
  renderer.dispose();
  expect(texDispose).toHaveBeenCalledOnce();
});

function mesh(z: number) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.2), new THREE.MeshBasicMaterial());
  m.position.z = z;
  m.updateMatrixWorld(true);
  return m;
}

it("excludes hidden ancestors and checks rendered room occlusion", () => {
  const reader = mesh(0);
  const group = new THREE.Group(); group.add(reader); group.visible = false;
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
  expect(ray.intersectObject(group, true).length).toBeGreaterThan(0);
  expect(firstVisibleHit(ray.intersectObject(group, true))).toBeNull();
  group.visible = true;
  const room = new THREE.Group(); room.add(mesh(1));
  expect(firstVisibleHit(ray.intersectObject(group, true), roomOcclusionDistance(ray, room))).toBeNull();
  room.visible = false;
  expect(firstVisibleHit(ray.intersectObject(group, true), roomOcclusionDistance(ray, room))?.object).toBe(reader);
});

it("uses the same visibility and depth checks for book hover and reader/book clicks", () => {
  const controller = Object.create(LibrarySceneController.prototype) as LibrarySceneController;
  const books = new LibraryBookRenderer();
  const p = buildLibraryCatalogLayout([card], manifest).placements[0]!;
  p.center = [0, 0, 0]; p.yaw = 0; p.thickness = 1; p.height = 1; p.depth = 0.2;
  books.setPlacements([p], null);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const reader = mesh(1); reader.userData.readerUserId = "friend";
  const readerRoot = new THREE.Group(); readerRoot.add(reader);
  const manager = {
    group: readerRoot,
    getUserIdFromHit: () => "friend",
    pick: (ray: THREE.Raycaster) => firstVisibleHit(ray.intersectObject(readerRoot, true)),
  };
  const room = new THREE.Group();
  const callbacks = { onSelectBook: vi.fn(), onSelectReader: vi.fn(), onHoverBook: vi.fn(), onSelectBay: vi.fn() };
  Object.assign(controller, {
    renderer: { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), style: {} } },
    callbacks, bookRenderer: books, readerManager: manager, roomRoot: room,
    whiteboard: { group: new THREE.Group() },
    activeCamera: camera, raycaster: new THREE.Raycaster(), pointerNdc: new THREE.Vector2(),
    focusedBayId: p.address.bayId, hoveredBookId: null, focusedBookId: null, activePointerId: null,
    fingers: new Map(), pickVolumesGroup: new THREE.Group(),
  });
  controller["getBookScreenRect"] = () => null;
  const event = { clientX: 50, clientY: 50, pointerType: "mouse" } as PointerEvent;
  controller["handleTap"](event);
  expect(callbacks.onSelectReader).toHaveBeenCalledWith("friend");
  expect(controller["pickVisibleBook"]()).toBeNull();
  readerRoot.visible = false;
  controller["handleTap"](event);
  expect(callbacks.onSelectBook).toHaveBeenCalledWith("book", null);
  controller["handlePointerMove"](event);
  expect(callbacks.onHoverBook).toHaveBeenLastCalledWith("book");
  room.add(mesh(2));
  callbacks.onSelectBook.mockClear(); callbacks.onSelectReader.mockClear();
  controller["handleTap"](event);
  controller["handlePointerMove"](event);
  expect(callbacks.onSelectBook).not.toHaveBeenCalled();
  expect(callbacks.onSelectReader).not.toHaveBeenCalled();
  expect(callbacks.onHoverBook).toHaveBeenLastCalledWith(null);
  const proxy = mesh(1); proxy.userData = { pickKind: "bay", bayId: "rear_bay_1" };
  (proxy.material as THREE.Material).visible = false;
  controller["pickVolumesGroup"].add(proxy);
  controller["focusBay"] = vi.fn();
  controller["handleTap"](event);
  expect(callbacks.onSelectBay).not.toHaveBeenCalled();
  room.visible = false; books.group.visible = false;
  controller["handleTap"](event);
  expect(callbacks.onSelectBay).toHaveBeenCalledWith("rear_bay_1");
  books.dispose();
});

describe("real reader GLB distance detail", () => {
  it("renders twenty distant readers with merged posed bodies, unique faces, and pickable identities", async () => {
    const data = readFileSync("public/library/reader.glb");
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, "");
    const roomData = readFileSync("public/library/room.glb");
    const room = await roomLoader().parseAsync(Uint8Array.from(roomData).buffer, "");
    const manager = new LibraryReaderManager({ manifest, roomRoot: room.scene, onNeedsRender: vi.fn() });
    manager["template"] = { scene: gltf.scene, clip: gltf.animations[0]! };
    manager.syncPresence({ scopeKey: "test", roster: Array.from({ length: 20 }, (_, slot) => ({ user_id: `member-${slot}`, slot, state: slot < 10 ? "reading" as const : "browsing" as const })), membersById: {} });
    let fullMeshes = 0; manager.group.traverse((n) => { if (n instanceof THREE.Mesh) fullMeshes++; });
    const wide = new THREE.OrthographicCamera(-9, 9, 6, -6);
    expect(manager.setView(wide)).toBe(true);
    let distantMeshes = 0; manager.group.traverseVisible((n) => { if (n instanceof THREE.Mesh) distantMeshes++; });
    expect(distantMeshes).toBeLessThanOrEqual(60);
    // The batched model also reduces the full-detail baseline to 21 meshes
    // per person. Cap both counts so either kind of regression fails here.
    expect(fullMeshes).toBeLessThanOrEqual(20 * 21);
    expect(distantMeshes).toBeLessThanOrEqual(fullMeshes / 7);
    const materials = new Set<THREE.Material>();
    for (const reader of manager["readers"].values()) {
      const group = reader.distantPose!;
      expect(group.children).toHaveLength(2);
      const body = group.children[0] as THREE.Mesh;
      expect(Object.keys(body.geometry.morphAttributes)).toHaveLength(0);
      const face = group.children[1] as THREE.Mesh;
      expect(face.material).toBe(reader.faceMaterial);
      materials.add(face.material as THREE.Material);
      expect(manager.getUserIdFromHit(body)).toBe(reader.userId);
      // Bounds prove animated morph limbs were baked in seated/standing rest pose.
      reader.root.updateWorldMatrix(true, true);
      const fullBounds = new THREE.Box3().setFromObject(reader.model, true);
      const lodBounds = new THREE.Box3().setFromObject(group, true);
      expect(fullBounds.min.distanceTo(lodBounds.min)).toBeLessThan(0.002);
      expect(fullBounds.max.distanceTo(lodBounds.max)).toBeLessThan(0.002);
    }
    expect(materials.size).toBe(20);
    expect(manager.update(0.1)).toBe(false);
    const first = manager["readers"].get("member-0")!;
    const near = new THREE.PerspectiveCamera(); near.position.copy(first.root.position).add(new THREE.Vector3(0, 1, 2));
    expect(manager.setView(near)).toBe(true);
    expect(first.model.visible).toBe(true);
    expect(first.distantPose!.visible).toBe(false);
    first.root.visible = false;
    expect(manager.getUserIdFromHit(first.model.children[0]!)).toBeNull();
    manager.dispose();
  });
});

it("limits walking buffers while preserving ordinary displays and sharper shelf views", () => {
  expect(roomPixelRatio(960, 640, 1, true)).toBe(1);
  expect(roomPixelRatio(390, 844, 3, false)).toBe(1.5);
  expect(roomPixelRatio(390, 844, 3, true, "medium", 4)).toBe(1);
  expect(roomPixelRatio(390, 844, 3, false, "medium", 4)).toBe(1.5);
  expect(roomPixelRatio(390, 844, 3, true, "medium", 8)).toBe(1.5);
  const moving = roomPixelRatio(2560, 1440, 2, true);
  expect(2560 * 1440 * moving ** 2).toBeCloseTo(1_000_000);
  expect(roomPixelRatio(2560, 1440, 2, false)).toBeGreaterThan(moving);
});

it("invalidates cached chair shadows on sit and stand, once for each change", async () => {
  const room = await roomLoader().parseAsync(Uint8Array.from(readFileSync("public/library/room.glb")).buffer, "");
  const avatar = await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync("public/library/reader.glb")).buffer, "");
  const onFurnitureChange = vi.fn();
  const manager = new LibraryReaderManager({ manifest, roomRoot: room.scene, onNeedsRender: vi.fn(), onFurnitureChange });
  manager["template"] = { scene: avatar.scene, clip: avatar.animations[0]! };
  const sit = { user_id: "a", slot: 0, state: "reading" as const };
  for (const roster of [[sit], [sit], [], []]) {
    manager.syncPresence({ scopeKey: "a", roster, membersById: {} });
  }
  expect(onFurnitureChange).toHaveBeenCalledTimes(2);
  manager.dispose();
});

it("places a full room of readers at distinct seats and stands across both floors", async () => {
  const room = await roomLoader().parseAsync(Uint8Array.from(readFileSync("public/library/room.glb")).buffer, "");
  const avatar = await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync("public/library/reader.glb")).buffer, "");
  const manager = new LibraryReaderManager({ manifest, roomRoot: room.scene, onNeedsRender: vi.fn() });
  manager["template"] = { scene: avatar.scene, clip: avatar.animations[0]! };
  manager.setReducedMotion(true);
  try {
    for (const state of ["reading", "browsing"] as const) {
      const anchors = state === "reading" ? manifest.seats : manifest.stands;
      const roster = anchors.map(({ slot }) => ({ user_id: `reader-${slot}`, slot, state }));
      manager.syncPresence({ scopeKey: "full", roster, membersById: {} });
      expect(manager["readers"].size).toBe(36);
      const positions = new Set<string>();
      for (const { slot, position } of anchors) {
        const root = manager["readers"].get(`reader-${slot}`)!.root;
        expect(root.position.toArray()).toEqual(position);
        positions.add(root.position.toArray().join(","));
      }
      expect(positions.size).toBe(36);
    }
  } finally {
    manager.dispose();
  }
});

it("anchors pinch zoom on the touched book, recovers from a third finger and never taps on release", () => {
  const controller = Object.create(LibrarySceneController.prototype) as LibrarySceneController;
  const camera = new THREE.PerspectiveCamera(45, .5);
  const handleTap = vi.fn();
  Object.assign(controller, {
    renderer: { domElement: { getBoundingClientRect: () => ({ left: 10, top: 50, width: 400, height: 800 }) } },
    container: { clientWidth: 400, clientHeight: 800 },
    focusedBayId: "bay", bottomInsetPx: 200, rightInsetPx: 0, currentFov: 45,
    activeCamera: camera, carryCamera: new THREE.PerspectiveCamera(), handleTap,
    fingers: new Map(), zoomOffset: new THREE.Vector2(),
  });
  controller["updateCameraProjection"]();
  const finger = (pointerId: number, clientX: number) =>
    ({ pointerType: "touch", button: 0, pointerId, clientX, clientY: 310 } as PointerEvent);
  const target = new THREE.Vector3(-.5, .35, 0).unproject(camera);
  controller["handlePointerDown"](finger(1, 80));
  controller["handlePointerDown"](finger(2, 140));
  controller["handlePointerDown"](finger(3, 170));
  controller["handlePointerCancel"](finger(3, 170));
  controller["handlePointerMove"](finger(1, 50));
  controller["handlePointerMove"](finger(2, 170));
  expect(camera.zoom).toBeCloseTo(2);
  expect(target.clone().project(camera).x).toBeCloseTo(-.5);
  expect(target.clone().project(camera).y).toBeCloseTo(.35);
  controller["handlePointerMove"](finger(2, 350));
  expect(camera.zoom).toBe(2.5);
  controller["handlePointerMove"](finger(2, 60));
  expect(camera.zoom).toBe(1);
  expect(target.project(camera).x).toBeCloseTo(-.5);
  controller["handlePointerUp"](finger(2, 60));
  controller["handlePointerUp"](finger(1, 50));
  expect(handleTap).not.toHaveBeenCalled();
  controller["handlePointerDown"](finger(4, 90));
  controller["handlePointerUp"](finger(4, 90));
  expect(handleTap).toHaveBeenCalledOnce();
});

it("uses the last held cover position when sitting hides the walking camera", () => {
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.05, 4);
  const viewport = { left: 0, top: 48, width: 1280, height: 720 } as DOMRect;
  const held = new CarriedBook(true);
  held.setCover(buildLibraryCatalogLayout([card], manifest).placements[0]!, () => {});
  expect(held.coverRect(camera, viewport)).toBeNull();
  held.placeInView(camera.aspect, -0.21);
  const walking = held.coverRect(camera, viewport);
  expect(walking?.width).toBeGreaterThan(0);
  expect(walking?.left).toBeGreaterThan(viewport.width / 2);
  held.visible = false;
  expect(held.coverRect(camera, viewport)).toEqual(walking);
  held.setCover(undefined, () => {});
  expect(held.coverRect(camera, viewport)).toBeNull();
  held.dispose();
});

it("shows local avatar with head in third-person, hides in first-person, and excludes self from picking", async () => {
  const readerGlb = await new GLTFLoader().parseAsync(Uint8Array.from(readFileSync("public/library/reader.glb")).buffer, "");
  const roomGlb = await roomLoader().parseAsync(Uint8Array.from(readFileSync("public/library/room.glb")).buffer, "");
  const manager = new LibraryReaderManager({ manifest, roomRoot: roomGlb.scene, onNeedsRender: vi.fn() });
  manager["template"] = { scene: readerGlb.scene, clip: readerGlb.animations[0]! };
  try {
    manager.syncPresence({
      scopeKey: "tp-test",
      roster: [
        { user_id: "me", slot: 0, state: "browsing", pose: { x: 5, z: 5, yaw: 0, zone: "desks" } },
        { user_id: "friend", slot: 1, state: "browsing", pose: { x: 5, z: 3, yaw: 0, zone: "desks" } },
      ],
      membersById: {},
    });
    manager.localBrowsingViewer = "me";
    manager.localCameraPerspective = "third-person";
    manager.localAvatarOpacity = 1;

    const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.06, 100);
    cam.position.set(5, 2.0, 7.5);
    cam.lookAt(5, 1.3, 5);
    cam.updateMatrixWorld(true);

    manager.setView(cam, false);
    const me = manager["readers"].get("me")!;
    expect(me.model.visible).toBe(true);
    expect(me.headNode?.visible).toBe(true);
    expect(me.distant).toBe(false);

    // Ray through local avatar toward friend excludes "me" when excludeUserId is passed
    const ray = new THREE.Raycaster(new THREE.Vector3(5, 1.0, 7.5), new THREE.Vector3(0, 0, -1));
    const hitWithoutExclude = manager.pick(ray);
    expect(manager.getUserIdFromHit(hitWithoutExclude?.object ?? null)).toBe("me");
    const hitExcludingSelf = manager.pick(ray, "me");
    expect(manager.getUserIdFromHit(hitExcludingSelf?.object ?? null)).toBe("friend");

    // Switching to first-person hides local avatar & head
    manager.localCameraPerspective = "first-person";
    manager.setView(cam, false);
    expect(me.model.visible).toBe(false);
    expect(me.headNode?.visible).toBe(false);
  } finally {
    manager.dispose();
  }
});
