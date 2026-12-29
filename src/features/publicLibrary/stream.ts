import { coverSrc, edition, streamSrc, type PublicEdition } from "./libraryCatalog";
import { createXhtmlBookDocument } from "./xhtmlBookDoc";
import { openPdfDocument } from "./ranges";
import { pdfjsLib } from "../pdfs/pdfRuntime";
import { PDFJS_DOCUMENT_OPTIONS } from "../pdfs/api";

const SAME_ORIGIN_STREAM_RE = /^\/api\/v1\/public\/library\/stream\/[a-z0-9][a-z0-9-]{0,120}$/;
const MAX_EPUB_TEXT_BYTES = 48 * 1024 * 1024;
const ACTIVE_ELEMENTS =
  "script,style,iframe,object,embed,svg,noscript,template,form,math,img,link,meta,base";

function resolveAllowedSource(raw: string): string {
  if (SAME_ORIGIN_STREAM_RE.test(raw)) {
    return raw;
  }
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw Error("Invalid publisher link");
  }
  return url.href;
}

function external(raw: string, signal: AbortSignal) {
  const target = resolveAllowedSource(raw);
  return fetch(target, {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  }).then((res) => {
    if (!res.ok) throw Error("The publisher could not serve this edition.");
    return res;
  });
}

function parseMarkup(source: string): Document {
  const xmlDoc = new DOMParser().parseFromString(source, "application/xml");
  if (!xmlDoc.querySelector("parsererror")) {
    return xmlDoc;
  }
  // Fallback to an inert detached HTML document for EPUB chapters containing HTML5
  // named entities (&nbsp;, &mdash;) or void tags without self-closing slashes.
  // Scripts never execute and external subresources are never fetched.
  return new DOMParser().parseFromString(source, "text/html");
}

function stripActive(root: Document) {
  root.querySelectorAll(ACTIVE_ELEMENTS).forEach((n) => n.remove());
}

export function parseSafeSection(
  source: string,
  fallbackTitle: string,
): { title: string; text: string } {
  const doc = parseMarkup(source);
  const heading =
    doc.querySelector("body h1, body h2")?.textContent?.trim() ||
    fallbackTitle ||
    doc.querySelector("title")?.textContent?.trim() ||
    "Section";
  stripActive(doc);
  const nodes = doc.querySelectorAll(
    "body p,body h1,body h2,body h3,body h4,body pre,body blockquote,body li:not(:has(p)),body tr",
  );
  const text =
    Array.from(nodes, (n) => n.textContent?.trim())
      .filter(Boolean)
      .join("\n\n") ||
    doc.querySelector("body")?.textContent?.trim() ||
    "";
  return { title: heading, text };
}

function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function findZipEntry(
  files: Record<string, Uint8Array>,
  lowerMap: Map<string, string>,
  rawPath: string,
): Uint8Array | undefined {
  const normalized = normalizeZipPath(rawPath);
  if (Object.hasOwn(files, normalized)) return files[normalized];
  try {
    const decoded = normalizeZipPath(decodeURIComponent(normalized));
    if (Object.hasOwn(files, decoded)) return files[decoded];
    const ci = lowerMap.get(decoded.toLowerCase());
    if (ci && Object.hasOwn(files, ci)) return files[ci];
  } catch {
    // Malformed percent encoding falls through to case-insensitive raw match.
  }
  const ci = lowerMap.get(normalized.toLowerCase());
  return ci && Object.hasOwn(files, ci) ? files[ci] : undefined;
}

async function epub(book: PublicEdition, signal: AbortSignal) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const bytes = await (await external(streamSrc(book), signal)).arrayBuffer();
  signal.throwIfAborted();
  let declaredTotal = 0;
  const files = unzipSync(new Uint8Array(bytes), {
    filter: (file) => {
      if (!/\.(xml|opf|ncx|x?html?)$/i.test(file.name)) return false;
      declaredTotal += Math.max(0, file.originalSize || 0);
      if (declaredTotal > MAX_EPUB_TEXT_BYTES) {
        throw Error("EPUB text exceeds the reading limit");
      }
      return true;
    },
  });
  let actualTotal = 0;
  const lowerMap = new Map<string, string>();
  for (const [name, data] of Object.entries(files)) {
    actualTotal += data.byteLength;
    if (actualTotal > MAX_EPUB_TEXT_BYTES) {
      throw Error("EPUB text exceeds the reading limit");
    }
    lowerMap.set(normalizeZipPath(name).toLowerCase(), name);
  }
  const read = (name: string) => {
    const entry = findZipEntry(files, lowerMap, name);
    if (!entry) throw Error("Missing EPUB chapter");
    return strFromU8(entry);
  };
  const containerDoc = parseMarkup(read("META-INF/container.xml"));
  const root = containerDoc.querySelector("rootfile")?.getAttribute("full-path");
  if (!root) throw Error("Invalid EPUB package.");
  const opf = parseMarkup(read(root));
  const manifest = new Map<string, { href: string; mediaType: string }>();
  for (const node of opf.querySelectorAll("manifest item")) {
    const id = node.getAttribute("id");
    const href = node.getAttribute("href");
    if (id && href) {
      manifest.set(id, {
        href,
        mediaType: node.getAttribute("media-type") ?? "",
      });
    }
  }
  const rootDir = normalizeZipPath(root);
  const spineRefs = [...opf.querySelectorAll("spine itemref")];
  const sections: Array<{ title: string; text: string }> = [];
  for (let i = 0; i < spineRefs.length; i++) {
    const idref = spineRefs[i]!.getAttribute("idref") ?? "";
    const item = manifest.get(idref);
    if (!item) continue;
    const resolvedPath = new URL(item.href, "https://epub.invalid/" + rootDir).pathname.slice(1);
    const entry = findZipEntry(files, lowerMap, resolvedPath);
    if (!entry) continue;
    const source = strFromU8(entry);
    const fallback = book.chapters[sections.length]?.title || "Section " + (i + 1);
    const parsed = parseSafeSection(source, fallback);
    if (parsed.text.trim()) {
      sections.push(parsed);
    }
  }
  if (!sections.length) {
    sections.push({
      title: book.title,
      text: "This EPUB edition appears to consist primarily of scanned pages or images without extractable text. Open the original source link in Edition details to view the full illustrated volume.",
    });
  }
  return sections;
}

function loadCoverImage(url: string): Promise<HTMLImageElement | null> {
  if (!url || typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = window.setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

async function openPdfWithFallback(b: PublicEdition, signal: AbortSignal) {
  const src = streamSrc(b);
  if (b.supportsRange !== false && b.size && b.size > 0) {
    try {
      return await openPdfDocument(src, b.size, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // Fall back to direct/full PDF.js loading if a publisher stopped honoring
      // exact byte-range responses or updated its file size.
    }
  }
  const task = pdfjsLib.getDocument({
    ...PDFJS_DOCUMENT_OPTIONS,
    url: src,
    withCredentials: false,
    disableRange: b.supportsRange === false,
    disableStream: b.supportsRange === false,
    rangeChunkSize: 262144,
  });
  const destroy = () => void task.destroy();
  signal.addEventListener("abort", destroy, { once: true });
  return {
    doc: await task.promise.finally(() =>
      signal.removeEventListener("abort", destroy),
    ),
    destroy,
  };
}

export async function openPublicDocument(id: string, signal: AbortSignal) {
  const b = await edition(id);
  signal.throwIfAborted();
  if (b.format === "pdf") {
    return openPdfWithFallback(b, signal);
  }
  const [sections, coverImage] = await Promise.all([
    (async () => {
      if (b.format === "epub") return epub(b, signal);
      const list = b.chapters.some((c) => c.url || c.file)
        ? b.chapters
        : [{ title: b.title, page: 1, url: b.streamUrl }];
      const output: Array<{ title: string; text: string }> = [];
      let cursor = 0;
      const baseStream = streamSrc(b);
      await Promise.all(
        Array.from({ length: Math.min(6, list.length) }, async () => {
          while (cursor < list.length) {
            const index = cursor++;
            const c = list[index]!;
            const chapterTarget = c.url ?? (c.file ? new URL(c.file, b.streamUrl).href : baseStream);
            const text = await (await external(chapterTarget, signal)).text();
            output[index] = parseSafeSection(text, c.title);
          }
        }),
      );
      return output;
    })(),
    loadCoverImage(coverSrc(b)),
  ]);
  signal.throwIfAborted();
  const rendered = { ...b };
  const doc = createXhtmlBookDocument(rendered, sections, coverImage);
  // Keep source chapter links available for subsequent opens.
  b.pages = doc.numPages;
  b.chapters = rendered.chapters.map((c, i) => ({
    ...b.chapters[i],
    ...c,
  }));
  window.dispatchEvent(new CustomEvent("library-pagination", { detail: id }));
  return { doc, destroy: () => void doc.cleanup() };
}
