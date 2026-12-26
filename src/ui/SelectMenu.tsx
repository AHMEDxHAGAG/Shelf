import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type CSSProperties,
} from "react";
import { Check, ChevronDown } from "lucide-react";
import { cx } from "./cx";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectOptionGroup {
  label: string;
  options: ReadonlyArray<SelectOption>;
}

export interface SelectMenuProps {
  value: string;
  onChange: (value: string) => void;
  options?: ReadonlyArray<SelectOption>;
  groups?: ReadonlyArray<SelectOptionGroup>;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  align?: "left" | "right";
  className?: string;
  menuClassName?: string;
}

const EMPTY_OPTIONS: readonly SelectOption[] = [];
const EMPTY_GROUPS: readonly SelectOptionGroup[] = [];

export function SelectMenu({
  value,
  onChange,
  options = EMPTY_OPTIONS,
  groups = EMPTY_GROUPS,
  placeholder = "Select...",
  id,
  "aria-label": ariaLabel,
  disabled = false,
  size = "md",
  align = "left",
  className,
  menuClassName,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties>({ visibility: "hidden" });
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const listboxId = useId();

  const flatOptions = useMemo(() => {
    const list: SelectOption[] = [...options];
    for (const group of groups) {
      list.push(...group.options);
    }
    return list;
  }, [options, groups]);

  const selectedOption = useMemo(
    () => flatOptions.find((option) => option.value === value) ?? null,
    [flatOptions, value],
  );

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const rect = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const topEdge = (viewport?.offsetTop ?? 0) + 8;
      const bottomEdge = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - 8;
      const leftEdge = (viewport?.offsetLeft ?? 0) + 8;
      const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - 16;
      const below = Math.max(0, bottomEdge - rect.bottom - 6);
      const above = Math.max(0, rect.top - topEdge - 6);
      const height = Math.min(256, menu.scrollHeight);
      const up = below < height && above > below;
      const available = up ? above : below;
      const width = Math.min(Math.max(rect.width, menu.scrollWidth), rightEdge - leftEdge);
      const left = Math.max(leftEdge, Math.min(align === "right" ? rect.right - width : rect.left, rightEdge - width));
      setPlacement({ position: "fixed", left, width, minWidth: 0, maxWidth: rightEdge - leftEdge,
        maxHeight: available, top: up ? Math.max(topEdge, rect.top - 6 - Math.min(height, available)) : rect.bottom + 6 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, align, flatOptions]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = flatOptions.findIndex(
      (option) => option.value === value && !option.disabled,
    );
    const firstEnabledIdx = flatOptions.findIndex((option) => !option.disabled);
    const targetIdx = selectedIdx >= 0 ? selectedIdx : firstEnabledIdx;
    const frame = requestAnimationFrame(() => {
      if (targetIdx >= 0) {
        optionRefs.current[targetIdx]?.focus({ preventScroll: false });
      }
    });

    function handleMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, flatOptions, value]);

  function selectValue(nextValue: string) {
    setOpen(false);
    triggerRef.current?.focus();
    if (nextValue !== value) {
      onChange(nextValue);
    }
  }

  function focusEnabledOption(fromIndex: number, step: 1 | -1) {
    const total = flatOptions.length;
    if (total === 0) return;
    for (let offset = 1; offset <= total; offset += 1) {
      const idx = (fromIndex + step * offset + total) % total;
      if (!flatOptions[idx]?.disabled) {
        optionRefs.current[idx]?.focus();
        return;
      }
    }
  }

  function handleOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusEnabledOption(index, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusEnabledOption(index, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      const first = flatOptions.findIndex((o) => !o.disabled);
      if (first >= 0) optionRefs.current[first]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      for (let i = flatOptions.length - 1; i >= 0; i -= 1) {
        if (!flatOptions[i]?.disabled) {
          optionRefs.current[i]?.focus();
          break;
        }
      }
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  let runningIndex = 0;

  function renderOption(option: SelectOption) {
    const idx = runningIndex;
    runningIndex += 1;
    const isSelected = option.value === value;
    return (
      <button
        key={option.value}
        ref={(el) => {
          optionRefs.current[idx] = el;
        }}
        type="button"
        role="option"
        aria-selected={isSelected}
        disabled={option.disabled}
        onClick={() => selectValue(option.value)}
        onKeyDown={(event) => handleOptionKeyDown(event, idx)}
        className={cx(
          "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45",
          isSelected
            ? "bg-accent/10 font-medium text-accent"
            : "text-ink hover:bg-canvas focus:bg-canvas",
        )}
      >
        <span dir="auto" className="min-w-0 truncate">
          {option.label}
        </span>
        {isSelected ? (
          <Check size={14} className="shrink-0 text-accent" aria-hidden="true" />
        ) : null}
      </button>
    );
  }

  return (
    <div ref={containerRef} className={cx("relative inline-block min-w-0", className)}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={cx(
          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border bg-surface/95 text-left text-xs font-medium text-ink shadow-[var(--shelf-shadow-sm)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60",
          open ? "border-accent bg-surface" : "border-line hover:border-accent/45 hover:bg-surface",
          size === "sm" ? "h-8 px-2.5" : "h-10 px-3",
        )}
      >
        <span
          dir="auto"
          className={cx("min-w-0 truncate", !selectedOption && "text-muted")}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={cx(
            "shrink-0 text-muted transition-transform duration-150 reduce-motion",
            open && "rotate-180 text-accent",
          )}
        />
      </button>

      {open ? (
        <div
          id={listboxId}
          ref={menuRef}
          style={placement}
          role="listbox"
          aria-label={ariaLabel}
          className={cx(
            "shelf-menu z-[var(--z-dropdown)] w-max overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-[var(--shelf-shadow-menu)] editorial-scroll",
            menuClassName,
          )}
        >
          {options.map((option) => renderOption(option))}
          {groups.map((group) =>
            group.options.length > 0 ? (
              <div
                key={group.label}
                role="group"
                aria-label={group.label}
                className={cx(
                  (options.length > 0 || groups.indexOf(group) > 0) &&
                    "mt-1 border-t border-line/80 pt-1",
                )}
              >
                <div
                  role="presentation"
                  className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-[0.12em] text-muted uppercase"
                >
                  {group.label}
                </div>
                {group.options.map((option) => renderOption(option))}
              </div>
            ) : null,
          )}
        </div>
      ) : null}
    </div>
  );
}
