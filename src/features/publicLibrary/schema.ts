export type PublicEdition = {
  title: string;
  author: string;
  publisher?: string;
  subject: string;
  license: string;
  sourceUrl: string;
  streamUrl: string;
  format: "pdf" | "xhtml" | "epub";
  coverUrl: string;
  chapters: { title: string; page: number; file?: string; url?: string }[];
  pages?: number;
  isbn?: string;
  attribution?: string;
  size?: number;
  description?: string;
};
export type Catalog = {
  name: string;
  version: number;
  owner: boolean;
  catalog: PublicEdition[];
};
export function validateCatalog(entries: PublicEdition[]) {
  const seen = new Set<string>();
  for (const b of entries) {
    if (
      !b.title ||
      !b.author ||
      !b.subject ||
      !b.license ||
      !["pdf", "epub", "xhtml"].includes(b.format) ||
      ![b.sourceUrl, b.streamUrl].every((u) => /^https:\/\//.test(u)) ||
      !(/^\/(?:sicp-cover|cover-[a-z0-9-]+)\.jpg$/.test(b.coverUrl) || /^https:\/\//.test(b.coverUrl)) ||
      !b.chapters?.length ||
      b.chapters.some(
        (c) => !c.title || !Number.isInteger(c.page) || c.page < 1,
      ) ||
      seen.has(b.streamUrl)
    )
      throw Error("Invalid or duplicate public edition: " + b.title);
    seen.add(b.streamUrl);
  }
  if (!seen.size) throw Error("The collection needs at least one book.");
  return entries;
}
