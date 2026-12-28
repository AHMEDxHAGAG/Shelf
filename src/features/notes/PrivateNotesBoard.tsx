import { lazy, Suspense, useEffect, useRef } from "react";
import { LockKeyhole, X } from "lucide-react";

const BoardEditor = lazy(() => import("./BoardEditor"));

export type PrivateNotesProps = {
  subject: string;
  spaceId: string;
  bookId: string;
  bookTitle: string;
  onClose: () => void;
};

export function PrivateNotesBoard({ onClose, bookTitle, ...props }: PrivateNotesProps) {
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
      className="absolute inset-y-0 right-0 z-[100] flex w-full flex-col border-l border-black/15 bg-[#faf8f4] text-[#352f28] shadow-2xl md:w-[min(54%,56rem)]"
      onKeyDown={(event) => {
        event.stopPropagation();
        // On phones the sheet covers the page. On larger screens readers can
        // still tab between the book and their notes side by side.
        if (event.key === "Tab" && !event.defaultPrevented && window.matchMedia?.("(max-width: 767px)").matches) {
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
        )
          onClose();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-black/10 px-3 text-sm">
        <LockKeyhole size={15} aria-hidden />
        <h2 className="shrink-0 font-semibold">Private notes</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-[#766758]">{bookTitle}</span>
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
