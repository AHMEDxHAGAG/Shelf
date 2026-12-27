import "fake-indexeddb/auto";
import { waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@/api/client";
import { draftSlot, forgetReaderDrafts, pendingFor } from "../pdfs/readerDrafts";
import { watchReaderDrafts } from "../pdfs/readerSync";
import {
  batches,
  BoardConflict,
  captureScene,
  changes,
  fetchBoard,
  rebase,
  saveBoard,
  snapshot,
} from "./boardSync";

const { get, patch, current } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  current: vi.fn((id: string) => id === "me"),
}));
vi.mock("@/api/client", async (original) => ({
  ...(await original<typeof import("@/api/client")>()),
  api: { GET: get, PATCH: patch },
  isCurrentSubject: current,
}));

const scope = { spaceId: "room", bookId: "book", userId: "me", editionId: "", pdfId: "" };
const item = (id: string, version = 1) => ({
  id,
  type: "text",
  index: "a" + id,
  version,
  versionNonce: version + 4,
});
const base = snapshot("8", [item("1"), item("2")]);
const edited = { ...base, scene: [item("2"), item("3")] };
const conflict = () =>
  new ApiError(new Response(null, { status: 409 }), {
    code: "stale_version",
    message: "stale",
    request_id: "test",
    details: { current_version: "9" },
  });

afterEach(async () => {
  get.mockReset();
  patch.mockReset();
  await forgetReaderDrafts("me");
});

it("requests all pages in z-order, restarting on concurrent revision changes", async () => {
  get
    .mockResolvedValueOnce({ data: { revision: "3", elements: [item("1")], next: "1" } })
    .mockResolvedValueOnce({ data: { revision: "4", elements: [item("2")] } })
    .mockResolvedValueOnce({ data: { revision: "4", elements: [item("3")], next: "3" } })
    .mockResolvedValueOnce({ data: { revision: "4", elements: [item("2")] } });
  expect(await fetchBoard(scope)).toEqual(snapshot("4", [item("2"), item("3")]));
  expect(get.mock.calls.map(([, opts]) => opts.params.query.after)).toEqual([undefined, "1", undefined, "3"]);
});

it("never sends another account's pending board after a session switch", async () => {
  await expect(saveBoard({ ...scope, userId: "other" }, edited)).rejects.toThrow("account changed");
  expect(api.PATCH).not.toHaveBeenCalled();
});

it("uploads only edits and deletions, rebasing non-overlapping changes after a stale write", async () => {
  expect(changes(edited)).toEqual([item("3"), { id: "1", isDeleted: true }]);
  patch.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ data: { revision: "10", elements: [] } });
  get.mockResolvedValueOnce({ data: { revision: "9", elements: [item("1"), item("2", 2), item("4")] } });
  expect(await saveBoard(scope, edited)).toEqual(snapshot("10", [item("2", 2), item("3"), item("4")]));
  expect(patch.mock.calls[1]?.[1]).toMatchObject({
    params: { path: { spaceId: "room", bookId: "book" } },
    body: { revision: "9", elements: changes(edited) },
  });
});

it("offers both alternatives for conflicting edits without dropping any independent changes", () => {
  const remote = snapshot("9", [item("1", 2), item("2"), item("4")]);
  expect.assertions(4);
  try {
    rebase(edited, remote);
  } catch (error) {
    expect(error).toBeInstanceOf(BoardConflict);
    const { mine, theirs } = error as BoardConflict;
    expect(mine.scene).toEqual([item("2"), item("3"), item("4")]);
    expect(theirs.scene).toEqual([item("1", 2), item("2"), item("3"), item("4")]);
    expect(changes(theirs)).toEqual([item("3")]);
  }
});

it("chunks UTF-8 and large scenes without truncating and chains the revision across batches", async () => {
  const large = Array.from({ length: 3 }, (_, i) => ({ ...item(String(i)), text: "書".repeat(240000) }));
  expect([...batches(large)].map((batch) => batch.length)).toEqual([2, 1]);
  const scene = Array.from({ length: 1101 }, (_, i) => item(String(i)));
  patch.mockImplementation(async (_, o) => ({
    data: { revision: String(Number(o.body.revision) + 1), elements: [] },
  }));
  expect((await saveBoard(scope, { ...snapshot("0", []), scene })).scene).toEqual(scene);
  expect(patch.mock.calls.map(([, o]) => [o.body.revision, o.body.elements.length])).toEqual([
    ["0", 500],
    ["1", 500],
    ["2", 101],
  ]);
});

it("restores closed-board drafts only within the same account and book, then retries on reconnect", async () => {
  const slot = draftSlot(scope, "board");
  await slot.read();
  expect(await slot.write(edited)).toBe(true);
  expect(await draftSlot({ ...scope, bookId: "second" }, "board").read()).toBeUndefined();
  expect(await draftSlot({ ...scope, userId: "other" }, "board").read()).toBeUndefined();
  expect(await draftSlot(scope, "board").read()).toEqual(edited);
  patch
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({ data: { revision: "9", elements: [] } });
  const stop = watchReaderDrafts("me");
  try {
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(await pendingFor("me")).toHaveLength(1);
    window.dispatchEvent(new Event("online"));
    await waitFor(async () => expect(await pendingFor("me")).toHaveLength(0));
    expect(patch).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("detaches mutable editor state and reuses unchanged scene elements", () => {
  const elements = [item("1"), item("2")];
  const first = captureScene([], elements);
  elements[0]!.version++;
  expect(first[0]?.version).toEqual(1);
  const next = captureScene(first, elements);
  expect(next[1]).toBe(first[1]);
  expect(next[0]).not.toBe(first[0]);
  expect(captureScene(next, elements)).toBe(next);
});

it("clears pending private board changes on sign-out and ignores late writes", async () => {
  const slot = draftSlot(scope, "board");
  await slot.read();
  await slot.write(edited);
  await forgetReaderDrafts(scope.userId);
  expect(await slot.write(edited)).toBe(false);
  expect(await draftSlot(scope, "board").read()).toBeUndefined();
});

it("keeps a conflicting board for resolution without blocking another book's sync", async () => {
  const other = { ...scope, bookId: "second" };
  for (const target of [scope, other]) {
    const slot = draftSlot(target, "board");
    await slot.read();
    await slot.write(edited);
  }
  patch.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ data: { revision: "9", elements: [] } });
  get.mockResolvedValueOnce({ data: { revision: "9", elements: [item("1", 2), item("2")] } });
  const stop = watchReaderDrafts("me");
  try {
    await waitFor(async () => expect(await pendingFor("me")).toHaveLength(1));
    expect(await draftSlot(scope, "board").read()).toEqual(edited);
    expect(await draftSlot(other, "board").read()).toBeUndefined();
    expect(patch).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("round-trips 12,000 private notes and sends just the edited element on the next save", async () => {
  const items = Array.from({ length: 12000 }, (_, i) => item(String(i).padStart(5, "0")));
  let revision = 0;
  const saved = new Map<string, typeof items[number]>();
  patch.mockImplementation(async (_, { body }) => {
    expect(body.revision).toBe(String(revision));
    for (const el of body.elements) saved.set(el.id, el);
    return { data: { revision: String(++revision) } };
  });
  await saveBoard(scope, { ...snapshot("0", []), scene: items });
  expect(saved.size).toBe(items.length);
  const pages = [...saved.values()];
  get.mockImplementation(async (_, { params }) => {
    const offset = Number(params.query.after || 0);
    return { data: { revision: String(revision), elements: pages.slice(offset, offset + 200),
      next: offset + 200 < pages.length ? String(offset + 200) : undefined } };
  });
  const restored = await fetchBoard(scope);
  expect(restored.scene).toEqual(items);
  const modified = [...restored.scene];
  modified[6000] = item("06000", 2);
  patch.mockClear();
  await saveBoard(scope, { ...restored, scene: modified });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch.mock.calls[0]![1].body.elements).toEqual([modified[6000]]);
});
