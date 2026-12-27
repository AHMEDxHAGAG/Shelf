import "./setup-jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import {
  checkServerDuplicates,
  runBulkItemImport,
  runBulkQueue,
  type BulkPdfItem,
} from "../src/features/bulkPdfImport";
import { pdfUploadManager } from "../src/features/pdfs/uploadManager";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type EditionPDF = components["schemas"]["EditionPDF"];

const validToken = `hdr.${btoa(JSON.stringify({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;
const spaceId = "11111111-1111-4111-8111-111111111111";

const createdBook: Book = {
  id: "b1",
  title: "Dune",
  author: "Frank Herbert",
  description: null,
  ol_work_id: null,
  cover: { id: "cov1", public_url: "https://covers.example/cov1.jpg" },
  version: "1",
  readers: [],
  tags: [],
  series_name: null,
  series_number: null,
  editions: [
    {
      id: "e1",
      label: "PDF Edition",
      isbn13: "9780441172719",
      ol_edition_id: null,
      pages: 412,
      toc_source: "manual",
      version: "1",
      total: 1,
    },
  ],
};

const uploadedPdf: EditionPDF = {
  id: "pdf1",
  edition_id: "e1",
  original_filename: "dune.pdf",
  byte_size: 16,
  page_count: 412,
  printed_page_offset: 0,
  sha256: "a".repeat(64),
  uploaded_by: "u1",
  created_at: "2026-12-27T00:00:00Z",
  max_chunk_bytes: 2 * 1024 * 1024,
};

function makeItem(overrides: Partial<BulkPdfItem> = {}): BulkPdfItem {
  const file = new File(["%PDF-1.7 dune"], overrides.filename ?? "dune.pdf", {
    type: "application/pdf",
  });
  return {
    id: overrides.id ?? "item-1",
    file,
    filename: overrides.filename ?? "dune.pdf",
    byteSize: file.size,
    sha256: "a".repeat(64),
    pageCount: 412,
    isLandscape: false,
    warnings: [],
    title: "Dune",
    titleSource: "pdf_metadata",
    author: "Frank Herbert",
    authorSource: "pdf_metadata",
    description: "",
    isbn13: "9780441172719",
    isbnSource: "front_matter",
    isbnCandidates: [],
    olWorkId: "",
    olEditionId: "",
    editionLabel: "PDF Edition",
    pdfCover: {
      blob: new Blob(["webp-bytes"], { type: "image/webp" }),
      mime: "image/webp",
      width: 600,
      height: 900,
      bytes: 10,
      previewUrl: "blob:local-cover",
    },
    providerCover: null,
    coverChoice: "pdf",
    rawOutline: [],
    includeChapters: true,
    includeSubheadings: false,
    chapterSource: "pdf_outline",
    chapters: [{ id: "ch1", title: "Book One", startPage: 1, endPage: 200, depth: 0, selected: true }],
    lookup: {
      status: "idle",
      query: "isbn:9780441172719",
      mode: "isbn",
      hits: [],
      searched: false,
      error: null,
      appliedProvider: null,
      loadingHitKey: null,
      providerChapters: [],
      providerTocSource: null,
    },
    selected: true,
    expanded: false,
    duplicate: null,
    status: "ready",
    failureStage: null,
    error: null,
    pdfUploadSubstage: null,
    retryWaitSeconds: null,
    stagedCoverId: null,
    skipCoverOnRetry: false,
    createdBookId: null,
    createdEditionId: null,
    createdBookTitle: null,
    attachedExisting: false,
    conflict: null,
    pendingAction: { mode: "create_book" },
    validationErrors: [],
    ...overrides,
  };
}

function makeUpdater(store: Map<string, BulkPdfItem>) {
  return (id: string, patch: Partial<BulkPdfItem> | ((prev: BulkPdfItem) => BulkPdfItem)) => {
    const prev = store.get(id);
    if (!prev) return;
    store.set(id, typeof patch === "function" ? patch(prev) : { ...prev, ...patch });
  };
}

beforeEach(() => {
  confirmSession("u1", setAccessToken(validToken, "u1"));
});

afterEach(() => {
  pdfUploadManager.abortAll();
  clearAccessToken();
  vi.restoreAllMocks();
});

describe("runBulkItemImport", () => {
  it("uploads extracted PDF cover, creates book with outline chapters, and uploads private PDF without contacting providers", async () => {
    const calls: string[] = [];
    let sentBookBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const url = new URL(req.url);
      calls.push(`${req.method} ${url.pathname}`);
      if (url.pathname.endsWith("/covers/upload")) {
        return Response.json({ id: "cov1", public_url: "https://covers.example/cov1.jpg" }, { status: 201 });
      }
      if (url.pathname.endsWith("/books")) {
        sentBookBody = (await req.json()) as Record<string, unknown>;
        return Response.json(createdBook, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${req.method} ${url.pathname}`);
    });
    const uploadSpy = vi.spyOn(pdfUploadManager, "startUploadDetailed").mockResolvedValue({
      pdf: uploadedPdf,
      aborted: false,
      error: null,
      errorCode: null,
      errorStatus: null,
      retryAfterSeconds: null,
    });

    const item = makeItem({ isLandscape: true });
    const store = new Map([[item.id, item]]);
    const outcome = await runBulkItemImport(item, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });

    expect(outcome).toEqual({ status: "imported", mutatedShelf: true });
    expect(store.get(item.id)?.status).toBe("imported");
    expect(calls).toEqual([
      `POST /api/v1/spaces/${spaceId}/covers/upload`,
      `POST /api/v1/spaces/${spaceId}/books`,
    ]);
    expect(sentBookBody).toMatchObject({
      title: "Dune",
      author: "Frank Herbert",
      cover_id: "cov1",
      book_size: "landscape",
      edition: {
        label: "PDF Edition",
        isbn13: "9780441172719",
        pages: 412,
        toc_source: "manual",
        chapters: [{ title: "Book One", start_page: 1, end_page: 200 }],
      },
    });
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        bookId: "b1",
        editionId: "e1",
        pageCount: 412,
        onlyIfEmpty: true,
        legalAttestation: true,
      }),
    );
  });

  it("resumes strictly at PDF upload on retry without recreating the book or re-uploading the cover", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const url = new URL(req.url);
      if (url.pathname.endsWith("/covers/upload")) {
        return Response.json({ id: "cov1", public_url: "https://covers.example/cov1.jpg" }, { status: 201 });
      }
      if (url.pathname.endsWith("/books")) {
        return Response.json(createdBook, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`);
    });
    const uploadSpy = vi
      .spyOn(pdfUploadManager, "startUploadDetailed")
      .mockResolvedValueOnce({
        pdf: null,
        aborted: false,
        error: "Temporary storage error",
        errorCode: "temporarily_unavailable",
        errorStatus: 503,
        retryAfterSeconds: null,
      })
      .mockResolvedValueOnce({
        pdf: uploadedPdf,
        aborted: false,
        error: null,
        errorCode: null,
        errorStatus: null,
        retryAfterSeconds: null,
      });

    const item = makeItem();
    const store = new Map([[item.id, item]]);
    const first = await runBulkItemImport(item, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });

    expect(first).toEqual({ status: "error", mutatedShelf: true });
    expect(store.get(item.id)).toMatchObject({
      status: "error",
      failureStage: "pdf",
      createdBookId: "b1",
      createdEditionId: "e1",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const second = await runBulkItemImport(store.get(item.id)!, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });

    expect(second).toEqual({ status: "imported", mutatedShelf: true });
    expect(store.get(item.id)?.status).toBe("imported");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(uploadSpy).toHaveBeenCalledTimes(2);
  });

  it("waits on 429 rate_limited responses and retries PDF upload automatically", async () => {
    const uploadSpy = vi
      .spyOn(pdfUploadManager, "startUploadDetailed")
      .mockResolvedValueOnce({
        pdf: null,
        aborted: false,
        error: "Rate limited",
        errorCode: "rate_limited",
        errorStatus: 429,
        retryAfterSeconds: 12,
      })
      .mockResolvedValueOnce({
        pdf: uploadedPdf,
        aborted: false,
        error: null,
        errorCode: null,
        errorStatus: null,
        retryAfterSeconds: null,
      });
    const waitFn = vi.fn(async (_secs: number, _sig: AbortSignal, onTick: (n: number) => void) => {
      onTick(1);
      return true;
    });

    const item = makeItem({ createdBookId: "b1", createdEditionId: "e1", createdBookTitle: "Dune" });
    const store = new Map([[item.id, item]]);
    const outcome = await runBulkItemImport(item, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
      waitFn,
    });

    expect(outcome).toEqual({ status: "imported", mutatedShelf: true });
    expect(waitFn).toHaveBeenCalledWith(12, expect.any(AbortSignal), expect.any(Function));
    expect(uploadSpy).toHaveBeenCalledTimes(2);
  });

  it("preserves stagedCoverId across 409 possible_duplicate conflicts and reuses it on confirm_distinct", async () => {
    let coverUploads = 0;
    let postedDecision: unknown = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const url = new URL(req.url);
      if (url.pathname.endsWith("/covers/upload")) {
        coverUploads += 1;
        return Response.json({ id: "cov-staged", public_url: "https://covers.example/cov.jpg" }, { status: 201 });
      }
      if (url.pathname.endsWith("/books")) {
        const body = (await req.json()) as { decision?: unknown; cover_id: string | null };
        expect(body.cover_id).toBe("cov-staged");
        if (!body.decision) {
          return Response.json(
            {
              error: {
                code: "possible_duplicate",
                message: "Possible duplicate",
                request_id: "r1",
                details: {
                  matched_by: "title_author",
                  candidates: [{ book: createdBook, editions: createdBook.editions }],
                  actions: ["track_existing", "confirm_distinct"],
                  digest: "dig-123",
                },
              },
            },
            { status: 409 },
          );
        }
        postedDecision = body.decision;
        return Response.json(createdBook, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`);
    });
    vi.spyOn(pdfUploadManager, "startUploadDetailed").mockResolvedValue({
      pdf: uploadedPdf,
      aborted: false,
      error: null,
      errorCode: null,
      errorStatus: null,
      retryAfterSeconds: null,
    });

    const item = makeItem();
    const store = new Map([[item.id, item]]);
    const first = await runBulkItemImport(item, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });

    expect(first.status).toBe("conflict");
    expect(store.get(item.id)?.stagedCoverId).toBe("cov-staged");
    expect(store.get(item.id)?.conflict?.kind).toBe("possible_duplicate");

    const resolvedItem: BulkPdfItem = {
      ...store.get(item.id)!,
      conflict: null,
      pendingAction: { mode: "create_book", decision: { confirm_distinct: true, digest: "dig-123" } },
    };
    store.set(item.id, resolvedItem);

    const second = await runBulkItemImport(resolvedItem, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });

    expect(second.status).toBe("imported");
    expect(coverUploads).toBe(1);
    expect(postedDecision).toEqual({ confirm_distinct: true, digest: "dig-123" });
  });

  it("refuses to overwrite an existing private PDF on attach_existing and succeeds for add_edition", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const url = new URL(req.url);
      if (url.pathname.endsWith("/pdf")) {
        return Response.json(uploadedPdf, { status: 200 });
      }
      if (url.pathname.endsWith("/covers/cov-old") && req.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/editions") && req.method === "POST") {
        const edition: Edition = { ...createdBook.editions[0]!, id: "e2", chapters: [] };
        return Response.json(edition, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${req.method} ${url.pathname}`);
    });
    const uploadSpy = vi.spyOn(pdfUploadManager, "startUploadDetailed").mockResolvedValue({
      pdf: { ...uploadedPdf, edition_id: "e2" },
      aborted: false,
      error: null,
      errorCode: null,
      errorStatus: null,
      retryAfterSeconds: null,
    });

    const attachItem = makeItem({
      stagedCoverId: "cov-old",
      pendingAction: { mode: "attach_existing", targetBookId: "b1", targetEditionId: "e1" },
    });
    const store = new Map([[attachItem.id, attachItem]]);
    const attachOutcome = await runBulkItemImport(attachItem, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });
    expect(attachOutcome.status).toBe("error");
    expect(store.get(attachItem.id)?.error).toMatch(/will not overwrite/i);
    expect(uploadSpy).not.toHaveBeenCalled();

    const editionItem = makeItem({
      id: "item-ed",
      stagedCoverId: "cov-old",
      pendingAction: { mode: "add_edition", targetBookId: "b1" },
    });
    store.set(editionItem.id, editionItem);
    const editionOutcome = await runBulkItemImport(editionItem, {
      userId: "u1",
      spaceId,
      legalAttestation: true,
      signal: new AbortController().signal,
      updateItem: makeUpdater(store),
    });
    expect(editionOutcome).toEqual({ status: "imported", mutatedShelf: true });
    expect(uploadSpy).toHaveBeenCalledWith(expect.objectContaining({ editionId: "e2" }));
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("continues queue past per-file failures and checks server duplicates via dry_run", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const url = new URL(req.url);
      if (url.pathname.endsWith("/books/import")) {
        return Response.json({
          dry_run: true,
          total: 2,
          added: 1,
          skipped: 1,
          failed: 0,
          revision: "2",
          results: [
            { index: 0, title: "Good", author: "A", outcome: "would_add" },
            {
              index: 1,
              title: "Dup",
              author: "B",
              outcome: "skipped_duplicate",
              matched_by: "isbn13",
              existing_book_id: "b-existing",
              existing_title: "Existing Dup",
              existing_author: "B",
            },
          ],
        });
      }
      if (url.pathname.endsWith("/books")) {
        return Response.json(createdBook, { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`);
    });
    vi.spyOn(pdfUploadManager, "startUploadDetailed").mockResolvedValue({
      pdf: uploadedPdf,
      aborted: false,
      error: null,
      errorCode: null,
      errorStatus: null,
      retryAfterSeconds: null,
    });

    const bad = makeItem({ id: "bad", author: "", coverChoice: "text" });
    const good = makeItem({ id: "good", title: "Good", author: "A", coverChoice: "text" });
    const dup = makeItem({ id: "dup", title: "Dup", author: "B", isbn13: "9780553293357", coverChoice: "text" });
    const dups = await checkServerDuplicates(spaceId, [good, dup]);
    expect(dups.get("dup")?.origin).toBe("shelf");
    expect(dups.get("dup")?.existingBookId).toBe("b-existing");

    const store = new Map([
      [bad.id, bad],
      [good.id, good],
    ]);
    const queue = await runBulkQueue({
      itemIds: ["bad", "good"],
      getItem: (id) => store.get(id),
      context: {
        userId: "u1",
        spaceId,
        legalAttestation: true,
        signal: new AbortController().signal,
        updateItem: makeUpdater(store),
      },
    });
    expect(queue).toEqual({ mutatedShelf: true, aborted: false });
    expect(store.get("bad")?.status).toBe("error");
    expect(store.get("good")?.status).toBe("imported");
  });
});
