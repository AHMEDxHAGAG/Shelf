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
  hasVariablePressure,
  loadWhiteboardPreferences,
  loadWhiteboardState,
  resamplePressures,
  saveWhiteboardPreferences,
  saveWhiteboardState,
  whiteboardFootprint,
  whiteboardStandPoint,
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
    const [cx, cz] = whiteboardFootprint();
    expect(walk.free({ x: cx, z: cz })).toBe(false);

    const stand = whiteboardStandPoint();
    expect(walk.free({ x: stand.x, z: stand.z })).toBe(true);
    expect(Math.hypot(stand.x - cx, stand.z - cz)).toBeLessThanOrEqual(
      WHITEBOARD_PLACEMENT.interactRange,
    );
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
