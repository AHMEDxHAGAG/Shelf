import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockApi = {
  getSceneElements: vi.fn(() => []),
  getAppState: vi.fn(() => ({
    viewBackgroundColor: "#fcfaf5",
    activeTool: { type: "freedraw" },
    openDialog: null,
    openMenu: null,
    openPopup: null,
  })),
  getFiles: vi.fn(() => ({})),
  updateScene: vi.fn(),
  resetScene: vi.fn(),
};

vi.mock("@excalidraw/excalidraw", () => ({
  Excalidraw: ({ excalidrawAPI }: { excalidrawAPI?: (api: typeof mockApi) => void }) => {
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

import { WhiteboardModal } from "@/features/library/WhiteboardModal";

describe("WhiteboardModal", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("renders Excalidraw dialog with stylus pressure controls and closes on Escape / Done", () => {
    const onClose = vi.fn();
    const onBoardUpdate = vi.fn();
    render(
      <WhiteboardModal
        spaceId="space-1"
        spaceName="Main Reading Room"
        onClose={onClose}
        onBoardUpdate={onBoardUpdate}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Main Reading Room whiteboard" })).toBeInTheDocument();
    expect(screen.getByTestId("mock-excalidraw-canvas")).toBeInTheDocument();
    expect(screen.getByText("Stylus ready")).toBeInTheDocument();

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
});
