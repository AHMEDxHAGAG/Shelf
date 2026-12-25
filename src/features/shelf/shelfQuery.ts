import {
  READING_STATUS_FILTER_OPTIONS,
  resolveReadingStatus,
  type ReadingStatus,
  type ReadingStatusFilter,
} from "./readingStatus";
import type { Card, Reader } from "./types";

export type ShelfSort =
  | "recently_added"
  | "title"
  | "author"
  | "series"
  | "most_active"
  | "my_progress";

export type ReaderFilter = "all" | "active" | (string & {});

export const SHELF_SORT_OPTIONS: readonly {
  value: ShelfSort;
  label: string;
}[] = [
  { value: "recently_added", label: "Recently added" },
  { value: "title", label: "Title A–Z" },
  { value: "author", label: "Author A–Z" },
  { value: "series", label: "Series order" },
  { value: "most_active", label: "Most active readers" },
  { value: "my_progress", label: "My progress" },
];

const STATUS_PROGRESS_TIE_BREAK: Readonly<Record<ReadingStatus, number>> = {
  finished: 5,
  reading: 4,
  paused: 3,
  dnf: 2,
  want_to_read: 1,
};

const textCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

export function parseShelfSort(value: string | null): ShelfSort {
  switch (value) {
    case "recently_added":
    case "title":
    case "author":
    case "series":
    case "most_active":
    case "my_progress":
      return value;
    default:
      return "recently_added";
  }
}

export function normalizeSearchKey(value: string): string {
  return value
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLocaleLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[\p{P}\p{Z}\s]+/gu, " ")
    .trim();
}

function foldRawSearch(value: string): string {
  return value
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLocaleLowerCase()
    .replace(/ß/g, "ss");
}

export function matchesBookSearch(
  book: Pick<Card, "title" | "author" | "tags" | "series_name">,
  rawQuery: string,
): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;
  const hay = `${book.title} ${book.author} ${book.series_name ?? ""} ${(book.tags ?? []).join(" ")}`;
  const needle = normalizeSearchKey(trimmed);
  if (!needle) {
    return foldRawSearch(hay).includes(foldRawSearch(trimmed));
  }
  return normalizeSearchKey(hay).includes(needle);
}

export function bookHasActiveReaders(book: Pick<Card, "readers">): boolean {
  return book.readers.some(
    (reader) => resolveReadingStatus(reader) === "reading",
  );
}

export function activeReaderCount(book: Pick<Card, "readers">): number {
  let count = 0;
  for (const reader of book.readers) {
    if (resolveReadingStatus(reader) === "reading") count += 1;
  }
  return count;
}

export function bookHasNoChapters(
  book: Pick<Card, "has_chapters" | "readers">,
): boolean {
  if (typeof book.has_chapters === "boolean") {
    return !book.has_chapters;
  }
  // Fallback when has_chapters is absent (e.g. older cached payloads):
  // only flag books where tracked editions explicitly report zero chapters.
  return (
    book.readers.length > 0 &&
    book.readers.every((reader) => reader.total === 0)
  );
}

function matchesStatus(
  reader: Reader | undefined,
  statusFilter: ReadingStatusFilter,
): boolean {
  if (statusFilter === "all") return true;
  if (statusFilter === "untracked") return !reader;
  return reader ? resolveReadingStatus(reader) === statusFilter : false;
}

function progressRank(reader: Reader | undefined): {
  tracked: boolean;
  percent: number;
  tieBreak: number;
} {
  if (!reader) return { tracked: false, percent: -1, tieBreak: 0 };
  const status = resolveReadingStatus(reader);
  const percent = status === "finished" ? 100 : (reader.percent ?? -1);
  return {
    tracked: true,
    percent,
    tieBreak: STATUS_PROGRESS_TIE_BREAK[status],
  };
}

export interface ShelfQueryOptions {
  userId: string;
  query: string;
  statusFilter: ReadingStatusFilter;
  readerFilter: ReaderFilter;
  noChaptersOnly: boolean;
  tagFilter?: string;
  collectionBookIds?: ReadonlySet<string> | null;
  sort: ShelfSort;
}

export function hasActiveShelfFilters(
  options: Pick<
    ShelfQueryOptions,
    "query" | "statusFilter" | "readerFilter" | "noChaptersOnly" | "tagFilter" | "collectionBookIds"
  >,
): boolean {
  return (
    Boolean(options.query.trim()) ||
    options.statusFilter !== "all" ||
    options.readerFilter !== "all" ||
    options.noChaptersOnly ||
    Boolean(options.tagFilter && options.tagFilter !== "all") ||
    Boolean(options.collectionBookIds)
  );
}

export function collectShelfTags(books: readonly Card[]): string[] {
  const seen = new Map<string, string>();
  for (const book of books) {
    for (const tag of book.tags ?? []) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return Array.from(seen.values()).sort((a, b) => textCollator.compare(a, b));
}

export function filterAndSortBooks(
  books: readonly Card[],
  options: ShelfQueryOptions,
): Card[] {
  const { userId, query, statusFilter, readerFilter, noChaptersOnly, tagFilter, collectionBookIds, sort } =
    options;
  const isSpecificMember = readerFilter !== "all" && readerFilter !== "active";
  const normalizedTag = tagFilter && tagFilter !== "all" ? tagFilter.toLowerCase() : null;

  const indexed: { book: Card; index: number }[] = [];
  for (let index = 0; index < books.length; index += 1) {
    const book = books[index]!;
    if (!matchesBookSearch(book, query)) continue;
    if (noChaptersOnly && !bookHasNoChapters(book)) continue;
    if (collectionBookIds && !collectionBookIds.has(book.id)) continue;
    if (normalizedTag && !(book.tags ?? []).some((t) => t.toLowerCase() === normalizedTag)) continue;

    if (readerFilter === "active") {
      if (!bookHasActiveReaders(book)) continue;
      const mine = book.readers.find((reader) => reader.user_id === userId);
      if (!matchesStatus(mine, statusFilter)) continue;
    } else if (isSpecificMember) {
      const target = book.readers.find(
        (reader) => reader.user_id === readerFilter,
      );
      if (statusFilter === "all") {
        if (!target) continue;
      } else if (!matchesStatus(target, statusFilter)) {
        continue;
      }
    } else {
      const mine = book.readers.find((reader) => reader.user_id === userId);
      if (!matchesStatus(mine, statusFilter)) continue;
    }

    indexed.push({ book, index });
  }

  // Snapshot books arrive in oldest-first creation order (ORDER BY created_at, id).
  indexed.sort((a, b) => {
    switch (sort) {
      case "recently_added":
        return b.index - a.index;
      case "title": {
        const titleDiff = textCollator.compare(a.book.title, b.book.title);
        if (titleDiff !== 0) return titleDiff;
        const authorDiff = textCollator.compare(a.book.author, b.book.author);
        if (authorDiff !== 0) return authorDiff;
        return b.index - a.index;
      }
      case "author": {
        const authorDiff = textCollator.compare(a.book.author, b.book.author);
        if (authorDiff !== 0) return authorDiff;
        const titleDiff = textCollator.compare(a.book.title, b.book.title);
        if (titleDiff !== 0) return titleDiff;
        return b.index - a.index;
      }
      case "series": {
        const aSeries = a.book.series_name?.trim() || "";
        const bSeries = b.book.series_name?.trim() || "";
        if (Boolean(aSeries) !== Boolean(bSeries)) return aSeries ? -1 : 1;
        if (aSeries && bSeries) {
          const seriesDiff = textCollator.compare(aSeries, bSeries);
          if (seriesDiff !== 0) return seriesDiff;
          const aNum = a.book.series_number ?? Number.POSITIVE_INFINITY;
          const bNum = b.book.series_number ?? Number.POSITIVE_INFINITY;
          if (aNum !== bNum) return aNum - bNum;
        }
        const titleDiff = textCollator.compare(a.book.title, b.book.title);
        if (titleDiff !== 0) return titleDiff;
        return b.index - a.index;
      }
      case "most_active": {
        const activeDiff = activeReaderCount(b.book) - activeReaderCount(a.book);
        if (activeDiff !== 0) return activeDiff;
        const totalDiff = b.book.readers.length - a.book.readers.length;
        if (totalDiff !== 0) return totalDiff;
        return b.index - a.index;
      }
      case "my_progress": {
        const rankA = progressRank(
          a.book.readers.find((reader) => reader.user_id === userId),
        );
        const rankB = progressRank(
          b.book.readers.find((reader) => reader.user_id === userId),
        );
        if (rankA.tracked !== rankB.tracked) return rankA.tracked ? -1 : 1;
        if (rankB.percent !== rankA.percent) return rankB.percent - rankA.percent;
        if (rankB.tieBreak !== rankA.tieBreak) {
          return rankB.tieBreak - rankA.tieBreak;
        }
        return b.index - a.index;
      }
    }
  });

  return indexed.map((entry) => entry.book);
}

export function describeActiveShelfFilters(
  options: Pick<
    ShelfQueryOptions,
    "query" | "statusFilter" | "readerFilter" | "noChaptersOnly"
  >,
  membersById?: Readonly<Record<string, { profile: { display_name: string } }>>,
): string[] {
  const labels: string[] = [];
  const { query, statusFilter, readerFilter, noChaptersOnly } = options;

  if (readerFilter === "active") {
    labels.push("With active readers");
  } else if (readerFilter !== "all") {
    labels.push(membersById?.[readerFilter]?.profile.display_name ?? "Selected member");
  }

  if (statusFilter !== "all") {
    if (readerFilter === "all" && statusFilter === "reading") {
      labels.push("In progress");
    } else {
      const option = READING_STATUS_FILTER_OPTIONS.find((item) => item.value === statusFilter);
      labels.push(option?.label ?? statusFilter);
    }
  }

  if (noChaptersOnly) {
    labels.push("No chapters");
  }

  const trimmedQuery = query.trim();
  if (trimmedQuery) {
    labels.push(`“${trimmedQuery}”`);
  }

  return labels;
}

export function formatShelfResultSummary(
  matchCount: number,
  totalCount: number,
  filtered: boolean,
): string {
  const noun = totalCount === 1 ? "book" : "books";
  if (!filtered) return `${totalCount} ${noun}`;
  return `Showing ${matchCount} of ${totalCount} ${noun}`;
}
