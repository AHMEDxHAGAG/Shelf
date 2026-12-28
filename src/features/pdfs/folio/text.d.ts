import type { PDFPageProxy } from "pdfjs-dist";

interface TextLine {
  base: number;
  h: number;
  pitch: number;
  down?: boolean;
  turned?: boolean;
}

export interface TextBox {
  line: TextLine;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface PageWords {
  place: number;
  lines: TextLine[];
}

export function pageWords(
  content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  aspect: number,
): PageWords | null;
export function plain(text: string): string;
export function letterAt(t: PageWords, u: number, v: number, slack?: number): { line: TextLine; i: number } | null;
export function wordAt(t: PageWords, i: number): [number, number] | null;
export function boxes(t: PageWords, start: number, end: number): TextBox[];
export function wordsUnder(t: PageWords, stroke: { pts: number[] }): string;
export function bodyOf(t: PageWords): [number, number];
