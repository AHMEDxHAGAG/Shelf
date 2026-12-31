import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { deskBookCamera, interior, readingCamera } from "@/features/library/atmosphere";
import { getRowEndBookIds, LibraryBookRenderer } from "@/features/library/bookRenderer";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { furnishRoom, validateRoomManifest } from "@/features/library/manifest";
import { landing, direction, RoomWalk, seatPose } from "@/features/library/navigation";
import { RoomControls } from "@/features/library/roomControls";
import type { LibraryReaderManager } from "@/features/library/readerManager";

const manifest = validateRoomManifest(JSON.parse(readFileSync("public/library/manifest.json", "utf8")));

describe("walkable floors", () => {
  it("steers at analog speed, cancels automatic routes and stops on release or pause", () => {
    const room = furnishRoom(manifest);
    const actions = { publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
    const controls = new RoomControls(document.createElement("div"), room, { move: vi.fn() } as unknown as LibraryReaderManager, actions);
    const camera = new THREE.PerspectiveCamera();
    const player = { id: "me", slot: 0, reading: false, firstPerson: false, serverTime: null };
    try {
      controls.sync(player, room.seats.filter(s => s.kind === "sofa").map(s => ({
        user_id: s.id, slot: s.slot, state: "browsing" as const, pose: seatPose(s),
      })));
      controls.spawnAtShelf({ x: 5, z: 4.05 }, 0);
      controls.tap(new THREE.Vector3(9, 0, 4.05));
      expect(controls.isAutoPathing).toBe(true);
      controls.tap(new THREE.Vector3(7.55, .47, 9.72));
      expect(controls.hasMovementInput).toBe(false);
      controls.tap(new THREE.Vector3(9, 0, 4.05));
      const start = controls.pose!.x;
      controls.setStick(-.5, 0);
      controls.step(camera, .1);
      expect(controls.pose!.x).toBeCloseTo(start - .5 * .1 * 2.35);
      expect(controls.isAutoPathing).toBe(false);
      controls.setStick(0, 0);
      expect(controls.hasMovementInput).toBe(false);
      controls.setStick(0, -1);
      controls.pause(true);
      controls.setStick(1, 0);
      controls.pause(false);
      expect(controls.hasMovementInput).toBe(false);
      expect(direction(new Set(), Math.PI / 2, { x: 0, z: -.3 }).x).toBeCloseTo(-.3);
    } finally {
      controls.dispose();
    }
  });

  it("crosses the desk rows and paired chair backs in both directions without detours", () => {
    const room = furnishRoom(manifest);
    const walk = new RoomWalk(room, 0);
    for (const [start, end] of [
      [{ x: 2, z: 4.05 }, { x: 13, z: 4.05 }],
      ...[5.35, 7.85, 10.34].map(x => [{ x, z: 1.3 }, { x, z: 6.4 }] as const),
    ] as const) {
      for (const [from, to] of [[start, end], [end, start]] as const) {
        walk.spawnNear(from, 0);
        walk.walkTo(to);
        for (let i = 0; i < 160 && walk.moving; i++) {
          walk.advance(new Set(), 0, .05);
          expect(walk.free(walk.pose)).toBe(true);
          expect(start.x === end.x ? walk.pose.x : walk.pose.z).toBeCloseTo(start.x === end.x ? start.x : start.z);
        }
        expect(walk.pose).toMatchObject(to);
        walk.spawnNear(from, 0);
        const key = from.x === to.x ? (from.z < to.z ? "KeyS" : "KeyW") : (from.x < to.x ? "KeyD" : "KeyA");
        const steps = Math.floor(Math.hypot(to.x - from.x, to.z - from.z) / (.05 * 2.35));
        for (let i = 0; i < steps; i++) expect(walk.advance(new Set([key]), 0, .05)).toBe(true);
        expect(Math.hypot(to.x - walk.pose.x, to.z - walk.pose.z)).toBeLessThan(.12);
      }
    }
  });

  it("routes to a free sofa cushion, publishes the pose and stands in front on keyboard input", () => {
    const room = furnishRoom(manifest);
    const actions = { publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
    const controls = new RoomControls(document.createElement("div"), room, { move: vi.fn() } as unknown as LibraryReaderManager, actions);
    const camera = new THREE.PerspectiveCamera();
    const player = { id: "me", slot: 0, reading: false, firstPerson: false, serverTime: null };
    try {
      controls.sync(player, []);
      for (const seat of room.seats.filter(s => s.kind === "sofa")) {
        controls.spawnAtShelf({ x: 5, z: 8 }, 0);
        controls.tap(new THREE.Vector3(seat.position[0], .47, 9.86));
        for (let i = 0; i < 200; i++) controls.step(camera, .05);
        expect(actions.publish.mock.lastCall?.[0]).toMatchObject(seatPose(seat));
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
        expect(controls.pose?.seat).toBeUndefined();
        expect(new RoomWalk(room, 0).free(controls.pose!)).toBe(true);
        expect(controls.action).toBe("Sit on sofa");
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE" }));
        expect(controls.pose?.seat).toBe(seat.slot);
        controls.standUp();
      }
      controls.sync(player, [{ user_id: "friend", slot: 2, state: "browsing", pose: seatPose(room.seats[37]!) }]);
      controls.chooseChair(room.seats[37]!);
      expect(controls.pose?.seat).toBeUndefined();
    } finally { controls.dispose(); }
  });

  it("keeps WASD and arrows view-relative and normalizes diagonal speed", () => {
    expect(direction(new Set(["KeyD"]), 0)).toEqual({ x: 1, z: 0 });
    expect(direction(new Set(["ArrowUp"]), Math.PI / 2).x).toBeCloseTo(-1);
    const { x, z } = direction(new Set(["KeyW", "ArrowRight"]), 1);
    expect(Math.hypot(x, z)).toBeCloseTo(1);
  });

  it("starts all members on a clear floor, and routes around desks to every chair", () => {
    for (const seat of manifest.seats) {
      const walk = new RoomWalk(manifest, seat.slot);
      expect(walk.free(walk.pose)).toBe(true);
      if (seat.floor_y > 2) walk.spawnNear(landing(13.34,true),0,true);
      expect(walk.free(seatPose(seat))).toBe(false);
      walk.walkTo(seatPose(seat));
      for (let i = 0; i < 350 && walk.advance(new Set(), 0, 0.08); i++) {
        expect(walk.free(walk.pose)).toBe(true);
      }
      expect(walk.nearest(new Set())?.slot, seat.id).toBe(seat.slot);
      expect(walk.nearest(new Set([seat.slot]))?.slot).not.toBe(seat.slot);
      const before = walk.pose;
      walk.sit(seat);
      expect(walk.pose.seat).toBe(seat.slot);
      walk.stand();
      expect(walk.pose).toMatchObject({ x: before.x, z: before.z });
    }
  });

  it("reaches all eight wall bays from either landing through the furnished gallery", () => {
    const walk = new RoomWalk(manifest,0);
    for (const axis of [13.34, 15.42]) {
      for (const bay of manifest.bays.filter(b => b.level === "upper")) {
        expect(bay.bounds.max[2]).toBeLessThan(-5.6);
        const goal = {x:bay.camera.target[0], z:bay.bounds.max[2]+1.2};
        walk.spawnNear(landing(axis,true),Math.PI,true);
        walk.walkTo(goal);
        for (let i=0; i<350 && walk.advance(new Set(),0,.08); i++) {
          expect(walk.free(walk.pose)).toBe(true);
        }
        expect(walk.pose.x).toBeCloseTo(goal.x);
        expect(walk.pose.z).toBeCloseTo(goal.z);
      }
    }
    expect(walk.free({x:3.45,z:-2.12})).toBe(false);
    expect(walk.free({x:6.35,z:-1.95})).toBe(false);
    expect(walk.free({x:16.18,z:-4.14})).toBe(false);
  });

  it("cannot cross room boundaries or the globe and vitrine", () => {
    const walk = new RoomWalk(manifest, 0);
    for (const [x, z] of [
      [0, 0],
      [19, 4],
      [4, 14],
      [7.56, 8.26],
      [3.15, 10.31],
      [13.34, 0.45],
    ] as const)
      expect(walk.free({ x, z })).toBe(false);
    for (let i = 0; i < 120; i++) walk.advance(new Set(["KeyW"]), 0, 0.1);
    expect(walk.free(walk.pose)).toBe(true);
  });
});

it("keeps the lens inside the walls and looks down at the book from each seat", () => {
  expect(interior(new THREE.Vector3(-50, -4, -2)).toArray()).toEqual([0.72, 0.38, 0.68]);
  expect(interior(new THREE.Vector3(90, 8, 40)).toArray()).toEqual([18.42, 5.1, 12.84]);
  for (const seat of manifest.seats) {
    const view = readingCamera(seat);
    expect(interior(new THREE.Vector3(...view.position)).toArray()).toEqual(view.position);
    expect(view.target[1]).toBeLessThan(view.position[1]);
  }
});

it("keeps the entire open spread in frame at every desk on phones and desktop", () => {
  for (const seat of manifest.seats.filter(s => s.kind === "windsor")) {
    for (const aspect of [390 / 844, 1, 16 / 9]) {
      const spec = deskBookCamera(seat, aspect);
      const camera = new THREE.PerspectiveCamera(spec.fov, aspect, 0.01, 100);
      camera.position.fromArray(spec.position);
      camera.lookAt(...spec.target);
      camera.updateMatrixWorld();
      for (const x of [-0.21, 0.21]) {
        for (const z of [-0.131, 0.131]) {
          const corner = new THREE.Vector3(x, 0.81, 0.495 + z)
            .applyAxisAngle(new THREE.Vector3(0, 1, 0), seat.facing_yaw)
            .add(new THREE.Vector3(...seat.position)).project(camera);
          expect(Math.max(Math.abs(corner.x), Math.abs(corner.y))).toBeLessThan(1);
        }
      }
    }
  }
});

it("allows Three ImageBitmapLoader to fetch embedded textures under the deployed CSP", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  const policies = config.headers
    .flatMap((h: { headers: { key: string; value: string }[] }) => h.headers)
    .filter((h: { key: string }) => h.key === "Content-Security-Policy");
  expect(policies.length).toBeGreaterThan(0);
  for (const policy of policies) expect(policy.value).toMatch(/connect-src [^;]*blob:/);
});

it("projects E and plain text bubbles, stands on movement, and ignores typing", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const bayFocused = vi.fn(() => false);
  const actions = { bayFocused, publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
  const readers = { move: vi.fn(), head: () => new THREE.Vector3() } as unknown as LibraryReaderManager;
  const controls = new RoomControls(host, manifest, readers, actions);
  const camera = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
  camera.position.z = 30;
  camera.updateMatrixWorld();
  const player = {
    id: "me",
    slot: 0,
    reading: false,
    firstPerson: false,
    serverTime: new Date(0).toISOString(),
  };
  const entry = {
    user_id: "me",
    state: "browsing" as const,
    slot: 0,
    message: "<img onerror=alert(1)>",
    message_until: new Date(9000).toISOString(),
  };
  const key = (code: string) => window.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true }));
  try {
    controls.sync(player, [{ user_id: "friend", state: "browsing", slot: 1 }, { ...entry, user_id: "friend" }]);
    controls.tap(new THREE.Vector3(5.94, 0, 2.8892));
    for (let i = 0; i < 65; i++) controls.step(camera, 0.08);
    controls.project(camera);
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("[role=status]")?.textContent).toBe(entry.message);
    key("KeyE");
    expect(actions.publish.mock.lastCall?.[0].seat).toBe(0);
    key("KeyE");
    expect(actions.publish.mock.lastCall?.[0].seat).toBeUndefined();
    key("KeyE");
    bayFocused.mockReturnValue(true);
    const shelfItem = document.createElement("button");
    shelfItem.setAttribute("data-bay-book", "example");
    host.append(shelfItem);
    shelfItem.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowDown", bubbles: true }));
    expect(actions.publish.mock.lastCall?.[0].seat).toBe(0);
    bayFocused.mockReturnValue(false);
    key("ArrowDown");
    expect(actions.publish.mock.lastCall?.[0].seat).toBeUndefined();
    window.dispatchEvent(new Event("blur"));
    const people = document.createElement("aside");
    people.className = "library-sheet";
    people.dataset.sheet = "people";
    const voiceButton = document.createElement("button");
    people.append(voiceButton);
    host.append(people);
    voiceButton.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowUp", bubbles: true, cancelable: true,
    }));
    expect(actions.walkView).toHaveBeenLastCalledWith(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp" }));
    expect(controls.step(camera, 0.1)).toBeUndefined();
    const input = document.createElement("input");
    host.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", bubbles: true }));
    expect(controls.step(camera, 0.1)).toBeUndefined();
    controls.sync({ ...player, reading: true, firstPerson: true }, [entry]);
    expect(actions.readView).toHaveBeenCalledWith(expect.objectContaining({ kind: "windsor" }));
    expect(host.querySelector("[role=status]")).toBeNull();
    controls.sync(player, []);
    expect(actions.readView).toHaveBeenLastCalledWith(null);
  } finally {
    controls.dispose();
    host.remove();
  }
});

it("uses a free fallback desk but preserves an explicitly chosen lounge chair", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const actions = { publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
  const readers = { move: vi.fn(), head: () => new THREE.Vector3() } as unknown as LibraryReaderManager;
  const controls = new RoomControls(host, manifest, readers, actions);
  const firstWindsor = manifest.seats.find((s) => s.kind === "windsor")!;
  const loungeSeat = manifest.seats.find((s) => s.kind === "wingback")!;
  const otherReaderAtDesk0 = {
    user_id: "other",
    state: "reading" as const,
    slot: firstWindsor.slot,
    pose: { x: firstWindsor.position[0], z: firstWindsor.position[2], yaw: firstWindsor.facing_yaw, zone: "desks" as const, seat: firstWindsor.slot },
  };
  try {
    // Case 1: null slot (no local walk) + seats[0] occupied -> must pick another unoccupied windsor desk chair
    controls.sync(
      { id: "me", slot: null, reading: true, firstPerson: true, serverTime: new Date(0).toISOString() },
      [otherReaderAtDesk0],
    );
    const chosenNullSlot = actions.readView.mock.lastCall?.[0];
    expect(chosenNullSlot?.kind).toBe("windsor");
    expect(chosenNullSlot?.slot).not.toBe(firstWindsor.slot);

    // Case 2: opening a book in the lounge keeps the reader in their own chair
    controls.sync(
      { id: "me", slot: 2, reading: false, firstPerson: false, serverTime: new Date(0).toISOString() },
      [otherReaderAtDesk0],
    );
    const walk = new RoomWalk(manifest, 2);
    walk.sit(loungeSeat);
    (controls as unknown as { walk: RoomWalk }).walk = walk;
    controls.sync(
      { id: "me", slot: 2, reading: true, firstPerson: true, serverTime: new Date(0).toISOString() },
      [otherReaderAtDesk0],
    );
    const chosenFromLounge = actions.readView.mock.lastCall?.[0];
    expect(chosenFromLounge).toBe(loungeSeat);
    expect(chosenFromLounge?.slot).not.toBe(firstWindsor.slot);
  } finally {
    controls.dispose();
    host.remove();
  }
});

it("swings hovered 3D books out toward the viewer with lit PBR covers and typographic fallback", () => {
  const layout = buildLibraryCatalogLayout(
    [
      {
        id: "b1",
        title: "Invisible Cities",
        author: "Italo Calvino",
        cover: null,
        version: "1",
        readers: [],
      },
      { id: "last", title: "Last book", author: "Reader", cover: null, version: "1", readers: [] },
    ],
    manifest,
  );
  const placement = layout.placements[0];
  expect(placement).toBeDefined();

  const renderer = new LibraryBookRenderer();
  renderer.setMaxAnisotropy(8);
  renderer.setPlacements(layout.placements, null);
  expect(getRowEndBookIds(layout.placements)).toEqual(new Set(["last"]));
  const rowCover = renderer.group.getObjectByName("RowEndCover_last");
  expect(rowCover?.visible).toBe(true);
  const last = layout.placements[1]!;
  const matrix = new THREE.Matrix4();
  renderer.pickTarget.getMatrixAt(1, matrix);
  expect(new THREE.Vector3().setFromMatrixPosition(matrix).distanceTo(new THREE.Vector3(...last.center))).toBeLessThan(.00001);
  expect(new THREE.Vector3(0,0,1).transformDirection(matrix).dot(new THREE.Vector3(...last.frontNormal))).toBeCloseTo(1);
  expect(rowCover!.position.x - last.center[0]).toBeCloseTo(last.thickness / 2 + .0008);

  const beforeMatrix = new THREE.Matrix4();
  renderer.pickTarget.getMatrixAt(0, beforeMatrix);
  const beforePos = new THREE.Vector3();
  const beforeQuat = new THREE.Quaternion();
  const beforeScale = new THREE.Vector3();
  beforeMatrix.decompose(beforePos, beforeQuat, beforeScale);

  renderer.setHighlightState({
    hoveredBookId: "b1",
    focusedBookId: null,
    focusedBayId: placement!.address.bayId,
  });
  renderer.animate(0.5, true);

  const afterMatrix = new THREE.Matrix4();
  renderer.pickTarget.getMatrixAt(0, afterMatrix);
  const afterPos = new THREE.Vector3();
  const afterQuat = new THREE.Quaternion();
  const afterScale = new THREE.Vector3();
  afterMatrix.decompose(afterPos, afterQuat, afterScale);

  // Pulled forward clear of neighbors and rotated smoothly toward the camera
  expect(afterPos.distanceTo(beforePos)).toBeGreaterThan(placement!.depth * 0.65);
  expect(beforeQuat.angleTo(afterQuat)).toBeGreaterThan(THREE.MathUtils.degToRad(35));

  // Front cover uses lit PBR MeshStandardMaterial with typographic fallback & high anisotropy
  const coverMesh = renderer.group.children.find(
    (child): child is THREE.Mesh => child instanceof THREE.Mesh && child.geometry instanceof THREE.PlaneGeometry && !child.name,
  );
  expect(rowCover?.visible).toBe(true);
  expect(coverMesh).toBeDefined();
  expect(coverMesh!.visible).toBe(true);
  expect(coverMesh!.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  const coverMat = coverMesh!.material as THREE.MeshStandardMaterial;
  expect(coverMat.toneMapped).toBe(true);
  expect(coverMat.map).not.toBeNull();
  expect(coverMat.map!.anisotropy).toBe(8);
  expect(coverMat.map!.minFilter).toBe(THREE.LinearMipmapLinearFilter);

  // Batched spine atlas uses lit PBR MeshStandardMaterial in a single draw call
  expect(renderer.hasSpineLabel("b1")).toBe(true);
  expect(renderer.spineAtlasMesh.visible).toBe(true);
  expect(renderer.spineAtlasMesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  expect((renderer.spineAtlasMesh.material as THREE.MeshStandardMaterial).toneMapped).toBe(true);

  renderer.dispose();
});

it("publishes a held book flag while walking and sits only at a nearby free desk", () => {
  const host = document.createElement("div");
  const publish = vi.fn();
  const actions = { publish, sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
  const readers = { move: vi.fn(), head: vi.fn() } as unknown as LibraryReaderManager;
  const controls = new RoomControls(host, manifest, readers, actions);
  const desk = manifest.seats.find(seat => seat.kind === "windsor")!;
  const camera = new THREE.PerspectiveCamera();
  const player = { id: "me", slot: 0, reading: false, firstPerson: false, carrying: true, serverTime: null };
  try {
    controls.sync(player, []);
    expect(publish.mock.lastCall?.[0]).toMatchObject({ carrying: true });
    expect(controls.pose?.seat).toBeUndefined();
    expect(controls.useSeat()).toBe(false);
    controls.tap(new THREE.Vector3(...desk.position));
    for (let frame = 0; frame < 350 && controls.step(camera, 0.08); frame++) { /* follow the floor route */ }
    expect(controls.canSit).toBe(true);
    expect(Math.cos(publish.mock.lastCall?.[0].yaw)).toBeCloseTo(-1);
    expect(controls.useSeat()).toBe(true);
    expect(publish.mock.lastCall?.[0].seat).toBe(desk.slot);
    expect(publish.mock.lastCall?.[0].carrying).toBeUndefined();
    expect(actions.readView).not.toHaveBeenCalled();
    controls.sync({ ...player, firstPerson: true, reading: true }, []);
    expect(actions.readView).toHaveBeenLastCalledWith(desk);
  } finally {
    controls.dispose();
  }
});

it("faces a free desk from the opening shelf and stays seated when W repeats", () => {
  const actions = { publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
  const readers = { move: vi.fn() } as unknown as LibraryReaderManager;
  const controls = new RoomControls(document.createElement("div"), manifest, readers, actions);
  const player = { id: "me", slot: 0, reading: false, firstPerson: false, carrying: true, serverTime: null };
  const camera = new THREE.PerspectiveCamera();
  const key = (code: string, repeat = false) =>
    window.dispatchEvent(new KeyboardEvent("keydown", { code, repeat, bubbles: true }));
  try {
    controls.sync(player, []);
    controls.spawnAtShelf({ x: 2.17, z: 1.4 }, Math.PI);
    const yaw = controls.deskBearing!;
    camera.lookAt(Math.sin(yaw), 0, Math.cos(yaw));
    key("KeyW");
    for (let frame = 0; frame < 120 && !controls.canSit; frame++) controls.step(camera, 1 / 60);
    expect(controls.canSit).toBe(true);
    key("KeyE");
    const seat = controls.pose?.seat;
    expect(seat).toBeDefined();
    key("KeyW", true);
    expect(controls.step(camera, 0.08)).toBeUndefined();
    expect(controls.pose?.seat).toBe(seat);
    controls.spawnAtShelf({ x: 2.17, z: 1.4 }, Math.PI);
    controls.sync(player, [{ user_id: "friend", slot: seat!, state: "reading" }]);
    expect(controls.deskBearing).not.toBeCloseTo(yaw);
  } finally {
    controls.dispose();
  }
});

it("walks to both stairs with a book, reaches each gallery chair and descends", () => {
  const room = manifest;
  expect(room.seats.length).toBe(36);
  expect(room.stands).toHaveLength(room.seats.length);
  for (const seat of room.seats.filter(seat => seat.floor_y > 2)) {
    const actions = {publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn(), footstep: vi.fn()};
    const controls = new RoomControls(document.createElement("div"), room, {move:vi.fn()} as unknown as LibraryReaderManager, actions);
    const camera = new THREE.PerspectiveCamera();
    const player = {id:"me",slot:0,reading:false,firstPerson:false,carrying:true,serverTime:null};
    const advance = () => { for(let i=0; i<350; i++) controls.step(camera,.08); };
    try {
      controls.sync(player, []);
      controls.spawnAtShelf({x:2.16,z:1.33}, .76);
      const x = seat.slot % 2 ? 15.42 : 13.34;
      controls.takeStairs(x);
      advance();
      expect(actions.footstep).toHaveBeenCalled();
      expect(controls.pose?.zone).toBe("gallery");
      expect(actions.publish.mock.lastCall?.[0].carrying).toBe(true);
      controls.tap(new THREE.Vector3(...seat.position));
      advance();
      expect(controls.useSeat()).toBe(true);
      expect(controls.pose?.seat).toBe(seat.slot);
      controls.sync({...player,reading:true,firstPerson:true},[]);
      expect(actions.readView).toHaveBeenLastCalledWith(seat);
      controls.sync(player,[]);
      controls.takeStairs(x);
      advance();
      expect(controls.pose?.zone).not.toBe("gallery");
      expect(controls.pose?.z).toBeCloseTo(landing(x,false).z);
    } finally { controls.dispose(); }
  }
});

describe("room interactions", () => {
  const room = manifest;
  function setup() {
    const actions = {publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn(),
      shelf: vi.fn(), actionKey: () => "F" as const, footstep: vi.fn()};
    const controls = new RoomControls(document.createElement("div"), room, {move:vi.fn()} as unknown as LibraryReaderManager, actions);
    const player = {id:"me",slot:27,reading:false,firstPerson:false,carrying:true,serverTime:null};
    controls.sync(player, []);
    const camera = new THREE.PerspectiveCamera();
    return { controls, actions, camera, player, advance(n: number) {
      for (let i = 0; i < n; i++) controls.step(camera, .05);
    }};
  }
  function key(code: string, up = false) {
    window.dispatchEvent(new KeyboardEvent(up ? "keyup" : "keydown", { code, cancelable: true }));
  }

  it.each([13.34, 15.42])("walks both ways on staircase %s, pauses without footsteps and backs out", axis => {
    const {controls, actions, camera, advance} = setup();
    try {
      controls.spawnAtShelf(landing(axis,false), Math.PI);
      expect(controls.action).toBe("Go upstairs");
      key("KeyW");
      advance(38);
      expect(controls.pose?.stair).toBeGreaterThan(.2);
      expect(controls.pose?.stair).toBeLessThan(.7);
      key("KeyW", true);
      const paused = controls.pose;
      actions.footstep.mockClear();
      advance(300);
      expect(controls.pose).toBe(paused);
      expect(actions.footstep).not.toHaveBeenCalled();
      key("KeyS");
      advance(38);
      key("KeyS", true);
      expect(controls.climbing).toBe(false);
      expect(controls.pose?.zone).not.toBe("gallery");
      expect(controls.pose?.yaw).toBeCloseTo(Math.PI);
      key("ArrowUp");
      advance(85);
      key("ArrowUp", true);
      expect(controls.pose?.zone).toBe("gallery");
      expect(controls.action).toBe("Go downstairs");
      camera.lookAt(0,0,1);
      key("KeyW");
      advance(85);
      expect(controls.pose?.zone).not.toBe("gallery");
      expect(controls.climbing).toBe(false);
    } finally { controls.dispose(); }
  });

  it("opens the nearest shelf with the selected key and keeps titles in walking view", () => {
    const {controls, actions} = setup();
    const books = new LibraryBookRenderer();
    try {
      controls.spawnAtShelf({x:2.34,z:1.15},Math.PI);
      expect(controls.action).toBe("Open shelf");
      key("KeyE");
      expect(actions.shelf).not.toHaveBeenCalled();
      key("KeyF");
      expect(actions.shelf).toHaveBeenCalledWith("rear_bay_1");
      const layout = buildLibraryCatalogLayout([{id:"1",title:"First",author:"Author",cover:null,readers:[],version:"1"}], room);
      books.setPlacements(layout.placements,null);
      books.setNearbyBays(controls.nearbyShelves.map(s => s.bay.id));
      expect(books.hasSpineLabel("1")).toBe(true);
      expect(books.spineAtlasMesh.visible).toBe(true);
    } finally { controls.dispose(); books.dispose(); }
  });

  it("stops an automatic route on a direction tap between frames", () => {
    const {controls, actions, advance} = setup();
    try {
      controls.spawnAtShelf({ x: 2.17, z: 1.4 }, Math.PI);
      controls.chooseChair(room.seats[12]!);
      advance(5);
      const stopped = controls.pose;
      key("KeyD");
      key("KeyD", true);
      actions.footstep.mockClear();
      advance(200);
      expect(controls.pose).toEqual(stopped);
      expect(actions.footstep).not.toHaveBeenCalled();
    } finally { controls.dispose(); }
  });

  it("changes speed mid-stride without leaving a movement key held", () => {
    const { controls, advance } = setup();
    try {
      controls.spawnAtShelf({ x: 5, z: 5 }, 0);
      const step = () => {
        const z = controls.pose!.z;
        advance(1);
        return Math.abs(controls.pose!.z - z);
      };
      key("ArrowDown");
      const walking = step();
      key("ShiftLeft");
      expect(step()).toBeGreaterThan(walking * 1.5);
      key("ShiftLeft", true);
      expect(step()).toBeCloseTo(walking);
      key("ArrowDown", true);
      expect(step()).toBe(0);
    } finally { controls.dispose(); }
  });

  it("releases S even if keyup stops propagation, lacks code, or a modifier/context menu interrupts it", () => {
    const { controls, advance } = setup();
    const button = document.createElement("button");
    document.body.append(button);
    const stopBubble = (e: Event) => e.stopPropagation();
    button.addEventListener("keyup", stopBubble);
    try {
      controls.spawnAtShelf({ x: 5, z: 5 }, 0);
      // 1. keyup stopped from bubbling by a focused control
      button.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", key: "s", bubbles: true, cancelable: true }));
      advance(5);
      const afterHold = controls.pose;
      button.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyS", key: "s", bubbles: true }));
      advance(20);
      expect(controls.pose).toEqual(afterHold);

      // 2. keyup missing code (key-only fallback)
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", key: "s", bubbles: true, cancelable: true }));
      advance(5);
      const afterKeyOnly = controls.pose;
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "", key: "s", bubbles: true }));
      advance(20);
      expect(controls.pose).toEqual(afterKeyOnly);

      // 3. modifier key or contextmenu clears held S
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", key: "s", bubbles: true, cancelable: true }));
      advance(5);
      const afterContext = controls.pose;
      window.dispatchEvent(new Event("contextmenu"));
      advance(20);
      expect(controls.pose).toEqual(afterContext);
    } finally {
      button.removeEventListener("keyup", stopBubble);
      button.remove();
      controls.dispose();
    }
  });

  it("keeps the current seat when a reader navigates shelf rows and opens a book", () => {
    const { controls, actions, advance, player } = setup();
    const sheet = document.createElement("aside");
    sheet.className = "library-sheet";
    sheet.dataset.libraryBay = "";
    const book = sheet.appendChild(document.createElement("button"));
    book.dataset.bayBook = "b1";
    try {
      const chair = room.seats[12]!;
      controls.spawnAtShelf({ x: 2.17, z: 1.4 }, Math.PI);
      controls.chooseChair(chair);
      advance(200);
      expect(controls.pose?.seat).toBe(chair.slot);
      document.body.appendChild(sheet);
      for (const key of ["ArrowDown", "ArrowLeft", "Escape"]) {
        book.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, code: key }));
      }
      expect(controls.pose?.seat).toBe(chair.slot);
      controls.sync({ ...player, carrying: true, reading: true, firstPerson: true }, []);
      expect(actions.readView).toHaveBeenLastCalledWith(chair);
      expect(controls.pose?.seat).toBe(chair.slot);
    } finally {
      sheet.remove();
      controls.dispose();
    }
  });

  it("sits at the marked chair on arrival and cancels when another reader gets there first", () => {
    const {controls, actions, advance, player} = setup();
    try {
      const seat = room.seats[12]!;
      controls.spawnAtShelf({x:2.17,z:1.4},Math.PI);
      controls.chooseChair(seat);
      advance(200);
      expect(controls.pose?.seat).toBe(seat.slot);
      controls.standUp();
      controls.spawnAtShelf({x:2.17,z:1.4},Math.PI);
      controls.chooseChair(seat);
      controls.sync(player,[{user_id:"friend",slot:seat.slot,state:"reading"}]);
      advance(200);
      expect(controls.pose?.seat).toBeUndefined();
      controls.chooseChair(room.seats[14]!);
      controls.stop();
      actions.footstep.mockClear();
      advance(300);
      expect(actions.footstep).not.toHaveBeenCalled();
    } finally { controls.dispose(); }
  });
});

it("fits each physical format in one slot, including a landscape cover", () => {
  const sizes = ["pocket","standard","large","landscape"] as const;
  const catalog = sizes.map(book_size => ({
    id: book_size, title:"Test book", author:"", cover:null, version:"1", readers:[], book_size,
  }));
  const layout = buildLibraryCatalogLayout(catalog,manifest);
  const [small,standard,large,wide] = layout.placements;
  expect(small!.height).toBeLessThan(standard!.height);
  expect(large!.height).toBeGreaterThan(standard!.height);
  expect(wide!.depth).toBeGreaterThan(wide!.height);
  for (const [index,p] of layout.placements.entries()) {
    expect(p.address.slotIndex).toBe(index);
    expect(p.thickness).toBeLessThan(manifest.slot_summary.nominal_pitch_m);
    expect(p.height).toBeLessThan(manifest.bays[0]!.rows[0]!.clear_height);
    expect(p.depth).toBeLessThan(manifest.bays[0]!.rows[0]!.usable_depth);
  }
});

it("attenuates nearby sound continuously across floors and cuts off far voices", async () => {
  const { attenuation,distance,radioPoint } = await import("@/features/library/roomAudio");
  expect(attenuation(0)).toBe(1);
  expect(attenuation(3)).toBeGreaterThan(attenuation(8));
  expect(attenuation(14)).toBe(0);
  expect(attenuation(distance(radioPoint,{...radioPoint,zone:"gallery"}))).toBeLessThan(1);
  const walk=new RoomWalk(manifest,0);
  walk.walkTo({x:radioPoint.x,z:7.15});
  for(let n=0;n<300 && walk.advance(new Set(),0,.08);n++) expect(walk.free(walk.pose)).toBe(true);
  expect(walk.pose.zone).toBe("lounge");
  expect(distance(walk.pose,radioPoint)).toBeLessThan(1);
});

it("spawns on a clear floor when a presence slot has no matching stand", () => {
  for (const stands of [manifest.stands, []]) {
    const walk = new RoomWalk({ ...manifest, stands }, -1);
    expect(walk.free(walk.pose)).toBe(true);
    expect(Number.isFinite(walk.pose.yaw)).toBe(true);
  }
});

it("shows ephemeral typing bubbles above avatars with expiry and zero message content", () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const actions = { publish: vi.fn(), sync: vi.fn(), walkView: vi.fn(), readView: vi.fn(), stand: vi.fn() };
  const readers = { move: vi.fn(), head: () => new THREE.Vector3(0, 1.72, 0) } as unknown as LibraryReaderManager;
  const controls = new RoomControls(host, manifest, readers, actions);
  const camera = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
  camera.position.z = 30;
  camera.updateMatrixWorld();
  const now = Date.parse("2026-12-27T12:00:00Z");
  vi.setSystemTime(now);
  const player = {
    id: "me",
    slot: 0,
    reading: false,
    firstPerson: false,
    serverTime: new Date(now).toISOString(),
  };
  try {
    // Self, reading member, and expired typing should never display an indicator.
    controls.sync(player, [
      { user_id: "me", state: "browsing", slot: 0, typing_until: new Date(now + 4000).toISOString() },
      { user_id: "reader", state: "reading", slot: 1, typing_until: new Date(now + 4000).toISOString() },
      { user_id: "stale", state: "browsing", slot: 2, typing_until: new Date(now - 500).toISOString() },
    ]);
    expect(host.querySelector(".library-typing")).toBeNull();

    // Active friend typing shows dots above avatar, lifted above speech bubble if present.
    controls.sync(player, [
      {
        user_id: "friend",
        state: "browsing",
        slot: 1,
        message: "Hello there",
        message_until: new Date(now + 9000).toISOString(),
        typing_until: new Date(now + 4000).toISOString(),
      },
    ]);
    controls.project(camera);
    const indicator = host.querySelector<HTMLDivElement>(".library-typing");
    expect(indicator).not.toBeNull();
    expect(indicator?.getAttribute("role")).toBe("status");
    expect(indicator?.textContent).toBe("Typing");
    expect(indicator?.dataset.aboveBubble).toBe("true");
    expect(indicator?.querySelectorAll(".library-typing-dot")).toHaveLength(3);

    // Hidden while in first person reading mode.
    controls.sync({ ...player, reading: true, firstPerson: true }, [
      { user_id: "friend", state: "browsing", slot: 1, typing_until: new Date(now + 4000).toISOString() },
    ]);
    expect(host.querySelector(".library-typing")).toBeNull();

    // Expires locally without needing a new presence snapshot.
    controls.sync(player, [
      { user_id: "friend", state: "browsing", slot: 1, typing_until: new Date(now + 4000).toISOString() },
    ]);
    expect(host.querySelector(".library-typing")).not.toBeNull();
    vi.advanceTimersByTime(4050);
    expect(host.querySelector(".library-typing")).toBeNull();
  } finally {
    controls.dispose();
    host.remove();
    vi.useRealTimers();
  }
});

it("skips back-facing and offscreen row art, upgrades a visible preview and never demotes it", () => {
  const id = "open-one-two";
  const url = "https://example.org/cover.jpg";
  const { placements } = buildLibraryCatalogLayout([
    { id, title: "Book", author: "Author", cover: { id, public_url: url }, version: "1", readers: [] },
  ], manifest);
  const renderer = new LibraryBookRenderer();
  const images = vi.spyOn(window, "Image");
  try {
    renderer.setPlacements(placements, null);
    const mesh = renderer.group.getObjectByName("RowEndCover_" + id) as THREE.Mesh;
    const camera = new THREE.PerspectiveCamera(55, 1, .01, 100);
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
    function view(distance: number, away = false) {
      camera.position.copy(mesh.position).addScaledVector(normal, distance);
      camera.lookAt(away ? camera.position.clone().add(normal) : mesh.position);
      renderer.updateRowCovers(camera, 800);
    }
    view(-8);
    expect(mesh.visible).toBe(false);
    view(8, true);
    expect(mesh.visible).toBe(false);
    expect(images).not.toHaveBeenCalled();
    view(8);
    expect(mesh.visible).toBe(true);
    expect(images.mock.results[0]?.value.src).toContain("/cover/open-one-two?size=shelf");
    view(.75);
    expect(images.mock.results[1]?.value.src).toBe(url);
    view(8);
    expect(images).toHaveBeenCalledTimes(2);
    const old = images.mock.results[0]!.value;
    old.onerror();
    expect(old.src).toContain("?size=shelf");
    renderer.pickTarget.instanceMatrix.clearUpdateRanges();
    renderer.setHighlightState({ hoveredBookId: id, focusedBayId: null, focusedBookId: null });
    renderer.animate(.04, false);
    expect(renderer.pickTarget.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
  } finally {
    images.mockRestore();
    renderer.dispose();
  }
});
