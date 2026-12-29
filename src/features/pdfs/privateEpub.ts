import { strFromU8, unzipSync } from "fflate";
import {
  createXhtmlBookDocument,
  type EpubStyle,
} from "../publicLibrary/xhtmlBookDoc";

const MiB = 1 << 20;
const invalid = () =>
  new Error(
    "Choose an unlocked, text-based EPUB with a valid table of contents and spine.",
  );
const oversized = () =>
  new Error("This EPUB exceeds the archive or text safety limits.");
const normalize = (s: string | null | undefined) =>
  s?.replace(/\s+/g, " ").trim() || "";

function resolvePath(from: string, href: string) {
  if (!href || /^(\/|[a-z]+:)/i.test(href) || href.includes("\\"))
    throw invalid();
  const url = new URL(href, "https://epub.invalid/" + from);
  if (url.origin !== "https://epub.invalid") throw invalid();
  return {
    path: decodeURIComponent(url.pathname.slice(1)),
    fragment: decodeURIComponent(url.hash.slice(1)),
  };
}

// Each page is anchored to a fixed range of chapter text. Fonts, margins and
// canvas metrics may change the line breaks, but never a member's saved page,
// bookmark or the page range imported into Shelf's edition chapters.
export function chapterPassages(text: string) {
  const out: string[] = [];
  let span = "",
    cost = 0;
  for (const para of text.split(/\n+/)) {
    if (!para.trim()) continue;
    if (span) {
      span += "\n\n";
      cost += 40;
    }
    for (const word of para.split(/\s+/)) {
      const parts = word.match(/.{1,160}/gu) ?? [];
      for (const [index, piece] of parts.entries()) {
        const weight =
          piece.length + (piece.match(/[\u2e80-\ud7ff]/g)?.length ?? 0);
        if (span && cost + weight > 535) {
          out.push(span.trim());
          span = "";
          cost = 0;
        }
        if (span && !span.endsWith("\n") && index === 0) {
          span += " ";
          cost++;
        }
        span += piece;
        cost += weight;
      }
    }
  }
  if (span) out.push(span.trim());
  return out;
}

type Entry = { path: string; type: string; properties: string[] };
export function parsePrivateEpub(bytes: Uint8Array) {
  if (bytes.length > 50 * MiB) throw oversized();
  const names = new Set<string>();
  let total = 0,
    text = 0,
    compressed = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      const name = file.name.replace(/\/$/, "");
      if (
        !name ||
        name.length > 512 ||
        name.includes("\\") ||
        /[:\0]/.test(name) ||
        name.split("/").some((p) => !p || p === "." || p === "..") ||
        names.has(name) ||
        Object.hasOwn(Object.prototype, name)
      )
        throw invalid();
      names.add(name);
      total += file.originalSize;
      compressed += file.size;
      if (/\.(xml|opf|ncx|x?html?)$/i.test(name)) text += file.originalSize;
      if (
        names.size > 4096 ||
        total > 96 * MiB ||
        text > 16 * MiB ||
        file.originalSize > 12 * MiB ||
        compressed > bytes.length ||
        (file.compression === 0 && file.size !== file.originalSize)
      )
        throw oversized();
      return (
        !file.name.endsWith("/") &&
        (/\.(xml|opf|ncx|x?html?|jpe?g|png)$/i.test(name) ||
          name === "mimetype")
      );
    },
  });
  function data(path: string, limit: number) {
    if (!Object.hasOwn(files, path)) throw invalid();
    const b = files[path]!;
    if (b.length > limit) throw oversized();
    return b;
  }
  function xml(path: string, limit = 4 * MiB) {
    const s = strFromU8(data(path, limit));
    if (/<!ENTITY|<\?xml-stylesheet/i.test(s)) throw invalid();
    // XML only. No HTML fallback, live DOM insertion or resource resolution.
    const doc = new DOMParser().parseFromString(s, "application/xml");
    if (doc.querySelector("parsererror,script")) throw invalid();
    doc
      .querySelectorAll(
        "style,iframe,object,embed,svg,noscript,template,form,math,img,link,base,video,audio",
      )
      .forEach((n) => n.remove());
    return doc;
  }
  if (strFromU8(data("mimetype", 64)) !== "application/epub+zip")
    throw invalid();
  const root = xml("META-INF/container.xml", 64 << 10)
    .querySelector("rootfile")
    ?.getAttribute("full-path");
  if (!root) throw invalid();
  const opf = xml(root, MiB);
  const meta = (key: string) =>
    normalize(opf.getElementsByTagNameNS("*", key)[0]?.textContent).slice(
      0,
      500,
    );
  const manifest = new Map<string, Entry>();
  for (const item of opf.querySelectorAll("manifest item")) {
    const id = item.getAttribute("id");
    const type = item.getAttribute("media-type") || "";
    if (!id || manifest.has(id)) throw invalid();
    const href = item.getAttribute("href") || "";
    // Non-document external resources are ignored. Only archive entries can
    // become text or cover pixels.
    if (/^[a-z]+:|^\//i.test(href)) continue;
    manifest.set(id, {
      path: resolvePath(root, href).path,
      type,
      properties: (item.getAttribute("properties") || "").split(/\s+/),
    });
  }
  const items = [...manifest.values()];
  const nav = items.find((i) => i.properties.includes("nav"));
  const ncx = items.find((i) => i.type === "application/x-dtbncx+xml");
  const labels = new Map<string, Map<string, string>>();
  function label(from: string, href: string | null, title: string | null) {
    if (!href || !title || /^[a-z]+:|^\//i.test(href)) return;
    const { path, fragment } = resolvePath(from, href);
    const map = labels.get(path) ?? new Map<string, string>();
    const name = normalize(title).slice(0, 500);
    if (name && !map.has(fragment)) map.set(fragment, name);
    labels.set(path, map);
  }
  if (nav) {
    const menus = [...xml(nav.path).querySelectorAll("nav")];
    const menu =
      menus.find(
        (n) =>
          n.getAttribute("epub:type") === "toc" ||
          n.getAttribute("role") === "doc-toc",
      ) ?? menus[0];
    for (const a of menu?.querySelectorAll("a") ?? [])
      label(nav.path, a.getAttribute("href"), a.textContent);
  }
  if (ncx && !labels.size) {
    for (const point of xml(ncx.path).querySelectorAll("navPoint")) {
      label(
        ncx.path,
        point.querySelector("content")?.getAttribute("src") ?? null,
        point.querySelector("navLabel")?.textContent ?? null,
      );
    }
  }
  const seen = new Set<string>();
  const sections: { title: string; text: string; passages: string[] }[] = [];
  for (const ref of opf.querySelectorAll("spine itemref")) {
    const item = manifest.get(ref.getAttribute("idref") ?? "");
    if (
      !item ||
      seen.has(item.path) ||
      !["application/xhtml+xml", "text/html"].includes(item.type)
    )
      throw invalid();
    seen.add(item.path);
    if (seen.size > 2000) throw oversized();
    if (item === nav) continue;
    const body = xml(item.path).querySelector("body");
    if (!body) throw invalid();
    const names = labels.get(item.path);
    let title =
      names?.get("") ||
      normalize(body.querySelector("h1,h2")?.textContent).slice(0, 500) ||
      "Section " + (sections.length + 1);
    let parts: string[] = [];
    const flush = () => {
      const content = parts
        .join("")
        .split(/\n+/)
        .map(normalize)
        .filter(Boolean)
        .join("\n\n");
      parts = [];
      if (content)
        sections.push({
          title,
          text: content,
          passages: chapterPassages(content),
        });
      if (sections.length > 2000) throw oversized();
    };
    function visit(node: Node, depth: number) {
      if (depth > 128) throw oversized();
      if (node.nodeType === 3 || node.nodeType === 4) {
        parts.push((node.textContent ?? "").replace(/\s+/g, " "));
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      const target = el.id && names?.get(el.id);
      if (target) {
        flush();
        title = target;
      }
      const block = /^(p|h[1-6]|div|li|br|tr|blockquote|pre|section)$/i.test(
        el.localName,
      );
      if (block) parts.push("\n");
      for (const child of el.childNodes) visit(child, depth + 1);
      if (block) parts.push("\n");
    }
    visit(body, 0);
    flush();
  }
  if (!sections.length) throw invalid();
  let count = 1;
  const chapters = sections.map((s) => {
    const start_page = count + 1;
    count += s.passages.length;
    return { title: s.title, start_page, end_page: count };
  });
  if (count > 100000) throw oversized();
  const art =
    items.find((i) => i.properties.includes("cover-image")) ??
    manifest.get(
      opf
        .querySelector('metadata meta[name="cover"]')
        ?.getAttribute("content") ?? "",
    );
  let cover: Blob | undefined;
  if (
    art &&
    ["image/png", "image/jpeg"].includes(art.type) &&
    Object.hasOwn(files, art.path)
  ) {
    const image = files[art.path]!;
    if (
      (art.type === "image/png" &&
        image[0] === 137 &&
        image[1] === 80 &&
        image[2] === 78 &&
        image[3] === 71) ||
      (art.type === "image/jpeg" &&
        image[0] === 255 &&
        image[1] === 216 &&
        image[2] === 255)
    ) {
      cover = new Blob([image.slice()], { type: art.type });
    }
  }
  return {
    title: meta("title"),
    author: meta("creator"),
    publisher: meta("publisher"),
    cover,
    sections,
    chapters,
    pageCount: count,
  };
}

export async function inspectEpub(file: File, signal?: AbortSignal) {
  if (file.size > 50 * MiB) throw oversized();
  const bytes = await file.arrayBuffer();
  signal?.throwIfAborted();
  const parsed = parsePrivateEpub(new Uint8Array(bytes));
  const { title, author, publisher, chapters, pageCount, cover } = parsed;
  return { title, author, publisher, chapters, pageCount, cover };
}

// Reuse the parsed spine while a reader adjusts typography. The input buffer
// belongs to the open reader, never the in-memory download cache.
const parsedBooks = new WeakMap<Uint8Array, ReturnType<typeof parsePrivateEpub>>();

export async function openPrivateEpub(
  bytes: Uint8Array,
  style: EpubStyle,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const parsed = parsedBooks.get(bytes) ?? parsePrivateEpub(bytes);
  parsedBooks.set(bytes, parsed);
  const { title, author, publisher, sections, cover } = parsed;
  let image: HTMLImageElement | null = null;
  if (cover) {
    const url = URL.createObjectURL(cover);
    try {
      image = new Image();
      image.src = url;
      await image.decode();
    } catch {
      image = null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  signal.throwIfAborted();
  const doc = createXhtmlBookDocument(
    {
      title,
      author,
      publisher,
      subject: "Private edition",
      license: "",
      chapters: [],
    },
    sections,
    image,
    style,
  );
  return { doc, destroy: () => void doc.cleanup() };
}
