import { ApiError } from "@/api/client";
import { draftSlot, lostAccess, type ReaderScope } from "./readerDrafts";
import { useContext, useMemo, useEffect, useRef, useState } from "react";
import { ReaderDeskContext } from "../library/deskTransition";
import { getEditionPdf, type EditionPDF } from "./api";

export function PdfPositions({
  pdf,
  userId,
  spaceId,
  bookId,
  onJump,
}: {
  pdf: EditionPDF;
  userId: string | null;
  spaceId: string;
  bookId: string;
  onJump?: (page: number) => void;
}) {
  const desk = useContext(ReaderDeskContext);
  const [fresh, setFresh] = useState<EditionPDF>();
  const inReader = !!onJump;
  useEffect(() => {
    if (!inReader || !userId || !navigator.onLine) return;
    const controller = new AbortController();
    void getEditionPdf(spaceId, bookId, pdf.edition_id, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted && data?.id === pdf.id) setFresh(data);
      })
      .catch(() => {
        /* Keep the original metadata if the refresh failed. */
      });
    return () => controller.abort();
  }, [inReader, userId, spaceId, bookId, pdf.edition_id, pdf.id]);

  const positions = fresh?.id === pdf.id ? fresh.positions : pdf.positions;
  const others = positions?.flatMap(({ user_id, page }) => {
    const member = desk?.members[user_id];
    return member && user_id !== userId ? [{ user_id, page, name: member.profile.display_name }] : [];
  });
  if (!others?.length) return null;
  return (
    <div className="shrink-0 space-y-1 border-t border-current/15 pt-2 text-xs">
      <h4 className="font-medium">Last pages in this space</h4>
      <ul className="max-h-28 overflow-y-auto overscroll-contain">
        {others.map(({ user_id, page, name }) => {
          const row = (
            <>
              <span className="truncate" dir="auto">
                {name}
              </span>
              <span className="shrink-0 tabular-nums">Page {page}</span>
            </>
          );
          return (
            <li key={user_id}>
              {onJump ? (
                <button
                  type="button"
                  onClick={() => onJump(page)}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-white/10"
                >
                  {row}
                </button>
              ) : (
                <div className="flex items-center justify-between gap-3 py-1 text-muted">{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// Serialize writes so a slower earlier page cannot overwrite the closing page.
export function usePdfPosition(
  page: number,
  saved: number | undefined,
  save: ((page: number, previous?: number) => Promise<void>) | undefined,
  scope?: ReaderScope,
) {
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<Promise<boolean> | null>(null);
  const cancelled = useRef(false);
  const last = useRef(saved);
  const latest = useRef(page);
  latest.current = page;
  const draft = useMemo(() => scope && draftSlot(scope, "position"), [scope]);
  const hydrated = useRef<Promise<unknown> | undefined>(undefined);
  const persist = useRef<() => Promise<boolean> | null>(() => null);
  const enabled = !!save;
  const queuedPage = useRef<number | undefined>(undefined);
  const checkpoint = () => {
    if (!draft || cancelled.current) return;
    const target = latest.current;
    const previous = last.current ?? 0;
    void hydrated.current?.then(() => {
      if (!cancelled.current && latest.current === target && (last.current ?? 0) === previous) {
        queuedPage.current = target;
        void draft.write({ page: target, previous });
      }
    });
  };
  useEffect(() => {
    if (!draft) return;
    hydrated.current = draft.read();
    return draft.mount();
  }, [draft]);
  persist.current = () => {
    if (!save || cancelled.current || conflict) return null;
    if (pending.current) return pending.current;
    if (last.current === latest.current) return null;
    const write = async () => {
      while (!cancelled.current && latest.current !== last.current) {
        const target = latest.current;
        if (draft) await save(target, last.current ?? 0);
        else await save(target);
        last.current = target;
        if (draft) {
          await hydrated.current;
          if (target === latest.current) {
            queuedPage.current = undefined;
            void draft.write();
          } else checkpoint();
        }
      }
      setFailed(false);
      return true;
    };
    pending.current = write()
      .catch(async (cause) => {
        if (lostAccess(cause) || (cause instanceof ApiError && cause.status === 409)) {
          cancelled.current = true;
          await hydrated.current;
          void draft?.write();
          setConflict(true);
        } else setFailed(true);
        return false;
      })
      .finally(() => {
        pending.current = null;
      });
    return pending.current;
  };
  useEffect(() => {
    if (!enabled || cancelled.current) return;
    if (latest.current !== last.current || pending.current) checkpoint();
    else if (draft && queuedPage.current !== undefined) {
      queuedPage.current = undefined;
      void draft.write();
    }
    const timer = window.setTimeout(() => void persist.current(), draft ? 5000 : 700);
    return () => window.clearTimeout(timer);
  }, [page, enabled, draft]);
  useEffect(() => {
    if (!enabled) return;
    const flush = () => void persist.current();
    const hidden = () => {
      if (document.hidden) flush();
    };
    const timer = window.setInterval(flush, 15000);
    window.addEventListener("online", flush);
    window.addEventListener("shelf-reader-reconnected", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", flush);
      window.removeEventListener("shelf-reader-reconnected", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      flush();
    };
  }, [enabled]);
  async function stored() {
    const target = latest.current;
    await hydrated.current;
    return (
      !!draft &&
      (await draft.durable()) &&
      !cancelled.current &&
      target === latest.current &&
      queuedPage.current === target
    );
  }
  function discard() {
    cancelled.current = true;
    void hydrated.current?.then(() => draft?.write());
  }
  return { persist, failed, cancelled, conflict, stored, discard };
}
