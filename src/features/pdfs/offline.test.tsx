import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/api/client";
import {
  downloads,
  offlineBytes,
  offlineSession,
  removeDownloads,
  saveOffline,
  updateOffline,
  type OfflineBook,
} from "./offline";
import { SaveOffline, watchOfflineAccess } from "./OfflineShelf";
import { draftSlot, pendingFor } from "./readerDrafts";
import { watchReaderDrafts } from "./readerSync";

const service = vi.hoisted(() => ({
  getEditionPdf: vi.fn(),
  getEditionPdfAnnotations: vi.fn(),
  downloadEdition: vi.fn(),
  fetchBoard: vi.fn(),
  isCurrentSubject: vi.fn(),
  putEditionPdfAnnotations: vi.fn(),
  savePdfPosition: vi.fn(),
}));
vi.mock("@/api/client", async (original) => ({
  ...(await original<typeof import("@/api/client")>()),
  isCurrentSubject: service.isCurrentSubject,
}));
vi.mock("./DriveOpen", () => ({ downloadEdition: service.downloadEdition }));
vi.mock("../notes/boardSync", () => ({ fetchBoard: service.fetchBoard }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), ...service }));

const book: OfflineBook = {
  userId: "user",
  spaceId: "room",
  editionId: "edition",
  pdfId: "pdf",
  bookId: "book",
  title: "Example",
  pdf: {
    id: "pdf",
    edition_id: "edition",
    original_filename: "example.pdf",
    byte_size: 3,
    page_count: 4,
    printed_page_offset: 0,
    sha256: "b".repeat(64),
    uploaded_by: "u",
    created_at: "2026-01-01T00:00:00Z",
    max_chunk_bytes: 128,
    positions: [
      { user_id: "user", page: 2 },
      { user_id: "other", page: 3 },
    ],
  },
  marks: { version: "1", pdf_id: "pdf", pages: {}, bookmarks: [] },
};
const signal = new AbortController().signal;
const bytes = new Uint8Array([1, 2, 3]);
const future = () => new Date(Date.now() + 600000).toISOString();
beforeEach(async () => {
  service.isCurrentSubject.mockReturnValue(true);
  await offlineSession("user", future());
  await saveOffline(book, bytes, signal);
});
afterEach(async () => {
  cleanup();
  await offlineSession();
  vi.clearAllMocks();
});

describe("Offline copies", () => {
  it("downloads only on request, saves private marks and notes, then removes the copy", async () => {
    await removeDownloads("user", () => true);
    service.downloadEdition.mockResolvedValue(bytes);
    service.getEditionPdfAnnotations.mockResolvedValue(book.marks);
    service.fetchBoard.mockResolvedValue({ revision: "1", base: [], scene: [] });
    render(<SaveOffline userId="user" spaceId="room" bookId="book" title={book.title} pdf={book.pdf} />);
    expect(service.downloadEdition).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Save for offline/ }));
    const remove = await screen.findByRole("button", { name: /Available offline/ });
    expect(service.downloadEdition).toHaveBeenCalledOnce();
    expect((await downloads())[0]).toMatchObject({ marks: book.marks, board: { revision: "1" } });
    fireEvent.click(remove);
    await screen.findByRole("button", { name: /Save for offline/ });
    expect(await offlineBytes(book)).toBeUndefined();
  });
  it("isolates files, strips other readers’ positions, and removes both metadata and bytes", async () => {
    expect((await downloads())[0]?.pdf.positions).toEqual([{ user_id: "user", page: 2 }]);
    expect(Array.from((await offlineBytes(book))!)).toEqual([...bytes]);
    expect(await offlineBytes({ ...book, userId: "b" })).toBeUndefined();
    await removeDownloads("user", (entry) => entry.spaceId === "room");
    await updateOffline(book, 4);
    expect(await downloads()).toHaveLength(0);
    expect(await offlineBytes(book)).toBeUndefined();
  });

  it("invalidates an old account before profile sync and waits for confirmation to save", async () => {
    await offlineSession("user");
    expect(await downloads()).toHaveLength(1);
    await offlineSession("next");
    expect(await offlineBytes(book)).toBeUndefined();
    await expect(saveOffline({ ...book, userId: "next" }, bytes, signal)).rejects.toThrow();
    await offlineSession("next", future());
    await saveOffline({ ...book, userId: "next" }, bytes, signal);
    expect((await downloads())[0]?.userId).toBe("next");
  });

  it.each(["logout", "switch", "expiry"])("purges on %s and prevents a late write", async (action) => {
    if (action === "logout") await offlineSession();
    if (action === "switch") await offlineSession("next", future());
    if (action === "expiry") await offlineSession("user", new Date(0).toISOString());
    await expect(saveOffline(book, bytes, signal)).rejects.toThrow();
    await offlineSession("user", future());
    expect(await downloads()).toHaveLength(0);
    expect(await offlineBytes(book)).toBeUndefined();
  });

  it("removes a revoked file but retains another room after a transient network error", async () => {
    const other = { ...book, spaceId: "room2" };
    await saveOffline(other, bytes, signal);
    service.getEditionPdf.mockImplementation(async (space) => {
      if (space === "room")
        throw new ApiError(new Response(null, { status: 403 }), {
          code: "forbidden",
          message: "No membership",
          request_id: "test",
        });
      throw new TypeError("offline");
    });
    const stop = watchOfflineAccess("user");
    try {
      await waitFor(async () => expect(await offlineBytes(book)).toBeUndefined());
      expect(Array.from((await offlineBytes(other))!)).toEqual([...bytes]);
    } finally {
      stop();
    }
  });

  it("checks in position and bookmarks, keeping an up-to-date snapshot for offline reopen", async () => {
    const marks = draftSlot(book, "marks");
    const page = draftSlot(book, "position");
    const bookmarks = [{ page: 3, created_at: "2026-01-01T00:00:00Z" }];
    await Promise.all([marks.read(), page.read()]);
    await marks.write({ version: "1", pdf_id: "pdf", partial: true, pages: {}, bookmarks });
    await page.write({ page: 3, previous: 2 });
    service.putEditionPdfAnnotations.mockResolvedValue({ ...book.marks, version: "2" });
    service.savePdfPosition.mockResolvedValue(undefined);
    const stop = watchReaderDrafts("user");
    try {
      await waitFor(async () => expect(await pendingFor("user")).toHaveLength(0));
      const [copy] = await downloads();
      expect(copy?.marks).toMatchObject({ version: "2", bookmarks });
      expect(copy?.pdf.positions).toEqual([{ user_id: "user", page: 3 }]);
    } finally {
      stop();
    }
  });
});
