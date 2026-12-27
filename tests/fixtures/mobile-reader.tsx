import React from "react";
import { bytes } from "./reader-chrome-data";
import { createRoot } from "react-dom/client";
import PrivatePdfReaderModal from "../../src/features/pdfs/PrivatePdfReaderModal";
import "../../src/styles.css";

// Exercise the real chrome and styles without fetching any private user's PDF.
createRoot(document.getElementById("root")!).render(<PrivatePdfReaderModal
  spaceId="fixture-space" bookId="fixture-book" editionId="fixture-edition"
  bookTitle="A long book title that must fit on a narrow phone screen"
  pdf={{ id: "fixture-pdf", edition_id: "fixture-edition", original_filename: "sample.pdf", byte_size: bytes.length, page_count: 10, printed_page_offset: 0, sha256: "a".repeat(64), uploaded_by: "fixture-user", created_at: "2026-12-25T00:00:00Z", max_chunk_bytes: 524288 }}
  onClose={() => {}}
/>);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; };
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
try {
  for (let i = 0; i < 40 && !button("More reader controls"); i += 1) await pause(100);
  await pause(500);
  const header = document.querySelector("header")!;
  const closedHeight = header.getBoundingClientRect().height;
  const closed = [...header.querySelectorAll("button")].filter(visible).map((el) => ({ label: el.getAttribute("aria-label"), width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
  const zoom = document.querySelector<HTMLInputElement>('input[aria-label="Zoom level"]')!.getBoundingClientRect();
  const page = document.querySelector<HTMLInputElement>('input[aria-label="Page slider"]')!.getBoundingClientRect();
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Current page"]')!.getBoundingClientRect();
  const previous = button("Previous").getBoundingClientRect();
  const next = button("Next").getBoundingClientRect();
  const rails = zoom.height > zoom.width && page.height > page.width && zoom.right < innerWidth / 2 &&
    page.left > innerWidth / 2 && field.bottom <= page.top && page.bottom <= previous.top && previous.bottom <= next.top;
  button("More reader controls").click(); await pause(100);
  const expected = ["PDF outline", "Personal bookmarks", "Export annotated PDF", "Book settings"];
  const overflow = expected.map((label) => ({ label, visible: Boolean(button(label) && visible(button(label))) }));
  const openHeight = header.getBoundingClientRect().height;
  parent.postMessage({ rails, viewport: innerWidth, closedHeight, openHeight, closed, overflow, scrollWidth: document.documentElement.scrollWidth }, location.origin);
} catch (error) { parent.postMessage({ error: String(error) }, location.origin); }
