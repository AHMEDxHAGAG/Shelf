import type { components } from "@/api/generated/schema";
import { parseOptionalIsbn13 } from "@/features/bookForm/isbn";
import { parseCsv } from "./csv";

export type ImportBookInput = components["schemas"]["ImportBookInput"];
export type ImportBooksResponse = components["schemas"]["ImportBooksResponse"];
export type ImportRowResult = components["schemas"]["ImportRowResult"];

export const MAX_IMPORT_BATCH_SIZE = 100;

export type DetectedImportFormat =
  | "goodreads"
  | "storygraph"
  | "shelf_json"
  | "generic_json"
  | "generic_csv";

export const IMPORT_FORMAT_LABELS: Record<DetectedImportFormat, string> = {
  goodreads: "Goodreads CSV",
  storygraph: "StoryGraph CSV",
  shelf_json: "Shelf catalog JSON",
  generic_json: "JSON book list",
  generic_csv: "CSV book list",
};

export interface ParsedImportResult {
  format: DetectedImportFormat;
  formatLabel: string;
  books: ImportBookInput[];
  totalRows: number;
  exceedsBatchLimit: boolean;
  warnings: string[];
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

function unwrapGoodreadsValue(raw: string): string {
  const trimmed = raw.trim();
  const match = /^="(.*)"$/.exec(trimmed);
  if (match) return match[1]!.trim();
  return trimmed;
}

function mapReadingStatus(
  raw: string | null | undefined,
  allowUnknownShelfAsNull: boolean,
): string | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (!normalized) return null;
  switch (normalized) {
    case "read":
    case "finished":
    case "completed":
      return "finished";
    case "currently-reading":
    case "reading":
    case "in-progress":
      return "reading";
    case "to-read":
    case "want-to-read":
    case "tbr":
      return "want_to_read";
    case "paused":
    case "on-hold":
      return "paused";
    case "did-not-finish":
    case "dnf":
    case "abandoned":
      return "dnf";
    default:
      return allowUnknownShelfAsNull ? null : raw.trim();
  }
}

function parseOptionalPages(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.trunc(raw) : Number.NaN;
  }
  const text = String(raw).trim();
  if (!text) return null;
  const num = Number(text);
  if (!Number.isInteger(num)) return Number.NaN;
  return num;
}

function pickIsbnFromPair(
  isbn13Raw: string | undefined,
  isbn10Raw: string | undefined,
  goodreadsWrapped: boolean,
): string | null {
  const first = goodreadsWrapped ? unwrapGoodreadsValue(isbn13Raw ?? "") : (isbn13Raw ?? "").trim();
  const second = goodreadsWrapped ? unwrapGoodreadsValue(isbn10Raw ?? "") : (isbn10Raw ?? "").trim();

  if (first) {
    const parsed = parseOptionalIsbn13(first);
    if (parsed.ok) return parsed.value;
    if (second) {
      const fallback = parseOptionalIsbn13(second);
      if (fallback.ok && fallback.value) return fallback.value;
    }
    return first;
  }
  if (second) {
    const parsed = parseOptionalIsbn13(second);
    return parsed.ok ? parsed.value : second;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
}

function rawStringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function parseJsonImport(raw: string): ParsedImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not parse JSON. Check the file formatting and try again.");
  }

  let items: unknown[];
  let format: DetectedImportFormat = "generic_json";

  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed.books)) {
    items = parsed.books;
    if (typeof parsed.space_id === "string" || typeof parsed.exported_at === "string") {
      format = "shelf_json";
    }
  } else {
    throw new Error('JSON must be an array of books or an object with a "books" array.');
  }

  if (items.length === 0) {
    throw new Error("No books found in the JSON file.");
  }

  const warnings: string[] = [];
  const books: ImportBookInput[] = items.map((entry, index) => {
    if (!isRecord(entry)) {
      warnings.push(`Row ${index + 1} is not a JSON object and will fail validation.`);
      return { title: "", author: "" };
    }

    const editions = Array.isArray(entry.editions) ? entry.editions.filter(isRecord) : [];
    const primaryEdition = editions[0];

    const title = rawStringField(entry, ["title", "Title", "name"]).trim();
    const author = rawStringField(entry, ["author", "Author", "authors", "Authors"]).trim();
    const rawIsbn =
      stringField(entry, ["isbn13", "ISBN13", "isbn", "ISBN"]) ??
      (primaryEdition ? stringField(primaryEdition, ["isbn13", "isbn"]) : null);
    let isbn13: string | null = null;
    if (rawIsbn) {
      const checked = parseOptionalIsbn13(rawIsbn);
      isbn13 = checked.ok ? checked.value : rawIsbn;
    }

    const rawPages =
      entry.pages ??
      entry.page_count ??
      entry["Number of Pages"] ??
      primaryEdition?.pages ??
      null;
    const pagesVal = parseOptionalPages(rawPages);
    const pages = pagesVal !== null && Number.isNaN(pagesVal) ? -1 : pagesVal;

    const label =
      stringField(entry, ["label", "edition_label", "edition", "format", "Format", "Binding"]) ??
      (primaryEdition ? stringField(primaryEdition, ["label"]) : null);
    const description = stringField(entry, ["description", "Description", "notes"]);
    const olWorkId = stringField(entry, ["ol_work_id"]);
    const olEditionId =
      stringField(entry, ["ol_edition_id"]) ??
      (primaryEdition ? stringField(primaryEdition, ["ol_edition_id"]) : null);

    const rawStatus = stringField(entry, [
      "status",
      "reading_status",
      "exclusive_shelf",
      "Exclusive Shelf",
      "read_status",
      "Read Status",
    ]);
    const status = mapReadingStatus(rawStatus, false);

    return {
      title,
      author,
      isbn13,
      pages,
      label,
      description,
      ol_work_id: olWorkId,
      ol_edition_id: olEditionId,
      status,
    };
  });

  return {
    format,
    formatLabel: IMPORT_FORMAT_LABELS[format],
    books,
    totalRows: books.length,
    exceedsBatchLimit: books.length > MAX_IMPORT_BATCH_SIZE,
    warnings,
  };
}

function detectCsvFormat(headers: string[]): DetectedImportFormat {
  const normalized = new Set(headers.map(normalizeHeader));
  if (
    normalized.has("exclusive shelf") ||
    normalized.has("author l f") ||
    (normalized.has("number of pages") && normalized.has("isbn13") && normalized.has("book id"))
  ) {
    return "goodreads";
  }
  if (
    normalized.has("isbn/uid") ||
    normalized.has("read status") ||
    (normalized.has("authors") && normalized.has("star rating"))
  ) {
    return "storygraph";
  }
  return "generic_csv";
}

function headerIndex(headers: string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, idx) => {
    const key = normalizeHeader(h);
    if (key && !map.has(key)) map.set(key, idx);
  });
  return map;
}

function getCell(row: string[], index: Map<string, number>, aliases: string[]): string | undefined {
  for (const alias of aliases) {
    const idx = index.get(alias);
    if (idx !== undefined && idx < row.length) {
      return row[idx];
    }
  }
  return undefined;
}

function parseCsvImport(raw: string): ParsedImportResult {
  const matrix = parseCsv(raw);
  if (matrix.length < 2) {
    throw new Error("CSV must include a header row and at least one book row.");
  }

  const headers = matrix[0]!;
  const format = detectCsvFormat(headers);
  const index = headerIndex(headers);
  const warnings: string[] = [];
  let ignoredNonIsbnUidCount = 0;

  const dataRows = matrix.slice(1).filter((row) => row.some((cell) => cell.trim() !== ""));
  if (dataRows.length === 0) {
    throw new Error("No book rows found below the CSV header.");
  }

  const books: ImportBookInput[] = dataRows.map((row) => {
    const title = (getCell(row, index, ["title", "book title", "name"]) ?? "").trim();
    const author = (getCell(row, index, ["author", "authors", "writer"]) ?? "").trim();

    let isbn13: string | null = null;
    if (format === "goodreads") {
      isbn13 = pickIsbnFromPair(
        getCell(row, index, ["isbn13", "isbn 13"]),
        getCell(row, index, ["isbn"]),
        true,
      );
    } else if (format === "storygraph") {
      const uid = (getCell(row, index, ["isbn/uid", "isbn13", "isbn 13", "isbn"]) ?? "").trim();
      if (uid) {
        const checked = parseOptionalIsbn13(uid);
        if (checked.ok) {
          isbn13 = checked.value;
        } else if (/^[0-9\s-]+[xX]?$/.test(uid)) {
          isbn13 = uid;
        } else {
          // StoryGraph exports may include non-ISBN UIDs (e.g. ASINs).
          ignoredNonIsbnUidCount += 1;
        }
      }
    } else {
      isbn13 = pickIsbnFromPair(
        getCell(row, index, ["isbn13", "isbn 13", "isbn/uid"]),
        getCell(row, index, ["isbn"]),
        false,
      );
    }

    const rawPages = getCell(row, index, [
      "number of pages",
      "pages",
      "page count",
      "num pages",
    ]);
    const pagesVal = parseOptionalPages(rawPages);
    const pages = pagesVal !== null && Number.isNaN(pagesVal) ? -1 : pagesVal;

    const rawLabel = (
      getCell(row, index, ["label", "edition", "edition label", "format", "binding"]) ?? ""
    ).trim();
    const label = rawLabel || null;

    const rawDescription = (
      getCell(row, index, ["description", "notes", "summary"]) ?? ""
    ).trim();
    const description = rawDescription || null;

    const rawWorkId = (getCell(row, index, ["ol work id"]) ?? "").trim() || null;
    const rawEditionId = (getCell(row, index, ["ol edition id"]) ?? "").trim() || null;

    const rawStatus =
      format === "goodreads"
        ? getCell(row, index, ["exclusive shelf", "read status", "status"])
        : format === "storygraph"
          ? getCell(row, index, ["read status", "exclusive shelf", "status"])
          : getCell(row, index, [
              "status",
              "reading status",
              "read status",
              "exclusive shelf",
              "shelf",
            ]);
    const status = mapReadingStatus(
      rawStatus,
      format === "goodreads" || format === "storygraph",
    );

    return {
      title,
      author,
      isbn13,
      pages,
      label,
      description,
      ol_work_id: rawWorkId,
      ol_edition_id: rawEditionId,
      status,
    };
  });

  if (ignoredNonIsbnUidCount > 0) {
    warnings.push(
      `Ignored ${ignoredNonIsbnUidCount} non-ISBN StoryGraph UID ${ignoredNonIsbnUidCount === 1 ? "value" : "values"} (books will still be imported without an ISBN-13).`,
    );
  }

  return {
    format,
    formatLabel: IMPORT_FORMAT_LABELS[format],
    books,
    totalRows: books.length,
    exceedsBatchLimit: books.length > MAX_IMPORT_BATCH_SIZE,
    warnings,
  };
}

export function parseImportInput(raw: string, fileName?: string): ParsedImportResult {
  const cleaned = (raw.startsWith("\uFEFF") ? raw.slice(1) : raw).trim();
  if (!cleaned) {
    throw new Error("Choose a CSV or JSON file, or paste book data to import.");
  }

  const looksLikeJson =
    fileName?.toLowerCase().endsWith(".json") ||
    cleaned.startsWith("{") ||
    cleaned.startsWith("[");

  return looksLikeJson ? parseJsonImport(cleaned) : parseCsvImport(cleaned);
}

export function parseExportFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const match = /filename="?([A-Za-z0-9._-]+)"?/i.exec(disposition);
  return match?.[1] || fallback;
}

export function formatMatchReason(matchedBy?: string): string {
  switch (matchedBy) {
    case "ol_work_id":
      return "Open Library work ID";
    case "isbn13":
      return "ISBN-13";
    case "ol_edition_id":
      return "Open Library edition ID";
    case "title_author":
      return "Title & author";
    default:
      return "Existing book";
  }
}

export function formatReadingStatusLabel(status?: string | null): string {
  switch (status) {
    case "want_to_read":
      return "Want to read";
    case "reading":
      return "Reading";
    case "paused":
      return "Paused";
    case "finished":
      return "Finished";
    case "dnf":
      return "DNF";
    default:
      return status ?? "";
  }
}
