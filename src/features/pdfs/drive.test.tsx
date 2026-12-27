import { webcrypto, createHash } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

let session: AbortController;
const { post, download, range, get } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), download: vi.fn(), range: vi.fn() }));
vi.mock("@/api/client", () => ({ api: { POST: post, GET: get }, sessionSignal: () => session.signal, fetchPrivatePdfRange: range, ApiError: Error }));
vi.mock("./exportPdf", () => ({ downloadPrivatePdfBytes: download }));

const bytes = new Uint8Array(new TextEncoder().encode("%PDF-1.7"));
const pdf: EditionPDF = {
  id: "pdf",
  edition_id: "edition",
  original_filename: "test.pdf",
  uploaded_by: "member",
  page_count: 1,
  printed_page_offset: 0,
  created_at: "2026-01-01T00:00:00Z",
  max_chunk_bytes: 1024,
  byte_size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

beforeEach(() => {
  session = new AbortController();
  vi.stubEnv("VITE_DRIVE_CLIENT_ID", "123-test.apps.googleusercontent.com");
  vi.stubEnv("VITE_DRIVE_PICKER_KEY", "picker");
  vi.stubGlobal("crypto", webcrypto);
});

afterEach(() => {
  cleanup();
  document.head.querySelector('meta[name="referrer"]')?.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("accepts only the signed-in member's matching PDF bytes", async () => {
  const { verifiedBytes } = await import("./DriveOpen");
  expect(await verifiedBytes(bytes, pdf)).toEqual(bytes);
  for (const content of ["short", "%PDF-1.8", "%PDF-1.7 extra"]) {
    await expect(verifiedBytes(new Uint8Array(new TextEncoder().encode(content)), pdf)).rejects.toThrow("changed");
  }
});

it("opens for a second account without a Google prompt and assembles ranges in order", async () => {
  const { DriveOpen } = await import("./DriveOpen");
  const ready = vi.fn();
  let finish!: () => void;
  range.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ start: 0, end: 3, data: bytes.slice(0, 4) });
  })).mockResolvedValueOnce({ start: 4, end: 7, data: bytes.slice(4) });
  const props = { spaceId: "space", bookId: "book", pdf: { ...pdf, drive: true, max_chunk_bytes: 4 }, ready };
  const view = render(<DriveOpen {...props} />);
  await screen.findByText("50%");
  view.rerender(<DriveOpen {...props} pdf={{ ...props.pdf }} />);
  expect(post).not.toHaveBeenCalled();
  expect(range).toHaveBeenCalledTimes(2);
  expect(range).toHaveBeenCalledWith(expect.objectContaining({
    spaceId: "space", bookId: "book", editionId: "edition", pdfId: "pdf", start: 0, end: 3,
  }));
  expect(ready).not.toHaveBeenCalled();
  finish();
  await waitFor(() => expect(ready).toHaveBeenCalledWith(bytes));
});

it("shows a failed download once and retries only on request", async () => {
  const { DriveOpen } = await import("./DriveOpen");
  const ready = vi.fn();
  range.mockRejectedValueOnce(new Error("Interrupted")).mockResolvedValueOnce({ start: 0, end: 7, data: bytes });
  render(<DriveOpen spaceId="space" bookId="book" pdf={pdf} ready={ready} />);
  await screen.findByRole("alert");
  expect(range).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(ready).toHaveBeenCalledWith(bytes));
});

it("cancels outstanding reads when leaving a book", async () => {
  const { DriveOpen } = await import("./DriveOpen");
  range.mockImplementation(() => new Promise(() => {}));
  const view = render(<DriveOpen spaceId="space" bookId="book" pdf={pdf} ready={vi.fn()} />);
  view.unmount();
  expect(range.mock.calls[0]![0].signal.aborted).toBe(true);
});

it("rejects a Google callback for a different authorization request", async () => {
  const { connectDrive } = await import("./drive");
  const popup = {
    location: { href: location.origin + "/drive-return.html?code=x&state=wrong", replace: vi.fn() },
    close: vi.fn(),
    closed: false,
  };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  await expect(connectDrive("space", new AbortController().signal)).rejects.toThrow("cancelled");
  expect(post).not.toHaveBeenCalled();
  expect(popup.close).toHaveBeenCalled();
});

it("copies one PDF and waits for verification before reporting success", async () => {
  const { migrateBook } = await import("./drive");
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  post
    .mockResolvedValueOnce({ data: { upload: { url: "https://www.googleapis.com/upload/example" } } })
    .mockResolvedValueOnce({ data: { connected: true, remaining: 0 } });
  download.mockResolvedValue(bytes);
  const status = await migrateBook(
    "space",
    { next: pdf, book_id: "book", connected: true, remaining: 1 },
    new AbortController().signal,
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://www.googleapis.com/upload/example",
    expect.objectContaining({
      method: "PUT",
      credentials: "omit",
      body: bytes.buffer,
    }),
  );
  expect(post.mock.calls.map((call) => call[0])).toEqual([
    "/spaces/{spaceId}/drive/copy",
    "/spaces/{spaceId}/drive/verify",
  ]);
  expect(status.remaining).toBe(0);
});

it("reuses verified bytes after worker transfer, rechecks access and clears on sign-out", async () => {
  const { DriveOpen } = await import("./DriveOpen");
  const ready = vi.fn((input: Uint8Array) => {
    expect(input).toEqual(bytes);
    structuredClone(input.buffer, { transfer: [input.buffer] });
  });
  range.mockResolvedValue({ start: 0, end: 7, data: bytes });
  const props = { spaceId: "space", bookId: "book", pdf: { ...pdf, drive: true }, ready };
  get.mockResolvedValue({ data: props.pdf });
  for (let count = 1; count <= 3; count++) {
    const view = render(<DriveOpen {...props} />);
    if (count > 1) expect(screen.queryByText(/Downloading/)).toBeNull();
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(count));
    view.unmount();
  }
  expect(range).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(2);
  session.abort();
  session = new AbortController();
  const view = render(<DriveOpen {...props} />);
  await waitFor(() => expect(ready).toHaveBeenCalledTimes(4));
  expect(range).toHaveBeenCalledTimes(2);
  view.unmount();
  get.mockResolvedValue({ data: null });
  render(<DriveOpen {...props} />);
  await screen.findByRole("alert");
  expect(ready).toHaveBeenCalledTimes(4);
});
