import type { BoardDraft, Scope } from "../notes/boardSync";
import { openDB, type DBSchema } from "idb";
import { isCurrentSubject } from "@/api/client";
import type { EditionPDF, PDFAnnotations, PutPDFAnnotationsInput } from "./api";
import { draftKey, forgetReaderDrafts, hasDraftStorage, type ReaderScope } from "./readerDrafts";

export type OfflineBook = ReaderScope & {
  title: string;
  pdf: EditionPDF;
  marks: PDFAnnotations;
  board?: BoardDraft;
};
interface OfflineDB extends DBSchema {
  owner: { key: string; value: { userId: string; expires: number } };
  books: { key: string; value: OfflineBook };
  files: { key: string; value: Uint8Array<ArrayBuffer> };
}
const stores = ["owner", "books", "files"] as const;
const key = (scope: ReaderScope) => draftKey(scope, "position");
const open = () =>
  openDB<OfflineDB>("shelf-downloads", 1, {
    upgrade(db) {
      for (const store of stores) db.createObjectStore(store);
    },
  });
let connection: ReturnType<typeof open> | undefined;
function database() {
  return (connection ??= open().catch((error) => {
    connection = undefined;
    throw error;
  }));
}
const change = "shelf.downloads.changed";
function notify() {
  window.dispatchEvent(new Event(change));
  try {
    localStorage.setItem(change, crypto.randomUUID());
  } catch {
    /* Same-tab only. */
  }
}
export function watchDownloads(refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === change) refresh();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(change, refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(change, refresh);
  };
}

// The session and files share a transaction. An old tab cannot finish a download
// into a different account, even if logout happened during checksum verification.
export async function offlineSession(userId?: string, expiresAt?: string) {
  if (!hasDraftStorage()) return;
  const tx = (await database()).transaction(stores, "readwrite");
  const owner = tx.objectStore("owner");
  const previous = await owner.get("active");
  // A different account can be detected before the profile API is available.
  // This early check can revoke storage, but only a confirmed login can extend it.
  if (userId && expiresAt === undefined && (!previous || (previous.userId === userId && previous.expires > Date.now()))) {
    await tx.done;
    return;
  }
  const expires = Date.parse(expiresAt ?? "");
  if (!userId || previous?.userId !== userId || !(expires > Date.now())) {
    for (const store of stores) await tx.objectStore(store).clear();
  }
  if (userId && expires > Date.now()) await owner.put({ userId, expires }, "active");
  await tx.done;
  notify();
  if (previous && previous.userId !== userId) await forgetReaderDrafts(previous.userId);
}

export async function downloads() {
  if (!hasDraftStorage()) return [];
  const tx = (await database()).transaction(stores, "readwrite");
  const owner = await tx.objectStore("owner").get("active");
  if (!owner || owner.expires <= Date.now()) {
    for (const store of stores) await tx.objectStore(store).clear();
    await tx.done;
    return [];
  }
  return (await tx.objectStore("books").getAll()).filter((book) => book.userId === owner.userId);
}

export async function saveOffline(book: OfflineBook, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  const tx = (await database()).transaction(stores, "readwrite");
  const owner = await tx.objectStore("owner").get("active");
  signal.throwIfAborted();
  if (!isCurrentSubject(book.userId) || owner?.userId !== book.userId || owner.expires <= Date.now())
    throw new Error("Please sign in again before saving.");
  const pdf = { ...book.pdf, positions: book.pdf.positions?.filter((p) => p.user_id === book.userId) };
  const done = tx.done;
  await Promise.all([
    tx.objectStore("books").put({ ...book, pdf }, key(book)),
    tx.objectStore("files").put(bytes, key(book)),
    done,
  ]);
  notify();
}

export async function offlineBytes(book: ReaderScope) {
  const tx = (await database()).transaction(stores);
  const owner = await tx.objectStore("owner").get("active");
  if (!owner || owner.userId !== book.userId || owner.expires <= Date.now()) return;
  return tx.objectStore("files").get(key(book));
}

export async function removeDownloads(userId: string, match: (book: OfflineBook) => boolean) {
  if (!hasDraftStorage()) return;
  const tx = (await database()).transaction(stores, "readwrite");
  const books = tx.objectStore("books");
  let removed = false;
  for (const book of await books.getAll()) {
    if (book.userId !== userId || !match(book)) continue;
    await books.delete(key(book));
    await tx.objectStore("files").delete(key(book));
    removed = true;
  }
  await tx.done;
  if (removed) notify();
}

// Update only existing entries. A successful sync can never recreate a removed file.
export async function updateOffline(
  scope: ReaderScope,
  value: number | PDFAnnotations,
  patch?: PutPDFAnnotationsInput,
) {
  if (!hasDraftStorage()) return;
  const tx = (await database()).transaction("books", "readwrite");
  const book = await tx.store.get(key(scope));
  if (!book) return;
  if (typeof value === "number") book.pdf.positions = [{ user_id: scope.userId, page: value }];
  else if (patch) {
    if (book.marks.version !== patch.version) return;
    for (const [page, strokes] of Object.entries(patch.pages)) {
      if (strokes.length) book.marks.pages[page] = strokes;
      else delete book.marks.pages[page];
    }
    if (patch.bookmarks) book.marks.bookmarks = patch.bookmarks;
    book.marks.version = value.version;
  } else book.marks = value;
  await tx.store.put(book, key(scope));
  await tx.done;
}

// The notes board belongs to a book and may be shared by several saved editions.
export async function updateOfflineBoard(scope: Scope, board: BoardDraft) {
  if (!hasDraftStorage()) return;
  const tx = (await database()).transaction("books", "readwrite");
  for (const book of await tx.store.getAll()) {
    if (book.userId !== scope.userId || book.spaceId !== scope.spaceId || book.bookId !== scope.bookId)
      continue;
    await tx.store.put({ ...book, board }, key(book));
  }
  await tx.done;
}
