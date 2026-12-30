import "../../../tests/setup-jest-dom";
import "fake-indexeddb/auto";
import { forgetReaderDrafts, pendingFor } from "./readerDrafts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditionPDF, PDFAnnotationStroke } from "./api";

import type { MarkHandlers } from "./PageMarks";
import type { MarkSelection } from "./markSelection";

interface TestOutlineNode { title: string; dest: number[]; items?: TestOutlineNode[] }

const folioMock = vi.hoisted(() => ({
  throwWebGL: false,
  marks: {} as MarkHandlers,
  instances: 0,
  disposed: 0,
  lastLighting: "",
  lastZoom: 1,
  lastPage: 1,
  lastAnnotationsCount: 0,
  lastBookmarkCount: 0,
  lastAppearance: { material: "cloth", cloth: "#5c1f22", paper: "wove", tiltDeg: 0, readingDirection: "ltr" },
  onEraseStrokes: null as null | ((erased: ReadonlyMap<number, ReadonlySet<string>>) => void),
  onMoveStrokes: null as null | ((page: number, ids: ReadonlySet<string>, du: number, dv: number, aspect: number) => void),
  onSelectionChange: null as null | ((selection: MarkSelection | null) => void),
  lastSelection: null as MarkSelection | null,
  lastTool: "read",
  lastWidth: 0,
  lastInkColor: "#1d4ed8",
  resetCalls: 0,
  onPageChange: null as null | ((page: number) => void),
  onZoomChange: null as null | ((zoom: number) => void),
  onTiltChange: null as null | ((tilt: number) => void),
  onCommitStroke: null as null | ((page: number, stroke: PDFAnnotationStroke) => void),
  activeTask: null as null | { cancel: () => void; promise: Promise<unknown> },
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
  outline: null as TestOutlineNode[] | null,
}));

vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", () => ({
  default: "/pdf.worker.min.mjs",
}));

vi.mock("./FolioBookView", () => ({
  DEFAULT_TILT_DEG: 0,
  FOLIO_VIEW_ANGLES: [
    { label: "Overhead", tiltDeg: 0 },
    { label: "Balanced", tiltDeg: 11 },
    { label: "Classic", tiltDeg: 22 },
  ],
  FOLIO_CLOTH_SWATCHES: [
    { hex: "#5c1f22", label: "Morocco red" },
    { hex: "#1d2f52", label: "Navy" },
  ],
  pickDefaultCloth: () => "#5c1f22",
  createFolioBookView: (opts: MarkHandlers & {
    onEraseStrokes?: (erased: ReadonlyMap<number, ReadonlySet<string>>) => void;
    onMoveStrokes?: (page: number, ids: ReadonlySet<string>, du: number, dv: number, aspect: number) => void;
    onSelectionChange?: (selection: MarkSelection | null) => void;
    container: HTMLElement;
    lighting: string;
    appearance?: { material: string; cloth: string; paper: string; tiltDeg?: number };
    zoom: number;
    initialPage: number;
    onPageChange: (p: number) => void;
    onZoomChange?: (z: number) => void;
    onTiltChange?: (tilt: number) => void;
    onCommitStroke?: (page: number, stroke: PDFAnnotationStroke) => void;
    onWebGLUnavailable?: () => void;
  }) => {
    if (folioMock.throwWebGL) {
      opts.onWebGLUnavailable?.();
      return null;
    }
    folioMock.marks = opts;
    folioMock.onEraseStrokes = opts.onEraseStrokes ?? null;
    folioMock.onMoveStrokes = opts.onMoveStrokes ?? null;
    folioMock.onSelectionChange = opts.onSelectionChange ?? null;
    folioMock.instances += 1;
    folioMock.lastLighting = opts.lighting;
    if (opts.appearance) folioMock.lastAppearance = { ...folioMock.lastAppearance, ...opts.appearance };
    folioMock.lastZoom = opts.zoom;
    folioMock.lastPage = opts.initialPage;
    folioMock.onPageChange = opts.onPageChange;
    folioMock.onZoomChange = opts.onZoomChange ?? null;
    folioMock.onTiltChange = opts.onTiltChange ?? null;
    folioMock.onCommitStroke = opts.onCommitStroke ?? null;
    const canvas = document.createElement("canvas");
    opts.container.innerHTML = "";
    opts.container.appendChild(canvas);

    let disposed = false;
    return {
      setDocument: async (doc: {
        getPage: (n: number) => Promise<{
          getViewport: (o: { scale: number }) => { width: number; height: number };
          render: () => { promise: Promise<void>; cancel: () => void };
          cleanup: () => void;
        }>;
      }) => {
        for (const p of [1, 2]) {
          if (disposed) return;
          const page = await doc.getPage(p);
          try {
            const vp = page.getViewport({ scale: 1 });
            const scale = computeCappedScale(vp.width, vp.height, 1.5);
            if (scale !== null) page.getViewport({ scale });
            const task = page.render();
            folioMock.activeTask = task;
            await task.promise.catch(() => {});
            folioMock.activeTask = null;
          } finally {
            page.cleanup();
          }
        }
      },
      focusPage: vi.fn(),
      goToPage: (p: number) => {
        folioMock.lastPage = p;
      },
      turnBy: (d: number) => {
        folioMock.lastPage += d * 2;
      },
      setLighting: (l: string) => {
        folioMock.lastLighting = l;
      },
      setAppearance: (a: { material?: string; cloth?: string; paper?: string; tiltDeg?: number }) => {
        folioMock.lastAppearance = { ...folioMock.lastAppearance, ...a };
      },
      setTool: (tool: string, color: string, width: number) => {
        folioMock.lastWidth = width;
        folioMock.lastTool = tool;
        folioMock.lastInkColor = color;
      },
      setSelection: (selection: MarkSelection | null) => {
        folioMock.lastSelection = selection;
      },
      setBookmarks: (b: unknown[]) => {
        folioMock.lastBookmarkCount = b.length;
      },
      setZoom: (z: number) => {
        folioMock.lastZoom = z;
      },
      resetView: () => {
        folioMock.resetCalls += 1;
        folioMock.lastZoom = 1;
      },
      setAnnotations: (pages: Record<string, unknown[]>) => {
        folioMock.lastAnnotationsCount = Object.values(pages).reduce((s, a) => s + a.length, 0);
      },
      resize: () => {},
      dispose: () => {
        if (disposed) return;
        disposed = true;
        folioMock.disposed += 1;
        try {
          folioMock.activeTask?.cancel();
        } catch {
          // ignore
        }
        folioMock.activeTask = null;
        if (canvas.parentNode === opts.container) {
          opts.container.removeChild(canvas);
        }
      },
    };
  },
}));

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

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => {
  class MockPDFDataRangeTransport {
    requestDataRange = () => {};
    onDataRange = () => {};
  }
  const makeDoc = () => ({
    numPages: pdfMock.numPages,
    cleanup: vi.fn(async () => {}),
    getOutline: vi.fn(async () => pdfMock.outline ?? [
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

import { ApiError } from "@/api/client";
import { ReaderDeskContext, type ReaderDesk } from "../library/deskTransition";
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
  folioMock.throwWebGL = false;
  folioMock.instances = 0;
  folioMock.disposed = 0;
  folioMock.lastLighting = "";
  folioMock.lastZoom = 1;
  folioMock.lastPage = 1;
  folioMock.lastAnnotationsCount = 0;
  folioMock.lastSelection = null;
  folioMock.onMoveStrokes = null;
  folioMock.onSelectionChange = null;
  folioMock.lastBookmarkCount = 0;
  folioMock.lastAppearance = { material: "cloth", cloth: "#5c1f22", paper: "wove", tiltDeg: 0, readingDirection: "ltr" };
  folioMock.onEraseStrokes = null;
  folioMock.lastTool = "read";
  folioMock.lastInkColor = "#1d4ed8";
  folioMock.resetCalls = 0;
  folioMock.onPageChange = null;
  folioMock.onZoomChange = null;
  folioMock.onTiltChange = null;
  folioMock.onCommitStroke = null;
  folioMock.activeTask = null;
  window.localStorage.clear();
  pdfMock.mode = "resolve";
  pdfMock.numPages = 10;
  pdfMock.hugePage = false;
  pdfMock.deferRender = false;
  pdfMock.cancelledTasks = 0;
  pdfMock.cleanedPages = 0;
  pdfMock.destroyedTasks = 0;
  pdfMock.renderedPages = [];
  pdfMock.outline = null;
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
    fillText: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 55 }),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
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
  function renderDesk() {
    // jsdom lacks the platform dialog methods.
    const original = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = original(tag);
      if (tag === "dialog") Object.assign(el, {
        showModal: () => el.setAttribute("open", ""),
        close: () => el.removeAttribute("open"),
      });
      return el;
    }) as typeof document.createElement);
    const onClose = vi.fn();
    const onSyncPage = vi.fn<() => boolean | Promise<boolean>>(() => true);
    const desk = {
      books: [
        { id: "b1", title: "Dune", author: "Herbert", readers: [] },
        { id: "b2", title: "The Dispossessed", author: "Le Guin", readers: [] },
      ],
      switchBook: vi.fn(), userId: "me", canJoin: true,
      members: { guest: { profile: { display_name: "Sam" } } },
      roster: [{ user_id: "guest", pose: { voice: "v1", mic: true } }],
      audio: { voiceId: "me", station: "quiet", unlock: vi.fn(), muted: new Set(), levels: new Map(),
        voices: 1, volume: 0.4, setVoices: vi.fn(), setVolume: vi.fn(), setLevel: vi.fn(), toggleUser: vi.fn() },
    } as unknown as ReaderDesk;
    render(<ReaderDeskContext.Provider value={desk}>
      <PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune"
        pdf={samplePdf} onClose={onClose} onSyncPage={onSyncPage} />
    </ReaderDeskContext.Provider>);
    return { desk, onClose, onSyncPage };
  }

  it("mixes audio without changing pages and returns focus on Escape", async () => {
    const { desk, onClose } = renderDesk();
    const button = screen.getByRole("button", { name: "Room audio" });
    button.focus();
    fireEvent.click(button);
    const mixer = screen.getByRole("dialog", { name: "Room audio" });
    for (const [name, value] of [["Voice volume", "53"], ["Radio volume", "27"], ["Sam volume", "64"]]) {
      fireEvent.change(within(mixer).getByLabelText(name!), { target: { value } });
    }
    expect(desk.audio.setVoices).toHaveBeenCalledWith(0.53);
    expect(desk.audio.setVolume).toHaveBeenCalledWith(0.27);
    expect(desk.audio.setLevel).toHaveBeenCalledWith("guest", 0.64);
    fireEvent.click(within(mixer).getByLabelText("Mute Sam"));
    expect(desk.audio.toggleUser).toHaveBeenCalledWith("guest");
    fireEvent.keyDown(mixer, { key: "PageDown" });
    fireEvent.keyDown(mixer, { key: "Escape" });
    expect(button).toHaveFocus();
    expect(screen.getByLabelText("Current page")).toHaveValue("1");
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(folioMock.instances).toBe(1));
  });

  it("saves marks and pending progress before switching books from the seat", async () => {
    const { desk, onClose, onSyncPage } = renderDesk();
    await waitFor(() => expect(screen.getByLabelText("Bookmark this page")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Bookmark this page"));
    fireEvent.click(screen.getByLabelText("Next"));
    fireEvent.click(screen.getByRole("button", { name: "Switch book" }));
    const picker = screen.getByRole("dialog", { name: "Switch book" });
    expect(within(picker).getByRole("button", { name: /Dune/ })).toBeDisabled();
    fireEvent.change(within(picker).getByRole("searchbox"), { target: { value: "guin" } });
    expect(within(picker).queryByText("Dune")).toBeNull();
    fireEvent.click(within(picker).getByText("The Dispossessed"));
    await waitFor(() => expect(desk.switchBook).toHaveBeenCalledWith("b2"));
    expect(apiMock.putAnnotations).toHaveBeenCalledOnce();
    expect(onSyncPage).toHaveBeenCalledWith(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps a new mark made while a book switch waits for progress", async () => {
    const { desk, onSyncPage } = renderDesk();
    let resolve!: (ok: boolean) => void;
    onSyncPage.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done; }));
    await waitFor(() => expect(screen.getByLabelText("Bookmark this page")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Next"));
    fireEvent.click(screen.getByRole("button", { name: "Switch book" }));
    fireEvent.click(screen.getByText("The Dispossessed"));
    await waitFor(() => expect(onSyncPage).toHaveBeenCalled());
    fireEvent.click(screen.getByLabelText("Bookmark this page"));
    resolve(true);
    await waitFor(() => expect(desk.switchBook).toHaveBeenCalledWith("b2"));
    expect(apiMock.putAnnotations).toHaveBeenCalledOnce();
  });

  it("stays with the current book if its private marks cannot be flushed", async () => {
    const { desk } = renderDesk();
    apiMock.putAnnotations.mockRejectedValue(new Error("Offline"));
    await waitFor(() => expect(screen.getByLabelText("Bookmark this page")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Bookmark this page"));
    fireEvent.click(screen.getByRole("button", { name: "Switch book" }));
    fireEvent.click(screen.getByText("The Dispossessed"));
    await screen.findByText(/Unsaved private marks/);
    expect(desk.switchBook).not.toHaveBeenCalled();
  });

  it("dismisses the top control first and recognizes a bookmark on the facing page", async () => {
    apiMock.getAnnotations.mockResolvedValueOnce({
      pdf_id: samplePdf.id, version: "1", pages: {},
      bookmarks: [{ page: 3, label: "Facing", created_at: "2026-12-24T00:00:00Z" }],
    });
    const close = vi.fn();
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={close} />);
    const button = (name: RegExp) => screen.getByRole("button", { name });
    await waitFor(() => expect(button(/pen tool/i)).toBeEnabled());
    fireEvent.click(button(/^next$/i));
    expect(button(/remove page bookmark/i)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button(/pen tool/i));
    fireEvent.click(button(/personal bookmarks/i));
    fireEvent.click(button(/more reader controls/i));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(button(/more reader controls/i)).toHaveAttribute("aria-expanded", "false");
    expect(button(/personal bookmarks/i)).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(button(/personal bookmarks/i)).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(button(/pen tool/i)).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button(/book settings/i));
    fireEvent.pointerDown(document.body);
    expect(button(/book settings/i)).toHaveAttribute("aria-expanded", "false");
    expect(close).not.toHaveBeenCalled();
  });

  it("jumps to an exact page, clamps entry and lets Escape cancel without closing", async () => {
    const close = vi.fn();
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Pages" pdf={samplePdf} onClose={close} />);
    await waitFor(() => expect(folioMock.instances).toBe(1));
    const field = screen.getByLabelText("Current page");
    const slider = screen.getByRole("slider", { name: "Page slider" });
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    field.focus();
    fireEvent.change(field, { target: { value: "7" } });
    expect(folioMock.lastPage).toBe(1);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(folioMock.lastPage).toBe(7);
    act(() => folioMock.onPageChange?.(6));
    expect(field).toHaveValue("7");
    expect(slider).toHaveValue("7");
    field.focus();
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field).toHaveValue("7");
    expect(close).not.toHaveBeenCalled();
    field.focus();
    fireEvent.change(field, { target: { value: "999" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("10");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("previews page drags before jumping and supports vertical slider keyboard changes", async () => {
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Pages" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(folioMock.instances).toBe(1));
    const pages = screen.getByLabelText("Page slider");
    const zoom = screen.getByLabelText("Zoom level");
    expect(zoom).toHaveAttribute("aria-orientation", "vertical");
    pages.setPointerCapture = vi.fn();
    fireEvent.pointerDown(pages, { pointerId: 1, button: 0 });
    fireEvent.change(pages, { target: { value: "6" } });
    expect(screen.getByLabelText("Current page")).toHaveValue("6");
    expect(folioMock.lastPage).toBe(1);
    fireEvent.pointerUp(pages, { pointerId: 1 });
    expect(folioMock.lastPage).toBe(6);
    fireEvent.change(zoom, { target: { value: "175" } });
    expect(folioMock.lastZoom).toBe(1.75);
    fireEvent.change(pages, { target: { value: "8" } });
    expect(folioMock.lastPage).toBe(8);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(folioMock.lastPage).toBe(7);
  });

  it("steps through both pages of a zoomed spread and keeps magnification", async () => {
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Pages" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(folioMock.instances).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Zoom to page" }));
    for (const page of [2,3,4,3]) {
      fireEvent.click(screen.getByRole("button", { name: page === 3 && folioMock.lastPage === 4 ? "Previous" : "Next" }));
      expect(screen.getByText("Page "+page+" of 10")).toBeInTheDocument();
      expect(screen.getByText("200%")).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Fit spread" }));
    expect(screen.getByText("Pages 2–3 of 10")).toBeInTheDocument();
  });

  it("updates Next availability across small zoom threshold changes on an odd-page last spread", async () => {
    const ninePagePdf: EditionPDF = { ...samplePdf, page_count: 9 };
    pdfMock.numPages = 9;
    try {
      render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Odd" pdf={ninePagePdf} initialPage={8} onClose={vi.fn()} />);
      await waitFor(() => expect(folioMock.instances).toBe(1));
      const next = screen.getByRole("button", { name: "Next" });
      expect(screen.getByText("Pages 8–9 of 9")).toBeInTheDocument();
      expect(next).toBeDisabled();

      act(() => folioMock.onZoomChange?.(1.03));
      expect(screen.getByText("Page 8 of 9")).toBeInTheDocument();
      expect(next).toBeEnabled();

      act(() => folioMock.onZoomChange?.(1.0145));
      expect(screen.getByText("Page 8 of 9")).toBeInTheDocument();
      expect(next).toBeEnabled();

      act(() => folioMock.onZoomChange?.(1.01));
      expect(screen.getByText("Pages 8–9 of 9")).toBeInTheDocument();
      expect(next).toBeDisabled();

      act(() => folioMock.onZoomChange?.(1.03));
      fireEvent.click(next);
      expect(screen.getByText("Page 9 of 9")).toBeInTheDocument();
      expect(next).toBeDisabled();
    } finally {
      pdfMock.numPages = 10;
    }
  });

  it("persists RTL per book and reverses arrows while keeping Next and PageDown logical", async () => {
    const props = { spaceId: "s1", bookId: "b1", editionId: "e1", bookTitle: "Arabic", pdf: samplePdf, onClose: vi.fn() };
    const first = render(<PrivatePdfReaderModal {...props} />);
    await waitFor(() => expect(folioMock.instances).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: /book settings/i }));
    fireEvent.click(screen.getByRole("combobox", { name: /reading direction/i }));
    fireEvent.click(screen.getByRole("option", { name: "RTL" }));
    await waitFor(() => expect(folioMock.lastAppearance.readingDirection).toBe("rtl"));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByText(/pages 2–3 of 10/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText(/page 1 of 10/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(screen.getByText(/pages 2–3 of 10/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^next$/i }));
    expect(screen.getByText(/pages 4–5 of 10/i)).toBeInTheDocument();
    first.unmount();
    const reopened = render(<PrivatePdfReaderModal {...props} />);
    await waitFor(() => expect(folioMock.lastAppearance.readingDirection).toBe("rtl"));
    reopened.unmount();
    render(<PrivatePdfReaderModal {...props} bookId="other-book" />);
    await waitFor(() => expect(folioMock.lastAppearance.readingDirection).toBe("ltr"));
  });

  it.each(["pen", "pencil", "highlighter"] as const)("saves an overlong 3D %s stroke within the server point budget", async (tool) => {
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Notes" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /pen tool/i })).toBeEnabled());
    const points = Array.from({ length: 1501 }, (_, i) => [i / 1500, 0.5]);
    act(() => folioMock.onCommitStroke?.(2, {
      id: "long-3d-stroke", tool, color: "#fde047", width: 0.028, opacity: 0.36, points,
    }));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1));
    const body = apiMock.putAnnotations.mock.calls[0]![3];
    const saved = body.pages["2"][0];
    expect(saved.points).toHaveLength(500);
    expect(saved.points[0]).toEqual(points[0]);
    expect(saved.points.at(-1)).toEqual(points.at(-1));
    expect(saved.tool).toBe(tool);
    expect(points).toHaveLength(1501);
  });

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
      expect(folioMock.instances).toBe(1);
      expect(pdfMock.renderedPages).toEqual([1, 2]);
    });
    expect(screen.getByTestId("pdf-reader-3d-mount").querySelector("canvas")).not.toBeNull();
  });

  it("remembers independent tool widths and applies them in 3D and saved flat strokes", async () => {
    const modal = <PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />;
    const view = render(modal);
    await waitFor(() => expect(screen.getByLabelText("Pen tool")).toBeEnabled());
    for (const [tool, size] of [["Pen", 0.5], ["Pencil", 2.3], ["Eraser", 120], ["Highlighter", 43.7]] as const) {
      fireEvent.click(screen.getByLabelText(tool + " tool"));
      fireEvent.click(screen.getByRole("button", { name: tool + " size" }));
      const slider = screen.getByRole("slider", { name: tool + " size" });
      fireEvent.change(slider, { target: { value: String(size) } });
      expect(folioMock.lastWidth).toBe(size / 1000);
      fireEvent.keyDown(slider, { key: "Escape" });
      expect(screen.getByLabelText(tool + " tool")).toHaveAttribute("aria-pressed", "true");
    }
    fireEvent.click(screen.getByRole("button", { name: /switch to 2d/i }));
    const ink = await screen.findByLabelText("PDF page 1");
    ink.setPointerCapture = vi.fn();
    vi.spyOn(ink, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
    fireEvent.pointerDown(ink, { pointerId: 1, button: 0, clientX: 45, clientY: 55 });
    fireEvent.pointerMove(ink, { pointerId: 1, clientX: 250, clientY: 55 });
    fireEvent.pointerUp(ink, { pointerId: 1 });
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledOnce());
    expect(apiMock.putAnnotations.mock.calls[0]![3].pages["1"][0].width).toBe(43.7 / 1000);
    view.unmount();
    render(modal);
    await waitFor(() => expect(screen.getByLabelText("Pencil tool")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Pencil tool"));
    const button = screen.getByRole("button", { name: "Pencil size" });
    expect(button).toHaveTextContent("2.3");
    fireEvent.click(button);
    const field = screen.getByRole("spinbutton", { name: "Pencil size value" });
    fireEvent.change(field, { target: { value: "150" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(button).toHaveTextContent("80");
    fireEvent.click(button);
    fireEvent.click(screen.getByLabelText("Reset size"));
    expect(button).toHaveTextContent("2.8");
  });

  it("creates, styles, moves and restores a text label without drawing a stroke", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    renderDesk();
    const ink = await screen.findByLabelText("PDF page 1");
    vi.spyOn(ink, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
    await waitFor(() => expect(screen.getByLabelText("Text tool")).toBeEnabled());
    fireEvent.keyDown(window, { key: "8" });
    expect(screen.getByLabelText("Text tool")).toHaveAttribute("aria-pressed", "true");
    const contact = { pointerId: 1, pointerType: "pen", button: 0, clientX: 150, clientY: 100 };
    fireEvent.pointerDown(ink, contact);
    fireEvent.pointerCancel(ink, contact);
    expect(screen.queryByLabelText("Label text")).toBeNull();
    fireEvent.pointerDown(ink, contact);
    fireEvent.pointerUp(ink, contact);
    expect(screen.getByLabelText("Label text").closest("dialog")).toBeNull();
    expect(screen.getByText("Save label")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "Chapter 8\nتم" } });
    for (const name of ["Text Forest", "Mono", "L", "Align center"]) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "65" } });
    fireEvent.click(screen.getByText("Save label"));
    const end = { ...contact, clientY: 200 };
    fireEvent.pointerDown(ink, contact);
    fireEvent.pointerMove(ink, end);
    fireEvent.pointerUp(ink, end);
    fireEvent.pointerDown(ink, end);
    fireEvent.pointerUp(ink, end);
    expect(screen.getByLabelText("Label text")).toHaveValue("Chapter 8\nتم");
    fireEvent.click(screen.getByLabelText("Remove"));
    fireEvent.click(screen.getByLabelText("Undo annotation"));
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalled());
    expect(apiMock.putAnnotations.mock.calls.at(-1)![3].pages[1]).toEqual([
      expect.objectContaining({ note: "Chapter 8\nتم", label: { font: "mono", align: "center" },
        width: 0.03, opacity: 0.65, color: "#15803d", points: [[0.5, 0.5], [0.5, 0.5]] }),
    ]);
  });

  it("makes pen and pencil dots and reserves handwriting for the inline text tool", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    renderDesk();
    const ink = await screen.findByLabelText("PDF page 1");
    vi.spyOn(ink, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
    await waitFor(() => expect(screen.getByLabelText("Pen tool")).toBeEnabled());
    const tap = (pointerType: string) => {
      const contact = { pointerId: 1, pointerType, button: 0, clientX: 45, clientY: 55 };
      fireEvent.pointerDown(ink, contact);
      fireEvent.pointerUp(ink, contact);
    };
    fireEvent.click(screen.getByLabelText("Pen tool"));
    tap("mouse");
    fireEvent.click(screen.getByLabelText("Pencil tool"));
    tap("touch");
    expect(screen.queryByRole("textbox", { name: /Note text|Label text/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Text tool"));
    tap("mouse");
    const field = screen.getByLabelText("Label text");
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByText("Handwriting"));
    fireEvent.change(field, { target: { value: "Hello α" } });
    fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
    tap("mouse");
    expect(screen.getByLabelText("Label text")).toHaveValue("Hello α");
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "Edited" } });
    fireEvent.keyDown(screen.getByLabelText("Label text"), { key: "Escape" });
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalled());
    const strokes = apiMock.putAnnotations.mock.calls.at(-1)![3].pages[1];
    expect(strokes).toEqual([
      expect.objectContaining({ tool: "pen" }),
      expect.objectContaining({ tool: "pencil" }),
      expect.objectContaining({ note: "Hello α", label: { font: "hand", align: "left" } }),
    ]);
    for (const dot of strokes.slice(0, 2)) {
      expect(dot.note).toBeUndefined();
      expect(dot.points).toHaveLength(2);
      expect(dot.points[0]).not.toEqual(dot.points[1]);
    }
  });

  it("recolors a highlight across a spread and undoes its removal in one step", async () => {
    renderDesk();
    await waitFor(() => expect(screen.getByLabelText("Highlighter tool")).toBeEnabled());
    const line: PDFAnnotationStroke = { id: "a", group: "across", tool: "highlighter", color: "#fde047",
      width: 0.02, opacity: 0.36, points: [[0.1, 0.2], [0.4, 0.2]] };
    act(() => folioMock.marks.onHighlight!({ 2: [line], 3: [{ ...line, id: "b" }] }));
    const tap = () => act(() => {
      expect(folioMock.marks.onInkTap!({ page: 3, u: 0.15, v: 0.2 }, 0.75)).toBe(true);
    });
    tap();
    fireEvent.click(screen.getByLabelText("Highlight Mint"));
    tap();
    fireEvent.click(screen.getByText("Remove"));
    expect(folioMock.lastAnnotationsCount).toBe(0);
    fireEvent.click(screen.getByLabelText("Undo annotation"));
    expect(folioMock.lastAnnotationsCount).toBe(2);
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledOnce());
    expect(apiMock.putAnnotations.mock.calls[0]![3].pages).toEqual({
      2: [{ ...line, color: "#86efac" }], 3: [{ ...line, color: "#86efac", id: "b" }],
    });
  });

  it("selects marks in 2D via marquee box, moves them rigidly, removes with Delete, and undoes", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    renderDesk();
    const ink = await screen.findByLabelText("PDF page 1");
    vi.spyOn(ink, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    await waitFor(() => expect(screen.getByLabelText("Pen tool")).toBeEnabled());

    // Draw a pen stroke from (0.2, 0.2) to (0.4, 0.2)
    fireEvent.click(screen.getByLabelText("Pen tool"));
    fireEvent.pointerDown(ink, { pointerId: 1, button: 0, clientX: 80, clientY: 80 });
    fireEvent.pointerMove(ink, { pointerId: 1, button: 0, clientX: 160, clientY: 80 });
    fireEvent.pointerUp(ink, { pointerId: 1, button: 0, clientX: 160, clientY: 80 });

    // Switch to Select tool and drag a marquee box around it
    fireEvent.click(screen.getByLabelText("Select tool"));
    expect(screen.getByLabelText("Select tool")).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerDown(ink, { pointerId: 2, button: 0, clientX: 60, clientY: 60 });
    fireEvent.pointerMove(ink, { pointerId: 2, button: 0, clientX: 180, clientY: 120 });
    fireEvent.pointerUp(ink, { pointerId: 2, button: 0, clientX: 180, clientY: 120 });
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    // Drag the selection by (+80px, +40px) => (+0.2, +0.1)
    fireEvent.pointerDown(ink, { pointerId: 3, button: 0, clientX: 120, clientY: 80 });
    fireEvent.pointerMove(ink, { pointerId: 3, button: 0, clientX: 200, clientY: 120 });
    fireEvent.pointerUp(ink, { pointerId: 3, button: 0, clientX: 200, clientY: 120 });

    // First Escape clears the selection without leaving the Select tool
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("1 selected")).toBeNull();
    expect(screen.getByLabelText("Select tool")).toHaveAttribute("aria-pressed", "true");

    // Select again at the moved location and delete with Delete key
    fireEvent.pointerDown(ink, { pointerId: 4, button: 0, clientX: 140, clientY: 100 });
    fireEvent.pointerMove(ink, { pointerId: 4, button: 0, clientX: 260, clientY: 150 });
    fireEvent.pointerUp(ink, { pointerId: 4, button: 0, clientX: 260, clientY: 150 });
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByText("1 selected")).toBeNull();

    // Undo restores the moved stroke
    fireEvent.click(screen.getByLabelText("Undo annotation"));
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalled());
    const saved = apiMock.putAnnotations.mock.calls.at(-1)![3].pages[1] as PDFAnnotationStroke[];
    expect(saved).toHaveLength(1);
    expect(saved[0]!.points[0]![0]).toBeCloseTo(0.4, 3);
    expect(saved[0]!.points[0]![1]).toBeCloseTo(0.3, 3);
    expect(saved[0]!.points.at(-1)![0]).toBeCloseTo(0.6, 3);
    expect(saved[0]!.points.at(-1)![1]).toBeCloseTo(0.3, 3);
  });

  it("supports moving and removing selected marks in 3D Folio mode", async () => {
    renderDesk();
    await waitFor(() => expect(screen.getByLabelText("Select tool")).toBeEnabled());
    const stroke: PDFAnnotationStroke = {
      id: "s1",
      tool: "pen",
      color: "#1d4ed8",
      width: 0.004,
      opacity: 0.95,
      points: [[0.2, 0.2], [0.4, 0.2]],
    };
    act(() => folioMock.onCommitStroke!(1, stroke));
    fireEvent.click(screen.getByLabelText("Select tool"));
    expect(folioMock.lastTool).toBe("select");

    act(() => folioMock.onSelectionChange!({ page: 1, ids: new Set(["s1"]) }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(folioMock.lastSelection?.ids).toEqual(new Set(["s1"]));

    act(() => folioMock.onMoveStrokes!(1, new Set(["s1"]), 0.1, 0.2, 0.75));
    fireEvent.click(screen.getByLabelText("Remove selected"));
    expect(folioMock.lastAnnotationsCount).toBe(0);
    expect(screen.queryByText("1 selected")).toBeNull();

    // Undo restores the moved stroke
    fireEvent.click(screen.getByLabelText("Undo annotation"));
    expect(folioMock.lastAnnotationsCount).toBe(1);
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalled());
    const saved = apiMock.putAnnotations.mock.calls.at(-1)![3].pages[1] as PDFAnnotationStroke[];
    expect(saved[0]!.points).toEqual([[0.3, 0.4], [0.5, 0.4]]);
  });

  it("switches views without losing the current page, zoom or ink", async () => {
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(pdfMock.renderedPages).toEqual([1, 2]));
    fireEvent.click(screen.getByRole("button", { name: /switch to 2d/i }));
    await screen.findByLabelText("PDF page 1");
    expect(folioMock.disposed).toBe(1);
    expect(localStorage.getItem("shelf.pdf.view")).toBe("2d");
    fireEvent.keyDown(window, { key: "PageDown" });
    await screen.findByLabelText("PDF page 2");
    fireEvent.keyDown(window, { key: "PageDown" });
    const ink = await screen.findByLabelText("PDF page 3");
    expect(pdfMock.renderedPages.slice(2)).toEqual([1, 2, 3]);
    ink.setPointerCapture = vi.fn();
    vi.spyOn(ink, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 400));
    fireEvent.click(screen.getByRole("button", { name: /pen tool/i }));
    fireEvent.pointerDown(ink, { pointerId: 1, button: 0, clientX: 298, clientY: 2 });
    fireEvent.pointerMove(ink, { pointerId: 1, clientX: 250, clientY: 40 });
    fireEvent.pointerUp(ink, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    fireEvent.click(screen.getByRole("button", { name: /switch to 3d/i }));
    await waitFor(() => expect(folioMock.instances).toBe(2));
    expect(folioMock.lastPage).toBe(3);
    expect(folioMock.lastZoom).toBe(1.25);
    expect(folioMock.lastAnnotationsCount).toBe(1);
    expect(folioMock.lastTool).toBe("pen");
  });

  it("opens directly in remembered 2D mode and cancels stale page renders", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    pdfMock.deferRender = true;
    const modal = render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(pdfMock.renderedPages).toEqual([1]));
    fireEvent.keyDown(window, { key: "PageDown" });
    await waitFor(() => expect(pdfMock.renderedPages).toEqual([1, 2]));
    expect(folioMock.instances).toBe(0);
    modal.unmount();
    expect(pdfMock.cancelledTasks).toBe(2);
  });

  it("resumes the physical page without adding the print offset and saves immediately on close", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    const save = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune"
      pdf={{ ...samplePdf, printed_page_offset: 3 }} initialPage={5} lastPdfPage={2}
      onSavePosition={save} onClose={close} />);
    await screen.findByLabelText("PDF page 2");
    fireEvent.keyDown(window, { key: "PageUp" });
    await screen.findByLabelText("PDF page 1");
    fireEvent.click(screen.getByLabelText("Close reader"));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("keeps offline marks and page on this device and resumes chapter tracking on open", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    const close = vi.fn();
    const save = vi.fn().mockRejectedValue(new Error("offline"));
    const sync = vi.fn().mockResolvedValue(false);
    const local = vi.fn();
    apiMock.putAnnotations.mockRejectedValueOnce(new Error("offline"));
    const props = {
      currentUserId: "reader", spaceId: "s1", bookId: "b1", editionId: "e1",
      bookTitle: "Dune", pdf: samplePdf, initialPage: 1, onSavePosition: save,
      onSyncPage: sync, onClose: close, onLocalPosition: local,
    };
    const first = render(<PrivatePdfReaderModal {...props} />);
    try {
      await screen.findByLabelText("PDF page 1");
      fireEvent.keyDown(window, { key: "PageDown" });
      await screen.findByLabelText("PDF page 2");
      const bookmark = screen.getByRole("button", { name: /bookmark this page/i });
      await waitFor(() => expect(bookmark).toBeEnabled());
      fireEvent.click(bookmark);
      await waitFor(async () => expect(await pendingFor("reader")).toHaveLength(3));
      expect(save).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
      fireEvent.click(screen.getByLabelText("Close reader"));
      fireEvent.click(await screen.findByText("Keep on this device and close"));
      await waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(local).toHaveBeenCalledWith(2);
      first.unmount();
      save.mockResolvedValue(undefined);
      sync.mockResolvedValue(true);
      render(<PrivatePdfReaderModal {...props} lastPdfPage={2} />);
      await screen.findByLabelText("PDF page 2");
      await waitFor(() => expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)"));
      fireEvent.click(screen.getByLabelText("Close reader"));
      await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
      expect(save).toHaveBeenLastCalledWith(2, 0);
      expect(sync).toHaveBeenCalledTimes(2);
      expect(sync).toHaveBeenLastCalledWith(2);
      await waitFor(async () => expect(await pendingFor("reader")).toHaveLength(0));
    } finally {
      cleanup();
      await forgetReaderDrafts("reader");
    }
  });

  it("offers retry when the last page cannot be saved on close", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const close = vi.fn();
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune"
      pdf={samplePdf} onSavePosition={save} onClose={close} />);
    await screen.findByLabelText("PDF page 1");
    fireEvent.click(screen.getByLabelText("Close reader"));
    await screen.findByText("Continue without saving page");
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(save.mock.calls).toEqual([[1], [1]]);
  });

  it("reuses recently read 2D pages without requesting another PDF render", async () => {
    localStorage.setItem("shelf.pdf.view", "2d");
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    await screen.findByLabelText("PDF page 1");
    fireEvent.keyDown(window, { key: "PageDown" });
    await screen.findByLabelText("PDF page 2");
    fireEvent.keyDown(window, { key: "PageUp" });
    await screen.findByLabelText("PDF page 1");
    expect(pdfMock.renderedPages).toEqual([1, 2]);
  });

  it("offers the same document in 2D when WebGL fails", async () => {
    folioMock.throwWebGL = true;
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read in 2D" }));
    await screen.findByLabelText("PDF page 1");
    expect(screen.queryByTestId("pdf-reader-webgl-fallback")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pen tool/i })).toBeEnabled();
  });

  it("opens and closes secondary reader controls without adding header rows", async () => {
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument());
    const more = screen.getByRole("button", { name: /more reader controls/i });
    const controls = document.getElementById(more.getAttribute("aria-controls")!)!;
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(controls).toHaveClass("hidden");
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(controls).not.toHaveClass("hidden");
    expect(controls).not.toContainElement(screen.getByRole("button", { name: /zoom in/i }));
    expect(controls).toContainElement(screen.getByRole("button", { name: /export annotated pdf/i }));
    expect(screen.getByRole("button", { name: /switch to 2d pdf/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /daylight/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dark pages/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /candle/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^lamp$/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /book settings/i }));
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("dialog", { name: /book preferences/i })).toBeInTheDocument();
  });

  it("shows a clean WebGL fallback with retry when hardware cannot create a WebGL context (#200)", async () => {
    folioMock.throwWebGL = true;
    const onClose = vi.fn();
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={onClose}
      />,
    );

    const fallback = await screen.findByTestId("pdf-reader-webgl-fallback");
    expect(fallback).toHaveTextContent(/3d book view requires webgl/i);
    expect(screen.queryByTestId("pdf-reader-2d-canvas")).not.toBeInTheDocument();

    // Retry recovers cleanly once WebGL is available.
    folioMock.throwWebGL = false;
    fireEvent.click(screen.getByRole("button", { name: /retry 3d reader/i }));
    await waitFor(() => {
      expect(screen.queryByTestId("pdf-reader-webgl-fallback")).not.toBeInTheDocument();
      expect(screen.getByTestId("pdf-reader-3d-mount")).toBeInTheDocument();
      expect(folioMock.instances).toBe(1);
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
      expect(folioMock.disposed).toBe(1);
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
    expect(folioMock.disposed).toBe(1);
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

    // Navigate to the 2–3 spread -> should save once after 800ms.
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledWith(2);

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

  it("isolates the app root, cycles both dialog scopes, and restores attributes and launch focus", async () => {
    const root = document.createElement("div");
    root.id = "root";
    root.setAttribute("aria-hidden", "false");
    const launch = document.createElement("button");
    root.appendChild(launch);
    document.body.appendChild(root);
    launch.focus();
    const onClose = vi.fn();
    const modal = render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={onClose} />);
    try {
      await waitFor(() => expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument());
      expect(root).toHaveAttribute("inert");
      expect(root).toHaveAttribute("aria-hidden", "true");
      const dialog = screen.getByRole("dialog", { name: /private pdf reader/i });
      const hidden = document.createElement("button");
      hidden.style.display = "none";
      dialog.appendChild(hidden);
      const buttons = within(dialog).getAllByRole("button").filter((el) => !el.hasAttribute("disabled"));
      const first = buttons[0]!;
      const last = buttons.at(-1)!;
      last.focus(); fireEvent.keyDown(last, { key: "Tab" }); expect(first).toHaveFocus();
      fireEvent.keyDown(first, { key: "Tab", shiftKey: true }); expect(last).toHaveFocus();
      const trigger = screen.getByRole("button", { name: /book settings/i });
      fireEvent.click(trigger);
      const preferences = screen.getByRole("dialog", { name: /book preferences/i });
      const controls = Array.from(preferences.querySelectorAll<HTMLElement>("button,input,select"));
      expect(controls[0]).toHaveFocus();
      controls.at(-1)!.focus(); fireEvent.keyDown(controls.at(-1)!, { key: "Tab" }); expect(controls[0]).toHaveFocus();
      fireEvent.keyDown(controls[0]!, { key: "Tab", shiftKey: true }); expect(controls.at(-1)).toHaveFocus();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog", { name: /book preferences/i })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus(); expect(onClose).not.toHaveBeenCalled();
      hidden.remove();
      modal.unmount();
      expect(root).not.toHaveAttribute("inert");
      expect(root).toHaveAttribute("aria-hidden", "false");
      expect(launch).toHaveFocus();
    } finally { modal.unmount(); root.remove(); }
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

  it("saves a multi-stroke eraser gesture once and restores every stroke with one Undo", async () => {
    const strokes = ["ink-a", "ink-b"].map((id) => ({ id, tool: "pen", color: "#1d4ed8", width: 0.0035, opacity: 0.95, points: [[0.1, 0.2], [0.5, 0.6]] }));
    apiMock.getAnnotations.mockResolvedValue({ pdf_id: samplePdf.id, version: "0", bookmarks: [], pages: { "1": strokes } });
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(folioMock.lastAnnotationsCount).toBe(2));
    act(() => folioMock.onEraseStrokes?.(new Map([[1, new Set(["ink-a", "ink-b"])]])));
    expect(folioMock.lastAnnotationsCount).toBe(0);
    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1));
    expect(apiMock.putAnnotations.mock.calls[0]![3]).toMatchObject({ partial: true, pages: { "1": [] } });
    fireEvent.click(screen.getByRole("button", { name: /undo annotation/i }));
    expect(folioMock.lastAnnotationsCount).toBe(2);
    expect(screen.getByRole("button", { name: /undo annotation/i })).toBeDisabled();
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
    await waitFor(() => expect(bookmarkBtn).toBeEnabled());
    fireEvent.click(bookmarkBtn);
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)");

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

  it("reviews nested outline selection, filters depth, and repairs invalid page order before import", async () => {
    pdfMock.outline = [
      { title: "Part I", dest: [0], items: [
        { title: "Chapter A", dest: [0], items: [{ title: "Detail A", dest: [1] }] },
        { title: "Chapter B", dest: [4] },
      ] },
      { title: "Part II", dest: [3] },
    ];
    const edition = { id: "e1", label: "Hardcover", isbn13: null, ol_edition_id: null, pages: 10, toc_source: "manual" as const, version: "1", total: 0, chapters: [] };
    apiMock.replaceChapters.mockResolvedValue(edition);
    render(<PrivatePdfReaderModal spaceId="s1" bookId="b1" editionId="e1" bookTitle="Dune" pdf={samplePdf} edition={edition} canEditBooks onClose={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/streaming private pdf/i)).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /pdf outline/i }));
    await waitFor(() => expect(screen.getByText("Part I")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /import to chapters/i }));
    expect(screen.queryByRole("checkbox", { name: "Include Detail A" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: /outline depth/i }));
    fireEvent.click(screen.getByRole("option", { name: "All entries" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Include Part I" }));
    for (const title of ["Chapter A", "Detail A", "Chapter B"]) expect(screen.getByRole("checkbox", { name: `Include ${title}` })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Include Part II" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.getAllByRole("checkbox").every((element) => !(element as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Top-level only" }));
    expect(screen.getByRole("checkbox", { name: "Include Part I" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Include Chapter A" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText(/selected chapters have duplicate and out-of-order page numbers/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));
    expect(apiMock.replaceChapters).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /sort by page and remove duplicates/i }));
    fireEvent.click(screen.getByRole("button", { name: /save chapters/i }));
    await waitFor(() => expect(apiMock.replaceChapters).toHaveBeenCalledOnce());
    expect(apiMock.replaceChapters.mock.calls[0]![0].chapters.map((chapter: { start_page: number }) => chapter.start_page)).toEqual([1, 2, 4, 5]);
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
    expect(screen.getByText(/pages 2–3 of 10/i)).toBeInTheDocument();

    // Zoom in works directly in 3D without any 2D loupe toggle.
    fireEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.getByText("125%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /toggle reading loupe/i })).not.toBeInTheDocument();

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

  it("flushes pending annotation edits immediately on Close/Escape instead of losing them", async () => {
    const onClose = vi.fn();
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={onClose}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /bookmark this page/i })).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /bookmark this page/i }));
    // Close immediately without waiting for debounce timer.
    fireEvent.click(screen.getByRole("button", { name: /close reader/i }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1);
    expect(apiMock.putAnnotations.mock.calls[0]?.[3]).toMatchObject({
      pdf_id: samplePdf.id,
      version: "0",
      bookmarks: [expect.objectContaining({ page: 1 })],
    });
  });

  it("serializes edits during an in-flight save and awaits save completion on close", async () => {
    const onClose = vi.fn();
    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    let callCount = 0;
    apiMock.putAnnotations.mockImplementation((_s, _b, _e, body) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveSecond = resolve;
      });
    });

    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={onClose}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /bookmark this page/i })).not.toBeDisabled(),
    );

    // Edit 1 -> trigger immediate flush via Close while PUT #1 stays in flight.
    fireEvent.click(screen.getByRole("button", { name: /bookmark this page/i }));
    fireEvent.click(screen.getByRole("button", { name: /close reader/i }));

    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();

    // Edit 2 while PUT #1 is still in flight: must NOT abort PUT #1 or send a duplicate v0 PUT.
    fireEvent.click(screen.getByRole("button", { name: /remove page bookmark/i }));
    expect(apiMock.putAnnotations).toHaveBeenCalledTimes(1);

    // Acknowledge PUT #1 with version "1" -> controller must automatically send PUT #2 with version "1".
    await act(async () => {
      resolveFirst({
        pdf_id: samplePdf.id,
        version: "1",
        bookmarks: [{ page: 1, label: "Page 1", created_at: "2026-12-24T00:00:00Z" }],
        pages: {},
      });
    });

    await waitFor(() => expect(apiMock.putAnnotations).toHaveBeenCalledTimes(2));
    expect(apiMock.putAnnotations.mock.calls[1]?.[3]).toMatchObject({
      version: "1",
      bookmarks: [],
    });
    expect(onClose).not.toHaveBeenCalled();

    // Acknowledge PUT #2 -> pending Close now completes cleanly.
    await act(async () => {
      resolveSecond({
        pdf_id: samplePdf.id,
        version: "2",
        bookmarks: [],
        pages: {},
      });
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("gates annotation editing during late initial load and surfaces retry on failed initial load", async () => {
    let rejectLoad!: (err: Error) => void;
    apiMock.getAnnotations.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectLoad = reject;
        }),
    );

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

    // While initial GET is in flight, annotation tools are gated (disabled).
    expect(screen.getByRole("button", { name: /bookmark this page/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /pen tool/i })).toBeDisabled();

    // Initial GET fails -> surfaces visible error + Retry button, keeps editing gated.
    await act(async () => {
      rejectLoad(new Error("network down"));
    });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/could not load your private annotations/i),
    );
    expect(screen.getByRole("button", { name: /bookmark this page/i })).toBeDisabled();

    // Clicking Retry reloads annotations and unlocks editing.
    apiMock.getAnnotations.mockResolvedValueOnce({
      pdf_id: samplePdf.id,
      version: "3",
      bookmarks: [{ page: 4, label: "Saved", created_at: "2026-12-24T00:00:00Z" }],
      pages: {},
    });
    fireEvent.click(screen.getByRole("button", { name: /retry loading marks/i }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /bookmark this page/i })).not.toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)");
  });

  it("preserves local work on true other-tab 409 conflict and prompts Reload or Discard on close", async () => {
    const onClose = vi.fn();
    apiMock.putAnnotations.mockRejectedValueOnce(
      new ApiError(new Response(null, { status: 409 }), {
        code: "stale_version",
        message: "Stale version",
        request_id: "req-1",
      } as never),
    );

    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Dune"
        pdf={samplePdf}
        onClose={onClose}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /bookmark this page/i })).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /bookmark this page/i }));
    fireEvent.click(screen.getByRole("button", { name: /close reader/i }));

    // 409 conflict must NOT close silently; local bookmark is preserved and close prompt is shown.
    await waitFor(() =>
      expect(screen.getByText(/unsaved private marks could not be saved/i)).toBeInTheDocument(),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)");

    // Explicit "Discard and close" closes cleanly.
    fireEvent.click(screen.getByRole("button", { name: /discard and close/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("syncs forward chapter boundaries and requests confirmation on backward chapter jumps", async () => {
    vi.useFakeTimers();
    const onSyncPage = vi.fn(
      async (pageNum: number, opts?: { targetChapterId?: string | null; allowBackward?: boolean }) => {
        if (opts?.targetChapterId === "ch-1" && !opts.allowBackward) {
          return {
            status: "confirm_backward" as const,
            chapterId: "ch-1",
            chapterTitle: "Chapter 1",
            uncheckCount: 1,
            page: pageNum,
          };
        }
        return { status: "saved" as const };
      },
    );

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
          total: 2,
          chapters: [
            { id: "ch-1", title: "Chapter 1", position: 0, start_page: 1 },
            { id: "ch-2", title: "Chapter 2", position: 1, start_page: 2 },
          ],
        }}
        onSyncPage={onSyncPage}
        onClose={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Navigate forward across boundary into Chapter 2 (spread 2–3).
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
    });
    expect(onSyncPage).toHaveBeenCalledWith(2, { targetChapterId: "ch-2" });

    // Navigate backward into Chapter 1 (page 1) -> surfaces confirmation instead of silently unchecking.
    fireEvent.click(screen.getByRole("button", { name: /previous/i }));
    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
    });
    expect(onSyncPage).toHaveBeenLastCalledWith(1, { targetChapterId: "ch-1" });
    expect(screen.getByText(/would be unchecked/i)).toBeInTheDocument();

    // Confirming "Move progress back" sends allowBackward: true.
    fireEvent.click(screen.getByRole("button", { name: /move progress back/i }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onSyncPage).toHaveBeenLastCalledWith(1, { targetChapterId: "ch-1", allowBackward: true });
  });

  it("purges annotation, search, and outline UI state on fatal revocation or PDF mismatch", async () => {
    apiMock.getAnnotations.mockResolvedValueOnce({
      pdf_id: samplePdf.id,
      version: "1",
      bookmarks: [{ page: 2, label: "Private mark", created_at: "2026-12-24T00:00:00Z" }],
      pages: {},
    });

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

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (1)"),
    );

    // Open search and populate matches before revocation.
    fireEvent.click(screen.getByRole("button", { name: /search in book/i }));
    fireEvent.change(screen.getByLabelText(/search text in pdf/i), { target: { value: "keyword" } });
    fireEvent.click(screen.getByRole("button", { name: /^find$/i }));
    await waitFor(() => expect(screen.getByText(/match 1 of 1/i)).toBeInTheDocument());

    // Trigger fatal revocation/mismatch.
    await act(async () => {
      pdfMock.triggerFatalRange?.(new Error("Membership revoked"));
    });

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/membership revoked/i));
    // All annotation/search/outline UI state is purged.
    expect(screen.getByRole("button", { name: /personal bookmarks/i })).toHaveTextContent("Bookmarks (0)");
    expect(screen.queryByText(/match 1 of 1/i)).not.toBeInTheDocument();
  });

  it("shares angle and paper across spaces for one reader and isolates guests and other accounts", async () => {
    const props = { spaceId: "midnight-shelf", bookId: "b1", editionId: "e1", bookTitle: "Book", pdf: samplePdf, onClose: vi.fn() };
    const first = render(<PrivatePdfReaderModal {...props} currentUserId="reader1" />);
    await waitFor(() => expect(folioMock.instances).toBe(1));
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(button("Book settings"));
    expect(screen.getByRole("group", { name: "Angle" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Paper" })).toBeInTheDocument();
    fireEvent.click(button("Balanced"));
    fireEvent.click(button("Warm cream"));
    fireEvent.click(button("leather"));
    expect(button("Balanced")).toHaveAttribute("aria-pressed", "true");
    expect(button("Warm cream")).toHaveAttribute("aria-pressed", "true");
    expect(folioMock.lastAppearance).toMatchObject({ paper: "cream", tiltDeg: 11, material: "leather" });
    first.unmount();
    const second = render(<PrivatePdfReaderModal {...props} spaceId="private" bookId="b2" currentUserId="reader1" />);
    await waitFor(() => expect(folioMock.instances).toBe(2));
    expect(folioMock.lastAppearance).toMatchObject({ paper: "cream", tiltDeg: 11, material: "cloth" });
    second.unmount();
    for (const user of ["reader2", "library-guest"]) {
      const count = folioMock.instances;
      const other = render(<PrivatePdfReaderModal {...props} currentUserId={user} />);
      await waitFor(() => expect(folioMock.instances).toBe(count + 1));
      expect(folioMock.lastAppearance).toMatchObject({ paper: "wove", tiltDeg: 0, material: "cloth" });
      other.unmount();
    }
  });

  it("restores an older per-book appearance when the reader has no preferences yet", async () => {
    localStorage.setItem("shelf.folio.appearance.v2.b1", JSON.stringify({ paper: "aged", tiltDeg: 22, readingDirection: "rtl" }));
    render(<PrivatePdfReaderModal currentUserId="reader" spaceId="s1" bookId="b1" editionId="e1"
      bookTitle="Book" pdf={samplePdf} onClose={vi.fn()} />);
    await waitFor(() => expect(folioMock.lastAppearance).toMatchObject({ paper: "aged", tiltDeg: 22, readingDirection: "rtl" }));
  });

  it("persists settled tilt gestures and restores the same book's angle on reopen", async () => {
    const props = { spaceId: "s1", bookId: "b1", editionId: "e1", bookTitle: "Dune", pdf: samplePdf, onClose: vi.fn() };
    const first = render(<PrivatePdfReaderModal {...props} />);
    await waitFor(() => expect(folioMock.onTiltChange).not.toBeNull());
    act(() => folioMock.onTiltChange?.(17));
    expect(screen.getByRole("button", { name: /switch to overhead top view/i })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: /book settings/i }));
    expect(screen.getByLabelText(/3d book viewing angle/i)).toHaveValue("17");
    first.unmount();
    render(<PrivatePdfReaderModal {...props} />);
    await waitFor(() => expect(folioMock.lastAppearance.tiltDeg).toBe(17));
    expect(folioMock.instances).toBe(2);
  });

  it("locks Folio to the warm desk lamp mode, removes lighting switchers, and forwards appearance changes (#200)", async () => {
    render(
      <PrivatePdfReaderModal
        spaceId="s1"
        bookId="b1"
        editionId="e1"
        bookTitle="Designing Data-Intensive Applications"
        pdf={samplePdf}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => expect(folioMock.instances).toBe(1));
    expect(folioMock.lastLighting).toBe("lamp");

    act(() => {
      folioMock.onPageChange?.(4);
    });
    expect(screen.getByText(/pages 4–5 of 10/i)).toBeInTheDocument();

    // Book popover exposes binding and paper feel without extra room-lighting toggles.
    fireEvent.click(screen.getByRole("button", { name: /book settings/i }));
    expect(screen.queryByText(/room lighting/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /oil lamp/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /daylight/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /night pages/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /dark paper/i }));
    expect(folioMock.lastAppearance.paper).toBe("dark");
    expect(folioMock.lastLighting).toBe("lamp");
    fireEvent.click(screen.getByRole("button", { name: /leather/i }));
    fireEvent.click(screen.getByRole("button", { name: /warm cream/i }));
    await waitFor(() => {
      expect(folioMock.lastLighting).toBe("lamp");
      expect(folioMock.lastAppearance.material).toBe("leather");
      expect(folioMock.lastAppearance.paper).toBe("cream");
    });

    // Pressing 0 resets zoom and view back to the resting spread.
    fireEvent.keyDown(window, { key: "Escape" }); // Close the nested preferences dialog first.
    fireEvent.keyDown(window, { key: "0" });
    await waitFor(() => expect(folioMock.resetCalls).toBe(1));

    // Zooming in 3D mode extends smoothly past 250% up to 600%.
    const zoomInBtn = screen.getByRole("button", { name: /zoom in/i });
    for (let i = 0; i < 12; i += 1) {
      fireEvent.click(zoomInBtn);
    }
    await waitFor(() => expect(folioMock.lastZoom).toBe(6));
    expect(screen.getByText("600%")).toBeInTheDocument();
    expect(zoomInBtn).toBeDisabled();

    // Top view (0°) is the default; clicking switches to classic 22° angled view and back.
    expect(folioMock.lastAppearance.tiltDeg).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /switch to angled 3d view/i }));
    await waitFor(() => expect(folioMock.lastAppearance.tiltDeg).toBe(22));
    fireEvent.click(screen.getByRole("button", { name: /switch to overhead top view/i }));
    await waitFor(() => expect(folioMock.lastAppearance.tiltDeg).toBe(0));

    // Slider inside Book popover allows fine-grained viewing angle selection.
    fireEvent.click(screen.getByRole("button", { name: /book settings/i }));
    fireEvent.change(screen.getByLabelText(/3d book viewing angle/i), { target: { value: "9" } });
    await waitFor(() => expect(folioMock.lastAppearance.tiltDeg).toBe(9));

    // Picking a drawing tool stays in 3D mode and forwards the tool to FolioBookView.
    await waitFor(() => expect(screen.getByRole("button", { name: /pen tool/i })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /pen tool/i }));
    await waitFor(() => expect(folioMock.lastTool).toBe("pen"));
    expect(screen.getByTestId("pdf-reader-3d-mount")).toBeInTheDocument();
  });
});
