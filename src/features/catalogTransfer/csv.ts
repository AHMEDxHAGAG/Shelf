/**
 * RFC-4180 CSV parser and spreadsheet-safe CSV serializer.
 * Handles UTF-8 BOM, CRLF/LF/CR line endings, quoted fields with embedded
 * commas/newlines, and doubled-quote escapes ("").
 */
export function parseCsv(input: string): string[][] {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  const pushRow = () => {
    const isCompletelyEmpty =
      row.length === 1 && row[0] === "" && !fieldStarted;
    if (!isCompletelyEmpty && !(row.length === 1 && row[0] === "")) {
      rows.push(row);
    } else if (row.length > 1) {
      rows.push(row);
    }
    row = [];
    field = "";
    fieldStarted = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (!fieldStarted && field.length === 0) {
        inQuotes = true;
        fieldStarted = true;
      } else {
        throw new Error(`Unexpected quote in CSV near character ${i + 1}.`);
      }
      continue;
    }

    if (ch === ",") {
      row.push(field);
      field = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\r") {
      row.push(field);
      pushRow();
      if (text[i + 1] === "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "\n") {
      row.push(field);
      pushRow();
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new Error("CSV contains an unclosed quoted field.");
  }

  if (fieldStarted || row.length > 0 || field.length > 0) {
    row.push(field);
    pushRow();
  }

  return rows;
}

/**
 * Neutralizes spreadsheet formula injection by prefixing values that start
 * with formula trigger characters (=, +, -, @, tab, CR) or leading whitespace
 * followed by a trigger character with a single quote.
 */
export function neutralizeCsvFormula(value: string): string {
  if (!value) return "";
  const first = value[0];
  if (
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
  ) {
    return `'${value}`;
  }
  const trimmed = value.replace(/^[ \t\r\n]+/, "");
  if (
    trimmed.length > 0 &&
    (trimmed[0] === "=" || trimmed[0] === "+" || trimmed[0] === "-" || trimmed[0] === "@")
  ) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "number" ? String(value) : neutralizeCsvFormula(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

export function serializeCsv(
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}
