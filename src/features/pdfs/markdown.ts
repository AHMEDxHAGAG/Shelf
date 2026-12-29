import type { PDFDocumentProxy } from "pdfjs-dist";
import type { components } from "@/api/generated/schema";
import { api, sessionSignal } from "@/api/client";
import {
  getEditionPdf,
  getEditionPdfAnnotations,
  PDFJS_DOCUMENT_OPTIONS,
  type Edition,
  type EditionPDF,
} from "./api";
import type { AnnotationDocumentState } from "./annotations";
import { highlightText } from "./textHighlights";
import { PUBLIC_SPACE } from "@/router/publicSpace";

export type ExportInput = {
  spaceId: string;
  bookId: string;
  title: string;
  author?: string;
  edition: Edition;
  user: string;
  status?: string;
  marks?: AnnotationDocumentState;
  doc?: PDFDocumentProxy | null;
  skipPdf?: boolean;
};
type Note = components["schemas"]["ReadingNote"];
const escapeText = (value: string) =>
  value.replace(/[\\`*_\[\]<>#~|]/g, "\\$&").replace(/\r?\n/g, "\n  ");

export async function markdown(
  input: ExportInput,
  notes: Note[],
  rating: number | null,
  signal: AbortSignal,
) {
  const { title, author, edition, status, user, marks, doc } = input;
  const meta = {
    title,
    author: author ?? "",
    edition: edition.label,
    isbn: edition.isbn13,
    status: status ?? "untracked",
    rating,
    exported: new Date().toISOString(),
  };
  const lines = [
    "---",
    ...Object.entries(meta).map(([key, v]) => key + ": " + JSON.stringify(v)),
    "---",
    "",
    "# " + escapeText(title),
  ];
  const pages = new Map<number, string[]>();
  function add(page: number, v: string) {
    const list = pages.get(page) ?? [];
    list.push(v);
    pages.set(page, list);
  }
  const chapters = [...edition.chapters].sort(
    (a, b) => a.position - b.position,
  );
  for (const n of notes) {
    if (n.user_id !== user || (n.edition_id && n.edition_id !== edition.id))
      continue;
    const chapter = chapters.find((c) => c.id === n.chapter_id);
    add(
      n.page_number ?? chapter?.start_page ?? 0,
      (chapter && !chapter.start_page
        ? "**" + escapeText(chapter.title) + "**\n\n"
        : "") +
        (n.quote
          ? "> " + escapeText(n.quote).replaceAll("\n", "\n> ") + "\n\n"
          : "") +
        escapeText(n.body),
    );
  }
  for (const b of marks?.bookmarks ?? [])
    add(b.page, "- **Bookmark** " + escapeText(b.label ?? ""));
  for (const [page, list] of Object.entries(marks?.pages ?? {})) {
    const groups = new Map<string, typeof list>();
    for (const stroke of list) {
      if (stroke.note) add(+page, "- **Label** " + escapeText(stroke.note));
      if (stroke.tool !== "highlighter") continue;
      const key = stroke.group ?? stroke.id;
      const group = groups.get(key) ?? [];
      group.push(stroke);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      signal.throwIfAborted();
      const quote = doc ? await highlightText(doc, { [page]: group }) : "";
      add(
        +page,
        "> " +
          escapeText(quote || "Highlight without selectable text").replaceAll(
            "\n",
            "\n> ",
          ) +
          "\n>\n> `" +
          group[0]!.color +
          "`",
      );
    }
  }
  for (const [page, body] of [...pages].sort(([a], [b]) => a - b)) {
    const chapter = chapters
      .filter(
        (c) =>
          c.start_page &&
          c.start_page <= page &&
          (!c.end_page || c.end_page >= page),
      )
      .at(-1);
    lines.push(
      "",
      "## " +
        (page
          ? (chapter ? escapeText(chapter.title) + " · " : "") + "Page " + page
          : "Book notes"),
      "",
      body.join("\n\n"),
    );
  }
  return lines.join("\n") + "\n";
}

async function loadDocument(
  input: ExportInput,
  pdf: EditionPDF,
  signal: AbortSignal,
) {
  if (input.spaceId === PUBLIC_SPACE)
    return (await import("../publicLibrary/stream")).openPublicDocument(
      input.bookId,
      signal,
    );
  const bytes = await (
    await import("./DriveOpen")
  ).downloadEdition(input.spaceId, input.bookId, pdf, signal);
  if (/\.epub$/i.test(pdf.original_filename)) {
    return (await import("./privateEpub")).openPrivateEpub(
      bytes,
      { size: 21, sans: false, margin: 74, rtl: false },
      signal,
    );
  }
  const { pdfjsLib } = await import("./pdfRuntime");
  const task = pdfjsLib.getDocument({ ...PDFJS_DOCUMENT_OPTIONS, data: bytes });
  try {
    return { doc: await task.promise, destroy: () => task.destroy() };
  } catch (err) {
    await task.destroy();
    throw err;
  }
}

export async function downloadMarkdown(
  input: ExportInput,
  cancel: AbortSignal,
) {
  const signal = AbortSignal.any([cancel, sessionSignal()]);
  const { spaceId, bookId, edition, user } = input;
  const options = { params: { path: { spaceId, bookId } }, signal };
  const [{ data: discussion }, { data: reviews }] = await Promise.all([
    api.GET("/spaces/{spaceId}/books/{bookId}/discussions", options),
    api.GET("/spaces/{spaceId}/books/{bookId}/reviews", options),
  ]);
  if (!discussion || !reviews) throw new Error("Cannot read notes");
  const pdf =
    input.marks || input.skipPdf
      ? null
      : await getEditionPdf(spaceId, bookId, edition.id, signal);
  const marks = pdf
    ? await getEditionPdfAnnotations(
        spaceId,
        bookId,
        edition.id,
        pdf.id,
        signal,
      )
    : input.marks;
  const opened =
    pdf &&
    Object.values(marks?.pages ?? {}).some((list) =>
      list.some((s) => s.tool === "highlighter"),
    )
      ? await loadDocument(input, pdf, signal)
      : null;
  try {
    const text = await markdown(
      { ...input, marks, doc: opened?.doc ?? input.doc },
      discussion.notes,
      reviews.mine?.user_id === user ? reviews.mine.rating : null,
      signal,
    );
    signal.throwIfAborted();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([text], { type: "text/markdown;charset=utf-8" }),
    );
    link.download =
      input.title.replace(/[^\p{L}\p{N} -]+/gu, "_").slice(0, 100) + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } finally {
    await opened?.destroy();
  }
}
