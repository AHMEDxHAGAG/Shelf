import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { GripVertical, LockKeyhole, Maximize2, Minimize2, X } from "lucide-react";

const BoardEditor = lazy(() => import("./BoardEditor"));

export type PrivateNotesProps = {
  split?: boolean;
  subject: string;
  spaceId: string;
  bookId: string;
  bookTitle: string;
  onClose: () => void;
};

const widthKey = "shelf.notes.widthPercent";
function widthLimits(total: number) {
  const min = Math.max(25, Math.ceil(35200 / total));
  return { min, max: Math.max(min, Math.min(75, Math.floor(100 - 32000 / total))) };
}

export function PrivateNotesBoard({ onClose, bookTitle, split, ...props }: PrivateNotesProps) {
  const [full, setFull] = useState(false);
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (saved >= 25 && saved <= 75) return saved;
    } catch { /* Storage may be blocked. */ }
    return 54;
  });
  const [limits, setLimits] = useState(() => widthLimits(window.innerWidth));
  useEffect(() => {
    const resize = () => setLimits(widthLimits(window.innerWidth));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const clampWidth = (value: number) => Math.min(limits.max, Math.max(limits.min, value));
  const shown = clampWidth(width);
  const drag = useRef<{ pointer: number; x: number; start: number; total: number } | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(widthKey, String(width)); } catch { /* Session only. */ }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [width]);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <section
      role="dialog"
      aria-label="Private notes"
      aria-modal={full || undefined}
      style={{ "--notes-width": shown + "%" } as React.CSSProperties}
      className={`z-[100] flex shrink-0 flex-col border-l border-black/15 bg-[#faf8f4] text-[#352f28] shadow-2xl ${
        full ? "fixed inset-0" : "absolute inset-y-0 right-0 w-full md:w-[clamp(22rem,var(--notes-width),calc(100%-20rem))]" +
          (split ? " md:relative md:order-last" : "")
      }`}
      onKeyDown={(event) => {
        event.stopPropagation();
        // On phones the sheet covers the page. On larger screens readers can
        // still tab between the book and their notes side by side.
        if (event.key === "Tab" && !event.defaultPrevented && (full || window.matchMedia?.("(max-width: 767px)").matches)) {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            "button, a[href], input, select, textarea, [tabindex], [contenteditable=true]",
          )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length &&
            !el.closest('[inert], [aria-hidden="true"]') && getComputedStyle(el).visibility !== "hidden");
          const edge = event.shiftKey ? controls[0] : controls.at(-1);
          if (document.activeElement === edge || !controls.includes(document.activeElement as HTMLElement)) {
            event.preventDefault();
            (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
          }
        }
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)
        ) {
          if (full) setFull(false);
          else onClose();
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-black/10 px-3 text-sm">
        <LockKeyhole size={15} aria-hidden />
        <h2 className="shrink-0 font-semibold">Private notes</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-[#766758]">{bookTitle}</span>
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-black/5"
          aria-label={full ? "Restore notes panel" : "Full screen notes"}
          title={full ? "Restore notes panel" : "Full screen notes"}
          onClick={() => setFull(!full)}
        >
          {full ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
        <button
          ref={close}
          type="button"
          className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-black/5"
          onClick={onClose}
          aria-label="Close private notes"
        >
          <X size={18} />
        </button>
      </header>
      {!full && (
        <div
          role="separator" tabIndex={0} aria-orientation="vertical"
          aria-label="Resize private notes" aria-valuemin={limits.min} aria-valuemax={limits.max}
          aria-valuenow={Math.round(shown)} aria-valuetext={Math.round(shown) + "% notes width"}
          title="Drag or use arrow keys to resize. Double-click to reset."
          className="absolute inset-y-0 -left-2 z-10 hidden w-4 cursor-col-resize touch-none select-none items-center justify-center hover:bg-amber-700/10 focus-visible:bg-amber-700/10 md:flex"
          onDoubleClick={() => setWidth(54)}
          onKeyDown={event => {
            const next = { ArrowLeft: shown + 2, ArrowRight: shown - 2, Home: limits.min, End: limits.max };
            if (!Object.hasOwn(next, event.key)) return;
            event.preventDefault();
            setWidth(clampWidth(next[event.key as keyof typeof next]));
          }}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            const panel = event.currentTarget.parentElement!;
            const total = panel.parentElement!.clientWidth || window.innerWidth;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointer: event.pointerId, x: event.clientX, start: panel.offsetWidth, total };
          }}
          onPointerMove={event => {
            const d = drag.current;
            if (d?.pointer !== event.pointerId) return;
            setWidth(clampWidth(100 * (d.start + d.x - event.clientX) / d.total));
          }}
          onLostPointerCapture={() => { drag.current = null; }}
        >
          <span className="rounded-full border border-black/15 bg-[#faf8f4] py-3 shadow-sm">
            <GripVertical size={16} aria-hidden />
          </span>
        </div>
      )}
      <Suspense
        fallback={
          <p role="status" className="p-4 text-sm">
            Opening notes…
          </p>
        }
      >
        <BoardEditor key={JSON.stringify([props.subject, props.spaceId, props.bookId])} {...props} />
      </Suspense>
    </section>
  );
}
