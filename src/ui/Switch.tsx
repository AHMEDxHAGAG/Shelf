import { cx } from "./cx";

export function Switch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      className={cx(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
        checked ? "border-accent bg-accent" : "border-ink/20 bg-line",
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "block h-3.5 w-3.5 rounded-full bg-surface shadow-[var(--shelf-shadow-sm)] transition-transform duration-150 reduce-motion",
          checked ? "translate-x-[17px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}
