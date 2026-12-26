import { useEffect } from "react";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = target.getAttribute("role");
  if (role === "textbox" || role === "searchbox" || role === "combobox") return true;
  if (target.closest("[contenteditable=''], [contenteditable='true']")) return true;
  return false;
}

export function hasKeyboardOverlay(includeSheets = true): boolean {
  return Boolean(document.querySelector(
    'dialog[open], [aria-modal="true"], [role="listbox"], [role="menu"]' +
      (includeSheets ? ', .library-sheet, .library-chat' : ''),
  ));
}

export interface GlobalShortcutHandlers {
  enabled: boolean;
  browsing: boolean;
  canAddBooks: boolean;
  onFocusSearch: () => void;
  onToggleView: () => void;
  onAddBook: () => void;
  onToggleHelp: () => void;
}

export function useGlobalShortcuts({
  enabled,
  browsing,
  canAddBooks,
  onFocusSearch,
  onToggleView,
  onAddBook,
  onToggleHelp,
}: GlobalShortcutHandlers) {
  useEffect(() => {
    if (!enabled) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (!browsing || isEditableTarget(event.target) || hasKeyboardOverlay()) return;

      const key = event.key;
      const lower = key.toLowerCase();

      // Cmd/Ctrl+K to focus search while browsing
      if ((event.metaKey || event.ctrlKey) && !event.altKey && lower === "k") {
        event.preventDefault();
        onFocusSearch();
        return;
      }

      // Ignore modified chords for single-key shortcuts
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (key === "?") {
        event.preventDefault();
        onToggleHelp();
        return;
      }

      if (key === "/" && !event.shiftKey) {
        event.preventDefault();
        onFocusSearch();
      } else if (lower === "v" && !event.shiftKey) {
        event.preventDefault();
        onToggleView();
      } else if (lower === "a" && !event.shiftKey && canAddBooks) {
        event.preventDefault();
        onAddBook();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [enabled, browsing, canAddBooks, onFocusSearch, onToggleView, onAddBook, onToggleHelp]);
}
