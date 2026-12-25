import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/api/client";
import { stripLeadingChapterNumber } from "@/lib/toc";
import { resolveReadingStatus } from "./readingStatus";
import type { Card, Reader } from "./types";

export interface ContinueReadingTimestamps {
  server?: Readonly<Record<string, number>>;
  local?: Readonly<Record<string, number>>;
}

export interface ContinueReadingEntry {
  book: Card;
  reader: Reader;
  meta: string;
}

const STORAGE_PREFIX = "shelf.lastRead.v1:";
const MAX_STORED_ENTRIES = 100;

function storageKey(userId: string, spaceId: string): string {
  return `${STORAGE_PREFIX}${userId}:${spaceId}`;
}

function isValidTimestampMap(value: unknown): value is Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return true;
}

export function readLocalLastRead(userId: string, spaceId: string): Record<string, number> {
  if (!userId || !spaceId) return {};
  try {
    const raw = localStorage.getItem(storageKey(userId, spaceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isValidTimestampMap(parsed)) return {};
    const result: Record<string, number> = {};
    for (const [bookId, ts] of Object.entries(parsed)) {
      if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
        result[bookId] = ts;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function recordLastRead(
  userId: string,
  spaceId: string,
  bookId: string,
  atMs: number = Date.now(),
): void {
  if (!userId || !spaceId || !bookId || !Number.isFinite(atMs) || atMs <= 0) return;
  try {
    const current = readLocalLastRead(userId, spaceId);
    current[bookId] = atMs;
    const entries = Object.entries(current);
    const trimmed =
      entries.length > MAX_STORED_ENTRIES
        ? Object.fromEntries(entries.sort(([, a], [, b]) => b - a).slice(0, MAX_STORED_ENTRIES))
        : current;
    localStorage.setItem(storageKey(userId, spaceId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function clearLastRead(userId: string, spaceId: string, bookId: string): void {
  if (!userId || !spaceId || !bookId) return;
  try {
    const current = readLocalLastRead(userId, spaceId);
    if (!(bookId in current)) return;
    delete current[bookId];
    localStorage.setItem(storageKey(userId, spaceId), JSON.stringify(current));
  } catch {
    // Ignore storage errors.
  }
}

function resumableTier(reader: Reader): 0 | 1 | null {
  const status = resolveReadingStatus(reader);
  if (status === "reading") return 0;
  if (status === "paused") return 1;
  return null;
}

function getCandidateTimestamp(
  bookId: string,
  timestamps?: ContinueReadingTimestamps,
): number {
  const server = timestamps?.server?.[bookId] ?? 0;
  const local = timestamps?.local?.[bookId] ?? 0;
  return Math.max(
    Number.isFinite(server) ? server : 0,
    Number.isFinite(local) ? local : 0,
  );
}

export function getTopTierResumableCount(
  books: readonly Card[] | undefined,
  userId: string,
): number {
  if (!books || !userId) return 0;
  let readingCount = 0;
  let pausedCount = 0;
  for (const book of books) {
    const mine = book.readers.find((reader) => reader.user_id === userId);
    if (!mine) continue;
    const tier = resumableTier(mine);
    if (tier === 0) readingCount += 1;
    else if (tier === 1) pausedCount += 1;
  }
  return readingCount > 0 ? readingCount : pausedCount;
}

export function pickContinueReadingBook(
  books: readonly Card[],
  userId: string,
  timestamps?: ContinueReadingTimestamps,
): { book: Card; reader: Reader } | null {
  if (!userId || books.length === 0) return null;

  let best: { book: Card; reader: Reader; tier: 0 | 1; ts: number; index: number } | null = null;

  for (let index = 0; index < books.length; index += 1) {
    const book = books[index]!;
    const reader = book.readers.find((item) => item.user_id === userId);
    if (!reader) continue;
    const tier = resumableTier(reader);
    if (tier === null) continue;
    const ts = getCandidateTimestamp(book.id, timestamps);

    if (!best) {
      best = { book, reader, tier, ts, index };
      continue;
    }
    if (tier < best.tier) {
      best = { book, reader, tier, ts, index };
      continue;
    }
    if (tier > best.tier) continue;

    if (ts > best.ts) {
      best = { book, reader, tier, ts, index };
    } else if (ts === best.ts && index > best.index) {
      best = { book, reader, tier, ts, index };
    }
  }

  return best ? { book: best.book, reader: best.reader } : null;
}

export function formatContinueReadingMeta(reader: Reader): string {
  const parts: string[] = [];

  if (reader.current_chapter_title) {
    const chapterNum =
      typeof reader.current_chapter_position === "number"
        ? reader.current_chapter_position + 1
        : null;
    const cleanedTitle =
      chapterNum !== null
        ? stripLeadingChapterNumber(reader.current_chapter_title).trim() ||
          reader.current_chapter_title
        : reader.current_chapter_title;
    parts.push(chapterNum !== null ? `Ch. ${chapterNum}: ${cleanedTitle}` : cleanedTitle);
  } else if (typeof reader.current_chapter_position === "number") {
    parts.push(`Ch. ${reader.current_chapter_position + 1}`);
  }

  if (typeof reader.current_page === "number" && reader.current_page > 0) {
    parts.push(`p. ${reader.current_page.toLocaleString()}`);
  } else if (parts.length === 0 && reader.percent !== null) {
    parts.push(`${reader.percent}%`);
  }

  return parts.join(" · ");
}

export function useContinueReading(
  spaceId: string,
  userId: string,
  books: readonly Card[] | undefined,
  revision: string | undefined,
): ContinueReadingEntry | null {
  const [serverState, setServerState] = useState<{
    key: string;
    timestamps: Record<string, number>;
  }>({ key: "", timestamps: {} });
  const requestRef = useRef<AbortController | null>(null);

  const scopeKey = `${userId}:${spaceId}`;
  const topTierCount = useMemo(() => getTopTierResumableCount(books, userId), [books, userId]);
  const needsServerRecency = topTierCount >= 2;

  useEffect(() => {
    requestRef.current?.abort();
    if (!needsServerRecency || !spaceId || !userId) {
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;

    void api
      .GET("/me/portfolio", { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted || !data) return;
        const timestamps: Record<string, number> = {};
        for (const item of data.currently_reading) {
          if (item.space_id !== spaceId || !item.last_read_at) continue;
          const parsed = Date.parse(item.last_read_at);
          if (Number.isFinite(parsed) && parsed > 0) {
            timestamps[item.book_id] = parsed;
          }
        }
        setServerState({ key: scopeKey, timestamps });
      })
      .catch(() => {
        // Optional recency hint: never block or surface errors on the shelf.
      });

    return () => {
      controller.abort();
    };
  }, [needsServerRecency, revision, scopeKey, spaceId, userId]);

  const localTimestamps = useMemo(
    () => readLocalLastRead(userId, spaceId),
    // Re-read whenever the shelf snapshot updates (e.g. after returning from a book).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId, spaceId, revision, books],
  );

  return useMemo(() => {
    if (!books) return null;
    const serverTimestamps = serverState.key === scopeKey ? serverState.timestamps : undefined;
    const picked = pickContinueReadingBook(books, userId, {
      server: serverTimestamps,
      local: localTimestamps,
    });
    if (!picked) return null;
    return {
      book: picked.book,
      reader: picked.reader,
      meta: formatContinueReadingMeta(picked.reader),
    };
  }, [books, localTimestamps, scopeKey, serverState, userId]);
}
