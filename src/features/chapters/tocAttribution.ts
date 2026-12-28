import type { components } from "@/api/generated/schema";

export type ChapterSuggestion = components["schemas"]["ChapterSuggestion"];
export type ChapterSuggestionSource = ChapterSuggestion["source"];
export type ChapterMatchLevel = NonNullable<ChapterSuggestion["match_level"]>;
export type NewChapterInput = components["schemas"]["NewChapterInput"];
export type TocSource = components["schemas"]["Edition"]["toc_source"];

export function formatTocSourceLabel(
  source: ChapterSuggestionSource,
  sourceLabel?: string | null,
): string {
  if (sourceLabel?.trim()) return sourceLabel.trim();
  switch (source) {
    case "ol":
      return "Open Library";
    case "harvard":
      return "Harvard LibraryCloud";
    case "loc":
      return "Library of Congress";
    case "crossref":
      return "Crossref";
    case "catalog":
      return "book catalog";
    default:
      return "public catalog";
  }
}

export function formatMatchLevelLabel(matchLevel?: string | null): string | null {
  switch (matchLevel) {
    case "edition":
      return "exact edition match";
    case "isbn":
      return "ISBN match";
    case "lccn":
      return "LCCN match";
    case "work":
      return "work edition match";
    case "title_author":
      return "verified title & author match";
    default:
      return null;
  }
}

export function mapSuggestionToTocSource(source: ChapterSuggestionSource): TocSource {
  switch (source) {
    case "ol":
    case "harvard":
    case "loc":
    case "crossref":
      return "ol";
    default:
      return "manual";
  }
}

export function sanitizeSuggestedChaptersForSave(
  chapters: readonly NewChapterInput[],
  editionPages?: number | null,
): NewChapterInput[] {
  const maxPage = editionPages != null && editionPages > 0 ? editionPages : 100_000;
  const out: NewChapterInput[] = [];
  for (const ch of chapters) {
    if (out.length >= 1000) break;
    const title = ch.title.trim();
    if (!title) continue;
    const startPage =
      typeof ch.start_page === "number" &&
      Number.isInteger(ch.start_page) &&
      ch.start_page >= 1 &&
      ch.start_page <= maxPage
        ? ch.start_page
        : null;
    const endPage =
      typeof ch.end_page === "number" &&
      Number.isInteger(ch.end_page) &&
      ch.end_page >= 1 &&
      ch.end_page <= maxPage &&
      (startPage === null || ch.end_page >= startPage)
        ? ch.end_page
        : null;
    const entry: NewChapterInput = { title };
    if (startPage !== null) entry.start_page = startPage;
    if (endPage !== null) entry.end_page = endPage;
    out.push(entry);
  }
  return out;
}
