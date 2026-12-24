export interface ParsedChapter {
  title: string;
}

export interface ParsedToc {
  chapters: ParsedChapter[];
  excludedCount: number;
  warnings: string[];
}

export interface OpenLibraryTocEntry {
  title: string;
  level: number;
  label?: string;
  pagenum?: string;
}

const UNICODE_SPACES_RE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;
const BOM_AND_CONTROL_RE = /[\uFEFF\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200D\u2060]/g;

// Valid Roman numerals up to 3999 (case-insensitive), matching at least one char.
const ROMAN_NUMERAL_SOURCE = "(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})";
const PAGE_NUM_SOURCE = `(?:\\d{1,6}|${ROMAN_NUMERAL_SOURCE})`;

// Explicitly marked standalone page lines: "Page 12", "page xii", "p. 12", "pp. 12-14", "pp 4–9"
const EXPLICIT_PAGE_LINE_RE = new RegExp(
  `^(?:page|pages|pg\\.?|pp?\\.?)\\s+${PAGE_NUM_SOURCE}(?:\\s*[-–—]\\s*${PAGE_NUM_SOURCE})?$`,
  "i",
);

// Standalone timestamp line: "00:10:24", "1:05:30", "04:12", "[00:10:24]", "(04:12)"
const STANDALONE_TIMESTAMP_RE = /^[[(]?(?:\d{1,2}:)?\d{1,2}:\d{2}[\])]?$/;

// Leading timestamp prefix followed by separator or space:
// "00:10:24 Introduction", "1:05:30 - The Journey", "[00:10:24] Introduction", "04:12 – Prologue"
const LEADING_TIMESTAMP_RE = /^[[(]?(?:\d{1,2}:)?\d{1,2}:\d{2}[\])]?(?:\s*[-–—:|]\s*|\s+)/;

// Leading bullet followed by whitespace.
const LEADING_BULLET_RE = /^(?:[•·▪▸◦‣*]|[-–—])(?:\s+)/;

// Trailing dot/dash/underscore leaders or horizontal ellipsis followed by optional page label + Arabic/Roman page number.
// Note: requires a genuine leader (2+ dots/underscores/dashes, spaced dots ". .", ellipsis "…") OR a tab before the page number.
// Single spaces like "Chapter 2 17", "Windows 11", or "Fahrenheit 451" are intentionally preserved.
const LEADER_PAGE_SUFFIX_RE = new RegExp(
  `(?:\\s*(?:…|\\.{2,}|(?:\\.\\s+){2,}|_{2,}|-{2,})\\s*|\\t+)(?:(?:p{1,2}\\.?|page)\\s*)?${PAGE_NUM_SOURCE}$`,
  "i",
);

// Bare numeric-only line like "1984" or "2001" (preserved, flagged as ambiguous).
const NUMERIC_ONLY_RE = /^\d+$/;

const MAX_CHAPTER_TITLE_LENGTH = 500;
const LONG_LIST_THRESHOLD = 100;

function normalizeLine(raw: string): string {
  // Replace BOM/control chars (preserving \t for leader detection) and normalize Unicode spaces.
  return raw
    .replace(BOM_AND_CONTROL_RE, "")
    .replace(UNICODE_SPACES_RE, " ")
    .replace(/ +/g, " ")
    .trim();
}

function stripLeaderAndPageNumber(line: string): string {
  const match = LEADER_PAGE_SUFFIX_RE.exec(line);
  if (!match) return line;
  const candidate = line.slice(0, match.index).replace(/\t+/g, " ").replace(/ +/g, " ").trim();
  // Never strip down to nothing if the whole line somehow matched.
  if (!candidate) return line;
  return candidate;
}

function isLikelyWrappedContinuation(title: string): boolean {
  if (!title) return false;
  // Heuristic: starts with lowercase letter (ignoring leading quotes/parens).
  const trimmedStart = title.replace(/^["'“‘(\[]+/, "");
  if (trimmedStart.length > 0 && /^[a-z]/.test(trimmedStart)) {
    return true;
  }
  return false;
}

function endsWithDanglingPunctuation(title: string): boolean {
  return /(?:[,;:–—-]|(?:\b(?:and|or|of|the|a|an|in|to|for|with)))$/i.test(title);
}

/**
 * Deterministic, LLM-free table of contents parser matching docs/PLAN.md rules.
 * Never invents titles or removes legitimate repeated titles.
 */
export function parseToc(input: string): ParsedToc {
  const normalizedInput = input.replace(/\r\n?/g, "\n");
  const rawLines = normalizedInput.split("\n");

  const chapters: ParsedChapter[] = [];
  let excludedCount = 0;

  const ambiguousNumeric: string[] = [];
  let possibleWrapCount = 0;
  let overlongCount = 0;
  const seenCounts = new Map<string, number>();

  for (const rawLine of rawLines) {
    let line = normalizeLine(rawLine);

    // Drop blank lines silently (do not count as excluded content lines).
    if (!line) continue;

    // Drop explicitly marked page-only lines (e.g. "Page 12", "p. 4", "pp. 12-14").
    if (EXPLICIT_PAGE_LINE_RE.test(line)) {
      excludedCount += 1;
      continue;
    }

    // Strip leading bullets before checking timestamps / page lines.
    while (LEADING_BULLET_RE.test(line)) {
      line = line.replace(LEADING_BULLET_RE, "").trim();
    }

    // If only a bullet remained, drop it as excluded.
    if (!line || /^[•·▪▸◦‣*\-–—]+$/.test(line)) {
      excludedCount += 1;
      continue;
    }

    // Drop explicit page lines that were behind a bullet.
    if (EXPLICIT_PAGE_LINE_RE.test(line)) {
      excludedCount += 1;
      continue;
    }

    // Drop standalone timestamp-only lines (e.g. "00:10:24").
    if (STANDALONE_TIMESTAMP_RE.test(line)) {
      excludedCount += 1;
      continue;
    }

    // Strip clear timestamp prefixes (e.g. "00:10:24 Introduction" -> "Introduction").
    if (LEADING_TIMESTAMP_RE.test(line)) {
      const withoutTs = line.replace(LEADING_TIMESTAMP_RE, "").trim();
      if (!withoutTs) {
        excludedCount += 1;
        continue;
      }
      line = withoutTs;
    }

    // Strip dot leaders or tabs + trailing Arabic/Roman page numbers.
    line = stripLeaderAndPageNumber(line);

    // Collapse remaining tabs and repeated spaces into a single ASCII space.
    line = line.replace(/\t+/g, " ").replace(/ +/g, " ").trim();

    if (!line) {
      excludedCount += 1;
      continue;
    }

    // Re-check explicit page line or standalone timestamp after stripping leaders.
    if (EXPLICIT_PAGE_LINE_RE.test(line) || STANDALONE_TIMESTAMP_RE.test(line)) {
      excludedCount += 1;
      continue;
    }

    // Flag numeric-only lines (e.g. "1984") as ambiguous, while preserving them.
    if (NUMERIC_ONLY_RE.test(line)) {
      ambiguousNumeric.push(line);
    }

    // Flag likely wrapped continuation lines.
    const prev = chapters[chapters.length - 1];
    if (prev && (isLikelyWrappedContinuation(line) || endsWithDanglingPunctuation(prev.title))) {
      possibleWrapCount += 1;
    }

    if (Array.from(line).length > MAX_CHAPTER_TITLE_LENGTH) {
      overlongCount += 1;
    }

    const normalizedKey = line.toLowerCase();
    seenCounts.set(normalizedKey, (seenCounts.get(normalizedKey) ?? 0) + 1);

    chapters.push({ title: line });
  }

  const warnings: string[] = [];

  if (ambiguousNumeric.length > 0) {
    const sample = ambiguousNumeric.slice(0, 3).join(", ");
    const suffix = ambiguousNumeric.length > 3 ? ` (and ${ambiguousNumeric.length - 3} more)` : "";
    warnings.push(
      `Kept numeric-only ${ambiguousNumeric.length === 1 ? "line" : "lines"} (${sample}${suffix}) — verify whether ${ambiguousNumeric.length === 1 ? "it is a title" : "they are titles"} or stray page numbers.`,
    );
  }

  if (possibleWrapCount > 0) {
    warnings.push(
      `Detected ${possibleWrapCount} possible wrapped ${possibleWrapCount === 1 ? "line" : "lines"} — check for titles split across multiple lines.`,
    );
  }

  let duplicateTitles = 0;
  for (const count of seenCounts.values()) {
    if (count > 1) duplicateTitles += 1;
  }
  if (duplicateTitles > 0) {
    warnings.push(
      `Found ${duplicateTitles} repeated ${duplicateTitles === 1 ? "title" : "titles"}. Repeated titles were preserved.`,
    );
  }

  if (overlongCount > 0) {
    warnings.push(
      `${overlongCount} ${overlongCount === 1 ? "chapter exceeds" : "chapters exceed"} ${MAX_CHAPTER_TITLE_LENGTH} characters and must be shortened before saving.`,
    );
  }

  if (chapters.length > LONG_LIST_THRESHOLD) {
    warnings.push(
      `This list has ${chapters.length} chapters (over ${LONG_LIST_THRESHOLD}). Review carefully before saving.`,
    );
  }

  return { chapters, excludedCount, warnings };
}

// Leading chapter numbering prefixes stripped during idempotent auto-numbering:
// "Chapter 1: Prologue", "Ch. 2 - Awakening", "3. Middle", "04) End", "5: Finale".
// Bare numbers ("1984") or prefix-only titles ("Chapter 2") are left untouched.
const LEADING_CHAPTER_NUMBER_RE =
  /^(?:(?:chapter|ch\.?)\s+\d+(?:\s*[:.\-–—]\s*|\s+)|\d+[.):]\s+)/i;

/**
 * Removes an unambiguous leading chapter number prefix if a non-empty title remains.
 */
export function stripLeadingChapterNumber(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "";
  const match = LEADING_CHAPTER_NUMBER_RE.exec(trimmed);
  if (!match) return trimmed;
  const remainder = trimmed.slice(match[0].length).trim();
  return remainder.length > 0 ? remainder : trimmed;
}
