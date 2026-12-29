import { createRoot } from "react-dom/client";
import { api, confirmSession, setAccessToken } from "../../src/api/client";
import { validatePdfFile } from "../../src/features/pdfs/api";
import PrivatePdfReaderModal from "../../src/features/pdfs/PrivatePdfReaderModal";
import { epubBytes } from "./epub-data";
import "../../src/styles.css";

const output = document.createElement("pre");
output.id = "browser-result";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(test: () => unknown, message: string) {
  for (let i = 0; i < 120; i++) {
    if (test()) return;
    await pause(100);
  }
  throw Error(message + " " + document.body.innerText.slice(-500));
}
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
try {
  const bytes = epubBytes();
  const file = new File([bytes.slice()], "sample.epub", {
    type: "application/epub+zip",
  });
  const { sha256 } = await validatePdfFile(file);
  const claims = btoa(
    JSON.stringify({ sub: "me", exp: Math.floor(Date.now() / 1000) + 600 }),
  ).replace(/=+$/, "");
  confirmSession("me", setAccessToken("header." + claims + ".signature", "me"));
  let chunks = 0,
    synced = 0;
  Object.assign(api, {
    GET: async (path: string) =>
      path.endsWith("/annotations")
        ? { data: { pdf_id: "file", version: "0", pages: {}, bookmarks: [] } }
        : {},
  });
  const hostFetch = window.fetch;
  window.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (!req.url.includes("/pdf/content")) return hostFetch(input, init);
    if (!req.headers.get("Authorization")) throw Error("Missing authorization");
    const [, start, end] = req.headers
      .get("Range")!
      .match(/bytes=(\d+)-(\d+)/)!;
    chunks++;
    return new Response(bytes.slice(Number(start), Number(end) + 1), {
      status: 206,
      headers: {
        "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
        "X-Shelf-Pdf-Id": "file",
        "Content-Type": "application/epub+zip",
      },
    });
  };
  createRoot(document.querySelector("#root")!).render(
    <PrivatePdfReaderModal
      bookTitle="Garden"
      spaceId="space"
      bookId="book"
      editionId="edition"
      currentUserId="me"
      pdf={{
        id: "file",
        edition_id: "edition",
        original_filename: file.name,
        byte_size: bytes.length,
        page_count: 3,
        printed_page_offset: 0,
        sha256,
        uploaded_by: "me",
        created_at: "2026-12-25T00:00:00Z",
        max_chunk_bytes: 512,
      }}
      onClose={() => {}}
      onSyncPage={(page) => {
        synced = page;
      }}
    />,
  );
  await waitFor(
    () =>
      document.querySelector('[data-testid="pdf-reader-3d-mount"] canvas') &&
      chunks > 1,
    "3D failed",
  );
  button("EPUB outline").click();
  await waitFor(
    () => document.body.textContent?.includes("Opening passage"),
    "Outline not available",
  );
  const first = [...document.querySelectorAll("button")].find((n) =>
    n.textContent?.includes("Opening passage"),
  )!;
  first.click();
  await waitFor(() => synced === 2, "Progress did not sync");
  await pause(450);
  button("Switch to 2D EPUB").click();
  await waitFor(
    () =>
      button("Switch to 3D book") && document.querySelector("canvas.absolute"),
    "Flat mode failed",
  );
  button("Book settings").click();
  await waitFor(
    () => document.querySelector("#folio-preferences"),
    "No book settings",
  );
  const large = [
    ...document.querySelectorAll<HTMLButtonElement>(
      "#folio-preferences button",
    ),
  ].find((b) => b.textContent === "Large")!;
  large.click();
  await waitFor(
    () =>
      large.getAttribute("aria-pressed") === "true" &&
      document.querySelector("canvas.absolute"),
    "Font change failed",
  );
  output.textContent = JSON.stringify({ chunks, synced, flat: true });
} catch (error) {
  output.textContent = JSON.stringify({ error: String(error) });
}
document.body.append(output);
