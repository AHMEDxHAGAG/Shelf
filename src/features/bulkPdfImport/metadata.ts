import { parseOptionalIsbn13 } from "@/features/bookForm/isbn";
import { selectTopLevelOutlineEntries, type PdfOutlineEntry } from "@/features/pdfs/searchAndOutline";
import type {
  AuthorSource,
  BulkChapterDraft,
  BulkDuplicateMatch,
  BulkPdfItem,
  IsbnCandidate,
  IsbnSource,
  TitleSource,
} from "./types";

export const MAX_BULK_PDF_FILES = 50;
export const MAX_COVER_DIMENSION = 1000;
export const MAX_TITLE_LENGTH = 300;
export const MAX_AUTHOR_LENGTH = 300;
export const MAX_DESCRIPTION_LENGTH = 10_000;
export const MAX_EDITION_LABEL_LENGTH = 200;
export const MAX_PAGES = 100_000;
export const MAX_CHAPTERS = 1_000;
export const MAX_CHAPTER_TITLE_LENGTH = 500;
export const MAX_SEARCH_QUERY_LENGTH = 200;
export const DEFAULT_EDITION_LABEL = "PDF Edition";

const OL_WORK_PATTERN = /^(?:\/works\/)?OL[0-9]+W$/i;
const OL_EDITION_PATTERN = /^(?:\/books\/)?OL[0-9]+M$/i;

const UNICODE_DASHES_RE = /[\u2010-\u2015\u2212]/g;
const UNICODE_SPACES_RE = /[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g;

const LABELED_ISBN_RE = /(?:^|[^\p{L}\p{N}])(?:e[- ]?)?isbn(?:\s*[-]?\s*(?:10|13))?\s*[:#]?\s*/giu;
const UNLABELED_ISBN13_RE = /(?:^|[^\p{L}\p{N}])(97[89](?:[ -]?\d){10})(?=$|[^\p{L}\p{N}])/gu;

const ISBN_SOURCE_RANK: Record<IsbnSource, number> = {
  metadata: 0,
  front_matter: 1,
  back_cover: 2,
  filename: 3,
};

const JUNK_TITLE_RE =
  /^(?:untitled(?:[\s_-]*\d*)?|document(?:[\s_-]*\d*)?|scan[\s_-]*\d*|new[\s_-]*document|microsoft\s+(?:word|powerpoint|excel)\b.*|adobe\s+.*|untitled\.indd|main\.(?:dvi|tex|pdf)|paper|book|draft|print|output|index|\d+)$/i;

const JUNK_AUTHOR_RE =
  /^(?:admin|administrator|user|owner|author|unknown|anonymous|adobe|microsoft|calibre|pdftex|latex|tex|writer|hp|canon|epson|scanner|default|\d+)$/i;

const NON_TITLE_LINE_RE =
  /^(?:copyright|all rights reserved|isbn|e-?isbn|issn|doi|http|www\.|printed in|first (?:published|edition|printing)|edition\b|page\s+\d+|\d+$|published by|table of contents|contents$)/i;

export interface TextItemLike {
  str: string;
  transform?: readonly number[];
  height?: number;
  width?: number;
  hasEOL?: boolean;
}

export interface IsbnSourceInput {
  text: string;
  source: IsbnSource;
}

export interface LocalMetadataInput {
  filename: string;
  infoTitle?: string | null;
  infoAuthor?: string | null;
  infoSubject?: string | null;
  infoKeywords?: string | null;
  xmpTitle?: string | null;
  xmpAuthor?: string | null;
  xmpIsbns?: readonly string[];
  frontMatterItemsByPage: readonly (readonly TextItemLike[])[];
  frontMatterText: string;
  backCoverText?: string;
}

export interface LocalMetadataResult {
  title: string;
  titleSource: TitleSource;
  author: string;
  authorSource: AuthorSource;
  isbn13: string;
  isbnSource: IsbnSource | null;
  isbnCandidates: IsbnCandidate[];
}

export function sliceCodePoints(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function normalizeForScan(raw: string): string {
  return raw
    .replace(UNICODE_DASHES_RE, "-")
    .replace(UNICODE_SPACES_RE, " ")
    .replace(/\r\n?/g, "\n");
}

function isAlphaNum(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

/**
 * Extracts a single ISBN-10 or ISBN-13 starting right after an "ISBN" label,
 * stopping at the exact 10th or 13th symbol so trailing years or page numbers
 * never corrupt the candidate.
 */
function extractIsbnCandidateAtStart(tail: string): { raw: string; format: "isbn13" | "isbn10" } | null {
  let digits = "";
  let endIdx = 0;

  for (let i = 0; i < tail.length && i < 28; i += 1) {
    const ch = tail[i]!;
    if (ch >= "0" && ch <= "9") {
      digits += ch;
      endIdx = i + 1;
      if (digits.length === 13) {
        if (isAlphaNum(tail[endIdx])) return null;
        return { raw: digits, format: "isbn13" };
      }
      if (digits.length === 10 && !digits.startsWith("978") && !digits.startsWith("979")) {
        if (isAlphaNum(tail[endIdx])) return null;
        // Could still be a 13-digit ISBN without 978/979? No, ISBN-13 always starts with 978/979.
        return { raw: digits, format: "isbn10" };
      }
    } else if ((ch === "X" || ch === "x") && digits.length === 9 && !digits.startsWith("978") && !digits.startsWith("979")) {
      digits += "X";
      endIdx = i + 1;
      if (isAlphaNum(tail[endIdx])) return null;
      return { raw: digits, format: "isbn10" };
    } else if (ch === "-" || ch === " ") {
      if (digits.length === 0) continue;
      if (ch === " " && digits.length === 10 && !digits.startsWith("978") && !digits.startsWith("979")) {
        return { raw: digits, format: "isbn10" };
      }
      // Avoid bridging across a double space or newline after a partial number.
      if (ch === " " && tail[i + 1] === " ") break;
    } else {
      break;
    }
  }

  return null;
}

/**
 * Scans local PDF text/metadata sources and returns strictly checksum-validated
 * canonical ISBN-13 candidates ranked by label presence, source priority, and format.
 */
export function detectValidatedIsbns(sources: readonly IsbnSourceInput[]): {
  primary: IsbnCandidate | null;
  candidates: IsbnCandidate[];
} {
  const bestByIsbn = new Map<string, IsbnCandidate>();

  const record = (raw: string, source: IsbnSource, labeled: boolean, rawFormat: "isbn13" | "isbn10") => {
    const parsed = parseOptionalIsbn13(raw);
    if (!parsed.ok || !parsed.value) return;
    const candidate: IsbnCandidate = { isbn13: parsed.value, source, labeled, rawFormat };
    const existing = bestByIsbn.get(parsed.value);
    if (!existing || compareIsbnCandidates(candidate, existing) < 0) {
      bestByIsbn.set(parsed.value, candidate);
    }
  };

  for (const entry of sources) {
    if (!entry.text) continue;
    const normalized = normalizeForScan(entry.text);

    // 1. Labeled ISBN-10 / ISBN-13 matches
    LABELED_ISBN_RE.lastIndex = 0;
    let labeledMatch: RegExpExecArray | null;
    while ((labeledMatch = LABELED_ISBN_RE.exec(normalized)) !== null) {
      const start = labeledMatch.index + labeledMatch[0].length;
      const extracted = extractIsbnCandidateAtStart(normalized.slice(start, start + 30));
      if (extracted) {
        record(extracted.raw, entry.source, true, extracted.format);
      }
    }

    // 2. Unlabeled ISBN-13 matches (978/979 prefix + valid checksum only)
    UNLABELED_ISBN13_RE.lastIndex = 0;
    let unlabeledMatch: RegExpExecArray | null;
    while ((unlabeledMatch = UNLABELED_ISBN13_RE.exec(normalized)) !== null) {
      const candidate = unlabeledMatch[1];
      if (candidate) {
        record(candidate, entry.source, false, "isbn13");
      }
    }
  }

  const candidates = Array.from(bestByIsbn.values()).sort(compareIsbnCandidates);
  return {
    primary: candidates[0] ?? null,
    candidates,
  };
}

function compareIsbnCandidates(a: IsbnCandidate, b: IsbnCandidate): number {
  if (a.labeled !== b.labeled) return a.labeled ? -1 : 1;
  if (a.source !== b.source) return ISBN_SOURCE_RANK[a.source] - ISBN_SOURCE_RANK[b.source];
  if (a.rawFormat !== b.rawFormat) return a.rawFormat === "isbn13" ? -1 : 1;
  return a.isbn13.localeCompare(b.isbn13);
}

export function cleanMetadataTitle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(UNICODE_SPACES_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  // Strip trailing file extension left by PDF generators.
  if (/\.(?:pdf|docx?|pptx?|xlsx?|indd|tex|dvi|epub)$/i.test(cleaned)) return null;
  if (/^(?:https?|file):\/\//i.test(cleaned)) return null;
  if (JUNK_TITLE_RE.test(cleaned)) return null;
  if (Array.from(cleaned).length < 2) return null;
  // Reject bare ISBN-only metadata titles.
  const isbnCheck = parseOptionalIsbn13(cleaned);
  if (isbnCheck.ok && isbnCheck.value) return null;
  cleaned = sliceCodePoints(cleaned, MAX_TITLE_LENGTH).trim();
  return cleaned || null;
}

export function cleanMetadataAuthor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(UNICODE_SPACES_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (cleaned.includes("@") || /^(?:https?|file):\/\//i.test(cleaned)) return null;
  if (JUNK_AUTHOR_RE.test(cleaned)) return null;
  if (Array.from(cleaned).length < 2) return null;
  cleaned = sliceCodePoints(cleaned, MAX_AUTHOR_LENGTH).trim();
  return cleaned || null;
}

export function cleanTitleFromFilename(filename: string): string {
  let base = filename.trim();
  base = base.replace(/^.*[/\\]/, "");
  base = base.replace(/\.pdf$/i, "");
  base = base.replace(UNICODE_SPACES_RE, " ");
  // Remove trailing duplicate-download markers like " (1)" or " [2]".
  base = base.replace(/\s*[([]\d+[)\]]\s*$/, "");
  // Strip standalone ISBN-13 / ISBN-10 tokens if meaningful text remains.
  const withoutIsbn = base
    .replace(/(?:^|[\s._-]+)(?:isbn[-_ ]?(?:1[03])?[-_ :]*)?(?:97[89][\s-]*(?:\d[\s-]*){10})(?=$|[\s._-]+)/gi, " ")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—._:,;]+|[\s\-–—._:,;]+$/g, "")
    .trim();
  const fallback = base
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chosen = Array.from(withoutIsbn).length >= 2 ? withoutIsbn : fallback;
  return sliceCodePoints(chosen || "Untitled PDF", MAX_TITLE_LENGTH).trim();
}

function itemFontSize(item: TextItemLike): number {
  if (typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0) {
    return item.height;
  }
  const t = item.transform;
  if (t && t.length >= 4) {
    const a = t[0] ?? 0;
    const b = t[1] ?? 0;
    const c = t[2] ?? 0;
    const d = t[3] ?? 0;
    return Math.max(Math.hypot(a, b), Math.hypot(c, d));
  }
  return 0;
}

interface PositionedSpan {
  text: string;
  size: number;
  y: number;
}

/**
 * Picks the most prominent title-like heading from PDF page text items using
 * font height clustering on the front page.
 */
export function extractTitleFromTextItems(items: readonly TextItemLike[]): string | null {
  const spans: PositionedSpan[] = [];
  for (const item of items) {
    const text = (item.str ?? "").replace(UNICODE_SPACES_RE, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const size = itemFontSize(item);
    const y = item.transform?.[5] ?? 0;
    spans.push({ text, size, y });
  }
  if (spans.length === 0) return null;

  const sized = spans.filter((s) => s.size > 0 && !NON_TITLE_LINE_RE.test(s.text) && /[\p{L}]/u.test(s.text));
  if (sized.length === 0) return null;

  const maxSize = Math.max(...sized.map((s) => s.size));
  const minAccepted = maxSize * 0.85;
  const candidates = sized.filter((s) => s.size >= minAccepted);
  if (candidates.length === 0) return null;

  // Group into adjacent lines near the first prominent span (top-to-bottom in PDF coords).
  const first = candidates[0]!;
  const chosen: PositionedSpan[] = [first];
  let prevY = first.y;
  for (let i = 1; i < candidates.length && chosen.length < 6; i += 1) {
    const next = candidates[i]!;
    // Allow multi-line titles within ~3.2x font height vertically.
    if (prevY !== 0 && next.y !== 0 && Math.abs(prevY - next.y) > maxSize * 3.2) {
      break;
    }
    chosen.push(next);
    prevY = next.y;
  }

  const joined = chosen
    .map((s) => s.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return cleanMetadataTitle(joined);
}

/**
 * Extracts a clear local "by <Author>" credit line from page 1/2 text when PDF
 * metadata lacks an author. Conservative to avoid guessing wrong authors.
 */
export function extractAuthorFromTextItems(items: readonly TextItemLike[]): string | null {
  const joined = items
    .map((item) => (item.str ?? "").replace(UNICODE_SPACES_RE, " "))
    .join(items.some((item) => item.hasEOL) ? "\n" : " ")
    .replace(/[ \t]+/g, " ");
  const lines = joined.split(/\n+/).map((line) => line.trim()).filter(Boolean).slice(0, 25);
  for (const line of lines) {
    const match = /^by\s+([\p{Lu}][\p{L}.'’-]+(?:\s+[\p{L}.'’-]+){1,4})$/u.exec(line);
    if (match?.[1]) {
      const cleaned = cleanMetadataAuthor(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

export function detectLocalMetadata(input: LocalMetadataInput): LocalMetadataResult {
  const isbnSources: IsbnSourceInput[] = [];
  const metaParts = [
    input.infoTitle,
    input.infoSubject,
    input.infoKeywords,
    ...(input.xmpIsbns ?? []),
  ].filter((part): part is string => Boolean(part && part.trim()));
  if (metaParts.length > 0) {
    isbnSources.push({ text: metaParts.join("\n"), source: "metadata" });
  }
  if (input.frontMatterText.trim()) {
    isbnSources.push({ text: input.frontMatterText, source: "front_matter" });
  }
  if (input.backCoverText?.trim()) {
    isbnSources.push({ text: input.backCoverText, source: "back_cover" });
  }
  isbnSources.push({ text: input.filename, source: "filename" });

  const isbnResult = detectValidatedIsbns(isbnSources);

  let title =
    cleanMetadataTitle(input.xmpTitle) ??
    cleanMetadataTitle(input.infoTitle);
  let titleSource: TitleSource = "pdf_metadata";

  if (!title) {
    for (const pageItems of input.frontMatterItemsByPage.slice(0, 2)) {
      const extracted = extractTitleFromTextItems(pageItems);
      if (extracted) {
        title = extracted;
        titleSource = "first_page";
        break;
      }
    }
  }
  if (!title) {
    title = cleanTitleFromFilename(input.filename);
    titleSource = "filename";
  }

  let author =
    cleanMetadataAuthor(input.xmpAuthor) ??
    cleanMetadataAuthor(input.infoAuthor);
  let authorSource: AuthorSource = "pdf_metadata";
  if (!author) {
    for (const pageItems of input.frontMatterItemsByPage.slice(0, 2)) {
      const extracted = extractAuthorFromTextItems(pageItems);
      if (extracted) {
        author = extracted;
        authorSource = "first_page";
        break;
      }
    }
  }

  return {
    title,
    titleSource,
    author: author ?? "",
    authorSource,
    isbn13: isbnResult.primary?.isbn13 ?? "",
    isbnSource: isbnResult.primary?.source ?? null,
    isbnCandidates: isbnResult.candidates,
  };
}

/**
 * Builds the catalog search query sent to Shelf's existing provider endpoints.
 * Guarantees ONLY validated ISBN or plain title/author text is sent — never
 * PDF bytes, extracted page text, covers, or raw file paths.
 */
export function buildProviderLookupQuery(
  input: { title: string; author?: string; isbn13?: string },
  preferredMode?: "isbn" | "title",
): { mode: "isbn" | "title"; query: string } {
  const isbnCheck = parseOptionalIsbn13(input.isbn13 ?? "");
  if (preferredMode !== "title" && isbnCheck.ok && isbnCheck.value) {
    return { mode: "isbn", query: `isbn:${isbnCheck.value}` };
  }

  const cleanTitle = input.title.replace(/\.pdf$/i, "").replace(/\s+/g, " ").trim();
  const cleanAuthor = (input.author ?? "").replace(/\s+/g, " ").trim();
  let combined = cleanTitle;
  if (cleanAuthor && !cleanTitle.toLowerCase().includes(cleanAuthor.toLowerCase())) {
    const candidate = `${cleanTitle} ${cleanAuthor}`.trim();
    if (candidate.length <= MAX_SEARCH_QUERY_LENGTH) {
      combined = candidate;
    }
  }
  return {
    mode: "title",
    query: sliceCodePoints(combined, MAX_SEARCH_QUERY_LENGTH).trim(),
  };
}

export function normalizeOutlineChapters(
  entries: readonly PdfOutlineEntry[],
  pageCount: number | null,
  includeSubheadings: boolean,
): BulkChapterDraft[] {
  const maxPage = pageCount && pageCount > 0 ? pageCount : MAX_PAGES;
  const filtered = includeSubheadings
    ? entries
    : selectTopLevelOutlineEntries(entries);
  return filtered.slice(0, MAX_CHAPTERS).map((entry) => {
    const startPage = Math.max(1, Math.min(maxPage, Math.round(entry.startPage)));
    const endPage = Math.max(startPage, Math.min(maxPage, Math.round(entry.endPage)));
    return {
      id: entry.id,
      title: sliceCodePoints(entry.title.trim(), MAX_CHAPTER_TITLE_LENGTH).trim(),
      startPage,
      endPage,
      depth: entry.depth,
      selected: true,
    };
  });
}

export function normalizeIdentityKey(value: string): string {
  const folded = value.normalize("NFKC").toLowerCase().normalize("NFKC");
  return folded
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
}

export function canonicalWorkId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!OL_WORK_PATTERN.test(trimmed)) return null;
  return trimmed.toUpperCase().replace(/^\/WORKS\//i, "");
}

export function canonicalEditionId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!OL_EDITION_PATTERN.test(trimmed)) return null;
  return trimmed.toUpperCase().replace(/^\/BOOKS\//i, "");
}

export function validateBulkItem(
  item: Pick<
    BulkPdfItem,
    | "filename"
    | "byteSize"
    | "sha256"
    | "pageCount"
    | "title"
    | "author"
    | "description"
    | "isbn13"
    | "olWorkId"
    | "olEditionId"
    | "editionLabel"
    | "includeChapters"
    | "chapters"
    | "pendingAction"
  >,
): string[] {
  const errors: string[] = [];

  if (!item.sha256 || !item.pageCount || item.pageCount < 1) {
    errors.push("PDF could not be validated locally.");
    return errors;
  }

  if (item.pendingAction.mode === "attach_existing") {
    if (!item.pendingAction.targetEditionId) errors.push("Choose a destination edition.");
    return errors;
  }

  const label = item.editionLabel.trim();
  if (!label) {
    errors.push("Edition label is required.");
  } else if (Array.from(label).length > MAX_EDITION_LABEL_LENGTH) {
    errors.push(`Edition label must be ${MAX_EDITION_LABEL_LENGTH} characters or fewer.`);
  }

  if (item.pendingAction.mode === "create_book") {
    const title = item.title.trim();
    const author = item.author.trim();
    if (!title) errors.push("Title is required.");
    else if (Array.from(title).length > MAX_TITLE_LENGTH) {
      errors.push(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
    }
    if (!author) errors.push("Author is required.");
    else if (Array.from(author).length > MAX_AUTHOR_LENGTH) {
      errors.push(`Author must be ${MAX_AUTHOR_LENGTH} characters or fewer.`);
    }
    if (Array.from(item.description.trim()).length > MAX_DESCRIPTION_LENGTH) {
      errors.push(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
    }
    if (item.olWorkId.trim() && !canonicalWorkId(item.olWorkId)) {
      errors.push("Open Library work ID must look like OL12345W.");
    }
  }

  const isbnCheck = parseOptionalIsbn13(item.isbn13);
  if (!isbnCheck.ok) {
    errors.push(isbnCheck.error);
  }
  if (item.olEditionId.trim() && !canonicalEditionId(item.olEditionId)) {
    errors.push("Open Library edition ID must look like OL12345M.");
  }
  if (item.pageCount > MAX_PAGES) {
    errors.push(`Page count must be ${MAX_PAGES.toLocaleString()} or fewer.`);
  }
  if (item.includeChapters) {
    const selected = item.chapters.filter((ch) => ch.selected && ch.title.trim().length > 0);
    if (selected.length > MAX_CHAPTERS) {
      errors.push(`At most ${MAX_CHAPTERS.toLocaleString()} chapters can be imported.`);
    }
    for (let i = 0; i < selected.length; i += 1) {
      const ch = selected[i]!;
      if (Array.from(ch.title.trim()).length > MAX_CHAPTER_TITLE_LENGTH) {
        errors.push(`Chapter ${i + 1} title exceeds ${MAX_CHAPTER_TITLE_LENGTH} characters.`);
        break;
      }
      if (ch.startPage !== null && (ch.startPage < 1 || ch.startPage > item.pageCount)) {
        errors.push(`Chapter ${i + 1} start page is outside 1–${item.pageCount}.`);
        break;
      }
      if (ch.endPage !== null && (ch.endPage < 1 || ch.endPage > item.pageCount)) {
        errors.push(`Chapter ${i + 1} end page is outside 1–${item.pageCount}.`);
        break;
      }
      if (ch.startPage !== null && ch.endPage !== null && ch.endPage < ch.startPage) {
        errors.push(`Chapter ${i + 1} end page is before its start page.`);
        break;
      }
    }
  }

  return errors;
}

/**
 * Flags duplicates within the current selected batch:
 * identical PDF SHA-256, canonical ISBN-13, OL work ID, OL edition ID, or
 * normalized title + author.
 */
export function computeBatchLocalDuplicates(
  items: readonly BulkPdfItem[],
): Map<string, BulkDuplicateMatch> {
  const matches = new Map<string, BulkDuplicateMatch>();
  const seenSha = new Map<string, BulkPdfItem>();
  const seenWork = new Map<string, BulkPdfItem>();
  const seenIsbn = new Map<string, BulkPdfItem>();
  const seenEdition = new Map<string, BulkPdfItem>();
  const seenName = new Map<string, BulkPdfItem>();

  for (const item of items) {
    if (item.status === "inspecting" || item.status === "imported" || item.status === "skipped") {
      continue;
    }
    if (item.sha256) {
      const prev = seenSha.get(item.sha256);
      if (prev) {
        matches.set(item.id, {
          origin: "batch",
          matchedBy: "sha256",
          existingItemId: prev.id,
          existingFilename: prev.filename,
          existingTitle: prev.title || prev.filename,
          message: `Identical PDF file already listed (${prev.filename}).`,
        });
        continue;
      }
      seenSha.set(item.sha256, item);
    }

    const work = canonicalWorkId(item.olWorkId);
    if (work) {
      const prev = seenWork.get(work);
      if (prev) {
        matches.set(item.id, {
          origin: "batch",
          matchedBy: "ol_work_id",
          existingItemId: prev.id,
          existingFilename: prev.filename,
          existingTitle: prev.title || prev.filename,
          message: `Same Open Library work ID as ${prev.filename}.`,
        });
        continue;
      }
      seenWork.set(work, item);
    }

    const isbnCheck = parseOptionalIsbn13(item.isbn13);
    const isbn = isbnCheck.ok ? isbnCheck.value : null;
    if (isbn) {
      const prev = seenIsbn.get(isbn);
      if (prev) {
        matches.set(item.id, {
          origin: "batch",
          matchedBy: "isbn13",
          existingItemId: prev.id,
          existingFilename: prev.filename,
          existingTitle: prev.title || prev.filename,
          message: `Same ISBN-13 as ${prev.filename}.`,
        });
        continue;
      }
      seenIsbn.set(isbn, item);
    }

    const edition = canonicalEditionId(item.olEditionId);
    if (edition) {
      const prev = seenEdition.get(edition);
      if (prev) {
        matches.set(item.id, {
          origin: "batch",
          matchedBy: "ol_edition_id",
          existingItemId: prev.id,
          existingFilename: prev.filename,
          existingTitle: prev.title || prev.filename,
          message: `Same Open Library edition ID as ${prev.filename}.`,
        });
        continue;
      }
      seenEdition.set(edition, item);
    }

    const normTitle = normalizeIdentityKey(item.title);
    const normAuthor = normalizeIdentityKey(item.author);
    if (normTitle && normAuthor) {
      const key = `${normTitle}\x00${normAuthor}`;
      const prev = seenName.get(key);
      if (prev) {
        matches.set(item.id, {
          origin: "batch",
          matchedBy: "title_author",
          existingItemId: prev.id,
          existingFilename: prev.filename,
          existingTitle: prev.title || prev.filename,
          message: `Same title and author as ${prev.filename}.`,
        });
        continue;
      }
      seenName.set(key, item);
    }
  }

  return matches;
}

export function formatDuplicateReason(
  matchedBy: BulkDuplicateMatch["matchedBy"],
): string {
  switch (matchedBy) {
    case "sha256":
      return "Identical PDF";
    case "ol_work_id":
      return "Open Library work ID";
    case "isbn13":
      return "ISBN-13";
    case "ol_edition_id":
      return "Open Library edition ID";
    case "title_author":
      return "Title & author";
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}
