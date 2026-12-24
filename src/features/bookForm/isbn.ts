function isbn13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(first12[i]) * (1 + 2 * (i % 2));
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Validates and canonicalizes an optional ISBN-10 or ISBN-13 input to a
 * 13-digit ISBN-13 string (matching backend `canonicalISBN`).
 * Returns `{ ok: true, value: null }` when blank.
 */
export function parseOptionalIsbn13(
  raw: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }

  const cleaned = trimmed.toUpperCase().replace(/[\s-]/g, "");

  if (/^[0-9]{9}[0-9X]$/.test(cleaned)) {
    let sum = 0;
    for (let i = 0; i < 9; i += 1) {
      sum += (10 - i) * Number(cleaned[i]);
    }
    const last = cleaned[9] === "X" ? 10 : Number(cleaned[9]);
    if ((sum + last) % 11 !== 0) {
      return { ok: false, error: "Enter a valid ISBN-10 or ISBN-13, or leave it blank." };
    }
    const base12 = `978${cleaned.slice(0, 9)}`;
    return { ok: true, value: `${base12}${isbn13CheckDigit(base12)}` };
  }

  if (/^97[89][0-9]{10}$/.test(cleaned) && isbn13CheckDigit(cleaned.slice(0, 12)) === Number(cleaned[12])) {
    return { ok: true, value: cleaned };
  }

  return { ok: false, error: "Enter a valid ISBN-10 or ISBN-13, or leave it blank." };
}
