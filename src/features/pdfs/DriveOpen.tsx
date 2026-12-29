import { useEffect, useState } from "react";
import { ApiError, fetchPrivatePdfRange, sessionSignal } from "@/api/client";
import { MAX_PDF_BYTES, getEditionPdf, type EditionPDF } from "./api";

// Only verified files live here. PDF.js can detach its input buffer, so it
// always receives a separate copy. Only Save for offline writes a private copy to disk.
const files = new Map<string, Uint8Array<ArrayBuffer>>();
const budget = 96 * 1024 * 1024;
let owner: AbortSignal | undefined;

function remember(key: string, bytes: Uint8Array<ArrayBuffer>) {
  files.delete(key);
  let total = bytes.length;
  for (const entry of files.values()) total += entry.length;
  for (const [old, entry] of files) {
    if (total <= budget && files.size < 6) break;
    files.delete(old);
    total -= entry.length;
  }
  files.set(key, bytes);
}

const changed =
  "This PDF changed in Drive. Ask the space creator to restore the original.";

export async function verifiedBytes(
  bytes: Uint8Array<ArrayBuffer>,
  pdf: Pick<EditionPDF, "byte_size" | "sha256">,
) {
  if (bytes.length !== pdf.byte_size || bytes.length > MAX_PDF_BYTES)
    throw new Error(changed);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (hex !== pdf.sha256) throw new Error(changed);
  return bytes;
}

type Props = {
  spaceId: string;
  bookId: string;
  pdf: EditionPDF;
  ready(bytes: Uint8Array): void;
};

// The creator already connected this space. Authorization stays on the
// server. Neither Google Picker nor a reader Google session is needed.
export function DriveOpen({ spaceId, bookId, pdf, ready }: Props) {
  const [transferring, setTransferring] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(0);
  const [error, setError] = useState("");
  const { id, edition_id, max_chunk_bytes, byte_size, sha256 } = pdf;

  useEffect(() => {
    const controller = new AbortController();
    const session = sessionSignal();
    if (owner !== session) {
      files.clear();
      owner = session;
      session.addEventListener(
        "abort",
        () => {
          if (session === owner) files.clear();
        },
        { once: true },
      );
    }
    const signal = AbortSignal.any([controller.signal, session]);
    const key = JSON.stringify([
      spaceId,
      bookId,
      edition_id,
      id,
      sha256,
      byte_size,
    ]);
    setTransferring(false);
    setLoaded(0);
    setError("");
    async function open() {
      if (byte_size <= 0 || byte_size > MAX_PDF_BYTES || !(max_chunk_bytes > 0))
        throw new Error(changed);
      const cached = files.get(key);
      if (cached) {
        // A stale modal must not bypass membership or replacement checks.
        const current = await getEditionPdf(
          spaceId,
          bookId,
          edition_id,
          signal,
        );
        signal.throwIfAborted();
        if (
          !current ||
          Boolean(current.drive) !== Boolean(pdf.drive) ||
          current.id !== id ||
          current.sha256 !== sha256 ||
          current.byte_size !== byte_size
        ) {
          files.delete(key);
          throw new Error(
            "This book changed. Close the reader and reopen it from the shelf.",
          );
        }
        remember(key, cached);
        ready(cached.slice());
        return;
      }
      setTransferring(true);
      const bytes = await downloadEdition(
        spaceId,
        bookId,
        pdf,
        signal,
        setLoaded,
      );
      signal.throwIfAborted();
      remember(key, bytes.slice());
      ready(bytes);
    }
    void open().catch((reason: unknown) => {
      if (signal.aborted) return;
      files.delete(key);
      controller.abort();
      if (reason instanceof ApiError) setError(reason.message);
      else if (
        reason instanceof Error &&
        (reason.message === changed ||
          reason.message.startsWith("This book changed."))
      )
        setError(changed);
      else
        setError(
          "The download was interrupted. Check your connection and try again.",
        );
    });
    return () => controller.abort();
  }, [
    spaceId,
    bookId,
    edition_id,
    id,
    byte_size,
    sha256,
    max_chunk_bytes,
    ready,
    attempt,
    pdf.drive,
  ]);

  const percent = Math.floor((100 * loaded) / byte_size);
  const mb = (n: number) => (n / 1048576).toFixed(1);
  return (
    <div className="w-72 max-w-[80%] space-y-3 text-center text-[#f6ead4]">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button
            type="button"
            className="rounded-lg border border-current px-4 py-2 hover:bg-white/10"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </>
      ) : !transferring ? (
        <p role="status">Opening book…</p>
      ) : (
        <>
          <p role="status">
            {loaded === byte_size
              ? "Checking book…"
              : pdf.drive
                ? "Downloading from Google Drive…"
                : "Downloading private book…"}
          </p>
          <progress
            className="block h-1.5 w-full accent-[#ebca90]"
            aria-label="PDF download"
            max={byte_size}
            value={loaded || undefined}
          />
          <div className="flex justify-between text-xs tabular-nums text-[#e2d5bf]">
            <span>
              {mb(loaded)} of {mb(byte_size)} MB
            </span>
            <span>{percent}%</span>
          </div>
        </>
      )}
    </div>
  );
}

export async function downloadEdition(
  spaceId: string,
  bookId: string,
  pdf: EditionPDF,
  signal: AbortSignal,
  onProgress?: (n: number) => void,
) {
  const { id, edition_id, byte_size, sha256, max_chunk_bytes } = pdf;
  if (byte_size <= 0 || byte_size > MAX_PDF_BYTES || !(max_chunk_bytes > 0))
    throw new Error(changed);
  const bytes = new Uint8Array(byte_size);
  const limit = Math.min(max_chunk_bytes, 2 * 1024 * 1024);
  let next = 0;
  let received = 0;
  async function worker() {
    while (next < byte_size) {
      signal.throwIfAborted();
      const start = next;
      const end = Math.min(byte_size, start + limit) - 1;
      next = end + 1;
      const chunk = await fetchPrivatePdfRange({
        spaceId,
        bookId,
        editionId: edition_id,
        pdfId: id,
        start,
        end,
        expectedTotalSize: byte_size,
        signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
      });
      signal.throwIfAborted();
      if (
        chunk.start !== start ||
        chunk.end !== end ||
        chunk.data.length !== end - start + 1
      )
        throw new Error("The download was interrupted. Please retry.");
      bytes.set(chunk.data, start);
      received += chunk.data.length;
      onProgress?.(received);
    }
  }
  await Promise.all([worker(), worker()]);
  await verifiedBytes(bytes, { byte_size, sha256 });
  return bytes;
}
