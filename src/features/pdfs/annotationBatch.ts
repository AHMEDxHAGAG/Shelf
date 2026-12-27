import type { PutPDFAnnotationsInput } from "./api";

// Keep large offline edits below the request budget. Reserve space for
// bookmarks and the envelope. A page is atomic, even across save retries.
export function firstBatch(body: PutPDFAnnotationsInput) {
  const keys = Object.keys(body.pages);
  if (!body.partial || keys.length < 2) return body;
  let remaining = 2.5 * 1024 * 1024;
  const pages: PutPDFAnnotationsInput["pages"] = {};
  for (const key of keys) {
    const page = body.pages[key]!;
    const size = new Blob([JSON.stringify(page)]).size + 16;
    if (size > remaining && key !== keys[0]) return { ...body, pages };
    remaining -= size;
    pages[key] = page;
  }
  return body;
}
