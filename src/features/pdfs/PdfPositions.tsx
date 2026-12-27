import { useContext, useEffect, useRef, useState } from "react";
import { ReaderDeskContext } from "../library/deskTransition";
import { getEditionPdf, type EditionPDF } from "./api";

export function PdfPositions({ pdf, userId, spaceId, bookId, onJump }: {
  pdf: EditionPDF; userId: string | null; spaceId: string; bookId: string;
  onJump?: (page: number) => void;
}) {
  const desk = useContext(ReaderDeskContext);
  const [fresh, setFresh] = useState<EditionPDF>();
  const inReader = !!onJump;
  useEffect(() => {
    if (!inReader || !userId) return;
    const controller = new AbortController();
    void getEditionPdf(spaceId, bookId, pdf.edition_id, controller.signal)
      .then(data => { if (!controller.signal.aborted && data?.id === pdf.id) setFresh(data); })
      .catch(() => { /* Keep the original metadata if the refresh failed. */ });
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
          const row = <><span className="truncate" dir="auto">{name}</span>
            <span className="shrink-0 tabular-nums">Page {page}</span></>;
          return <li key={user_id}>
            {onJump ? <button type="button" onClick={() => onJump(page)}
              className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2 hover:bg-white/10">{row}</button>
              : <div className="flex items-center justify-between gap-3 py-1 text-muted">{row}</div>}
          </li>;
        })}
      </ul>
    </div>
  );
}

// Serialize writes so a slower earlier page cannot overwrite the closing page.
export function usePdfPosition(page: number, saved: number | undefined,
  save: ((page: number) => Promise<void>) | undefined) {
  const [failed, setFailed] = useState(false);
  const pending = useRef<Promise<boolean> | null>(null);
  const cancelled = useRef(false);
  const last = useRef(saved);
  const latest = useRef(page);
  latest.current = page;
  const persist = useRef<() => Promise<boolean> | null>(() => null);
  persist.current = () => {
    if (!save || cancelled.current) return null;
    if (pending.current) return pending.current;
    if (last.current === latest.current) return null;
    const write = async () => {
      while (!cancelled.current && latest.current !== last.current) {
        const target = latest.current;
        await save(target);
        last.current = target;
      }
      setFailed(false);
      return true;
    };
    pending.current = write().catch(() => { setFailed(true); return false; }).finally(() => { pending.current = null; });
    return pending.current;
  };
  const enabled = !!save;
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => void persist.current(), 700);
    return () => window.clearTimeout(timer);
  }, [page, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const flush = () => void persist.current();
    const hidden = () => { if (document.hidden) flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      flush();
    };
  }, [enabled]);
  return { persist, failed, cancelled };
}
