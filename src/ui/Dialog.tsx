import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "./Button";
import { cx } from "./cx";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  dismissible?: boolean;
  className?: string;
  footer?: ReactNode;
  children: ReactNode;
}

const sizeClasses: Record<NonNullable<DialogProps["size"]>, string> = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-3xl",
};

let savedOverflow = "";

export function Dialog({
  open,
  onClose,
  title,
  description,
  size = "md",
  initialFocusRef,
  returnFocusRef,
  dismissible = true,
  className,
  footer,
  children,
}: DialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  const panel = useRef<HTMLElement>(null);
  const dismiss = useRef({ onClose, dismissible });
  dismiss.current = { onClose, dismissible };

  useEffect(() => {
    const node = panel.current;
    if (!open || !node) return;
    const previous = document.activeElement;
    const root = document.getElementById("root");
    if (!document.querySelector("[data-shelf-dialog-active]")) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      if (root) root.inert = true;
    }
    node.dataset.shelfDialogActive = "";
    // Mobile keyboards can shrink only the visual viewport. Keep the scroll
    // container above the keyboard without interfering with pinch zoom.
    const viewport = window.visualViewport;
    const overlay = node.parentElement;
    function fitViewport() {
      if (!overlay || !viewport) return;
      overlay.style.top = viewport.scale === 1 ? `${viewport.offsetTop}px` : "";
      overlay.style.height = viewport.scale === 1 ? `${viewport.height}px` : "";
    }
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
    (initialFocusRef?.current ?? (dismiss.current.dismissible ? closeButtonRef.current : node))?.focus({ preventScroll: true });

    function handleKeyDown(event: KeyboardEvent) {
      const dialogs = document.querySelectorAll('[aria-modal="true"], dialog[open]');
      if (!node || event.defaultPrevented || dialogs[dialogs.length - 1] !== node) return;
      if (event.key === "Escape") {
        if (node.querySelector('[role="listbox"], [role="menu"]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (dismiss.current.dismissible) dismiss.current.onClose();
      }
      if (event.key !== "Tab") return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
      )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") &&
        !el.closest("[hidden], [inert]") &&
        (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : getComputedStyle(el).display !== "none"));
      const first = items[0] ?? node;
      const last = items.at(-1) ?? node;
      const active = document.activeElement;
      if (active === node || !node.contains(active) || active === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      document.removeEventListener("keydown", handleKeyDown);
      delete node.dataset.shelfDialogActive;
      if (!document.querySelector("[data-shelf-dialog-active]")) {
        document.body.style.overflow = savedOverflow;
        if (root) root.inert = false;
      }
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target = previous instanceof HTMLElement && previous.isConnected ? previous : returnFocusRef?.current;
        target?.focus({ preventScroll: true });
      });
    };
  }, [open, initialFocusRef, returnFocusRef]);

  if (!open) return null;
  return createPortal(
    <div
      className="shelf-dialog-overlay fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-[var(--shelf-overlay-scrim)] backdrop-blur-[3px]"
      onMouseDown={event => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panel}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className={cx("max-h-full w-full overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface text-ink shadow-[var(--shelf-shadow-dialog)]", sizeClasses[size], className)}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line bg-canvas/70 p-4 sm:gap-4 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <h2 id={titleId} dir="auto" className="font-serif text-2xl leading-tight tracking-tight wrap-anywhere">{title}</h2>
            {description && <p id={descriptionId} className="mt-1 text-sm text-muted">{description}</p>}
          </div>
          <Button ref={closeButtonRef} variant="ghost" size="sm" disabled={!dismissible}
            aria-label="Close" onClick={onClose} className="shrink-0 text-muted">
            <X size={18} aria-hidden="true" />
          </Button>
        </header>
        <div className="p-4 sm:px-6 sm:py-5">{children}</div>
        {footer && <footer className="border-t border-line p-4 sm:px-6">{footer}</footer>}
      </section>
    </div>,
    document.body,
  );
}
