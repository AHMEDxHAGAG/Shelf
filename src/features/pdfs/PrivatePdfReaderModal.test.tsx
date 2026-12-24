import "../../../tests/setup-jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

const threeMock = vi.hoisted(() => ({
  throwWebGL: false,
  rendererInstances: 0,
  disposedRenderers: 0,
  textureUpdates: 0,
}));

const pdfMock = vi.hoisted(() => ({
  mode: "resolve" as "resolve" | "deferred" | "fatal-range",
  numPages: 10,
  hugePage: false,
  deferRender: false,
  cancelledTasks: 0,
  cleanedPages: 0,
  destroyedTasks: 0,
  lastViewportWidth: 0,
  lastViewportHeight: 0,
  resolveDoc: null as null | ((doc: unknown) => void),
  triggerFatalRange: null as null | ((err: Error) => void),
  renderedPages: [] as number[],
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/pdf.worker.min.mjs",
}));

vi.mock("three", () => {
  class MockWebGLRenderer {
    domElement = document.createElement("canvas");
    constructor() {
      if (threeMock.throwWebGL) {
        throw new Error("WebGL unavailable");
      }
      threeMock.rendererInstances += 1;
    }
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {
      threeMock.disposedRenderers += 1;
    }
  }
  class MockCanvasTexture {
    colorSpace = "";
    set needsUpdate(val: boolean) {
      if (val) threeMock.textureUpdates += 1;
    }
    dispose() {}
  }
  class MockGeometry {
    attributes = {
      position: {
        count: 4,
        getX: () => 0,
        setX: () => {},
        setZ: () => {},
        needsUpdate: false,
      },
    };
    computeVertexNormals() {}
    dispose() {}
  }
  class MockMaterial {
    dispose() {}
  }
  class MockColor {
    setHex() {}
  }
  class MockLight {
    color = new MockColor();
    intensity = 1;
    position = { set() {} };
  }
  class MockScene {
    background: unknown = null;
    add() {}
  }
  class MockCamera {
    aspect = 1;
    position = { set() {} };
    lookAt() {}
    updateProjectionMatrix() {}
  }
  class MockGroup {
    rotation = { x: 0, y: 0 };
    position = { set() {} };
    visible = true;
    add() {}
  }
  class MockMesh {
    position = { set() {} };
  }
  return {
    WebGLRenderer: MockWebGLRenderer,
    CanvasTexture: MockCanvasTexture,
    SRGBColorSpace: "srgb",
    DoubleSide: 2,
    Scene: MockScene,
    PerspectiveCamera: MockCamera,
    Color: MockColor,
    AmbientLight: MockLight,
    DirectionalLight: MockLight,
    Group: MockGroup,
    BoxGeometry: MockGeometry,
    PlaneGeometry: MockGeometry,
    MeshStandardMaterial: MockMaterial,
    Mesh: MockMesh,
  };
});

const apiMock = vi.hoisted(() => ({
  getAnnotations: vi.fn(),
  putAnnotations: vi.fn(),
  replaceChapters: vi.fn(),
}));

vi.mock("./api", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./api")>();
  return {
    ...orig,
    getEditionPdfAnnotations: (...args: unknown[]) => apiMock.getAnnotations(...args),
    putEditionPdfAnnotations: (...args: unknown[]) => apiMock.putAnnotations(...args),
    replaceEditionChapters: (...args: unknown[]) => apiMock.replaceChapters(...args),
  };
});

vi.mock("./rangeTransport", () => ({
  createEditionPdfFetcher: () => vi.fn(),
  createBoundedRangeScheduler: (opts: { onFatalError: (err: Error) => void }) => {
    pdfMock.triggerFatalRange = opts.onFatalError;
    return {
      requestDataRange: vi.fn(),
      abort: vi.fn(),
    };
  },
}));

vi.mock("pdfjs-dist", () => {
  class MockPDFDataRangeTransport {
    requestDataRange = () => {};
    onDataRange = () => {};
  }
  const makeDoc = () => ({
    numPages: pdfMock.numPages,
    cleanup: vi.fn(async () => {}),
    getOutline: vi.fn(async () => [
      { title: "Chapter 1", dest: [0] },
      { title: "Chapter 2", dest: [4] },
    ]),
    getDestination: vi.fn(async () => null),
    getPageIndex: vi.fn(async () => 0),
    getPage: vi.fn(async (pageNum: number) => ({
      getTextContent: vi.fn(async () => ({
        items: [{ str: pageNum === 3 ? "Secret keyword on page three" : `Page ${pageNum} body` }],
      })),
      getViewport: ({ scale }: { scale: number }) => {
        const baseW = pdfMock.hugePage ? 8000 : 600;
        const baseH = pdfMock.hugePage ? 10000 : 800;
        const w = baseW * scale;
        const h = baseH * scale;
        pdfMock.lastViewportWidth = w;
        pdfMock.lastViewportHeight = h;
        return { width: w, height: h };
      },
      render: () => {
        pdfMock.renderedPages.push(pageNum);
        let rejectFn: (err: Error) => void = () => {};
        const promise = pdfMock.deferRender
          ? new Promise<void>((_, reject) => {
              rejectFn = reject;
            })
          : Promise.resolve();
        return {
          promise,
          cancel: () => {
            pdfMock.cancelledTasks += 1;
            const err = new Error("Cancelled");
            err.name = "RenderingCancelledException";
            rejectFn(err);
          },
        };
      },
      cleanup: () => {
        pdfMock.cleanedPages += 1;
      },
    })),
  });

  return {
    GlobalWorkerOptions: { workerSrc: "" },
    PDFDataRangeTransport: MockPDFDataRangeTransport,
    getDocument: vi.fn(() => {
      const promise =
        pdfMock.mode === "deferred"
          ? new Promise((resolve) => {
              pdfMock.resolveDoc = resolve;
            })
          : Promise.resolve(makeDoc());
      return {
        promise,
        destroy: vi.fn(async () => {
          pdfMock.destroyedTasks += 1;
        }),
      };
    }),
  };
});

import PrivatePdfReaderModal, { computeCappedScale } from "./PrivatePdfReaderModal";

const samplePdf: EditionPDF = {
  id: "11111111-1111-1111-1111-111111111111",
  edition_id: "22222222-2222-2222-2222-222222222222",
  original_filename: "sample.pdf",
  byte_size: 1024 * 1024,
  page_count: 10,
  printed_page_offset: 0,
  sha256: "a".repeat(64),
  uploaded_by: "user-1",
  created_at: "2026-12-24T00:00:00Z",
  max_chunk_bytes: 2 * 1024 * 1024,
};

beforeEach(() => {
  threeMock.throwWebGL = false;
  threeMock.rendererInstances = 0;
  threeMock.disposedRenderers = 0;
  threeMock.textureUpdates = 0;
  pdfMock.mode = "resolve";
  pdfMock.numPages = 10;
  pdfMock.hugePage = false;
  pdfMock.deferRender = false;
  pdfMock.cancelledTasks = 0;
  pdfMock.cleanedPages = 0;
  pdfMock.destroyedTasks = 0;
  pdfMock.renderedPages = [];
  pdfMock.resolveDoc = null;
  pdfMock.triggerFatalRange = null;

  apiMock.getAnnotations.mockReset();
  apiMock.putAnnotations.mockReset();
  apiMock.replaceChapters.mockReset();
  apiMock.getAnnotations.mockResolvedValue({
    pdf_id: samplePdf.id,
    version: "0",
    bookmarks: [],
    pages: {},
  });
  apiMock.putAnnotations.mockImplementation(async (_s, _b, _e, body: { bookmarks: unknown[]; pages: Record<string, unknown[]> }) => ({
    pdf_id: samplePdf.id,
    version: "1",
    bookmarks: body.bookmarks,
    pages: body.pages,
  }));

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillStyle: "",
    strokeStyle: "",
    lineCap: "round",
    lineJoin: "round",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillRect: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PrivatePdfReaderModal", () => {
  it("creates the 3D WebGL scene and renders initial spread after async PDF loading completes", async () => {
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(threeMock.rendererInstances).toBe(1);
      expect(threeMock.textureUpdates).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByTestId("pdf-reader-3d-mount").querySelector("canvas")).not.toBeNull();
    expect(pdfMock.renderedPages).toEqual([1, 2]);
  });

  it("falls back to usable 2D canvas mode when WebGL initialization fails", async () => {
    threeMock.throwWebGL = true;
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("pdf-reader-2d-canvas")).toBeInTheDocument();
      expect(pdfMock.renderedPages).toContain(1);
    });
  });

  it("cancels overlapping renders on rapid navigation and unmount, cleans pages, and caps huge page dimensions", async () => {
    pdfMock.hugePage = true;
    pdfMock.deferRender = true;
    const { unmount } = render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(pdfMock.renderedPages.length).toBeGreaterThanOrEqual(1);
    });

    // Huge 8000x10000 page must be capped <= 2048px per side and <= 4,000,000 total pixels.
    expect(pdfMock.lastViewportWidth).toBeLessThanOrEqual(2048);
    expect(pdfMock.lastViewportHeight).toBeLessThanOrEqual(2048);
    expect(pdfMock.lastViewportWidth * pdfMock.lastViewportHeight).toBeLessThanOrEqual(4_000_000);

    // Extreme 100000x100000 page must NOT be floored at 0.1 (which would allocate 100M pixels).
    const extremeScale = computeCappedScale(100_000, 100_000, 1.5);
    expect(extremeScale).not.toBeNull();
    expect(extremeScale!).toBeLessThan(0.1);
    const extremeW = Math.floor(100_000 * extremeScale!);
    const extremeH = Math.floor(100_000 * extremeScale!);
    expect(extremeW).toBeLessThanOrEqual(2048);
    expect(extremeH).toBeLessThanOrEqual(2048);
    expect(extremeW * extremeH).toBeLessThanOrEqual(4_000_000);

    // Non-positive and non-finite page dimensions must be rejected cleanly.
    expect(computeCappedScale(0, 800, 1.5)).toBeNull();
    expect(computeCappedScale(600, -10, 1.5)).toBeNull();
    expect(computeCappedScale(Number.NaN, 800, 1.5)).toBeNull();
    expect(computeCappedScale(Number.POSITIVE_INFINITY, 800, 1.5)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    unmount();

    await waitFor(() => {
      expect(pdfMock.cancelledTasks).toBeGreaterThanOrEqual(1);
      expect(pdfMock.cleanedPages).toBeGreaterThanOrEqual(1);
      expect(threeMock.disposedRenderers).toBe(1);
    });
  });

  it("purges doc/Three.js resources and clears loading state on fatal access failure", async () => {
    pdfMock.mode = "deferred";
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/streaming private pdf/i)).toBeInTheDocument();

    act(() => {
      pdfMock.triggerFatalRange?.(new Error("Access revoked by space owner."));
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/access revoked/i);
    expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument();
    expect(pdfMock.destroyedTasks).toBeGreaterThanOrEqual(1);
    expect(threeMock.disposedRenderers).toBe(1);
  });

  it("deduplicates progress sync across parent rerenders with fresh inline callbacks and surfaces save failures", async () => {
    vi.useFakeTimers();
    const syncSpy = vi.fn(async (_page: number) => true);

    const { rerender } = render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        initialPage={1}
        onSyncPage={(p) => syncSpy(p)}
        onClose={vi.fn()}
      />,
    );

    // Let initial PDF load settle.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Opening at initialPage=1 must NOT trigger an immediate save.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(syncSpy).not.toHaveBeenCalled();

    // Navigate to page 3 -> should save once after 800ms.
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledWith(3);

    // Rerender with a brand-new inline onSyncPage function (simulating parent BookDetailDialog rerender).
    rerender(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        initialPage={3}
        onSyncPage={(p) => syncSpy(p)}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);

    // Navigate to page 5 with a failing save -> surfaces visible warning.
    const failingSync = vi.fn(async (_page: number) => false);
    rerender(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        initialPage={3}
        onSyncPage={(p) => failingSync(p)}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent(/could not save your reading page/i);
  });

  it("stops Escape from bubbling to parent dialogs and restores focus on close", async () => {
    const parentEscape = vi.fn();
    const onClose = vi.fn();

    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    window.addEventListener("keydown", parentEscape);
    try {
      const { unmount } = render(
        <PrivatePdfReaderModal
          spaceId="s1"
          bookId="b1"
          editionId="e1"
          bookTitle="Dune"
          pdf={samplePdf}
          onClose={onClose}
        />,
      );

      expect(screen.getByRole("button", { name: /close reader/i })).toHaveFocus();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(parentEscape).not.toHaveBeenCalled();

      unmount();
      expect(trigger).toHaveFocus();
    } finally {
      window.removeEventListener("keydown", parentEscape);
      trigger.remove();
    }
  });

  it("supports personal bookmarks, undo/redo, and debounced private server persistence", async () => {
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(apiMock.getAnnotations).toHaveBeenCalledTimes(1));

    const bookmarkBtn = screen.getByRole("button", { name: /bookmark this page/i });
    fireEvent.click(bookmarkBtn);
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)");

    // Undo removes the bookmark, Redo restores it.
    fireEvent.click(screen.getByRole("button", { name: /undo annotation/i }));
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (0)");
    fireEvent.click(screen.getByRole("button", { name: /redo annotation/i }));
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)");

    await waitFor(
      () => {
        expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1);
      },
      { timeout: 2500 },
    );
  });

  it("supports in-book text search, reading loupe/zoom, and outline import with explicit user review", async () => {
    const onEditionUpdated = vi.fn();
    apiMock.replaceChapters.mockResolvedValue({
      id: "e1",
      label: "Hardcover",
      isbn13: null,
      ol_edition_id: null,
      pages: 10,
      toc_source: "manual",
      version: "2",
      total: 2,
      chapters: [
        { id: "c1", title: "Chapter 1", position: 0, start_page: 1 },
        { id: "c2", title: "Chapter 2", position: 1, start_page: 5 },
      ],
    });

    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        edition={{
          id: "e1",
          label: "Hardcover",
          isbn13: null,
          ol_edition_id: null,
          pages: 10,
          toc_source: "manual",
          version: "1",
          total: 0,
          chapters: [],
        }}
        canEditBooks
        onEditionUpdated={onEditionUpdated}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument());

    // In-book search finds keyword on page 3 and jumps to it.
    fireEvent.click(screen.getByRole("button", { name: /search in book/i }));
    fireEvent.change(screen.getByLabelText(/search text in pdf/i), { target: { value: "keyword" } });
    fireEvent.click(screen.getByRole("button", { name: /^find$/i }));
    await waitFor(() => expect(screen.getByText(/match 1 of 1/i)).toBeInTheDocument());
    expect(screen.getByText(/page 3 of 10/i)).toBeInTheDocument();

    // Zoom in and toggle reading loupe (auto-switches to 2D).
    fireEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.getByText("125%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /toggle reading loupe/i }));
    expect(screen.getByTestId("pdf-reader-2d-canvas")).toBeInTheDocument();

    // Outline opens without automatically modifying chapters; user must review and confirm.
    fireEvent.click(screen.getByRole("button", { name: /pdf outline/i }));
    await waitFor(() => expect(screen.getByText("Chapter 1")).toBeInTheDocument());
    expect(apiMock.replaceChapters).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /import to chapters/i }));
    expect(screen.getByText(/review chapters and page boundaries before saving/i)).toBeInTheDocument();
    expect(apiMock.replaceChapters).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));
    await waitFor(() => expect(apiMock.replaceChapters).toHaveBeenCalledTimes(1));
    expect(onEditionUpdated).toHaveBeenCalledTimes(1);
  });

  it("turns pages via interactive right-margin pointer drag", async () => {
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument());
    expect(screen.getByText(/page 1 of 10/i)).toBeInTheDocument();

    const mount3d = screen.getByTestId("pdf-reader-3d-mount");
    const stage = mount3d.parentElement!;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 900, clientY: 300 });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 600, clientY: 300 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 600, clientY: 300 });

    await waitFor(() => expect(screen.getByText(/page 3 of 10/i)).toBeInTheDocument());
  });
});
