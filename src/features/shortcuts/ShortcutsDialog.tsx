import { savedActionKey } from "../library/actionKey";
import type { RefObject } from "react";
import { Dialog } from "@/ui";
export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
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
  returnFocusRef,
}: ShortcutsDialogProps) {
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

  const rows: ShortcutRow[] = [
    { keys: ["/", isMac ? "⌘K" : "Ctrl+K"], description: "Focus shelf search" },
    { keys: ["WASD", "Arrows"], description: "Walk in the library" },
    { keys: ["V"], description: "Switch between third-person and first-person view" },
    { keys: [savedActionKey()], description: "Sit, stand, open a shelf or use nearby stairs" },
    { keys: ["Enter"], description: "Open room chat" },
    { keys: ["?"], description: "Show keyboard shortcuts" },
    { keys: ["Shift", "Click"], description: "Check or uncheck a range of chapters" },
    { keys: ["Esc"], description: "Close open panel or dialog" },
  ];

  return (
    <Dialog open={open} title="Keyboard shortcuts" size="sm" onClose={onClose} returnFocusRef={returnFocusRef}>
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
    </Dialog>
  );
}
