// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest } from "@/features/library/manifest";
import { bindReach, reachTarget, standYaw } from "@/features/library/readerReach";
import { LibraryReaderManager } from "@/features/library/readerManager";

const manifest = validateRoomManifest(JSON.parse(readFileSync("public/library/manifest.json", "utf8")));
async function load(name: string) {
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1 }));
  const data = readFileSync("public/library/" + name + ".glb");
  return new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, "");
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
  expect(manager["chairNodes"].size).toBe(16);
  expect(manager["propNodes"].size).toBe(5);
  manager.dispose();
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
  for (const stand of manifest.stands) {
    const first = layout.placements.find((p) => p.address.bayId === stand.bay_id)!;
    expect(reachTarget(stand, [])).toBeNull();
    const target = reachTarget(stand, [first]);
    expect(target, stand.bay_id).not.toBeNull();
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
});

it("hides the placeholder OpenBook on the local first-person desk when PDF reading is active (#200)", async () => {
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

  manager.pdfReading = true;
  manager.setView(camera);
  expect(activeReader.openBookNode?.visible).toBe(false);

  manager.pdfReading = false;
  manager.setView(camera);
  expect(activeReader.openBookNode?.visible).toBe(true);
  manager.dispose();
});
