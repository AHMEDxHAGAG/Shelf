import { edition, type PublicEdition } from "./libraryCatalog";
import { createXhtmlBookDocument } from "./xhtmlBookDoc";
import { openPdfDocument } from "./ranges";
import { pdfjsLib } from "../pdfs/pdfRuntime";
import { PDFJS_DOCUMENT_OPTIONS } from "../pdfs/api";

function external(raw: string, signal: AbortSignal) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password)
    throw Error("Invalid publisher link");
  return fetch(url, {
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  }).then((res) => {
    if (!res.ok) throw Error("The publisher could not serve this edition.");
    return res;
  });
}
function xml(source: string) {
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror"))
    throw Error("Invalid publisher document.");
  return doc;
}
function section(source: string, title: string) {
  const doc = xml(source);
  doc
    .querySelectorAll("script,style,iframe,object,svg")
    .forEach((n) => n.remove());
  const nodes = doc.querySelectorAll(
    "body p,body h1,body h2,body h3,body pre,body li:not(:has(p)),body tr",
  );
  const text =
    Array.from(nodes, (n) => n.textContent?.trim())
      .filter(Boolean)
      .join("\n\n") ||
    doc.querySelector("body")?.textContent?.trim() ||
    "";
  return { title, text };
}
async function epub(book: PublicEdition, signal: AbortSignal) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const bytes = await (await external(book.streamUrl, signal)).arrayBuffer();
  let total = 0;
  const files = unzipSync(new Uint8Array(bytes), {
    filter: (file) => {
      if (!/\.(xml|opf|x?html?)$/i.test(file.name)) return false;
      total += file.originalSize;
      if (total > 32 * 1024 * 1024)
        throw Error("EPUB text exceeds the reading limit");
      return true;
    },
  });
  const read = (name: string) => {
    if (!Object.hasOwn(files, name)) throw Error("Missing EPUB chapter");
    return strFromU8(files[name]!);
  };
  const root = xml(read("META-INF/container.xml"))
    .querySelector("rootfile")
    ?.getAttribute("full-path");
  if (!root) throw Error("Invalid EPUB package.");
  const opf = xml(read(root));
  const manifest = new Map(
    [...opf.querySelectorAll("manifest item")].map((node) => [
      node.id,
      node.getAttribute("href"),
    ]),
  );
  return [...opf.querySelectorAll("spine itemref")].map((node, i) => {
    const href = manifest.get(node.getAttribute("idref") ?? "");
    if (!href) throw Error("Invalid EPUB reading order.");
    const path = decodeURIComponent(
      new URL(href, "https://epub.invalid/" + root).pathname.slice(1),
    );
    const source = read(path);
    return section(
      source,
      xml(source).querySelector("title")?.textContent ||
        book.chapters[i]?.title ||
        "Section " + (i + 1),
    );
  });
}
export async function openPublicDocument(id: string, signal: AbortSignal) {
  const b = await edition(id);
  signal.throwIfAborted();
  if (b.format === "pdf") {
    if (b.size) return openPdfDocument(b.streamUrl, b.size, signal);
    const task = pdfjsLib.getDocument({
      ...PDFJS_DOCUMENT_OPTIONS,
      url: b.streamUrl,
      withCredentials: false,
      rangeChunkSize: 262144,
    });
    const destroy = () => void task.destroy();
    signal.addEventListener("abort", destroy, { once: true });
    return { doc: await task.promise, destroy };
  }
  const sections = await (async () => {
    if (b.format === "epub") return epub(b, signal);
    const list = b.chapters.some((c) => c.url || c.file)
      ? b.chapters
      : [b.chapters[0]!];
    const output: Array<{ title: string; text: string }> = [];
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(6, list.length) }, async () => {
        while (cursor < list.length) {
          const index = cursor++;
          const c = list[index]!;
          const src = new URL(c.url ?? c.file ?? b.streamUrl, b.streamUrl);
          const text = await (await external(src.href, signal)).text();
          output[index] = section(text, c.title);
        }
      }),
    );
    return output;
  })();
  signal.throwIfAborted();
  const rendered = { ...b };
  const doc = createXhtmlBookDocument(rendered, sections);
  // Keep source chapter links available for subsequent opens.
  b.pages = doc.numPages;
  b.chapters = rendered.chapters.map((c, i) => ({ ...b.chapters[i], ...c }));
  window.dispatchEvent(new CustomEvent("library-pagination", { detail: id }));
  return { doc, destroy: () => void doc.cleanup() };
}
