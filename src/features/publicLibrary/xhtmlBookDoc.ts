import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { PublicEdition } from "./schema";

type TypesetEdition = Pick<PublicEdition, "subject" | "title" | "author" | "publisher" | "license" | "chapters" | "pages">;

// Classic octavo book proportions (aspect = 0.68) matching Folio's hardcover geometry.
export const VIRTUAL_PAGE_WIDTH = 612;
export const VIRTUAL_PAGE_HEIGHT = 900;
export const VIRTUAL_PAGE_ASPECT = VIRTUAL_PAGE_WIDTH / VIRTUAL_PAGE_HEIGHT;

const MARGIN_X = 68;
const MARGIN_TOP = 92;
const MARGIN_BOTTOM = 84;
const CONTENT_WIDTH = VIRTUAL_PAGE_WIDTH - MARGIN_X * 2;
const BODY_FONT_SIZE = 21;
const BODY_LINE_HEIGHT = 33;
const PARA_GAP = 14;
const FONT_SERIF = 'Georgia, "Newsreader", "Times New Roman", serif';
const FONT_SANS =
  '"Plus Jakarta Sans", Inter, -apple-system, BlinkMacSystemFont, sans-serif';

export interface EpubStyle {
  size: number;
  margin: number;
  sans: boolean;
  rtl: boolean;
}

interface TypesetLine {
  text: string;
  y: number;
  kind: "heading" | "body";
  indent: number;
}

interface TypesetPage {
  kind: "frontispiece" | "body";
  lines: TypesetLine[];
  passage?: string;
  heading?: string;
  size?: number;
}

function measureTextWidth(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  fontSize: number,
): number {
  if (ctx) {
    return ctx.measureText(text).width;
  }
  return text.length * fontSize * 0.52;
}

function wrapParagraph(
  ctx: CanvasRenderingContext2D | null,
  paragraph: string,
  maxWidth: number,
  fontSize: number,
  firstLineIndent: number,
): string[] {
  const words = paragraph.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  let lineLimit = maxWidth - firstLineIndent;

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextWidth(ctx, candidate, fontSize) <= lineLimit || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      lineLimit = maxWidth;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function paginateChapterText(
  text: string,
  chapterLabel: string,
): TypesetPage[] {
  const measureCanvas =
    typeof document !== "undefined" ? document.createElement("canvas") : null;
  const ctx = measureCanvas?.getContext("2d") ?? null;

  const pages: TypesetPage[] = [{ kind: "frontispiece", lines: [] }];

  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  let currentLines: TypesetLine[] = [];
  let y = MARGIN_TOP + 12;
  const maxY = VIRTUAL_PAGE_HEIGHT - MARGIN_BOTTOM;

  const flushPage = () => {
    pages.push({ kind: "body", lines: currentLines });
    currentLines = [];
    y = MARGIN_TOP + 8;
  };

  // Start the chapter cleanly with a classic chapter heading on page 2.
  if (ctx) ctx.font = `700 28px ${FONT_SERIF}`;
  const headingLines = wrapParagraph(ctx, chapterLabel, CONTENT_WIDTH, 28, 0);
  for (const hLine of headingLines) {
    currentLines.push({ text: hLine, y, kind: "heading", indent: 0 });
    y += 38;
  }
  y += 22;

  if (ctx) ctx.font = `400 ${BODY_FONT_SIZE}px ${FONT_SERIF}`;

  paragraphs.forEach((paragraph, pIdx) => {
    const isShortHeading =
      pIdx === 0 &&
      paragraph.length <= 64 &&
      !paragraph.includes(".") &&
      paragraph.toLowerCase() === chapterLabel.toLowerCase();
    if (isShortHeading) return;

    const firstIndent = pIdx === 0 ? 0 : 28;
    const wrapped = wrapParagraph(
      ctx,
      paragraph,
      CONTENT_WIDTH,
      BODY_FONT_SIZE,
      firstIndent,
    );
    wrapped.forEach((line, lineIdx) => {
      if (y + BODY_LINE_HEIGHT > maxY) {
        flushPage();
      }
      currentLines.push({
        text: line,
        y,
        kind: "body",
        indent: lineIdx === 0 ? firstIndent : 0,
      });
      y += BODY_LINE_HEIGHT;
    });
    y += PARA_GAP;
  });

  if (currentLines.length > 0 || pages.length === 1) {
    pages.push({ kind: "body", lines: currentLines });
  }

  return pages;
}

function paintFrontispiece(
  ctx: CanvasRenderingContext2D,
  edition: TypesetEdition,
  chapterLabel: string,
  coverImage: HTMLImageElement | null,
) {
  const cx = VIRTUAL_PAGE_WIDTH * 0.5;

  // Classic warm editorial border framing the title leaf.
  ctx.strokeStyle = "rgba(138, 106, 56, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(46, 48, VIRTUAL_PAGE_WIDTH - 92, VIRTUAL_PAGE_HEIGHT - 96);
  ctx.strokeStyle = "rgba(138, 106, 56, 0.22)";
  ctx.lineWidth = 1;
  ctx.strokeRect(54, 56, VIRTUAL_PAGE_WIDTH - 108, VIRTUAL_PAGE_HEIGHT - 112);

  // Subject eyebrow.
  ctx.fillStyle = "#7a5b2c";
  ctx.font = `700 13px ${FONT_SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(edition.subject.toUpperCase(), cx, 106);

  // Book title.
  ctx.fillStyle = "#1b1511";
  ctx.font = `700 36px ${FONT_SERIF}`;
  const titleLines = wrapParagraph(
    ctx,
    edition.title,
    VIRTUAL_PAGE_WIDTH - 160,
    36,
    0,
  );
  let y = 166;
  for (const line of titleLines.slice(0, 4)) {
    ctx.fillText(line, cx, y);
    y += 46;
  }

  // Brass ornament rule.
  y += 12;
  ctx.fillStyle = "#b08a42";
  ctx.fillRect(cx - 48, y, 96, 2);
  y += 32;

  // Author.
  ctx.fillStyle = "#4b3e33";
  ctx.font = `italic 20px ${FONT_SERIF}`;
  const authorLines = wrapParagraph(
    ctx,
    edition.author,
    VIRTUAL_PAGE_WIDTH - 170,
    20,
    0,
  );
  for (const line of authorLines.slice(0, 2)) {
    ctx.fillText(line, cx, y);
    y += 28;
  }

  // Optional verified cover artwork plate centered in the lower middle.
  if (
    coverImage &&
    coverImage.naturalWidth > 0 &&
    coverImage.naturalHeight > 0
  ) {
    const plateH = 260;
    const ratio = coverImage.naturalWidth / coverImage.naturalHeight;
    const plateW = Math.min(230, plateH * ratio);
    const drawH = plateW / ratio;
    const px = cx - plateW * 0.5;
    const py = Math.max(y + 24, 415);
    ctx.save();
    ctx.shadowColor = "rgba(25, 18, 12, 0.22)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    ctx.drawImage(coverImage, px, py, plateW, drawH);
    ctx.restore();
    ctx.strokeStyle = "rgba(138, 106, 56, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px, py, plateW, drawH);
  } else {
    ctx.fillStyle = "#6e5c4c";
    ctx.font = `600 16px ${FONT_SERIF}`;
    ctx.fillText(chapterLabel, cx, Math.max(y + 84, 480));
  }

  // Attribution footer.
  ctx.fillStyle = "#68594b";
  ctx.font = `500 12px ${FONT_SANS}`;
  if (edition.publisher) {
    ctx.fillText(edition.publisher, cx, VIRTUAL_PAGE_HEIGHT - 122);
  }
  ctx.font = `400 11px ${FONT_SANS}`;
  const licenseLines = wrapParagraph(
    ctx,
    edition.license,
    VIRTUAL_PAGE_WIDTH - 150,
    11,
    0,
  );
  licenseLines.slice(0, 2).forEach((line, i) => {
    ctx.fillText(line, cx, VIRTUAL_PAGE_HEIGHT - 98 + i * 16);
  });
}

// Reflow a single anchored passage lazily. A dense passage may need slightly
// smaller lettering to fit, without moving following pages or private marks.
function layoutPassage(page: TypesetPage, style: EpubStyle) {
  if (page.passage === undefined || page.size) return;
  const ctx = document.createElement("canvas").getContext("2d");
  const width = VIRTUAL_PAGE_WIDTH - 2 * style.margin;
  for (let size = style.size; size >= 10; size--) {
    const lines: TypesetLine[] = [];
    let y = MARGIN_TOP;
    if (page.heading) {
      lines.push({ text: page.heading, kind: "heading", y, indent: 0 });
      y += 48;
    }
    if (ctx) ctx.font = `400 ${size}px ${style.sans ? FONT_SANS : FONT_SERIF}`;
    for (const paragraph of page.passage.split(/\n+/)) {
      for (const line of wrapParagraph(ctx, paragraph, width, size, 0)) {
        // Split long URLs and scripts that do not use spaces.
        let run = "";
        for (const c of line) {
          if (run && measureTextWidth(ctx, run + c, size) > width) {
            lines.push({ text: run, kind: "body", y, indent: 0 });
            y += size * 1.48;
            run = "";
          }
          run += c;
        }
        if (run) {
          lines.push({ text: run, kind: "body", y, indent: 0 });
          y += size * 1.48;
        }
      }
      y += 10;
    }
    if (y <= VIRTUAL_PAGE_HEIGHT - MARGIN_BOTTOM || size === 10) {
      page.lines = lines;
      page.size = size;
      return;
    }
  }
}

function paintBodyPage(
  ctx: CanvasRenderingContext2D,
  edition: TypesetEdition,
  chapterLabel: string,
  pageNumber: number,
  pageData: TypesetPage,
  style?: EpubStyle,
) {
  // Crisp running header (title on verso / even, chapter on recto / odd).
  ctx.fillStyle = "#7b6c5c";
  ctx.font = `500 12px ${FONT_SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const running = pageNumber % 2 === 0 ? edition.title : chapterLabel;
  const trimmedRunning =
    running.length > 48 ? `${running.slice(0, 47)}…` : running;
  ctx.fillText(trimmedRunning.toUpperCase(), VIRTUAL_PAGE_WIDTH * 0.5, 48);

  ctx.strokeStyle = "rgba(120, 100, 78, 0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, 66);
  ctx.lineTo(VIRTUAL_PAGE_WIDTH - MARGIN_X, 66);
  ctx.stroke();

  // Body lines.
  const margin = style?.margin ?? MARGIN_X;
  ctx.direction = style?.rtl ? "rtl" : "ltr";
  ctx.textAlign = style?.rtl ? "right" : "left";
  ctx.textBaseline = "top";
  for (const line of pageData.lines) {
    if (line.kind === "heading") {
      ctx.fillStyle = "#19130f";
      ctx.font = `700 28px ${FONT_SERIF}`;
    } else {
      ctx.fillStyle = "#1f1915";
      ctx.font = `400 ${pageData.size ?? BODY_FONT_SIZE}px ${style?.sans ? FONT_SANS : FONT_SERIF}`;
    }
    const x = margin + line.indent;
    ctx.fillText(line.text, style?.rtl ? VIRTUAL_PAGE_WIDTH - x : x, line.y, VIRTUAL_PAGE_WIDTH - 2 * margin);
  }

  // Page folio number at the bottom.
  ctx.fillStyle = "#6c5d4e";
  ctx.font = `500 13px ${FONT_SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    String(pageNumber),
    VIRTUAL_PAGE_WIDTH * 0.5,
    VIRTUAL_PAGE_HEIGHT - 44,
  );
}

/**
 * Wraps a streamed Standard Ebooks chapter's plain text into a PDFDocumentProxy-compatible
 * virtual book document so Shelf's real 3D FolioBookView renders and turns its pages natively.
 */
export function createXhtmlBookDocument(
  edition: TypesetEdition,
  sections: { title: string; text: string; passages?: string[] }[],
  coverImage: HTMLImageElement | null = null,
  style?: EpubStyle,
): PDFDocumentProxy {
  const pages: TypesetPage[] = [{ kind: "frontispiece", lines: [] }];
  const labels = [edition.title];
  edition.chapters = sections.map(({ title, text, passages }) => {
    const page = pages.length + 1;
    const body: TypesetPage[] = style && passages
      ? passages.map((passage, i) => ({kind:"body", lines:[], passage, heading:i===0 ? title : undefined}))
      : paginateChapterText(text, title).slice(1);
    for (const item of body) {
      pages.push(item);
      labels.push(title);
    }
    return { title, page };
  });
  edition.pages = pages.length;
  const numPages = pages.length;

  const doc = {
    numPages,
    async cleanup() {},
    async getOutline() {
      return edition.chapters.flatMap((c) =>
        typeof c.page === "number" && c.page >= 1
          ? [{ title: c.title, dest: [c.page - 1] }]
          : [],
      );
    },
    async getPage(pageNumber: number): Promise<PDFPageProxy> {
      const idx = Math.max(0, Math.min(numPages - 1, pageNumber - 1));
      const pageData = pages[idx]!;
      const chapterLabel = labels[idx]!;
      if(style) layoutPassage(pageData,style);
      const page = {
        async getTextContent() {
          const ctx = document.createElement("canvas").getContext("2d");
          return {
            styles: {
              serif: { ascent: 0.8, descent: -0.2, fontFamily: style?.sans ? FONT_SANS : FONT_SERIF },
            },
            items: pageData.lines.map((line) => {
              const size = line.kind === "heading" ? 28 : pageData.size ?? BODY_FONT_SIZE;
              if (ctx)
                ctx.font =
                  (line.kind === "heading" ? "700 " : "400 ") +
                  size +
                  "px " +
                  (style?.sans && line.kind !== "heading" ? FONT_SANS : FONT_SERIF);
              const margin = style?.margin ?? MARGIN_X;
              const width = Math.min(VIRTUAL_PAGE_WIDTH - 2*margin, measureTextWidth(ctx, line.text, size));
              return {
                str: line.text,
                dir: style?.rtl ? "rtl" : "ltr",
                fontName: "serif",
                hasEOL: true,
                height: size,
                width,
                transform: [
                  size,
                  0,
                  0,
                  size,
                  style?.rtl ? VIRTUAL_PAGE_WIDTH - margin - width : margin + line.indent,
                  VIRTUAL_PAGE_HEIGHT - line.y,
                ],
              };
            }),
          };
        },
        pageNumber,
        getViewport({ scale }: { scale: number }) {
          return {
            transform: [scale, 0, 0, -scale, 0, VIRTUAL_PAGE_HEIGHT * scale],
            userUnit: 1,
            width: VIRTUAL_PAGE_WIDTH * scale,
            height: VIRTUAL_PAGE_HEIGHT * scale,
            scale,
          };
        },
        render({
          canvas,
          viewport,
          transform,
        }: {
          canvas: HTMLCanvasElement;
          viewport: { scale: number };
          transform?: number[];
        }) {
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.save();
            // Crisp ivory book paper base (Folio's shader applies paper fiber, shade & warm lamp lighting).
            ctx.fillStyle = "#faf6ee";
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            if (transform && transform.length === 6) {
              ctx.setTransform(
                transform[0]! * viewport.scale,
                transform[1]! * viewport.scale,
                transform[2]! * viewport.scale,
                transform[3]! * viewport.scale,
                transform[4]!,
                transform[5]!,
              );
            } else {
              ctx.scale(viewport.scale, viewport.scale);
            }

            if (pageData.kind === "frontispiece") {
              paintFrontispiece(ctx, edition, chapterLabel, coverImage);
            } else {
              paintBodyPage(ctx, edition, chapterLabel, pageNumber, pageData, style);
            }
            ctx.restore();
          }
          return {
            promise: Promise.resolve(),
            cancel() {},
          };
        },
        cleanup() {},
      };
      return page as unknown as PDFPageProxy;
    },
    destroy() {
      return Promise.resolve();
    },
  };

  return doc as unknown as PDFDocumentProxy;
}
