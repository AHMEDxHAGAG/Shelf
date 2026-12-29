import React from "react";
import { api, confirmSession, setAccessToken } from "../../src/api/client";
import { StudyScope } from "../../src/features/study/StudyScope";
import { ReaderDeskContext, type ReaderDesk } from "../../src/features/library/deskTransition";
import { useRoomAudio } from "../../src/features/library/roomAudio";
import type { RoomPresenceValue } from "../../src/features/library/useRoomPresence";
import { bytes } from "./reader-chrome-data";
import { createRoot } from "react-dom/client";
import PrivatePdfReaderModal from "../../src/features/pdfs/PrivatePdfReaderModal";
import "../../src/styles.css";

// Exercise the real chrome and styles without fetching any private user's PDF.
const claims = btoa(JSON.stringify({ sub: "me", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "");
confirmSession("me", setAccessToken("header." + claims + ".signature", "me"));
Object.assign(api, {
  GET: async (path: string) => {
    if (path.endsWith("/whiteboard")) return { data: { revision: "0", elements: [] } };
    if (path.endsWith("/annotations")) return { data: { pdf_id: "fixture-pdf", version: "0", pages: {}, bookmarks: [] } };
    if (path === "/study/active") return { data: { session: null, share_study_time: false } };
    if (path === "/study/sessions") return { data: { sessions: [] } };
    return {};
  },
});

function Fixture() {
  const audio = useRoomAudio({ status: "unavailable", roster: [] } as unknown as RoomPresenceValue, "me", "fixture", false);
  const desk = {
    audio: { ...audio, voiceId: "local", connected: 1 },
    userId: "me", roster: [{ user_id: "reader", pose: { voice: "peer", mic: true } }],
    members: { reader: { profile: { display_name: "Nadia" } } },
    books: [
      { id: "fixture-book", title: "SRS_Lectures", author: "Course notes", cover: null, readers: [] },
      { id: "next", title: "The Dispossessed", author: "Ursula K. Le Guin", cover: null, readers: [{ user_id: "me", current_page: 31 }] },
      { id: "third", title: "Dune", author: "Frank Herbert", cover: null, readers: [] },
    ],
    switchBook: (id: string) => { document.body.dataset.picked = id; },
  } as unknown as ReaderDesk;
  return <ReaderDeskContext.Provider value={desk}>
    <StudyScope spaceId="fixture-space" userId="me" books={[]} studying={0} openBook={() => {}}>
    <PrivatePdfReaderModal currentUserId="me"
  spaceId="fixture-space" bookId="fixture-book" editionId="fixture-edition"
  bookTitle="A long book title that must fit on a narrow phone screen"
  pdf={{ id: "fixture-pdf", edition_id: "fixture-edition", original_filename: "sample.pdf", byte_size: bytes.length, page_count: 10, printed_page_offset: 0, sha256: "a".repeat(64), uploaded_by: "fixture-user", created_at: "2026-12-25T00:00:00Z", max_chunk_bytes: 524288 }}
  onClose={() => {}}
/></StudyScope></ReaderDeskContext.Provider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);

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
  const popupFits = () => {
    const rect = document.querySelector("dialog[open]")!.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.height > 0 && rect.bottom <= innerHeight;
  };
  button("Room audio").click(); await pause(60);
  const audioFits = popupFits() && !!document.querySelector('input[aria-label="Nadia volume"]');
  button("Close room audio").click(); await pause(60);
  button("Switch book").click(); await pause(60);
  const shelfFits = popupFits() && document.activeElement?.getAttribute("aria-label") === "Search shelf books";
  button("Close switch book").click(); await pause(60);
  button("Study timer, goals and leaderboard").click();
  for (let i = 0; i < 80 && !button("Close study"); i++) await pause(50);
  const studyFits = popupFits();
  button("Close study").click(); await pause(60);
  button("More reader controls").click(); await pause(100);
  const expected = ["Private notes", "PDF outline", "Personal bookmarks", "Export annotated PDF", "Book settings"];
  const overflow = expected.map((label) => ({ label, visible: Boolean(button(label) && visible(button(label))) }));
  const openHeight = header.getBoundingClientRect().height;
  button("Book settings").click(); await pause(100);
  const menu = document.querySelector<HTMLElement>('[aria-label="Book preferences"]')!;
  const rect = menu.getBoundingClientRect();
  const pills = [...menu.querySelectorAll<HTMLButtonElement>("fieldset button")];
  const preferencesFit = rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
    menu.scrollWidth === menu.clientWidth && pills.length === 8 && pills.every(pill => {
      const box = pill.getBoundingClientRect();
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return box.width >= 44 && box.height >= 44 && box.bottom <= rect.bottom && pill.contains(target);
    });
  const balanced = pills.find(pill => pill.textContent === "Balanced")!;
  const dark = pills.find(pill => pill.textContent === "Dark paper")!;
  balanced.click(); dark.click(); await pause(60);
  const selected = [balanced, dark].every(pill => pill.getAttribute("aria-pressed") === "true");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await pause(60);
  const focusReturned = document.activeElement === button("More reader controls");
  button("More reader controls").click(); await pause(60);
  button("Private notes").click();
  for (let i = 0; i < 80 && !button("Close private notes"); i++) await pause(50);
  const board = document.querySelector('[role="dialog"][aria-label="Private notes"]')!.getBoundingClientRect();
  const notesFit = board.width === innerWidth && board.top >= closedHeight && board.bottom <= innerHeight;
  button("Close private notes").click();
  await pause(60);
  button("Switch book").click(); await pause(60);
  document.querySelector<HTMLButtonElement>(".desk-results button:not(:disabled)")!.click();
  for (let i=0; i<60 && !document.body.dataset.picked; i++) await pause(50);
  parent.postMessage({ picked: document.body.dataset.picked, preferencesFit, selected, focusReturned, notesFit, studyFits, audioFits, shelfFits, rails, viewport: innerWidth, closedHeight, openHeight, closed, overflow, scrollWidth: document.documentElement.scrollWidth }, location.origin);
} catch (error) { parent.postMessage({ error: String(error) }, location.origin); }
