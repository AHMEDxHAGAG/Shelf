import { GraphicsProvider, GraphicsSettings } from "@/features/library/GraphicsPreferences";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import type { components } from "@/api/generated/schema";
import {
  CAMERA_PERSPECTIVE_STORAGE_KEY,
  THIRD_PERSON_MAX_DISTANCE,
  THIRD_PERSON_MIN_DISTANCE,
  THIRD_PERSON_PITCH_MAX,
  THIRD_PERSON_PITCH_MIN,
  ThirdPersonCameraRig,
  clampPitchForPerspective,
  clampThirdPersonCameraBounds,
  loadSavedCameraPerspective,
  saveCameraPerspective,
} from "@/features/library/cameraRig";
import {
  HIGH_GRAPHICS_STORAGE_KEY,
  computeRoomPixelRatio,
  detectDefaultHighGraphics,
  getGraphicsProfile,
  isSoftwareWebGLRenderer,
  suggestedTier,
} from "@/features/library/graphicsSettings";
import { LibraryBookRenderer } from "@/features/library/bookRenderer";
import { buildLibraryCatalogLayout } from "@/features/library/layout";
import { validateRoomManifest, type RoomManifest } from "@/features/library/manifest";
import { LiveLibraryView as LibraryView, type LiveLibraryViewProps } from "@/features/library/LiveLibraryView";
import { useRoomAudio } from "@/features/library/roomAudio";

const setPerspectiveSpy = vi.fn();
const setGraphicsTierSpy = vi.fn();
let capturedCallbacks: { onError?: (message: string) => void; onReady?: () => void; onWalk?: () => void } | null = null;

vi.mock("@/features/library/sceneController", () => ({
  LibrarySceneController: class {
    constructor(_host: HTMLElement, _manifest: RoomManifest, private readonly callbacks: { onReady?: () => void; onWalk?: () => void }) {
      capturedCallbacks = callbacks;
      callbacks.onReady?.();
    }
    setDebugVisible() {}
    setPaused() {}
    setBottomInset() {}
    setReducedMotion() {}
    setFocusedBook() {}
    setCameraPerspective = setPerspectiveSpy;
    setGraphicsTier = setGraphicsTierSpy;
    adjustThirdPersonZoom() {}
    standUp() { return true; }
    updatePresence() {}
    updateCatalog() {}
    walkAround() { this.callbacks.onWalk?.(); }
    setCarriedBook() {}
    getHeldBookRect() { return null; }
    focusBay() {}
    focusBook() {}
    dispose() {}
  },
}));

const rawManifest = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/library/manifest.json"), "utf8"),
);
const realManifest: RoomManifest = validateRoomManifest(rawManifest);

describe("ThirdPersonCameraRig", () => {
  it("follows moving targets with frame-rate-independent exponential smoothing", () => {
    const simulate = (fps: number) => {
      const rig = new ThirdPersonCameraRig();
      const dt = 1 / fps;
      rig.reset({ x: 4, z: 4, yaw: 0, zone: "desks" });
      let x = 4;
      let res = rig.update({
        pose: { x, z: 4, yaw: 0, zone: "desks" },
        yaw: 0,
        pitch: -0.24,
        dt,
        reducedMotion: false,
      });
      for (let i = 0; i < fps * 2; i += 1) {
        x += 2.35 * dt;
        res = rig.update({
          pose: { x, z: 4, yaw: 0, zone: "desks" },
          yaw: 0,
          pitch: -0.24,
          dt,
          reducedMotion: false,
        });
      }
      // Compare trailing distance of camera x relative to avatar x
      return x - res.position.x;
    };

    const lag30 = simulate(30);
    const lag144 = simulate(144);
    expect(Math.abs(lag30 - lag144)).toBeLessThan(0.06);
  });

  it("pushes in immediately on wall occlusion, fades avatar when tight, and extends smoothly when clear", () => {
    const rig = new ThirdPersonCameraRig();
    const pose = { x: 6, z: 5, yaw: Math.PI, zone: "desks" as const };
    rig.reset(pose);

    // Place a wall 0.75m behind the avatar (camera looks along -Z, so behind is +Z)
    const colliders = new THREE.Group();
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(6, 4, 0.2),
      new THREE.MeshBasicMaterial(),
    );
    wall.position.set(6, 1.5, 5.85);
    wall.updateMatrixWorld(true);
    colliders.add(wall);

    const blocked = rig.update({
      pose,
      yaw: 0,
      pitch: -0.15,
      dt: 1 / 60,
      reducedMotion: false,
      colliders,
    });
    expect(blocked.colliding).toBe(true);
    expect(blocked.currentDistance).toBeLessThan(0.75);
    expect(blocked.position.z).toBeLessThan(5.75);
    expect(blocked.avatarOpacity).toBeLessThan(1);

    // Move wall far away and verify smooth recovery (not instant jump)
    wall.position.set(6, 1.5, 12);
    wall.updateMatrixWorld(true);
    rig.invalidateCollisionCache();
    const recovering = rig.update({
      pose,
      yaw: 0,
      pitch: -0.15,
      dt: 1 / 60,
      reducedMotion: false,
      colliders,
    });
    expect(recovering.colliding).toBe(false);
    expect(recovering.currentDistance).toBeGreaterThan(blocked.currentDistance);
    expect(recovering.currentDistance).toBeLessThan(rig.desiredDistance);

    for (let i = 0; i < 60; i += 1) {
      rig.update({
        pose,
        yaw: 0,
        pitch: -0.15,
        dt: 1 / 60,
        reducedMotion: false,
        colliders,
      });
    }
    expect(rig.currentDistance).toBeCloseTo(rig.desiredDistance, 1);
  });

  it("clamps zoom distance, pitch limits, room bounds, and mezzanine soffit", () => {
    const rig = new ThirdPersonCameraRig();
    rig.adjustDistance(-50);
    expect(rig.desiredDistance).toBe(THIRD_PERSON_MIN_DISTANCE);
    rig.adjustDistance(50);
    expect(rig.desiredDistance).toBe(THIRD_PERSON_MAX_DISTANCE);

    expect(clampPitchForPerspective(-2, "third-person")).toBe(THIRD_PERSON_PITCH_MIN);
    expect(clampPitchForPerspective(2, "third-person")).toBe(THIRD_PERSON_PITCH_MAX);

    const groundUnderGallery = clampThirdPersonCameraBounds(
      new THREE.Vector3(-10, 3.8, -1.0),
      { x: 5, z: 1, yaw: 0, zone: "stacks" },
    );
    expect(groundUnderGallery.x).toBeGreaterThanOrEqual(0.5);
    expect(groundUnderGallery.z).toBeGreaterThanOrEqual(0.45);
    expect(groundUnderGallery.y).toBeLessThanOrEqual(4.26);
  });

  it("gently steers orbit yaw behind moving avatar after manual orbit cooldown", () => {
    const rig = new ThirdPersonCameraRig();
    rig.markManualOrbit(1000);
    // Within cooldown: does not fight user drag
    expect(rig.steerYawBehind(0, 0, 0.05, 1200, false)).toBe(0);
    // After cooldown: steers toward behind avatar (avatar facing yaw=0 -> behind yaw=PI)
    const steered = rig.steerYawBehind(0.5, 0, 0.1, 2000, false);
    expect(steered).toBeGreaterThan(0.5);
  });

  it("persists camera perspective cleanly", () => {
    localStorage.removeItem(CAMERA_PERSPECTIVE_STORAGE_KEY);
    expect(loadSavedCameraPerspective()).toBe("third-person");
    saveCameraPerspective("first-person");
    expect(loadSavedCameraPerspective()).toBe("first-person");
    saveCameraPerspective("third-person");
    expect(loadSavedCameraPerspective()).toBe("third-person");
  });
});

describe("graphicsSettings", () => {
  afterEach(() => {
    localStorage.removeItem(HIGH_GRAPHICS_STORAGE_KEY);
  });

  it("defaults High Graphics OFF on lower-end, mobile, reduced-motion, or software WebGL devices", () => {
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 4, deviceMemory: 8, viewportWidth: 1440, coarsePointer: false })).toBe(false);
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 8, deviceMemory: 4, viewportWidth: 1440, coarsePointer: false })).toBe(false);
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 8, deviceMemory: 8, viewportWidth: 390, coarsePointer: true })).toBe(false);
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 12, deviceMemory: 16, viewportWidth: 1440, coarsePointer: false, reducedMotion: true })).toBe(false);
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 12, deviceMemory: 16, viewportWidth: 1440, coarsePointer: false, rendererString: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))" })).toBe(false);
    expect(isSoftwareWebGLRenderer("ANGLE (Google, SwiftShader)")).toBe(true);
    expect(isSoftwareWebGLRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)")).toBe(false);
    expect(detectDefaultHighGraphics({ hardwareConcurrency: 8, deviceMemory: 8, viewportWidth: 1440, coarsePointer: false, rendererString: "NVIDIA GeForce RTX" })).toBe(true);
  });

  it("suggests the equivalent legacy quality without silently opting into High", () => {
    localStorage.setItem(HIGH_GRAPHICS_STORAGE_KEY, "on");
    expect(suggestedTier()).toBe("medium");
    localStorage.setItem(HIGH_GRAPHICS_STORAGE_KEY, "off");
    expect(suggestedTier()).toBe("low");
    const ratios = (["low", "medium", "high"] as const).map(tier => computeRoomPixelRatio(1920, 1080, 2, true, tier));
    expect(ratios[0]).toBeLessThan(ratios[1]!);
    expect(ratios[1]).toBeLessThan(ratios[2]!);
  });

  it("asks once per account on this device and lets settings change the saved choice", () => {
    const app = (id: string) => <GraphicsProvider userId={id}><GraphicsSettings /></GraphicsProvider>;
    const first = render(app("first"));
    fireEvent.click(screen.getByLabelText("High"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByLabelText("Low"));
    first.unmount();
    const second = render(app("first"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Low")).toBeChecked();
    second.rerender(app("second"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Account settings");
    second.unmount();
    localStorage.removeItem("shelf.graphics.first");
  });
});

describe("Batched Spine Atlas and Third-Person Avatar Visibility", () => {
  it("renders 60+ nearby book spines in a single batched atlas mesh and updates on graphics profile change", () => {
    const cards: components["schemas"]["Card"][] = Array.from({ length: 64 }, (_, i) => ({
      id: `b-${i}`,
      title: `Volume ${i + 1}`,
      author: "Author",
      cover: null,
      version: "1",
      readers: [],
    }));
    const layout = buildLibraryCatalogLayout(cards, realManifest);
    const renderer = new LibraryBookRenderer();
    renderer.setPlacements(layout.placements, null);
    renderer.setHighlightState({ hoveredBookId: null, focusedBookId: null, focusedBayId: "rear_bay_1" });

    expect(renderer.spineLabelCount).toBeGreaterThan(20);
    // Zero per-book SpineLabel_* child meshes — all spines live in one atlas mesh!
    const perBookSpineMeshes = renderer.group.children.filter((c) => c.name.startsWith("SpineLabel_"));
    expect(perBookSpineMeshes).toHaveLength(0);
    expect(renderer.spineAtlasMesh.visible).toBe(true);

    renderer.setGraphicsProfile(getGraphicsProfile("medium"), 8);
    expect(renderer.spineAtlasMesh.receiveShadow).toBe(true);
    renderer.setGraphicsProfile(getGraphicsProfile("low"), 8);
    expect(renderer.spineAtlasMesh.receiveShadow).toBe(false);
    renderer.dispose();
  });
});

describe("LiveLibraryView third-person and High Graphics HUD controls", () => {
  beforeEach(() => {
    setPerspectiveSpy.mockClear();
    localStorage.removeItem("shelf.graphics.guest");
    setGraphicsTierSpy.mockClear();
    localStorage.removeItem(CAMERA_PERSPECTIVE_STORAGE_KEY);
    localStorage.removeItem(HIGH_GRAPHICS_STORAGE_KEY);
    localStorage.setItem("shelf.guide.v2.u1", "seen");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as WebGL2RenderingContext);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/library/manifest.json")) {
          return new Response(JSON.stringify(realManifest), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderView() {
    const member: components["schemas"]["Member"] = {
      profile: { id: "u1", display_name: "Ahmed", avatar_url: null },
      is_owner: true,
      flags: { can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true },
      version: "1",
      joined_at: "2026-12-01T00:00:00Z",
      room_slot: 0,
    };
    const space: components["schemas"]["Space"] = {
      id: "sp-tp",
      name: "Hagag",
      revision: "1",
      my_membership: member,
      member_count: 1,
      max_members: 20,
    };
    function Harness() {
      const presence = {
        roster: [{ user_id: "u1", state: "browsing" as const, slot: 0 }],
        onlineCount: 1,
        status: "live" as const,
        myState: "browsing" as const,
        manualReading: false,
        pdfReading: false,
        serverTime: "2026-12-28T12:00:00Z",
        startManualReading: vi.fn(),
        stopManualReading: vi.fn(),
        setPdfReadingActive: vi.fn(),
        retry: vi.fn(),
      };
      const audio = useRoomAudio(presence, "u1", space.id);
      const props: LiveLibraryViewProps = {
        audio,
        canJoinVoice: true,
        space,
        currentUserId: "u1",
        allBooks: [],
        filteredBooks: [],
        members: [member],
        membersById: { u1: member },
        presence,
        browsing: true,
        headingRef: { current: null },
        searchInputRef: { current: null },
        query: "",
        onQueryChange: vi.fn(),
        statusFilter: "all",
        onStatusFilterChange: vi.fn(),
        readerFilter: "all",
        onReaderFilterChange: vi.fn(),
        noChaptersOnly: false,
        onToggleNoChapters: vi.fn(),
        collectionFilter: "all",
        onCollectionFilterChange: vi.fn(),
        collections: [],
        tagFilter: "all",
        onTagFilterChange: vi.fn(),
        availableTags: [],
        sort: "recently_added",
        onSortChange: vi.fn(),
        hasFilters: false,
        resultSummary: "0 books",
        myProgressCounts: { all: 0, inProgress: 0, finished: 0 },
        onClearAllFilters: vi.fn(),
        canAddBooks: true,
        canSeeInvites: true,
        canTransferCatalog: false,
        canExportCatalog: false,
        canDeleteBooks: true,
        isOwner: true,
        trashCount: 0,
        hasActivityUnread: false,
        sound: false,
        reducedMotion: false,
        continueReading: null,
        onToggleSound: vi.fn(),
        onSelectBook: vi.fn(),
        onBookOpenSound: vi.fn(),
        onOpenAdd: vi.fn(),
        onOpenMembers: vi.fn(),
        onOpenInvites: vi.fn(),
        onOpenTrash: vi.fn(),
        onOpenActivity: vi.fn(),
        onOpenStudy: vi.fn(),
        onOpenCollections: vi.fn(),
        onOpenTransfer: vi.fn(),
        onOpenRename: vi.fn(),
        onOpenDeleteSpace: vi.fn(),
        onOpenShortcuts: vi.fn(),
        onOpenSpaceSwitcher: vi.fn(),
        onOpenPortfolio: vi.fn(),
        findOpenSignal: 0,
        lastClosedBookId: null,
        onRestoreHandled: vi.fn(),
      };
      return <LibraryView {...props} />;
    }
    return render(<Harness />);
  }

  it("retries a failed room in low graphics without overwriting the saved preference", async () => {
    localStorage.setItem("shelf.graphics.guest", "high");
    renderView();
    const shell = await screen.findByRole("region", { name: "Hagag 3D library" });
    await waitFor(() => expect(shell).toHaveAttribute("data-scene-ready", "true"));
    expect(shell).toHaveAttribute("data-graphics", "high");
    act(() => capturedCallbacks?.onError?.("The room stopped rendering."));
    fireEvent.click(await screen.findByRole("button", { name: /Retry library/i }));
    await waitFor(() => expect(shell).toHaveAttribute("data-scene-ready", "true"));
    expect(shell).toHaveAttribute("data-graphics", "low");
    expect(localStorage.getItem("shelf.graphics.guest")).toBe("high");
  });

  it("toggles camera perspective via button and V key and persists graphics tier", async () => {
    renderView();
    const shell = await screen.findByRole("region", { name: "Hagag 3D library" });
    await waitFor(() => expect(shell).toHaveAttribute("data-scene-ready", "true"));
    expect(shell).toHaveAttribute("data-perspective", "third-person");

    // Start walking and toggle perspective via HUD button
    fireEvent.click(screen.getAllByRole("button", { name: /^Walk$/i })[0]!);
    const modeBtn = await screen.findByRole("button", { name: /Third-person view active/i }, { timeout: 3000 });
    expect(modeBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(modeBtn);
    expect(shell).toHaveAttribute("data-perspective", "first-person");
    expect(localStorage.getItem(CAMERA_PERSPECTIVE_STORAGE_KEY)).toBe("first-person");
    expect(setPerspectiveSpy).toHaveBeenLastCalledWith("first-person");

    // Press V to switch back to third-person
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true }));
    });
    expect(shell).toHaveAttribute("data-perspective", "third-person");
    expect(localStorage.getItem(CAMERA_PERSPECTIVE_STORAGE_KEY)).toBe("third-person");

    fireEvent.click(screen.getByRole("button", { name: "More library tools" }));
    for (const label of ["High", "Medium", "Low"]) {
      const tier = label.toLowerCase();
      const input = await screen.findByRole("radio", { name: label });
      fireEvent.click(input);
      expect(input).toBeChecked();
      expect(localStorage.getItem("shelf.graphics.guest")).toBe(tier);
      expect(shell).toHaveAttribute("data-graphics", tier);
      expect(setGraphicsTierSpy).toHaveBeenLastCalledWith(tier);
    }
  });
});
