import { useEffect, useId, useRef, type RefObject } from "react";
import { X } from "lucide-react";
import { Button } from "@/ui";

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
  canAddBooks?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

interface ShortcutRow {
  keys: readonly string[];
  description: string;
  note?: string;
}

export function ShortcutsDialog({
  open,
  onClose,
  canAddBooks = true,
  returnFocusRef,
}: ShortcutsDialogProps) {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const fallback = returnFocusRef;
    closeButtonRef.current?.focus({ preventScroll: true });

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      requestAnimationFrame(() => {
        const target =
          previous instanceof HTMLElement && previous.isConnected
            ? previous
            : fallback?.current?.isConnected
              ? fallback.current
              : null;
        target?.focus({ preventScroll: true });
      });
    };
  }, [open, onClose, returnFocusRef]);

  if (!open) return null;

  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

  const rows: ShortcutRow[] = [
    { keys: ["/", isMac ? "⌘K" : "Ctrl+K"], description: "Focus shelf search" },
    { keys: ["V"], description: "Toggle Shelf and Index view" },
    ...(canAddBooks ? [{ keys: ["A"], description: "Add a book" }] : []),
    { keys: ["?"], description: "Toggle keyboard shortcuts" },
    { keys: ["Shift", "Click"], description: "Check or uncheck a range of chapters" },
    { keys: ["Esc"], description: "Close open panel or dialog" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--shelf-overlay-scrim)] p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-ink shadow-[var(--shelf-shadow-dialog)]"
      >
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-line pb-3">
          <h2 id={titleId} className="font-serif text-2xl font-normal tracking-tight text-ink">
            Keyboard shortcuts
          </h2>
          <Button
            ref={closeButtonRef}
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="h-9 w-9 min-h-0 min-w-0 p-0 text-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <ul className="divide-y divide-line/65">
          {rows.map((row) => (
            <li key={row.description} className="flex items-center justify-between gap-4 py-2.5 text-sm">
              <span className="text-ink/90">{row.description}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                {row.keys.map((key, idx) => (
                  <span key={key} className="inline-flex items-center gap-1.5">
                    {idx > 0 && row.keys[0] === "/" ? (
                      <span className="text-[11px] text-muted">or</span>
                    ) : idx > 0 ? (
                      <span className="text-[11px] text-muted">+</span>
                    ) : null}
                    <kbd className="inline-flex min-w-7 items-center justify-center rounded-md border border-line bg-canvas px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink shadow-[var(--shelf-shadow-sm)]">
                      {key}
                    </kbd>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>

        <p className="mt-4 text-xs text-muted">
          Shortcuts are ignored while typing in text fields or editors.
        </p>
      </div>
    </div>
  );
}
