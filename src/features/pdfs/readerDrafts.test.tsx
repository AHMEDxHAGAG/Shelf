import "fake-indexeddb/auto";
import { ApiError } from "@/api/client";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftSlot, pendingFor, forgetReaderDrafts, type ReaderScope } from "./readerDrafts";
import { makeNoteStroke } from "./handwriting";
import { watchReaderDrafts } from "./readerSync";
import { createAnnotationPersistenceController } from "./annotationPersistence";
import { usePdfPosition } from "./PdfPositions";
import type { PDFAnnotations, PDFAnnotationStroke, PutPDFAnnotationsInput } from "./api";

const api = vi.hoisted(() => ({
  putEditionPdfAnnotations: vi.fn(),
  savePdfPosition: vi.fn(),
  isCurrentSubject: vi.fn(),
}));
vi.mock("./api", () => api);
vi.mock("@/api/client", async (original) => ({
  ...(await original<typeof import("@/api/client")>()),
  isCurrentSubject: api.isCurrentSubject,
}));

const scope: ReaderScope = {
  userId: "reader",
  spaceId: "room",
  bookId: "book",
  editionId: "edition",
  pdfId: "file",
};
const stroke: PDFAnnotationStroke = {
  id: "a",
  tool: "pen",
  color: "#000000",
  opacity: 1,
  width: 0.01,
  points: [
    [0, 0],
    [1, 1],
  ],
};
const original: PDFAnnotations = {
  pdf_id: "file",
  version: "3",
  pages: { "1": [stroke], "2": [stroke] },
  bookmarks: [{ page: 1, created_at: "2026-01-01T00:00:00Z" }],
};

const dispose = new Set<() => void>();
function reader(data = original) {
  const onLoaded = vi.fn();
  const save = vi.fn(async (body: PutPDFAnnotationsInput) => ({
    ...data,
    version: String(Number(body.version) + 1),
  }));
  const ctrl = createAnnotationPersistenceController({
    scope,
    pdfId: scope.pdfId,
    loadAnnotations: async () => data,
    saveAnnotations: save,
    onLoaded,
    onStateChange: () => {},
  });
  dispose.add(() => ctrl.purge(false));
  return { ctrl, onLoaded, save };
}

afterEach(async () => {
  cleanup();
  for (const stop of dispose) stop();
  dispose.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
  await forgetReaderDrafts("reader");
});

describe("reader changes on this device", () => {
  function densePages() {
    const points = Array.from({ length: 500 }, () => [0.12345, 0.67891]);
    const page = Array.from({ length: 165 }, (_, i) => ({ ...stroke, id: String(i), points }));
    return { "1": page, "2": page, "3": page };
  }

  it("checkpoints large edits and retries only the remaining pages", async () => {
    const { ctrl, save } = reader();
    await ctrl.load();
    ctrl.enqueueEdit({ bookmarks: [], pages: densePages() });
    save.mockResolvedValueOnce({ ...original, version: "4" }).mockRejectedValueOnce(new Error("offline"));
    expect(await ctrl.flush()).toBe(false);
    expect(await ctrl.stored()).toBe(true);
    expect(await ctrl.retrySave()).toBe(true);
    expect(save.mock.calls.map(([body]) => [body.version, Object.keys(body.pages)])).toEqual([
      ["3", ["1"]], ["4", ["2"]], ["4", ["2"]], ["5", ["3"]],
    ]);
    expect(save.mock.calls[1]![0].bookmarks).toBeUndefined();
    expect(ctrl.getState().dirty).toBe(false);
  });

  it("splits a closed book's offline ink and retains the unsent pages after disconnect", async () => {
    const slot = draftSlot(scope, "marks");
    await slot.read();
    await slot.write({ pdf_id: scope.pdfId, version: "3", partial: true, pages: densePages() });
    api.isCurrentSubject.mockReturnValue(true);
    api.putEditionPdfAnnotations.mockResolvedValueOnce({ version: "4" }).mockRejectedValueOnce(new Error("offline"));
    dispose.add(watchReaderDrafts(scope.userId));
    await waitFor(() => expect(api.putEditionPdfAnnotations).toHaveBeenCalledTimes(2));
    const left = await slot.read();
    expect(Object.keys(left!.pages)).toEqual(["2", "3"]);
    expect(left?.version).toBe("4");
  });

  it("keeps a burst of edits local and sends only the changed page, then just the bookmarks", async () => {
    const { ctrl, save } = reader();
    await ctrl.load();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const next = { ...original, pages: { "1": original.pages["1"]! } };
    for (let i = 0; i < 10; i++) {
      ctrl.enqueueEdit(next);
      await vi.advanceTimersByTimeAsync(600);
    }
    expect(save).not.toHaveBeenCalled();
    expect(await ctrl.stored()).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toEqual({
      partial: true,
      version: "3",
      pdf_id: "file",
      pages: { "2": [] },
    });
    ctrl.enqueueEdit({ ...next, bookmarks: [] });
    await ctrl.flush();
    expect(save.mock.calls[1]![0]).toEqual({
      partial: true,
      version: "4",
      pdf_id: "file",
      bookmarks: [],
      pages: {},
    });
    vi.useRealTimers();
    await waitFor(async () => expect(await pendingFor("reader")).toHaveLength(0));
  });

  it("recovers editable handwriting and grouped lines without flattening the note", async () => {
    const { ctrl, save } = reader();
    await ctrl.load();
    const note = makeNoteStroke({ text: "Read again — λόγος", tool: "pen", color: "#000000", u: 0.8, v: 0.3 });
    const mark = { ...stroke, tool: "highlighter" as const, group: "quote" };
    const pages = { "3": [mark, note], "4": [{ ...mark, id: "next" }] };
    save.mockRejectedValueOnce(new TypeError("offline"));
    ctrl.enqueueEdit({ ...original, pages: { ...original.pages, ...pages } });
    expect(await ctrl.flush()).toBe(false);
    expect(await ctrl.stored()).toBe(true);
    ctrl.purge(false);
    const reopened = reader();
    await reopened.ctrl.load();
    expect(reopened.onLoaded.mock.calls[0]![0].pages).toEqual({ ...original.pages, ...pages });
    expect(await reopened.ctrl.flush()).toBe(true);
    expect(reopened.save.mock.calls[0]![0].pages).toEqual(pages);
  });

  it("recovers an interrupted erasure only for the original PDF and account", async () => {
    const { ctrl, save } = reader();
    await ctrl.load();
    save.mockRejectedValueOnce(new TypeError("offline"));
    ctrl.enqueueEdit({ ...original, pages: { "1": original.pages["1"]! } });
    expect(await ctrl.flush()).toBe(false);
    expect(await ctrl.stored()).toBe(true);
    ctrl.purge(false);
    expect(await pendingFor("another-user")).toEqual([]);
    expect(await draftSlot({ ...scope, pdfId: "replacement" }, "marks").read()).toBeUndefined();
    const reopened = reader();
    await reopened.ctrl.load();
    expect(reopened.onLoaded.mock.calls[0]![0].pages).toEqual({ "1": [stroke] });
    expect(await reopened.ctrl.stored()).toBe(true);
    expect(await reopened.ctrl.flush()).toBe(true);
    expect(reopened.save.mock.calls[0]![0].pages).toEqual({ "2": [] });
  });

  it("flushes a continuous drawing session within fifteen seconds", async () => {
    const { ctrl, save } = reader();
    await ctrl.load();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (let i = 0; i < 15; i++) {
      ctrl.enqueueEdit({ ...original, pages: { ...original.pages, "3": [{ ...stroke, id: String(i) }] } });
      expect(save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].pages["3"]![0]!.id).toBe("14");
  });

  it("does not let queued writes recreate a signed-out account's pending marks", async () => {
    const slot = draftSlot(scope, "position");
    await slot.read();
    await slot.write({ page: 2, previous: 1 });
    const write = slot.write({ page: 3, previous: 1 });
    await forgetReaderDrafts(scope.userId);
    await write;
    expect(await slot.write({ page: 4, previous: 1 })).toBe(false);
    expect(await pendingFor(scope.userId)).toEqual([]);
  });

  it("requires explicit resolution if another device saved after a crash", async () => {
    const { ctrl } = reader();
    await ctrl.load();
    ctrl.enqueueEdit({ ...original, bookmarks: [] });
    expect(await ctrl.stored()).toBe(true);
    ctrl.purge(false);
    const reopened = reader({ ...original, version: "4" });
    await reopened.ctrl.load();
    expect(reopened.ctrl.getState().conflict).toBe(true);
    expect(await reopened.ctrl.flush()).toBe(false);
    expect(reopened.save).not.toHaveBeenCalled();
    await reopened.ctrl.load();
    expect(reopened.ctrl.getState().dirty).toBe(false);
    expect(reopened.onLoaded.mock.lastCall?.[0].bookmarks).toEqual(original.bookmarks);
  });

  it("clears private ink when access is revoked before IndexedDB finishes loading", async () => {
    const slot = draftSlot(scope, "marks");
    await slot.read();
    await slot.write({ pdf_id: scope.pdfId, version: "3", partial: true, pages: { "5": [stroke] } });
    const onLoaded = vi.fn();
    const ctrl = createAnnotationPersistenceController({
      scope,
      pdfId: scope.pdfId,
      loadAnnotations: async () => {
        throw new ApiError(new Response(null, { status: 404 }), {
          code: "not_found",
          message: "Unavailable",
          request_id: "test",
        });
      },
      saveAnnotations: vi.fn(),
      onLoaded,
      onStateChange: () => {},
    });
    dispose.add(() => ctrl.purge(false));
    expect(await ctrl.load()).toBe(false);
    expect(onLoaded).toHaveBeenCalledWith({ pages: {}, bookmarks: [] }, "0");
    await waitFor(async () => expect(await pendingFor(scope.userId)).toEqual([]));
  });

  it("prevents a slow acknowledgement from removing another tab's draft", async () => {
    const first = draftSlot(scope, "position");
    const second = draftSlot(scope, "position");
    await first.read();
    await first.write({ page: 5, previous: 2 });
    await second.read();
    await second.write({ page: 6, previous: 2 });
    expect(await first.write()).toBe(false);
    expect(await draftSlot(scope, "position").read()).toEqual({ page: 6, previous: 2 });
  });

  it("coalesces page turns, flushes on reconnect and skips unchanged pages", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const hook = renderHook((page: number) => usePdfPosition(page, 3, save, scope), { initialProps: 3 });
    for (const page of [4, 5, 6]) hook.rerender(page);
    await waitFor(async () => expect(await hook.result.current.stored()).toBe(true));
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(save).toHaveBeenCalledExactlyOnceWith(6, 3);
    expect(hook.result.current.persist.current()).toBeNull();
    await waitFor(async () => expect(await pendingFor(scope.userId)).toHaveLength(0));
  });

  it("retries only closed books and only under a matching Shelf session", async () => {
    const position = draftSlot(scope, "position");
    await position.read();
    await position.write({ page: 12, previous: 9 });
    api.isCurrentSubject.mockReturnValue(false);
    dispose.add(watchReaderDrafts(scope.userId));
    await waitFor(() => expect(api.isCurrentSubject).toHaveBeenCalled());
    expect(api.savePdfPosition).not.toHaveBeenCalled();
    api.isCurrentSubject.mockReturnValue(true);
    const release = position.mount();
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(api.isCurrentSubject).toHaveBeenCalledTimes(2));
    expect(api.savePdfPosition).not.toHaveBeenCalled();
    release();
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(api.savePdfPosition).toHaveBeenCalledExactlyOnceWith("room", "book", "edition", "file", 12, 9),
    );
    expect(await pendingFor(scope.userId)).toEqual([]);
  });
});
