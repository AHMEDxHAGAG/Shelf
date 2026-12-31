import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let mockElements: Array<Record<string, unknown>> = [];
let mockOnChange: ((elements: readonly Record<string, unknown>[], appState: Record<string, unknown>) => void) | undefined;

const mockApi = {
  getSceneElements: vi.fn(() => mockElements.filter((el) => el.isDeleted !== true)),
  getSceneElementsIncludingDeleted: vi.fn(() => mockElements),
  getAppState: vi.fn(() => ({
    viewBackgroundColor: "#fcfaf5",
    activeTool: { type: "freedraw" },
    openDialog: null,
    openMenu: null,
    openPopup: null,
    editingTextElement: null,
    newElement: null,
  })),
  getFiles: vi.fn(() => ({})),
  updateScene: vi.fn((scene: { elements?: Array<Record<string, unknown>> }) => {
    if (scene.elements) mockElements = scene.elements;
  }),
  resetScene: vi.fn(() => {
    mockElements = [];
  }),
};

const apiMocks = vi.hoisted(() => ({
  fetchSpaceWhiteboard: vi.fn(),
  patchSpaceWhiteboard: vi.fn(),
  clearSpaceWhiteboard: vi.fn(),
}));

vi.mock("@/features/library/whiteboardApi", () => apiMocks);

vi.mock("@excalidraw/excalidraw", () => ({
  CaptureUpdateAction: { NEVER: "NEVER", IMMEDIATELY: "IMMEDIATELY" },
  Excalidraw: ({
    excalidrawAPI,
    onChange,
  }: {
    excalidrawAPI?: (api: typeof mockApi) => void;
    onChange?: typeof mockOnChange;
  }) => {
    mockOnChange = onChange;
    excalidrawAPI?.(mockApi);
    return <div data-testid="mock-excalidraw-canvas" />;
  },
  exportToCanvas: vi.fn(async () => document.createElement("canvas")),
  getSceneVersion: vi.fn(() => 0),
  newElementWith: vi.fn((el: Record<string, unknown>, updates: Record<string, unknown>) => ({
    ...el,
    ...updates,
  })),
}));

import { EXCALIDRAW_ASSET_PATH, ensureExcalidrawAssetPath } from "@/features/library/excalidrawAssets";
import { WhiteboardModal } from "@/features/library/WhiteboardModal";

describe("WhiteboardModal", () => {
  it("sets EXCALIDRAW_ASSET_PATH to self-hosted assets without overriding explicit config", () => {
    expect(window.EXCALIDRAW_ASSET_PATH).toBe(EXCALIDRAW_ASSET_PATH);
    const previous = window.EXCALIDRAW_ASSET_PATH;
    try {
      delete window.EXCALIDRAW_ASSET_PATH;
      ensureExcalidrawAssetPath();
      expect(window.EXCALIDRAW_ASSET_PATH).toBe("/excalidraw/");

      window.EXCALIDRAW_ASSET_PATH = "/custom-excalidraw/";
      ensureExcalidrawAssetPath();
      expect(window.EXCALIDRAW_ASSET_PATH).toBe("/custom-excalidraw/");
    } finally {
      window.EXCALIDRAW_ASSET_PATH = previous;
    }
  });
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockElements = [];
    mockOnChange = undefined;
    apiMocks.fetchSpaceWhiteboard.mockResolvedValue({
      revision: "1",
      reset_revision: "0",
      background_color: "#fcfaf5",
      can_delete_any: false,
      elements: [],
    });
    apiMocks.patchSpaceWhiteboard.mockImplementation(async (_spaceId, body) => ({
      revision: "2",
      reset_revision: "0",
      background_color: body.background_color ?? "#fcfaf5",
      can_delete_any: false,
      elements: (body.upserts ?? []).map((u: Record<string, unknown>) => ({
        ...u,
        created_by: "user-reader",
      })),
    }));
    apiMocks.clearSpaceWhiteboard.mockResolvedValue({
      revision: "3",
      reset_revision: "3",
      background_color: "#fcfaf5",
      can_delete_any: true,
      reset: true,
      elements: [],
    });
  });

  it("backs off unchanged polls and wakes for a remote edit or focus", async () => {
    vi.useFakeTimers();
    const fetch = apiMocks.fetchSpaceWhiteboard;
    const view = render(
      <WhiteboardModal spaceId="quiet" spaceName="Quiet" currentUserId="reader"
        initialCanDeleteAny={false} onClose={vi.fn()} onBoardUpdate={vi.fn()} />,
    );
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    try {
      await tick(0);
      fetch.mockResolvedValue({ unchanged: true, revision: "1" });
      await tick(5600);
      expect(fetch).toHaveBeenCalledTimes(5);
      await tick(4999);
      expect(fetch).toHaveBeenCalledTimes(5);
      fetch.mockResolvedValueOnce({ revision: "2", elements: [], can_delete_any: false });
      await tick(1);
      expect(fetch).toHaveBeenCalledTimes(6);
      await tick(1400);
      expect(fetch).toHaveBeenCalledTimes(7);
      expect(fetch).toHaveBeenLastCalledWith("quiet", "2", expect.any(AbortSignal));
      await tick(4200);
      fireEvent(window, new Event("focus"));
      await tick(0);
      expect(fetch).toHaveBeenCalledTimes(11);
      await tick(1400);
      expect(fetch).toHaveBeenCalledTimes(12);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("renders Excalidraw dialog with stylus pressure controls and closes on Escape / Done", async () => {
    const onClose = vi.fn();
    const onBoardUpdate = vi.fn();
    render(
      <WhiteboardModal
        spaceId="space-1"
        spaceName="Main Reading Room"
        currentUserId="user-reader"
        initialCanDeleteAny={false}
        onClose={onClose}
        onBoardUpdate={onBoardUpdate}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Main Reading Room whiteboard" })).toBeInTheDocument();
    expect(screen.getByTestId("mock-excalidraw-canvas")).toBeInTheDocument();
    expect(screen.getByText("Stylus ready")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Live for all")).toBeInTheDocument());

    // Non-editor does not get the Clear button.
    expect(screen.queryByRole("button", { name: /^Clear$/i })).not.toBeInTheDocument();

    // Toggle pressure curve
    const softBtn = screen.getByRole("button", { name: "Soft" });
    fireEvent.click(softBtn);
    expect(softBtn).toHaveAttribute("aria-pressed", "true");

    // Toggle pen mode (palm rejection)
    const penBtn = screen.getByRole("button", { name: /Pen mode/i });
    fireEvent.click(penBtn);
    expect(penBtn).toHaveAttribute("aria-pressed", "true");
    expect(mockApi.updateScene).toHaveBeenCalledWith({
      appState: { penMode: true, penDetected: true },
    });

    // Simulate pen pointer down pressure telemetry
    const host = screen.getByTestId("mock-excalidraw-canvas").parentElement!;
    const penEvent = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.defineProperty(penEvent, "pointerType", { value: "pen" });
    Object.defineProperty(penEvent, "pressure", { value: 0.72 });
    Object.defineProperty(penEvent, "tiltX", { value: 12 });
    Object.defineProperty(penEvent, "tiltY", { value: -5 });
    host.dispatchEvent(penEvent);
    expect(screen.getByText("Pen · 72% · 12°/-5°")).toBeInTheDocument();

    // Close via Escape
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Close via Done button
    fireEvent.click(screen.getByRole("button", { name: "Close whiteboard" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("reverts unauthorized deletion attempts for non-editors and lets editors clear the board", async () => {
    const ownerEl = {
      id: "owner-note",
      type: "text",
      text: "Shared heading",
      originalText: "Shared heading",
      version: 1,
      versionNonce: 10,
      isDeleted: false,
    };
    apiMocks.fetchSpaceWhiteboard.mockResolvedValue({
      revision: "1",
      reset_revision: "0",
      background_color: "#fcfaf5",
      can_delete_any: false,
      elements: [
        {
          id: ownerEl.id,
          created_by: "user-owner",
          version: 1,
          version_nonce: 10,
          is_deleted: false,
          data: ownerEl,
        },
      ],
    });

    const { unmount } = render(
      <WhiteboardModal
        spaceId="space-1"
        spaceName="Main Reading Room"
        currentUserId="user-reader"
        initialCanDeleteAny={false}
        onClose={vi.fn()}
        onBoardUpdate={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByText("Live for all")).toBeInTheDocument());

    // Reader attempts to delete owner's text element -> reverted with notice.
    act(() => {
      mockElements = [{ ...ownerEl, version: 2, versionNonce: 20, isDeleted: true }];
      mockOnChange?.(mockElements, mockApi.getAppState());
    });
    expect(mockElements[0]!.isDeleted).toBe(false);
    expect(screen.getByText(/Only editors and owners can delete/i)).toBeInTheDocument();

    unmount();

    // Editor+ sees Clear and can clear for everyone.
    apiMocks.fetchSpaceWhiteboard.mockResolvedValue({
      revision: "1",
      reset_revision: "0",
      background_color: "#fcfaf5",
      can_delete_any: true,
      elements: [
        {
          id: ownerEl.id,
          created_by: "user-owner",
          version: 1,
          version_nonce: 10,
          is_deleted: false,
          data: ownerEl,
        },
      ],
    });

    render(
      <WhiteboardModal
        spaceId="space-1"
        spaceName="Main Reading Room"
        currentUserId="user-editor"
        initialCanDeleteAny={true}
        onClose={vi.fn()}
        onBoardUpdate={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: /^Clear$/i })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /^Clear$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirm clear/i }));
    await waitFor(() => expect(apiMocks.clearSpaceWhiteboard).toHaveBeenCalledWith("space-1"));
  });
});
