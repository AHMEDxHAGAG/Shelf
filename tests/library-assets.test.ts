// @vitest-environment node
import { roomLoader } from "@/features/library/roomLoader";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import { bindReach, reachTarget, standYaw } from "@/features/library/readerReach";
import { LibraryEmoteAnimator } from "@/features/library/emoteAnimator";
import { ReaderPoseCache } from "@/features/library/readerLod";
import { LibraryReaderManager } from "@/features/library/readerManager";

const manifest = validateRoomManifest(JSON.parse(readFileSync("public/library/manifest.json", "utf8")));
async function load(name: string) {
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1 }));
  const data = readFileSync("public/library/" + name + ".glb");
  return (name === "room" ? roomLoader() : new GLTFLoader()).parseAsync(Uint8Array.from(data).buffer, "");
}
afterEach(() => vi.unstubAllGlobals());

it("resolves every movable chair and prop after GLTFLoader sanitizes names", async () => {
  const { scene } = await load("room");
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  const manager = new LibraryReaderManager({
    manifest,
    roomRoot: scene.clone(true),
    onNeedsRender: vi.fn(),
  });
  expect(manager["chairNodes"].size).toBe(24);
  expect(manager["propNodes"].size).toBe(5);
  manager.dispose();
});

it("batches rigid costume details and preserves their colors in distant poses (#258)", async () => {
  const { scene } = await load("reader");
  const meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  scene.traverse((node) => {
    if (node instanceof THREE.Mesh) meshes.push(node);
  });
  // Original export cost 38 draws. Count every material group as a separate draw.
  expect(meshes.reduce((sum, mesh) => sum + (mesh.geometry.groups.length || 1), 0)).toBeLessThanOrEqual(22);
  const indices = meshes.reduce((sum, { geometry }) =>
    sum + (geometry.index?.count ?? geometry.getAttribute("position").count), 0);
  expect(indices).toBe(9304 * 3);
  for (const parent of ["Coat", "Shoe", "Shoe.001", "OpenBook"]) {
    const batch = meshes.find((mesh) => mesh.parent?.userData.name === parent)!;
    expect(batch.material.vertexColors).toBe(true);
    expect(batch.material.metalnessMap).toBeTruthy();
    const uv = batch.geometry.getAttribute("uv");
    expect(new Set(Array.from({ length: uv.count }, (_, i) => uv.getX(i)))).toEqual(new Set([0.25, 0.75]));
  }

  const cache = new ReaderPoseCache();
  const face = scene.getObjectByName("Face") as THREE.Mesh;
  const pose = cache.create(scene, "browse", face.material as THREE.Material);
  const body = pose.children[0] as THREE.Mesh;
  const colors = body.geometry.getAttribute("color");
  // Brass appears only in the rigid batches. Losing their colors turns it white.
  const sample = new THREE.Color();
  let foundBrass = false;
  for (let i = 0; i < colors.count; i++) {
    sample.fromBufferAttribute(colors, i);
    if (sample.getHex() === 0xf1b854) {
      foundBrass = true;
      break;
    }
  }
  expect(foundBrass).toBe(true);
  cache.dispose();
});

it("maps upright portraits to both sides of the thin reader head", async () => {
  const { scene } = await load("reader");
  const face = scene.getObjectByName("Face") as THREE.Mesh;
  const position = face.geometry.getAttribute("position");
  const uv = face.geometry.getAttribute("uv");
  const sides = new Set<number>();
  for (let i = 0; i < position.count; i++) {
    const side = Math.sign(position.getZ(i));
    sides.add(side);
    expect(uv.getX(i)).toBeCloseTo(0.5 + side * position.getX(i) / 0.44);
    expect(uv.getY(i)).toBeCloseTo(0.5 - position.getY(i) / 0.44);
  }
  expect(sides).toEqual(new Set([-1, 1]));
  face.geometry.computeBoundingBox();
  expect(face.geometry.boundingBox!.getSize(new THREE.Vector3()).z).toBeLessThan(0.020);
});

it("places a mitten against a real binding in every bay, even with one book", async () => {
  const { scene, animations } = await load("reader");
  const pose = bindReach(scene);
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(animations[0]!).play();
  mixer.setTime(24 / 30);
  const books = Array.from({ length: 1780 }, (_, i) => ({
    id: String(i),
    title: "Book",
    author: "Author",
    cover: null,
    version: "1",
    readers: [],
  }));
  const layout = buildLibraryCatalogLayout(books, manifest);
  const reached = new Set<string>();
  for (const stand of manifest.stands) {
    const first = layout.placements.find((p) => p.address.bayId === stand.bay_id)!;
    expect(reachTarget(stand, [])).toBeNull();
    const target = reachTarget(stand, [first]);
    if (stand.id.startsWith("stand_garden_")) {
      // The promenade is a waiting area. Distant readers must not stretch to a shelf.
      expect(target, stand.id).toBeNull();
      continue;
    }
    expect(target, stand.bay_id).not.toBeNull();
    reached.add(stand.bay_id);
    pose(target!, 24 / 30);
    scene.position.fromArray(stand.position);
    scene.rotation.y = standYaw(stand);
    scene.updateMatrixWorld(true);
    const glove = scene.getObjectByName("Mitten")!;
    const center = glove.getWorldPosition(new THREE.Vector3());
    const spine = new THREE.Vector3()
      .fromArray(first.center)
      .addScaledVector(new THREE.Vector3().fromArray(first.frontNormal), first.depth / 2);
    expect(center.y).toBeGreaterThan(first.baseCenter[1]);
    expect(center.y).toBeLessThan(first.baseCenter[1] + first.height);
    spine.y = center.y;
    expect(center.distanceTo(spine)).toBeCloseTo(0.056, 3);
  }
  expect(reached).toEqual(new Set(manifest.bays.map(b => b.id)));
});

it("lays the open book on the desk, withdraws both arms and restores the reading pose", async () => {
  const [{ scene: roomScene }, { scene: readerScene, animations }] = await Promise.all([load("room"), load("reader")]);
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  const manager = new LibraryReaderManager({
    manifest,
    roomRoot: roomScene.clone(true),
    onNeedsRender: vi.fn(),
  });
  (manager as unknown as { template: { scene: THREE.Group; clip: THREE.AnimationClip | null } }).template = {
    scene: readerScene,
    clip: animations[0] ?? null,
  };
  manager.syncPresence({
    scopeKey: "s1",
    roster: [{ user_id: "me", state: "reading", slot: 0 }],
    membersById: {},
  });
  manager.firstPerson = "me";
  const camera = new THREE.PerspectiveCamera(58, 1.5, 0.1, 100);
  camera.position.set(4.5, 1.3, 3.0);
  camera.updateMatrixWorld();

  const activeReader = (manager as unknown as { readers: Map<string, { openBookNode: THREE.Object3D | null; headNode: THREE.Object3D | null }> }).readers.get("me")!;
  expect(activeReader.openBookNode).not.toBeNull();

  manager.pdfReading = false;
  manager.setView(camera);
  expect(activeReader.headNode?.visible).toBe(false);
  expect(activeReader.openBookNode?.visible).toBe(true);

  const book = activeReader.openBookNode!;
  const held = book.position.clone();
  const arms = manager.group.getObjectByName("ReaderArms")!;
  manager.pdfReading = true;
  manager.setView(camera);
  manager.update(0.1);
  expect(book.position.y).toBeLessThan(held.y);
  expect(book.position.y).toBeGreaterThan(0.742);
  // A dropped frame can take the camera straight to the end of the move.
  manager.update(0.016, 1);
  expect(book.visible).toBe(false);
  expect(book.position.y).toBeCloseTo(0.742);
  expect(book.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);
  expect(arms.visible).toBe(false);

  manager.pdfReading = false;
  manager.setView(camera);
  for (let i = 0; i < 5; i++) manager.update(0.1);
  expect(arms.visible).toBe(true);
  expect(book.visible).toBe(true);
  expect(book.position.distanceTo(held)).toBeCloseTo(0);
  manager.dispose();
});

it("blends the authored Blender walk cycle on velocity, overrides distant LOD while walking, and blends back to rest (#202)", async () => {
  const [{ scene: roomScene }, { scene: readerScene, animations }] = await Promise.all([load("room"), load("reader")]);
  // Verify reader.glb exports the full 0..144 timeline including the 120..144 walk cycle.
  expect(animations[0]!.duration).toBeGreaterThanOrEqual(143.5 / 30);

  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  const manager = new LibraryReaderManager({
    manifest,
    roomRoot: roomScene.clone(true),
    onNeedsRender: vi.fn(),
  });
  (manager as unknown as { template: { scene: THREE.Group; clip: THREE.AnimationClip | null } }).template = {
    scene: readerScene,
    clip: animations[0] ?? null,
  };
  manager.syncPresence({
    scopeKey: "s1",
    roster: [{ user_id: "walker", state: "browsing", slot: 0, pose: { x: 4.0, z: 5.0, yaw: 0, zone: "stacks" } }],
    membersById: {},
  });

  // Wide isometric overview camera (width > 8) normally swaps idle readers to static distantPose.
  const overviewCamera = new THREE.OrthographicCamera(-9, 9, 5, -5, 0.1, 100);
  overviewCamera.position.set(19, 17, 21);
  overviewCamera.lookAt(5, 0, 2);
  overviewCamera.updateMatrixWorld();

  type InspectReader = {
    model: THREE.Group;
    distant: boolean;
    walkWeight: number;
    walkAction: THREE.AnimationAction | null;
  };
  const reader = (manager as unknown as { readers: Map<string, InspectReader> }).readers.get("walker")!;
  expect(reader.walkAction).not.toBeNull();

  // At rest in overview: uses static distantPose.
  manager.setView(overviewCamera);
  expect(reader.distant).toBe(true);
  expect(reader.model.visible).toBe(false);

  const leftShoe = reader.model.getObjectByName("Shoe")!;
  const rightShoe = reader.model.getObjectByName("Shoe001") ?? reader.model.getObjectByName("Shoe.001")!;
  expect(leftShoe).toBeTruthy();
  expect(rightShoe).toBeTruthy();
  const restSepZ = Math.abs(leftShoe.position.z - rightShoe.position.z);

  // Move target across the floor -> must immediately override LOD to articulated model and articulate stride.
  manager.move("walker", { x: 6.8, z: 5.0, yaw: Math.PI / 2, zone: "stacks" });
  manager.setView(overviewCamera);
  expect(reader.distant).toBe(false);
  expect(reader.model.visible).toBe(true);

  let maxStrideSep = 0;
  for (let i = 0; i < 18; i += 1) {
    manager.setView(overviewCamera);
    manager.update(0.05);
    const sep = Math.abs(leftShoe.position.z - rightShoe.position.z);
    if (sep > maxStrideSep) maxStrideSep = sep;
  }
  expect(reader.walkWeight).toBeGreaterThan(0.7);
  expect(maxStrideSep).toBeGreaterThan(restSepZ + 0.12);
  expect(reader.model.position.y).toBe(0);

  // Let reader arrive and settle -> walkWeight blends smoothly back to 0 and returns to distantPose.
  for (let i = 0; i < 40; i += 1) {
    manager.setView(overviewCamera);
    manager.update(0.05);
  }
  expect(reader.walkWeight).toBe(0);
  manager.setView(overviewCamera);
  expect(reader.distant).toBe(true);

  // Reduced motion keeps limbs at rest and never engages walk blending.
  manager.setReducedMotion(true);
  manager.move("walker", { x: 8.5, z: 5.0, yaw: Math.PI / 2, zone: "stacks" });
  manager.setView(overviewCamera);
  manager.update(0.05);
  expect(reader.walkWeight).toBe(0);
  expect(reader.distant).toBe(true);

  manager.dispose();
});

it("raises the book with both mittens around fixed shoulders and recovers on interruption (#253)", async () => {
  const { scene: model, animations } = await load("reader");
  bindReach(model);
  const mixer = new THREE.AnimationMixer(model);
  mixer.clipAction(animations[0]!).play();
  mixer.setTime(0);
  const root = new THREE.Group();
  root.add(model);
  const armsNode = model.getObjectByName("ReaderArms")!;
  const grip = armsNode.children.find(n => n.userData.name === "Mitten.001")!;
  const actor = { userId: "reader", root, model, armsNode, grip, headNode: null, state: "browsing" as const, distant: false };
  const animator = new LibraryEmoteAnimator({});
  animator.triggerLocal("reader", { id: "1", kind: "bonk", target_user_id: "other" }, actor);
  const book = grip.getObjectByName("EmoteBonkBook")!;
  const handOffset = book.position.clone();
  for (let i = 0; i < 5; i++) {
    animator.update(0.099, () => actor);
    armsNode.updateMatrix();
    for (const x of [-0.101, 0.101]) {
      const shoulder = new THREE.Vector3(x, 0.951, 0.019);
      expect(shoulder.clone().applyMatrix4(armsNode.matrix).distanceTo(shoulder)).toBeLessThan(0.0001);
    }
  }
  for (const part of [book, grip, model.getObjectByName("Mitten")!]) {
    const point = part.getWorldPosition(new THREE.Vector3());
    expect(point.y).toBeGreaterThan(1.2);
    expect(point.z).toBeGreaterThan(0);
  }
  expect(book.position).toEqual(handOffset);
  animator.removeReader("other");
  expect(armsNode.position.length()).toBe(0);
  expect(armsNode.rotation.x).toBe(0);
  expect(book.parent).toBeNull();
  animator.dispose();
});
