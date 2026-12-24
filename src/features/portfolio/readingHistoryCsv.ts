import type { components } from "@/api/generated/schema";

type PortfolioBook = components["schemas"]["PortfolioBook"];

export const READING_HISTORY_CSV_FILENAME = "shelf-reading-history.csv";

const UTF8_BOM = "\uFEFF";
const FORMULA_PREFIX_PATTERN = /^[\t\r ]*[=+\-@]|^[\t\r]/;
const NEEDS_QUOTING_PATTERN = /[",\r\n]/;

function neutralizeFormulaInjection(value: string): string {
  return FORMULA_PREFIX_PATTERN.test(value) ? `'${value}` : value;
}

export function escapeCsvField(raw: string): string {
  const safe = neutralizeFormulaInjection(raw);
  if (!NEEDS_QUOTING_PATTERN.test(safe)) {
    return safe;
  }
  return `"${safe.replaceAll('"', '""')}"`;
}

function formatCompletedDate(value?: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

export function buildReadingHistoryCsv(
  finishedBooks: readonly Pick<PortfolioBook, "title" | "author" | "finished_at">[],
): string {
  const lines: string[] = ["Title,Author,Completed Date"];
  for (const book of finishedBooks) {
    lines.push(
      [
        escapeCsvField(book.title),
        escapeCsvField(book.author),
        escapeCsvField(formatCompletedDate(book.finished_at)),
      ].join(","),
    );
  }
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

export function downloadReadingHistoryCsv(
  finishedBooks: readonly Pick<PortfolioBook, "title" | "author" | "finished_at">[],
  filename: string = READING_HISTORY_CSV_FILENAME,
): void {
  const csv = buildReadingHistoryCsv(finishedBooks);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
