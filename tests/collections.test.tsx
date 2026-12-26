import "./setup-jest-dom";
import { useCollections } from "@/features/collections/useCollections";
import { cleanup, fireEvent, renderHook, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { BookOrganizationSection, CollectionsDialogContent, type Collection } from "@/features/collections";
import { collectShelfTags, filterAndSortBooks } from "@/features/shelf/shelfQuery";
import type { Card } from "@/features/shelf/types";

type Book = components["schemas"]["Book"];

function makeToken(sub = "me-1", seconds = 600) {
  return `header.${btoa(JSON.stringify({ sub, exp: Date.now() / 1000 + seconds })).replace(/=+$/, "")}.signature`;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  confirmSession("me-1", setAccessToken(makeToken("me-1"), "me-1"));
});

afterEach(() => {
  clearAccessToken();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const spaceId = "11111111-1111-4111-8111-111111111111";
const colId = "33333333-3333-4333-8333-333333333333";
const bookId = "22222222-2222-4222-8222-222222222222";

const sampleBook: Book = {
  id: bookId,
  title: "Dune",
  author: "Frank Herbert",
  cover: null,
  version: "1",
  readers: [],
  tags: ["Sci-Fi"],
  series_name: "Dune Chronicles",
  series_number: 1,
  description: null,
  ol_work_id: null,
  editions: [],
};

const sampleCollection: Collection = {
  id: colId,
  space_id: spaceId,
  name: "2026 Book Club",
  description: "Monthly picks",
  position: 0,
  book_count: 1,
  book_ids: [bookId],
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-20T00:00:00Z",
};

describe("shelfQuery collections, tags, and series", () => {
  const cards: Card[] = [
    { id: "b1", title: "Children of Dune", author: "Frank Herbert", cover: null, version: "1", readers: [], tags: ["Sci-Fi"], series_name: "Dune", series_number: 3 },
    { id: "b2", title: "Dune", author: "Frank Herbert", cover: null, version: "1", readers: [], tags: ["Sci-Fi", "Classic"], series_name: "Dune", series_number: 1 },
    { id: "b3", title: "Piranesi", author: "Susanna Clarke", cover: null, version: "1", readers: [], tags: ["Fantasy"], series_name: null, series_number: null },
  ];

  it("collects unique tags, filters by tag and collection, and sorts by series order", () => {
    expect(collectShelfTags(cards)).toEqual(["Classic", "Fantasy", "Sci-Fi"]);

    const byTag = filterAndSortBooks(cards, {
      userId: "me-1",
      query: "",
      statusFilter: "all",
      readerFilter: "all",
      noChaptersOnly: false,
      tagFilter: "sci-fi",
      sort: "series",
    });
    expect(byTag.map((b) => b.id)).toEqual(["b2", "b1"]);

    const byCollection = filterAndSortBooks(cards, {
      userId: "me-1",
      query: "",
      statusFilter: "all",
      readerFilter: "all",
      noChaptersOnly: false,
      collectionBookIds: new Set(["b3"]),
      sort: "recently_added",
    });
    expect(byCollection.map((b) => b.id)).toEqual(["b3"]);

    const bySearchTag = filterAndSortBooks(cards, {
      userId: "me-1",
      query: "fantasy",
      statusFilter: "all",
      readerFilter: "all",
      noChaptersOnly: false,
      sort: "recently_added",
    });
    expect(bySearchTag.map((b) => b.id)).toEqual(["b3"]);
  });
});

describe("CollectionsDialogContent", () => {
  it("creates and deletes a collection", async () => {
    const onCollectionsChange = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        if (req.method === "POST") {
          const body = await req.json() as { name: string };
          return jsonResponse({ ...sampleCollection, id: "44444444-4444-4444-8444-444444444444", name: body.name, book_count: 0, book_ids: [] }, 201);
        }
        if (req.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected ${req.method} ${req.url}`);
      }),
    );

    render(
      <CollectionsDialogContent
        spaceId={spaceId}
        collections={[sampleCollection]}
        canEditBooks
        activeCollectionId="all"
        onSelectCollection={vi.fn()}
        onCollectionsChange={onCollectionsChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("Collection name"), { target: { value: "Sci-Fi" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCollectionsChange).toHaveBeenCalledTimes(1));
    expect(onCollectionsChange.mock.calls[0]![0]).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Delete 2026 Book Club" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2026 Book Club" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(onCollectionsChange).toHaveBeenCalledTimes(2));
    expect(onCollectionsChange.mock.calls[1]![0]).toEqual([]);
  });
});

describe("BookOrganizationSection", () => {
  it("saves tags and series metadata and toggles collection membership", async () => {
    const onBookUpdated = vi.fn();
    const onCollectionsChange = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const req = input as Request;
        if (req.method === "PATCH") {
          const body = await req.json() as {
            version: string;
            fields: { tags: string[]; series_name: string | null; series_number: number | null };
          };
          expect(body.version).toBe("1");
          expect(body.fields.tags).toEqual(["Sci-Fi", "Classic"]);
          expect(body.fields.series_name).toBe("Dune Chronicles");
          expect(body.fields.series_number).toBe(1);
          return jsonResponse({ ...sampleBook, tags: body.fields.tags, version: "2" });
        }
        if (req.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected ${req.method} ${req.url}`);
      }),
    );

    render(
      <BookOrganizationSection
        spaceId={spaceId}
        book={sampleBook}
        canEditBooks
        collections={[sampleCollection]}
        onBookUpdated={onBookUpdated}
        onCollectionsChange={onCollectionsChange}
      />,
    );

    // Toggle collection membership off.
    fireEvent.click(screen.getByRole("button", { name: /2026 Book Club/ }));
    await waitFor(() => expect(onCollectionsChange).toHaveBeenCalled());

    // Edit tags and save.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Add tag"), { target: { value: "Classic" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onBookUpdated).toHaveBeenCalled());
  });
});

it("keeps collections through failed revision refreshes and clears them on a space change", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse([sampleCollection]))
    .mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetchMock);
  const { result, rerender } = renderHook(
    ({ id, rev }) => useCollections(id, rev), { initialProps: { id: spaceId, rev: "1" } },
  );
  await waitFor(() => expect(result.current.collections).toEqual([sampleCollection]));
  rerender({ id: spaceId, rev: "2" });
  expect(result.current.collections).toEqual([sampleCollection]);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.collections).toEqual([sampleCollection]);
  rerender({ id: "other", rev: "1" });
  expect(result.current.collections).toEqual([]);
  await waitFor(() => expect(result.current.loading).toBe(false));
});
