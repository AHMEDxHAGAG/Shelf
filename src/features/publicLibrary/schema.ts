export type PublicChapter = {
  title: string;
  page: number | null;
  file?: string;
  url?: string;
};

export type PublicEdition = {
  id?: string;
  title: string;
  author: string;
  publisher?: string;
  subject: string;
  license: string;
  licenseUrl?: string;
  sourceUrl: string;
  streamUrl: string;
  format: "pdf" | "xhtml" | "epub";
  coverUrl: string;
  chapters: PublicChapter[];
  pages?: number;
  year?: number;
  isbn?: string;
  attribution?: string;
  size?: number;
  description?: string;
  originSource?: string;
  corsDirect?: boolean;
  coverCorsDirect?: boolean;
  supportsRange?: boolean;
  coverWidth?: number;
  coverHeight?: number;
};

export type Catalog = {
  name: string;
  version: number;
  owner: boolean;
  catalog: PublicEdition[];
};

const COVER_LOCAL_RE = /^\/(?:sicp-cover|cover-[a-z0-9-]+)\.jpg$/;
const COVER_PROXY_RE = /^\/api\/v1\/public\/library\/cover\/[a-z0-9][a-z0-9-]{0,120}$/;

export function isValidCoverUrl(url: string): boolean {
  return (
    COVER_LOCAL_RE.test(url) ||
    COVER_PROXY_RE.test(url) ||
    /^https:\/\//.test(url)
  );
}

export function bookId(book: Pick<PublicEdition, "streamUrl">) {
  // Immutable stream URL identifies the edition across edits and rearrangements.
  let a = 2166136261,
    b = 5381;
  for (const c of book.streamUrl) {
    a = Math.imul(a ^ c.charCodeAt(0), 16777619);
    b = Math.imul(b, 33) ^ c.charCodeAt(0);
  }
  return "open-" + (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
}

export function validateCatalog(entries: PublicEdition[]) {
  const seen = new Set<string>();
  const seenIds = new Set<string>();
  for (const b of entries) {
    if (
      !b.title ||
      !b.author ||
      !b.subject ||
      !b.license ||
      !["pdf", "epub", "xhtml"].includes(b.format) ||
      ![b.sourceUrl, b.streamUrl].every((u) => /^https:\/\//.test(u)) ||
      !isValidCoverUrl(b.coverUrl) ||
      !Array.isArray(b.chapters) ||
      b.chapters.some(
        (c) =>
          !c.title ||
          (c.page !== null &&
            c.page !== undefined &&
            (!Number.isInteger(c.page) || c.page < 1)),
      ) ||
      seen.has(b.streamUrl) ||
      (b.id !== undefined && seenIds.has(b.id))
    ) {
      throw Error("Invalid or duplicate public edition: " + b.title);
    }
    seen.add(b.streamUrl);
    if (b.id !== undefined) seenIds.add(b.id);
  }
  if (!seen.size) throw Error("The collection needs at least one book.");
  return entries;
}
