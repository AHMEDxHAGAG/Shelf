import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/auth";
import { isCurrentSubject, sessionSignal } from "@/api/client";
import { getEditionPdf, getEditionPdfAnnotations, savePdfPosition } from "./api";
import { watchReaderDrafts } from "./readerSync";
import { draftSlot, hasDraftStorage, lostAccess } from "./readerDrafts";
import {
  downloads,
  offlineBytes,
  removeDownloads,
  saveOffline,
  updateOffline,
  watchDownloads,
  type OfflineBook,
} from "./offline";
import { useOnlineStatus } from "@/ui/OfflineBanner";

const Reader = lazy(() => import("./PrivatePdfReaderModal"));
const size = (bytes: number) =>
  bytes < 1048576
    ? Math.ceil(bytes / 1024) + " KB"
    : (bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " MB";
type Props = Pick<OfflineBook, "userId" | "bookId" | "spaceId" | "title" | "pdf">;
function same(a: Props, b: Props) {
  return a.userId === b.userId && a.spaceId === b.spaceId && a.bookId === b.bookId && a.pdf.id === b.pdf.id;
}

// The shell can be ready before the reader, worker, fonts and board editor.
// Don't mark a private book available until the worker confirms all of them.
async function prepareOfflineReader(signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  const { port1, port2 } = new MessageChannel();
  try {
    await new Promise<void>((resolve, reject) => {
      deadline.throwIfAborted();
      deadline.onabort = () => reject(deadline.reason);
      port1.onmessage = event => event.data === true ? resolve() : reject();
      navigator.serviceWorker.ready.then(registration => {
        deadline.throwIfAborted();
        // An older active worker may still serve the previous release.
        // Prepare the version that will own the next offline launch.
        const worker = registration.installing ?? registration.waiting ?? registration.active;
        if (!worker) throw new Error("Offline worker unavailable");
        const send = () => {
          if (worker.state === "installing") return;
          worker.removeEventListener("statechange", send);
          if (worker.state === "redundant") return reject();
          worker.postMessage("prepare-reader", [port2]);
        };
        worker.addEventListener("statechange", send, { signal: deadline });
        send();
      }).catch(reject);
    });
  } finally {
    deadline.onabort = null;
    port1.close();
  }
}

export function SaveOffline(props: Props) {
  const { userId, spaceId, bookId, pdf } = props;
  const [saved, setSaved] = useState(false);
  const [quota, setQuota] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number>();
  const task = useRef<AbortController | undefined>(undefined);
  const online = useOnlineStatus();
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const books = await downloads().catch(() => []);
      const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
      if (!active) return;
      setSaved(books.some((book) => same(book, props)));
      setQuota(
        estimate?.quota
          ? size(estimate.usage ?? 0) + " of " + size(estimate.quota) + " used by Shelf"
          : size(books.reduce((total, book) => total + book.pdf.byte_size, 0)) + " downloaded",
      );
    };
    void refresh();
    const stop = watchDownloads(refresh);
    return () => {
      active = false;
      stop();
      task.current?.abort();
    };
  }, [userId, spaceId, bookId, pdf.id]);

  async function toggle() {
    if (task.current) {
      task.current.abort();
      return;
    }
    setError("");
    const controller = (task.current = new AbortController());
    try {
      if (saved) {
        await removeDownloads(userId, (book) => same(book, props));
        return;
      }
      const signal = AbortSignal.any([controller.signal, sessionSignal()]);
      setProgress(0);
      if (import.meta.env.PROD) await prepareOfflineReader(signal);
      const { downloadEdition } = await import("./DriveOpen");
      const bytes = await downloadEdition(spaceId, bookId, pdf, signal, setProgress);
      const { fetchBoard } = await import("../notes/boardSync");
      const [marks, board] = await Promise.all([
        getEditionPdfAnnotations(spaceId, bookId, pdf.edition_id, pdf.id, signal),
        fetchBoard({ userId, spaceId, bookId }, signal),
      ]);
      await saveOffline({ ...props, editionId: pdf.edition_id, pdfId: pdf.id, marks, board }, bytes, signal);
    } catch {
      if (!controller.signal.aborted)
        setError("Couldn't update this download. Check your connection and browser storage, then retry.");
    } finally {
      task.current = undefined;
      setProgress(undefined);
    }
  }
  if (!hasDraftStorage()) return null;
  return (
    <div className="space-y-1 rounded-lg border border-line px-3 py-2 text-xs text-muted">
      <div className="flex flex-wrap justify-between gap-1">
        <button
          type="button"
          className="font-semibold text-ink hover:underline disabled:opacity-50"
          disabled={!saved && !online && progress === undefined}
          onClick={toggle}
        >
          {saved
            ? "Available offline · Remove"
            : progress !== undefined
              ? "Cancel download · " + Math.floor((progress * 100) / pdf.byte_size) + "%"
              : "Save for offline · " + size(pdf.byte_size)}
        </button>
        <span>{quota}</span>
      </div>
      <p>
        Use a private device. Anyone using this browser can read downloads until sign-out or session expiry.
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

// Validate only opted-in editions, on startup, reconnect, focus and periodically.
// A timeout or a 5xx is not evidence of revocation.
export function watchOfflineAccess(userId: string) {
  const controller = new AbortController();
  let checking = false;
  const check = async () => {
    if (checking || !navigator.onLine || !hasDraftStorage()) return;
    checking = true;
    try {
      for (const book of await downloads()) {
        if (book.userId !== userId || controller.signal.aborted || !isCurrentSubject(userId)) return;
        try {
          const current = await getEditionPdf(
            book.spaceId,
            book.bookId,
            book.editionId,
            AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
          );
          if (current?.id === book.pdfId && current.sha256 === book.pdf.sha256) continue;
        } catch (error) {
          if (!lostAccess(error)) continue;
        }
        if (!controller.signal.aborted) await removeDownloads(userId, (b) => same(b, book));
      }
    } catch {
      /* Browser storage is optional. */
    } finally {
      checking = false;
    }
  };
  void check();
  const timer = window.setInterval(check, 60000);
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  return () => {
    controller.abort();
    clearInterval(timer);
    window.removeEventListener("online", check);
    window.removeEventListener("focus", check);
  };
}

type OpenBook = { book: OfflineBook; bytes: Uint8Array<ArrayBuffer>; page?: number };
export function OfflineGate({ children }: { children: ReactNode }) {
  const { profile, retryAuth, status } = useAuth();
  const [cold, setCold] = useState(() => !navigator.onLine && hasDraftStorage());
  const [books, setBooks] = useState<OfflineBook[]>([]);
  const [current, setCurrent] = useState<OpenBook>();
  const [error, setError] = useState("");
  const online = useOnlineStatus();
  useEffect(() => {
    if (!cold) return;
    const reconnect = () => void retryAuth();
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  }, [cold, retryAuth]);
  useEffect(() => {
    if (!cold) return;
    let active = true;
    const refresh = async () => {
      const list = await downloads().catch(() => []);
      if (!active) return;
      setBooks(list);
      setCurrent((prev) => (prev && list.some((book) => same(book, prev.book)) ? prev : undefined));
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    const stop = watchDownloads(refresh);
    return () => {
      active = false;
      stop();
      clearInterval(timer);
    };
  }, [cold]);
  useEffect(() => {
    if (!cold || !online || status === "loading") return;
    if (!current || !profile || profile.id !== current.book.userId) {
      setCurrent(undefined);
      setBooks([]);
      setCold(false);
      return;
    }
    window.dispatchEvent(new Event("shelf-reader-reconnected"));
    const stopDownloads = watchOfflineAccess(profile.id);
    const stopDrafts = watchReaderDrafts(profile.id);
    return () => {
      stopDownloads();
      stopDrafts();
    };
  }, [cold, current, online, profile, status]);

  async function open(book: OfflineBook) {
    try {
      const local = await draftSlot(book, "position").read();
      const bytes = await offlineBytes(book);
      if (!bytes || navigator.onLine) throw new Error();
      const remote = book.pdf.positions?.[0]?.page;
      setCurrent({ book, bytes, page: local?.previous === (remote ?? 0) ? local.page : remote });
      setError("");
    } catch {
      setError("This download is unavailable. Please reconnect and save it again.");
    }
  }
  if (!cold) return children;
  const book = current?.book;
  return (
    <main className="mx-auto max-w-2xl space-y-5 px-5 py-16 text-ink">
      <h1 className="font-serif text-3xl">Offline shelf</h1>
      <p className="text-sm text-muted">
        {online ? "Reconnecting…" : "Your pages, bookmarks and marks will sync when you reconnect."}
      </p>
      {error && <p role="alert">{error}</p>}
      {!books.length && <p>Connect to the internet and choose “Save for offline” on a private book.</p>}
      {books.map((row) => (
        <div key={row.pdfId} className="flex items-center gap-4 border-b border-line py-3">
          <button
            type="button"
            disabled={online}
            onClick={() => void open(row)}
            className="min-w-0 flex-1 text-left hover:underline"
          >
            <strong className="block truncate">{row.title}</strong>
            <span className="block truncate text-xs text-muted">
              {row.pdf.original_filename} · {size(row.pdf.byte_size)}
            </span>
          </button>
          <button
            type="button"
            className="text-xs underline"
            onClick={() =>
              void removeDownloads(row.userId, (b) => same(b, row)).catch(() =>
                setError("Could not remove the download."),
              )
            }
          >
            Remove
          </button>
        </div>
      ))}
      {current && book && (!profile || profile.id === book.userId) && (
        <Suspense fallback="Opening…">
          <Reader
            key={book.pdfId}
            spaceId={book.spaceId}
            bookId={book.bookId}
            editionId={book.editionId}
            currentUserId={book.userId}
            bookTitle={book.title}
            pdf={book.pdf}
            offlineCopy={current}
            lastPdfPage={current.page}
            onSavePosition={async (page, previous) => {
              if (!isCurrentSubject(book.userId)) throw new Error("Waiting for connection.");
              await savePdfPosition(book.spaceId, book.bookId, book.editionId, book.pdfId, page, previous);
              void updateOffline(book, page).catch(() => {});
            }}
            onClose={() => {
              setCurrent(undefined);
              void downloads()
                .then(setBooks)
                .catch(() => {});
            }}
          />
        </Suspense>
      )}
    </main>
  );
}
