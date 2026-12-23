import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "./Button";
import { cx } from "./cx";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
  initialFocusRef?: RefObject<HTMLElement | null>;
  dismissible?: boolean;
  className?: string;
  children: ReactNode;
}

const sizeClasses: Record<NonNullable<DialogProps["size"]>, string> = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-3xl",
};

export function Dialog({
  open,
  onClose,
  title,
  description,
  size = "md",
  initialFocusRef,
  dismissible = true,
  className,
  children,
}: DialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const scrollTop = window.scrollY;
    (initialFocusRef?.current ?? closeButtonRef.current)?.focus({ preventScroll: true });
    closeButtonRef.current?.scrollIntoView?.({ block: "nearest" });
    return () => {
      requestAnimationFrame(() => {
        if (
          previous instanceof HTMLElement &&
          previous.isConnected &&
          document.activeElement === document.body
        ) {
          previous.focus({ preventScroll: true });
          if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
        }
      });
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && dismissible && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
      className={cx("reading-page mx-auto w-full pb-12", sizeClasses[size], className)}
    >
      <Button
        ref={closeButtonRef}
        variant="ghost"
        size="sm"
        disabled={!dismissible}
        onClick={onClose}
        className="-ml-2.5 mb-5 text-muted hover:text-ink"
      >
        <ArrowLeft size={16} aria-hidden="true" /> Back
      </Button>
      <div className="mb-7 border-b border-line pb-5">
        <h2 id={titleId} dir="auto" className="font-serif text-3xl leading-tight tracking-[-0.025em] text-ink wrap-anywhere sm:text-4xl">
          {title}
        </h2>
        {description ? (
          <p id={descriptionId} className="mt-1.5 text-sm text-muted">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}
