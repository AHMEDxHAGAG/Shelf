import type { components } from "@/api/generated/schema";

type Book = components["schemas"]["Book"];
type Edition = components["schemas"]["Edition"];
type Progress = components["schemas"]["Progress"];

export interface BookDetailEntry {
  book: Book;
  progress: Progress;
  edition: Edition | null;
  shelfRevision?: string;
  cachedAt: number;
}

export interface BookDetailCache {
  get: (spaceId: string, bookId: string, editionId?: string | null) => BookDetailEntry | undefined;
  set: (spaceId: string, bookId: string, entry: Omit<BookDetailEntry, "cachedAt">) => void;
  invalidateBook: (spaceId: string, bookId: string) => void;
  invalidateSpace: (spaceId: string) => void;
  clear: () => void;
  size: () => number;
}

const DEFAULT_MAX_ENTRIES = 40;

export function createBookDetailCache(maxEntries = DEFAULT_MAX_ENTRIES): BookDetailCache {
  const entries = new Map<string, BookDetailEntry>();

  const makeKey = (spaceId: string, bookId: string) => `${spaceId}\0${bookId}`;
  const spacePrefix = (spaceId: string) => `${spaceId}\0`;

  return {
    get(spaceId, bookId, editionId) {
      const key = makeKey(spaceId, bookId);
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (editionId !== undefined && editionId !== null && entry.edition?.id !== editionId) {
        return undefined;
      }
      // Refresh recency for simple LRU eviction.
      entries.delete(key);
      entries.set(key, entry);
      return entry;
    },

    set(spaceId, bookId, entry) {
      const key = makeKey(spaceId, bookId);
      entries.delete(key);
      entries.set(key, { ...entry, cachedAt: Date.now() });
      while (entries.size > maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
      }
    },

    invalidateBook(spaceId, bookId) {
      entries.delete(makeKey(spaceId, bookId));
    },

    invalidateSpace(spaceId) {
      const prefix = spacePrefix(spaceId);
      for (const key of Array.from(entries.keys())) {
        if (key.startsWith(prefix)) entries.delete(key);
      }
    },

    clear() {
      entries.clear();
    },

    size() {
      return entries.size;
    },
  };
}
