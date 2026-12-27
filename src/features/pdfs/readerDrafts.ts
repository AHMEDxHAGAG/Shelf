import { openDB, type DBSchema } from "idb";
import { ApiError } from "@/api/client";
import type { PutPDFAnnotationsInput } from "./api";

export type ReaderScope = {
  userId: string;
  spaceId: string;
  bookId: string;
  editionId: string;
  pdfId: string;
};
type Changes = {
  board: import("../notes/boardSync").BoardDraft;
  marks: PutPDFAnnotationsInput;
  position: { page: number; previous: number };
  progress: { page: number; previous: number; version?: string; editionVersion?: string };
};
type Kind = keyof Changes;
type Draft<K extends Kind = Kind> = ReaderScope & {
  key: string;
  kind: K;
  change: Changes[K];
  revision: string;
};
interface DraftDB extends DBSchema {
  pending: { key: string; value: Draft; indexes: { user: string; revision: string } };
}

function openDrafts() {
  return openDB<DraftDB>("shelf-reader-drafts", 1, {
    upgrade(db) {
      const store = db.createObjectStore("pending", { keyPath: "key" });
      store.createIndex("user", "userId");
      store.createIndex("revision", "revision", { unique: true });
    },
  });
}
let connection: ReturnType<typeof openDrafts> | undefined;
function database() {
  return (connection ??= openDrafts().catch((error) => {
    connection = undefined;
    throw error;
  }));
}

export function draftKey(scope: ReaderScope, kind: Kind) {
  return JSON.stringify([scope.userId, scope.spaceId, scope.bookId, scope.editionId, scope.pdfId, kind]);
}

export function hasDraftStorage() {
  try {
    return !!globalThis.indexedDB;
  } catch {
    return false;
  }
}

export async function pendingFor(userId: string) {
  if (!hasDraftStorage()) return [];
  try {
    return await (await database()).getAllFromIndex("pending", "user", userId);
  } catch {
    return [];
  }
}

// Invalidate writes that may still be queued when the user signs out.
const generations = new Map<string, number>();
export async function forgetReaderDrafts(userId: string) {
  generations.set(userId, (generations.get(userId) ?? 0) + 1);
  if (!hasDraftStorage()) return;
  try {
    const tx = (await database()).transaction("pending", "readwrite");
    for (const key of await tx.store.index("user").getAllKeys(userId)) await tx.store.delete(key);
    await tx.done;
  } catch {
    /* Storage may be disabled. */
  }
}

const active = new Map<string, number>();
export function isActiveDraft(key: string) {
  return active.has(key);
}

// Serialize writes within a reader. Compare the stored revision in the same
// transaction so an acknowledgement cannot erase a newer draft from another tab.
export function draftSlot<K extends Kind>(scope: ReaderScope, kind: K) {
  const key = draftKey(scope, kind);
  const generation = generations.get(scope.userId);
  const activeSession = () => generations.get(scope.userId) === generation;
  let revision: string | undefined;
  let initialized = false;
  let tail = Promise.resolve(false);

  async function read(): Promise<Changes[K] | undefined> {
    if (!hasDraftStorage()) return;
    try {
      const row = await (await database()).get("pending", key);
      if (!activeSession()) return;
      revision = row?.revision;
      tail = Promise.resolve(!!row);
      initialized = true;
      return row?.change as Changes[K] | undefined;
    } catch {
      return;
    }
  }

  function write(change?: Changes[K]) {
    tail = tail
      .then(async () => {
        if (!initialized || !activeSession()) return false;
        const db = await database();
        if (!activeSession()) return false;
        const tx = db.transaction("pending", "readwrite");
        const done = tx.done.catch(() => false);
        // Check keys only. Deserializing the previous stroke data on every
        // pen-up would make dense pages progressively more expensive.
        if (revision) {
          if ((await tx.store.index("revision").getKey(revision)) !== key) return false;
        } else if ((await tx.store.getKey(key)) !== undefined) return false;
        const next = change ? crypto.randomUUID() : undefined;
        if (change && next) await tx.store.put({ ...scope, key, kind, revision: next, change });
        else if (revision) await tx.store.delete(key);
        if ((await done) === false) return false;
        revision = next;
        return true;
      })
      .catch(() => false);
    return tail;
  }
  function mount() {
    active.set(key, (active.get(key) ?? 0) + 1);
    return () => {
      const count = active.get(key) ?? 1;
      if (count === 1) active.delete(key);
      else active.set(key, count - 1);
    };
  }
  return { read, write, mount, durable: () => tail, available: () => initialized };
}

export function lostAccess(cause: unknown) {
  return cause instanceof ApiError && [401, 403, 404].includes(cause.status);
}

// Acknowledge only the exact background job that was sent.
export async function acknowledge(row: Draft, remaining?: PutPDFAnnotationsInput) {
  const db = await database();
  const tx = db.transaction("pending", "readwrite");
  if ((await tx.store.index("revision").getKey(row.revision)) !== row.key) return;
  const next = remaining && row.kind === "marks"
    ? { ...row, change: remaining, revision: crypto.randomUUID() }
    : undefined;
  if (next) await tx.store.put(next);
  else await tx.store.delete(row.key);
  await tx.done;
  return next;
}
