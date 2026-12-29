import { api, ApiError, isCurrentSubject } from "@/api/client";
import type { components } from "@/api/generated/schema";

export type Item = components["schemas"]["PrivateBoardElement"];
export type Scope = { userId: string; spaceId: string; bookId: string };
export type BoardDraft = {
  revision: string;
  base: [string, string][];
  scene: readonly Item[];
};

const endpoint = "/spaces/{spaceId}/books/{bookId}/whiteboard";
const stamp = (e: Item) => `${e.version}:${e.versionNonce}:${e.index}`;
const order = (a: Item, b: Item) =>
  String(a.index) < String(b.index) ? -1 : String(a.index) > String(b.index) ? 1 : 0;

export function snapshot(revision: string, scene: readonly Item[]): BoardDraft {
  return { revision, scene, base: scene.map((e) => [e.id, stamp(e)]) };
}

// Excalidraw can mutate elements while drawing. Reuse detached items whose
// identity and version still match, copying point arrays only for changed ink.
export function captureScene(previous: readonly Item[], scene: readonly Item[]) {
  const live = scene.filter(
    (e) => !e.isDeleted && e.type !== "image" && e.type !== "embeddable" && e.type !== "iframe",
  );
  const items = live.map((e, i) => {
    const saved = previous[i];
    return saved?.id === e.id && stamp(saved) === stamp(e) ? saved : structuredClone(e);
  });
  return items.length === previous.length && items.every((e, i) => e === previous[i]) ? previous : items;
}

function path({ userId, spaceId, bookId }: Scope) {
  if (!isCurrentSubject(userId, spaceId)) throw new Error("Your account changed. Reopen this book.");
  return { spaceId, bookId };
}

export async function fetchBoard(scope: Scope, signal?: AbortSignal) {
  for (let retry = 0; retry < 3; retry++) {
    let revision: string | undefined;
    let after: string | undefined;
    const scene: Item[] = [];
    for (;;) {
      const { data } = await api.GET(endpoint, { params: { path: path(scope), query: { after } }, signal });
      if (!data) throw new Error("No board returned");
      if (revision && revision !== data.revision) break; // Another device edited during pagination.
      revision = data.revision;
      scene.push(...data.elements);
      after = data.next;
      if (!after) return snapshot(revision, scene.sort(order));
    }
  }
  throw new Error("Notes are changing on another device. Please retry.");
}

export function changes({ scene, base }: BoardDraft) {
  const remaining = new Map(base);
  const diff: Item[] = [];
  for (const e of scene) {
    if (remaining.get(e.id) !== stamp(e)) diff.push(e);
    remaining.delete(e.id);
  }
  for (const id of remaining.keys()) diff.push({ id, isDeleted: true });
  return diff;
}

export class BoardConflict extends Error {
  constructor(
    readonly mine: BoardDraft,
    readonly theirs: BoardDraft,
    readonly remote: BoardDraft,
  ) {
    super("The same drawing changed on another device.");
  }
}

// Apply only the edits since this client's last acknowledged snapshot. Two
// devices adding independent notes merge without replacing either scene.
export function mergeBoard(local: BoardDraft, remote: BoardDraft) {
  const before = new Map(local.base);
  const synced = new Map(remote.base);
  const mine = new Map(remote.scene.map((e) => [e.id, e]));
  const theirs = new Map(mine);
  let conflict = false;
  for (const e of changes(local)) {
    const current = synced.get(e.id);
    if (current === (e.isDeleted ? undefined : stamp(e))) continue;
    const apply = (dest: Map<string, Item>) => (e.isDeleted ? dest.delete(e.id) : dest.set(e.id, e));
    apply(mine);
    if (current === before.get(e.id)) apply(theirs);
    else conflict = true;
  }
  const result = (m: Map<string, Item>) => ({ ...remote, scene: [...m.values()].sort(order) });
  if (conflict) return new BoardConflict(result(mine), result(theirs), remote);
  return result(mine);
}

export function rebase(local: BoardDraft, remote: BoardDraft) {
  const result = mergeBoard(local, remote);
  if (result instanceof BoardConflict) throw result;
  return result;
}

// Leave headroom for the envelope, including on non-ASCII text.
export function* batches(items: Item[]) {
  const encoder = new TextEncoder();
  let size = 0;
  let batch: Item[] = [];
  for (const item of items) {
    const bytes = encoder.encode(JSON.stringify(item)).length + 1;
    if (batch.length && (batch.length === 500 || size + bytes > 1800000)) {
      yield batch;
      batch = [];
      size = 0;
    }
    size += bytes;
    batch.push(item);
  }
  if (batch.length) yield batch;
}

export async function saveBoard(scope: Scope, draft: BoardDraft, signal?: AbortSignal): Promise<BoardDraft> {
  let pending = draft;
  for (let attempt = 0; ; attempt++) {
    let revision = pending.revision;
    try {
      for (const elements of batches(changes(pending))) {
        const { data } = await api.PATCH(endpoint, {
          params: { path: path(scope) },
          body: { revision, elements },
          signal,
        });
        if (!data) throw new Error("Save failed");
        revision = data.revision;
      }
      return snapshot(revision, pending.scene);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || attempt >= 2) throw e;
      pending = rebase(pending, await fetchBoard(scope, signal));
    }
  }
}
