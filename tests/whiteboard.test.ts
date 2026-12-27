import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import manifestJson from "../public/library/manifest.json";
import type { RoomManifest } from "@/features/library/manifest";
import { RoomWalk } from "@/features/library/navigation";
import { RoomControls } from "@/features/library/roomControls";
import type { LibraryReaderManager } from "@/features/library/readerManager";
import {
  WHITEBOARD_PLACEMENT,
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
  whiteboardFootprint,
  whiteboardStandPoint,
  type SharedElementRecord,
} from "@/features/library/whiteboardStore";

const manifest = manifestJson as unknown as RoomManifest;

describe("whiteboard GLB asset", () => {
  it("contains a lightweight, texture-free glTF 2.0 whiteboard with front/back UV quads", () => {
    const glbPath = resolve(process.cwd(), "public/library/whiteboard.glb");
    const buf = readFileSync(glbPath);
    expect(buf.readUInt32LE(0)).toBe(0x46546c67); // 'glTF'
    expect(buf.readUInt32LE(4)).toBe(2);
    expect(buf.byteLength).toBeLessThan(200_000);

    const jsonLen = buf.readUInt32LE(12);
    const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen)) as {
      meshes?: Array<{ name?: string; primitives?: Array<{ attributes?: Record<string, number> }> }>;
      images?: unknown[];
      textures?: unknown[];
    };
    expect(json.images ?? []).toHaveLength(0);
    expect(json.textures ?? []).toHaveLength(0);

    const byName = new Map((json.meshes ?? []).map((m) => [m.name, m]));
    expect(byName.has("Whiteboard_Frame")).toBe(true);
    expect(byName.has("Whiteboard_Markers")).toBe(true);
    expect(byName.get("Whiteboard_Surface_Front")?.primitives?.[0]?.attributes?.TEXCOORD_0).toBeDefined();
    expect(byName.get("Whiteboard_Surface_Back")?.primitives?.[0]?.attributes?.TEXCOORD_0).toBeDefined();
  });
});

describe("whiteboard placement & RoomWalk collision", () => {
  it("blocks walking through the board footprint while keeping its standing spot reachable", () => {
    const walk = new RoomWalk(manifest, 0);
    const [cx, cz, fw] = whiteboardFootprint();
    expect(walk.free({ x: cx, z: cz })).toBe(false);
    // Placed in the south lounge nook away from the stair walkway and south windows.
    expect(cz).toBeGreaterThan(11);
    expect(cx - fw / 2).toBeGreaterThan(10.0);
    expect(cx + fw / 2).toBeLessThan(12.22);

    const stand = whiteboardStandPoint();
    expect(walk.free({ x: stand.x, z: stand.z })).toBe(true);
    expect(Math.hypot(stand.x - cx, stand.z - cz)).toBeLessThanOrEqual(
      WHITEBOARD_PLACEMENT.interactRange,
    );

    walk.walkTo(stand);
    for (let i = 0; i < 400 && walk.advance(new Set(), 0, 0.08); i++) {
      expect(walk.free(walk.pose)).toBe(true);
    }
    expect(Math.hypot(walk.pose.x - stand.x, walk.pose.z - stand.z)).toBeLessThan(0.35);
  });

  it("exposes 'Use whiteboard' action and opens callback when standing in front of the board", () => {
    const onWhiteboard = vi.fn();
    const readers = { move: vi.fn(), head: vi.fn(() => null) } as unknown as LibraryReaderManager;
    const host = document.createElement("div");
    const controls = new RoomControls(host, manifest, readers, {
      whiteboard: onWhiteboard,
      publish: vi.fn(),
      sync: vi.fn(),
      walkView: vi.fn(),
      readView: vi.fn(),
      stand: vi.fn(),
    });
    try {
      controls.sync(
        { id: "u1", slot: 0, reading: false, firstPerson: false, serverTime: null },
        [],
      );
      const stand = whiteboardStandPoint();
      controls.spawnAtShelf({ x: stand.x, z: stand.z }, stand.yaw, false);
      expect(controls.action).toBe("Use whiteboard");
      expect(controls.interact()).toBe(true);
      expect(onWhiteboard).toHaveBeenCalledTimes(1);
    } finally {
      controls.dispose();
    }
  });
});

describe("whiteboard store & graphic tablet pressure calibration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists, reloads, and clears whiteboard state per space", () => {
    expect(loadWhiteboardState("space-a")).toBeNull();
    expect(
      saveWhiteboardState("space-a", {
        backgroundColor: "#fcfaf5",
        elements: [{ id: "el-1", type: "freedraw" }],
        files: {},
      }),
    ).toBe(true);

    expect(loadWhiteboardState("space-a")?.elements).toHaveLength(1);
    expect(loadWhiteboardState("space-b")).toBeNull();

    clearWhiteboardState("space-a");
    expect(loadWhiteboardState("space-a")).toBeNull();
  });

  it("persists stylus pen mode and pressure curve preferences", () => {
    saveWhiteboardPreferences({ penMode: true, pressureCurve: "soft" });
    expect(loadWhiteboardPreferences()).toEqual({ penMode: true, pressureCurve: "soft" });
  });

  it("applies soft/natural/firm pressure curves and detects real pressure variation", () => {
    expect(applyPressureCurve(0.4, "soft")).toBeGreaterThan(applyPressureCurve(0.4, "natural"));
    expect(applyPressureCurve(0.4, "firm")).toBeLessThan(applyPressureCurve(0.4, "natural"));
    expect(applyPressureCurve(0.5, "natural")).toBe(0.5);

    expect(hasVariablePressure([0.5, 0.5, 0.5])).toBe(false);
    expect(hasVariablePressure([0.5, 0.3, 0.85])).toBe(true);

    const resampled = resamplePressures([0.1, 0.9], 5);
    expect(resampled).toHaveLength(5);
    expect(resampled[0]).toBeCloseTo(0.1, 5);
    expect(resampled[2]).toBeCloseTo(0.5, 5);
    expect(resampled[4]).toBeCloseTo(0.9, 5);
  });
});

describe("shared whiteboard element permissions and merging", () => {
  const ownerNote: SharedElementRecord = {
    id: "owner-1",
    created_by: "owner",
    version: 2,
    version_nonce: 100,
    is_deleted: false,
    data: { id: "owner-1", type: "text", text: "Theorem", originalText: "Theorem", version: 2, versionNonce: 100, isDeleted: false },
  };
  const readerNote: SharedElementRecord = {
    id: "reader-1",
    created_by: "reader",
    version: 1,
    version_nonce: 200,
    is_deleted: false,
    data: { id: "reader-1", type: "text", text: "Question", originalText: "Question", version: 1, versionNonce: 200, isDeleted: false },
  };

  it("blocks non-editors from deleting, dropping, or altering other members' items while allowing their own", () => {
    const known = new Map<string, SharedElementRecord>([
      [ownerNote.id, ownerNote],
      [readerNote.id, readerNote],
    ]);

    const guarded = guardUnauthorizedElementChanges(
      [
        { ...readerNote.data, version: 2, versionNonce: 201, isDeleted: true },
        { ...ownerNote.data, version: 3, versionNonce: 101, isDeleted: true },
      ],
      known,
      "reader",
      false,
    );
    expect(guarded.unauthorizedIds).toEqual(["owner-1"]);
    expect(guarded.sanitizedElements[0]!.isDeleted).toBe(true);
    expect(guarded.sanitizedElements[1]!.isDeleted).toBe(false);

    // Hard-dropping someone else's element restores it.
    const dropped = guardUnauthorizedElementChanges<Record<string, unknown>>([], known, "reader", false);
    expect(dropped.unauthorizedIds).toEqual(["owner-1"]);
    expect(dropped.sanitizedElements).toHaveLength(1);
    expect(dropped.sanitizedElements[0]!.id).toBe("owner-1");

    // Editor+ can delete anything freely.
    const editorAllowed = guardUnauthorizedElementChanges(
      [{ ...ownerNote.data, version: 3, versionNonce: 101, isDeleted: true }],
      known,
      "editor",
      true,
    );
    expect(editorAllowed.unauthorizedIds).toEqual([]);
    expect(editorAllowed.sanitizedElements[0]!.isDeleted).toBe(true);
  });

  it("collects dirty upserts including new text and skips protected/unauthorized elements", () => {
    const known = new Map<string, SharedElementRecord>([[ownerNote.id, ownerNote]]);
    const upserts = collectDirtyUpserts(
      [
        { ...ownerNote.data, version: 5, text: "Hacked", originalText: "Hacked" },
        { id: "new-text", type: "text", text: "Hello", originalText: "Hello", version: 1, versionNonce: 1, isDeleted: false },
      ],
      known,
      "reader",
      false,
    );
    expect(upserts).toHaveLength(1);
    expect(upserts[0]!.id).toBe("new-text");
  });

  it("merges remote updates without interrupting an element currently being typed", () => {
    const local = [
      { id: "t-local", type: "text", text: "Typing...", originalText: "Typing...", version: 2, versionNonce: 50, isDeleted: false },
    ];
    const remote: SharedElementRecord[] = [
      {
        id: "t-local",
        created_by: "reader",
        version: 4,
        version_nonce: 10,
        is_deleted: false,
        data: { id: "t-local", type: "text", text: "Old server", originalText: "Old server", version: 4, versionNonce: 10, isDeleted: false },
      },
      ownerNote,
    ];
    const merged = mergeRemoteWhiteboardElements(local, remote, new Set(["t-local"]), "reader", false);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.text).toBe("Typing...");
    expect(merged[1]!.text).toBe("Theorem");

    const cleared = mergeRemoteWhiteboardElements(merged, [], new Set(["t-local"]), "reader", false, true);
    expect(cleared).toHaveLength(0);
  });
});
