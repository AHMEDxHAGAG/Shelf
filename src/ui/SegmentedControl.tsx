import type { ReactNode } from "react";
import { cx } from "./cx";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  ariaLabel?: string;
  icon?: ReactNode;
  keyShortcuts?: string;
  hideLabelOnMobile?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  ariaLabel: string;
  surface?: "default" | "floating";
  className?: string;
}

/**
 * Shared segmented view switcher used consistently across the 3D Library HUD,
 * Index view, and Portfolio so navigation chrome keeps one height, radius,
 * surface treatment, and active state everywhere.
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  surface = "default",
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-segmented-control=""
      className={cx(
        "inline-flex shrink-0 items-center gap-0.5 rounded-lg border p-0.5",
        surface === "floating"
          ? "border-[var(--shelf-gold-border)]/70 bg-surface/92 shadow-[var(--shelf-shadow-popover)] backdrop-blur-md"
          : "border-line bg-surface/90 shadow-[var(--shelf-shadow-sm)]",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-label={option.ariaLabel}
            aria-pressed={active}
            aria-keyshortcuts={option.keyShortcuts}
            onClick={() => onChange(option.value)}
            className={cx(
              "inline-flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-[0.375rem] px-2.5 text-xs font-semibold whitespace-nowrap transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              active
                ? "bg-accent text-surface shadow-[var(--shelf-shadow-sm)]"
                : "text-muted hover:text-ink",
            )}
          >
            {option.icon}
            <span className={option.hideLabelOnMobile ? "hidden sm:inline" : undefined}>
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
