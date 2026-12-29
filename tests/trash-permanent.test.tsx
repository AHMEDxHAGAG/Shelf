import "./setup-jest-dom";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider } from "../src/auth";
import { TrashPanel, useTrashCount } from "../src/features/trash";
import { Dialog } from "../src/ui";

type DeletedCard = components["schemas"]["DeletedCard"];
type Member = components["schemas"]["Member"];
type Space = components["schemas"]["Space"];

const tokenFor = (sub: string) =>
  `hdr.${btoa(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

function member(id: string, displayName: string): Member {
  return {
    profile: { id, display_name: displayName, avatar_url: null },
    is_owner: id === "u1",
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: true,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

const membersById: Record<string, Member> = {
  u1: member("u1", "Ada Lovelace"),
  u2: member("u2", "Grace Hopper"),
};

function deleted(partial: Partial<DeletedCard> = {}): DeletedCard {
  return {
    id: "b-dune",
    title: "Dune",
    author: "Frank Herbert",
    cover: null,
    version: "3",
    readers: [],
    deleted_at: "2026-12-22T12:00:00Z",
    deleted_by: "u2",
    ...partial,
  };
}

interface DeleteCall {
  spaceId: string;
  bookId?: string;
  query: URLSearchParams;
}

interface FakeTrash {
  itemsBySpace: Record<string, DeletedCard[]>;
  revisionBySpace: Record<string, string>;
  deleteCalls: DeleteCall[];
  getTrashUrls: URL[];
  fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
}

function bumpRevision(fake: FakeTrash, spaceId: string) {
  fake.revisionBySpace[spaceId] = String(Number(fake.revisionBySpace[spaceId] ?? "0") + 1);
}

/**
 * In-memory implementation of the #48 contract:
 * GET supports q + cursor paging and returns total_count + revision from the
 * same snapshot; DELETE single/all are guarded by version/revision and return 204.
 */
function installFakeTrash(
  seed: Record<string, DeletedCard[]>,
  options: {
    pageSize?: number;
    omitRevision?: boolean;
    failNextDeleteWith?: { status: number; code: string; message: string };
    staleFirstEmpty?: DeletedCard;
    bumpRevisionOnPage?: number;
    injectedOnPage?: DeletedCard;
  } = {},
) {
  const fake: FakeTrash = {
    itemsBySpace: Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, [...v]])),
    revisionBySpace: Object.fromEntries(Object.keys(seed).map((k) => [k, "7"])),
    deleteCalls: [],
    getTrashUrls: [],
    fetchMock: vi.fn<typeof fetch>(),
  };
  let failNextDelete = options.failNextDeleteWith;
  let staleEmptyPending = options.staleFirstEmpty;
  let getCount = 0;

  const errorResponse = (status: number, code: string, message: string) =>
    Response.json({ error: { code, message, request_id: "req-trash-1" } }, { status });

  fake.fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const req = input as Request;
    const url = new URL(req.url);
    const path = url.pathname;

    const single = path.match(/^\/api\/v1\/spaces\/([^/]+)\/trash\/([^/]+)$/);
    const collection = path.match(/^\/api\/v1\/spaces\/([^/]+)\/trash$/);
    const spaceOnly = path.match(/^\/api\/v1\/spaces\/([^/]+)$/);

    if (req.method === "DELETE" && (single || collection)) {
      const spaceId = (single ?? collection)![1]!;
      fake.deleteCalls.push({ spaceId, bookId: single?.[2], query: url.searchParams });
      if (failNextDelete) {
        const failure = failNextDelete;
        failNextDelete = undefined;
        return errorResponse(failure.status, failure.code, failure.message);
      }
      const items = fake.itemsBySpace[spaceId] ?? [];
      if (single) {
        const item = items.find((entry) => entry.id === single[2]);
        if (!item) return errorResponse(404, "unavailable", "Not found");
        if (url.searchParams.get("version") !== item.version) {
          return errorResponse(409, "stale_version", "Stale version");
        }
        fake.itemsBySpace[spaceId] = items.filter((entry) => entry.id !== item.id);
        bumpRevision(fake, spaceId);
        return new Response(null, { status: 204 });
      }
      if (staleEmptyPending) {
        const injected = staleEmptyPending;
        staleEmptyPending = undefined;
        fake.itemsBySpace[spaceId] = [...items, injected];
        bumpRevision(fake, spaceId);
        return errorResponse(409, "stale_version", "Stale version");
      }
      if (url.searchParams.get("revision") !== fake.revisionBySpace[spaceId]) {
        return errorResponse(409, "stale_version", "Stale version");
      }
      fake.itemsBySpace[spaceId] = [];
      bumpRevision(fake, spaceId);
      return new Response(null, { status: 204 });
    }

    if (req.method === "GET" && collection) {
      const spaceId = collection[1]!;
      getCount += 1;
      fake.getTrashUrls.push(url);
      if (options.bumpRevisionOnPage === getCount) {
        bumpRevision(fake, spaceId);
        if (options.injectedOnPage) {
          fake.itemsBySpace[spaceId] = [...(fake.itemsBySpace[spaceId] ?? []), options.injectedOnPage];
        }
      }
      const all = fake.itemsBySpace[spaceId] ?? [];
      const q = url.searchParams.get("q");
      const filtered = q
        ? all.filter((entry) =>
            `${entry.title} ${entry.author}`.toLowerCase().includes(q.toLowerCase()),
          )
        : all;
      const limit = Number(url.searchParams.get("limit") ?? options.pageSize ?? 40);
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const page = filtered.slice(start, start + limit);
      const end = start + page.length;
      const body: Record<string, unknown> = {
        items: page,
        next_cursor: end < filtered.length ? String(end) : null,
        total_count: all.length,
      };
      if (!options.omitRevision) {
        body.revision = fake.revisionBySpace[spaceId];
      }
      return Response.json(body);
    }

    if (req.method === "GET" && spaceOnly) {
      const spaceId = spaceOnly[1]!;
      return Response.json({
        id: spaceId,
        name: "Reading group",
        revision: fake.revisionBySpace[spaceId] ?? "7",
        my_membership: membersById.u1,
      });
    }

    throw new Error(`Unexpected ${req.method} ${path}`);
  });
  vi.stubGlobal("fetch", fake.fetchMock);
  return fake;
}

beforeEach(() => {
  const token = tokenFor("u1");
  confirmSession("u1", setAccessToken(token, "u1"));
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  localStorage.clear();
  localStorage.setItem("shelf.graphics.u1", "low");
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function renderPanel(props: Partial<React.ComponentProps<typeof TrashPanel>> = {}) {
  const onTrashCountChange = vi.fn();
  const utils = render(
    <TrashPanel
      spaceId="s1"
      canDeleteBooks
      membersById={membersById}
      onTrashCountChange={onTrashCountChange}
      {...props}
    />,
  );
  return { ...utils, onTrashCountChange };
}

describe("TrashPanel permanent deletion (#48)", () => {
  it("shows who deleted each book (membersById) and when, with a former-member fallback", async () => {
    installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune", deleted_by: "u2" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons", deleted_by: "gone-user" }),
      ],
    });
    renderPanel();

    expect(await screen.findByText(/deleted by grace hopper on/i)).toBeInTheDocument();
    expect(screen.getByText(/deleted by a former member on/i)).toBeInTheDocument();
  });

  it("does not clobber the Manage badge count with null while initially loading", async () => {
    installFakeTrash({ s1: [deleted({ id: "b1" })] });
    const { onTrashCountChange } = renderPanel();

    await screen.findByRole("button", { name: /restore dune/i });
    await waitFor(() => {
      expect(onTrashCountChange).toHaveBeenCalledWith(1);
    });
    expect(onTrashCountChange).not.toHaveBeenCalledWith(null);
  });

  it("searches trash via q while total_count still reports the entire trash", async () => {
    const fake = installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" }),
        deleted({ id: "b3", title: "Dune Messiah" }),
      ],
    });
    renderPanel();

    expect(await screen.findByText(/3 books in trash/i)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: /search trash/i }), {
      target: { value: "hyper" },
    });

    await waitFor(() => {
      expect(fake.getTrashUrls.some((url) => url.searchParams.get("q") === "hyper")).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune$/i })).toBeNull();
    });
    expect(screen.getByRole("button", { name: /restore hyperion/i })).toBeInTheDocument();
    // Header count is the entire trash, not the filtered page.
    expect(screen.getByText(/3 books in trash/i)).toBeInTheDocument();
  });

  it("shows remaining total_count on a 0-match search and lets user clear search immediately", async () => {
    installFakeTrash({
      s1: [deleted({ id: "b1", title: "Dune" }), deleted({ id: "b2", title: "Hyperion" })],
    });
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.change(screen.getByRole("searchbox", { name: /search trash/i }), {
      target: { value: "nonexistent" },
    });

    expect(await screen.findByText(/no deleted books match your search/i)).toBeInTheDocument();
    expect(screen.getByText(/2 books are still in trash/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^empty trash$/i })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /clear search/i }));
    expect(await screen.findByRole("button", { name: /restore dune/i })).toBeInTheDocument();
  });

  it("requires confirming the exact single book before permanent deletion", async () => {
    const fake = installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune", version: "3" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons", version: "2" }),
      ],
    });
    const { onTrashCountChange } = renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: /delete dune permanently/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    expect(within(dialog).getByText(/only this book/i)).toBeInTheDocument();
    // Opening confirmation focuses the non-destructive Cancel button.
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: /^cancel$/i })).toHaveFocus();
    });

    fireEvent.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
    expect(fake.deleteCalls).toHaveLength(0);
    expect(screen.getByRole("button", { name: /restore dune/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    const confirmDialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: /^delete permanently$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune/i })).toBeNull();
    });
    expect(fake.deleteCalls).toHaveLength(1);
    expect(fake.deleteCalls[0]!).toMatchObject({ spaceId: "s1", bookId: "b1" });
    expect(fake.deleteCalls[0]!.query.get("version")).toBe("3");
    expect(screen.getByRole("button", { name: /restore hyperion/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(onTrashCountChange).toHaveBeenCalledWith(1);
    });
  });

  it("refreshes snapshot revision after single permanent delete before Empty Trash", async () => {
    const fake = installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune", version: "3" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons", version: "2" }),
      ],
    });
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    const singleDialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(singleDialog).getByRole("button", { name: /^delete permanently$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune/i })).toBeNull();
    });
    const emptyButton = screen.getByRole("button", { name: /^empty trash$/i });
    await waitFor(() => expect(emptyButton).toBeEnabled());

    fireEvent.click(emptyButton);
    const emptyDialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    expect(emptyDialog).toHaveTextContent(/all 1 book/i);
    fireEvent.click(within(emptyDialog).getByRole("button", { name: /empty trash permanently/i }));

    expect(await screen.findByText(/trash is empty/i)).toBeInTheDocument();
    expect(fake.deleteCalls.map((call) => call.bookId ?? `empty:${call.query.get("revision")}`)).toEqual([
      "b1",
      "empty:8",
    ]);
  });

  it("empty trash confirms all items across the active search filter and sends only the revision", async () => {
    const fake = installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" }),
        deleted({ id: "b3", title: "Dune Messiah" }),
      ],
    });
    renderPanel();
    await screen.findByRole("button", { name: /restore dune$/i });

    fireEvent.change(screen.getByRole("searchbox", { name: /search trash/i }), {
      target: { value: "hyper" },
    });
    await waitFor(() => {
      expect(fake.getTrashUrls.some((url) => url.searchParams.get("q") === "hyper")).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune$/i })).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    expect(dialog).toHaveTextContent(/all 3 books/i);
    expect(dialog).toHaveTextContent(/do not match “hyper”/i);

    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash permanently/i }));

    expect(await screen.findByText(/trash is empty/i)).toBeInTheDocument();
    expect(fake.deleteCalls).toHaveLength(1);
    expect(fake.deleteCalls[0]!.bookId).toBeUndefined();
    expect(fake.deleteCalls[0]!.query.get("revision")).toBe("7");
    expect(fake.deleteCalls[0]!.query.has("q")).toBe(false);
    expect(screen.queryByRole("button", { name: /^empty trash$/i })).toBeNull();
  });

  it("stale empty-trash requires reviewing the reloaded list before confirming again", async () => {
    const fake = installFakeTrash(
      { s1: [deleted({ id: "b1", title: "Dune" })] },
      { staleFirstEmpty: deleted({ id: "b-new", title: "Neuromancer", author: "William Gibson" }) },
    );
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    let dialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash permanently/i }));

    expect(await screen.findByText(/trash changed — review needed/i)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeNull();
    // Reloaded list includes the concurrently added book; nothing was emptied.
    expect(await screen.findByRole("button", { name: /restore neuromancer/i })).toBeInTheDocument();
    expect(fake.itemsBySpace.s1).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    dialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    expect(dialog).toHaveTextContent(/all 2 books/i);
    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash permanently/i }));

    expect(await screen.findByText(/trash is empty/i)).toBeInTheDocument();
    expect(fake.deleteCalls.map((call) => call.query.get("revision"))).toEqual(["7", "8"]);
  });

  it("invalidates open Empty Trash confirmation when a paginated load detects a newer snapshot", async () => {
    installFakeTrash(
      {
        s1: [
          deleted({ id: "b1", title: "Dune" }),
          deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" }),
        ],
      },
      {
        pageSize: 1,
        bumpRevisionOnPage: 2,
        injectedOnPage: deleted({ id: "b3", title: "Foundation", author: "Isaac Asimov" }),
      },
    );
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    expect(await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i })).toHaveTextContent(
      /all 2 books/i,
    );

    fireEvent.click(screen.getByRole("button", { name: /load more deleted books/i }));
    expect(await screen.findByText(/trash changed since you loaded it/i)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeNull();
  });

  it("does not allow Empty Trash when GET trash omits snapshot revision", async () => {
    installFakeTrash({ s1: [deleted({ id: "b1", title: "Dune" })] }, { omitRevision: true });
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    expect(screen.queryByRole("button", { name: /^empty trash$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /reload to empty trash/i })).toBeInTheDocument();
  });

  it("stale single deletion keeps the book and asks for review, then can retry", async () => {
    const fake = installFakeTrash({ s1: [deleted({ id: "b1", title: "Dune", version: "3" })] });
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    // The book changes elsewhere after the panel loaded it.
    fake.itemsBySpace.s1 = [{ ...fake.itemsBySpace.s1![0]!, version: "4" }];

    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));

    expect(await screen.findByText(/trash changed — review needed/i)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /restore dune/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    const retry = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(retry).getByRole("button", { name: /^delete permanently$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune/i })).toBeNull();
    });
    expect(fake.deleteCalls.map((call) => call.query.get("version"))).toEqual(["3", "4"]);
  });

  it("recovers from a failed permanent deletion without removing the book", async () => {
    const fake = installFakeTrash(
      { s1: [deleted({ id: "b1", title: "Dune" })] },
      { failNextDeleteWith: { status: 500, code: "internal_error", message: "Trash service hiccup" } },
    );
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    let dialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));

    expect(await screen.findByText(/trash service hiccup/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /restore dune/i })).toBeInTheDocument();
    expect(fake.itemsBySpace.s1).toHaveLength(1);

    // Dismissing the error and retrying succeeds.
    fireEvent.click(screen.getByRole("button", { name: /dismiss error/i }));
    fireEvent.click(screen.getByRole("button", { name: /delete dune permanently/i }));
    dialog = await screen.findByRole("alertdialog", { name: /delete dune permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /^delete permanently$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /restore dune/i })).toBeNull();
    });
  });

  it("recovers from a failed empty trash without clearing the list and can retry", async () => {
    const fake = installFakeTrash(
      { s1: [deleted({ id: "b1", title: "Dune" })] },
      { failNextDeleteWith: { status: 503, code: "temporarily_unavailable", message: "Service busy" } },
    );
    renderPanel();
    await screen.findByRole("button", { name: /restore dune/i });

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    let dialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash permanently/i }));

    expect(await screen.findByText(/service busy/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /restore dune/i })).toBeInTheDocument();
    expect(fake.itemsBySpace.s1).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /^empty trash$/i }));
    dialog = await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash permanently/i }));
    expect(await screen.findByText(/trash is empty/i)).toBeInTheDocument();
  });

  it("Escape cancels an open confirmation without closing the parent Dialog", async () => {
    installFakeTrash({ s1: [deleted({ id: "b1", title: "Dune" })] });
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="Deleted books">
        <TrashPanel spaceId="s1" canDeleteBooks hideHeading membersById={membersById} />
      </Dialog>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /^empty trash$/i }));
    expect(await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeNull();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("clears list, search, and open confirmation when switching spaces", async () => {
    installFakeTrash({
      s1: [deleted({ id: "b1", title: "Dune" })],
      s2: [deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" })],
    });
    const { rerender } = render(
      <TrashPanel spaceId="s1" canDeleteBooks membersById={membersById} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /^empty trash$/i }));
    expect(await screen.findByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeInTheDocument();

    rerender(<TrashPanel spaceId="s2" canDeleteBooks membersById={membersById} />);
    expect(screen.queryByRole("alertdialog", { name: /empty trash permanently\?/i })).toBeNull();
    expect(await screen.findByRole("button", { name: /restore hyperion/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /restore dune/i })).toBeNull();
  });

  it("loads further pages and preserves restore actions", async () => {
    installFakeTrash(
      {
        s1: [
          deleted({ id: "b1", title: "Dune" }),
          deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" }),
        ],
      },
      { pageSize: 1 },
    );
    renderPanel();

    expect(await screen.findByRole("button", { name: /restore dune/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /restore hyperion/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /load more deleted books/i }));
    expect(await screen.findByRole("button", { name: /restore hyperion/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete hyperion permanently/i })).toBeInTheDocument();
  });

  it("does not fetch or offer permanent deletion without delete permission", async () => {
    const fake = installFakeTrash({ s1: [deleted()] });
    renderPanel({ canDeleteBooks: false });

    expect(
      await screen.findByText(/only editors, owners, or members with delete permission/i),
    ).toBeInTheDocument();
    expect(fake.getTrashUrls).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /empty trash/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete .* permanently/i })).toBeNull();
  });
});

describe("useTrashCount (#48 Manage badge)", () => {
  it("reads total_count with limit=1, scoped to the selected space and permission", async () => {
    const fake = installFakeTrash({
      s1: [deleted({ id: "b1" }), deleted({ id: "b2" }), deleted({ id: "b3" })],
      s2: [deleted({ id: "b9", title: "Other space book" })],
    });
    const { result, rerender } = renderHook(
      ({ spaceId, enabled }: { spaceId: string; enabled: boolean }) =>
        useTrashCount(spaceId, enabled),
      { initialProps: { spaceId: "s1", enabled: true } },
    );

    await waitFor(() => expect(result.current.count).toBe(3));
    expect(fake.getTrashUrls[0]!.searchParams.get("limit")).toBe("1");
    expect(fake.getTrashUrls[0]!.searchParams.has("q")).toBe(false);

    // Switching spaces must not flash the previous space's count.
    rerender({ spaceId: "s2", enabled: true });
    expect(result.current.count).toBeNull();
    await waitFor(() => expect(result.current.count).toBe(1));

    // Losing delete permission hides the count without fetching.
    const callsBefore = fake.getTrashUrls.length;
    rerender({ spaceId: "s2", enabled: false });
    expect(result.current.count).toBeNull();
    expect(fake.getTrashUrls.length).toBe(callsBefore);

    // Panel-reported updates apply only to the current space scope.
    rerender({ spaceId: "s2", enabled: true });
    await waitFor(() => expect(result.current.count).toBe(1));
    act(() => result.current.setCount(0));
    expect(result.current.count).toBe(0);
  });
});

describe("Manage menu trash badge (#48)", () => {
  it("badges the entire-trash total_count and opens trash with attribution", async () => {
  window.history.replaceState(null, "", "/spaces/s1");
    vi.stubGlobal("CSS", { supports: () => true });
    const profile = { id: "u1", display_name: "Ada Lovelace", avatar_url: null };
    const token = tokenFor("u1");
    const space: Space = {
      id: "s1",
      name: "Reading group",
      revision: "7",
      my_membership: membersById.u1!,
    };
    const fake = installFakeTrash({
      s1: [
        deleted({ id: "b1", title: "Dune", deleted_by: "u2" }),
        deleted({ id: "b2", title: "Hyperion", author: "Dan Simmons" }),
        deleted({ id: "b3", title: "Dune Messiah" }),
      ],
    });
    const router = vi.fn<typeof fetch>(async (input, init) => {
      const path = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (path === "/api/auth/get-session")
        return Response.json({ session: { userId: "u1" }, user: profile });
      if (path === "/api/auth/token") return Response.json({ token });
      if (path === "/api/v1/me/sync") return Response.json(profile);
      if (path === "/api/v1/spaces" && input instanceof Request && input.method === "GET")
        return Response.json([space]);
      if (path === "/api/v1/spaces/s1/members")
        return Response.json([membersById.u1, membersById.u2]);
      if (path === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(path)) {
        const method = input instanceof Request ? input.method : "GET";
        if (method === "DELETE") return new Response(null, { status: 204 });
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (path === "/api/v1/spaces/s1/shelf" && input instanceof Request) {
        const etag = 'W/"7"';
        if (input.headers.get("If-None-Match") === etag) return new Response(null, { status: 304 });
        return Response.json({ revision: "7", books: [] }, { headers: { ETag: etag } });
      }
      return fake.fetchMock(input, init);
    });
    vi.stubGlobal("fetch", router);

    render(
      <AuthProvider>
        <App />
      </AuthProvider>,
    );
    await screen.findByText(/the shelves are waiting/i);

    fireEvent.click(screen.getByRole("button", { name: /more library tools/i }));
    const trashItem = await screen.findByRole("button", { name: /trash, 3 deleted books/i });
    expect(trashItem).toHaveTextContent("3");
    expect(fake.getTrashUrls.some((url) => url.searchParams.get("limit") === "1")).toBe(true);

    fireEvent.click(trashItem);
    expect(await screen.findAllByText(/deleted by grace hopper on/i)).toHaveLength(3);
    expect(screen.getByRole("button", { name: /delete dune permanently/i })).toBeInTheDocument();
  });
});
