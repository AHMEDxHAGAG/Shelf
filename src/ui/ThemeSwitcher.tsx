import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useTheme, type ThemePreference } from "@/lib/theme";
import { cx } from "./cx";

interface ThemeOption {
  value: ThemePreference;
  label: string;
  icon: LucideIcon;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export interface ThemeSwitcherProps {
  align?: "left" | "right";
  className?: string;
}

export function ThemeSwitcher({ align = "right", className }: ThemeSwitcherProps) {
  const { preference, setPreference } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  const currentOption =
    THEME_OPTIONS.find((option) => option.value === preference) ?? THEME_OPTIONS[2]!;
  const CurrentIcon = currentOption.icon;

  useEffect(() => {
    if (!open) return;
    const activeIdx = Math.max(
      0,
      THEME_OPTIONS.findIndex((option) => option.value === preference),
    );
    const frame = requestAnimationFrame(() => optionRefs.current[activeIdx]?.focus());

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
  }, [open, preference]);

  function handleSelect(value: ThemePreference) {
    setPreference(value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const total = THEME_OPTIONS.length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      optionRefs.current[(index + 1) % total]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      optionRefs.current[(index - 1 + total) % total]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      optionRefs.current[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      optionRefs.current[total - 1]?.focus();
    } else if (event.key === "Tab") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
  }

  return (
    <div ref={containerRef} className={cx("relative shrink-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Appearance: ${currentOption.label}`}
        title={`Appearance: ${currentOption.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={cx(
          "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border px-2 text-muted transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9 sm:min-w-9",
          open
            ? "border-line bg-surface text-ink"
            : "border-transparent bg-transparent hover:bg-ink/6 hover:text-ink",
        )}
      >
        <CurrentIcon className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
      </button>

      {open ? (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="Appearance theme"
          className={cx(
            "shelf-menu absolute top-full z-[var(--z-dropdown)] mt-1.5 w-36 rounded-xl border border-line bg-surface p-1.5 shadow-[var(--shelf-shadow-menu)]",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {THEME_OPTIONS.map((option, index) => {
            const Icon = option.icon;
            const selected = option.value === preference;
            return (
              <button
                key={option.value}
                ref={(el) => {
                  optionRefs.current[index] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => handleSelect(option.value)}
                onKeyDown={(event) => handleOptionKeyDown(event, index)}
                className={cx(
                  "flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium transition-colors reduce-motion focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                  selected
                    ? "bg-accent/10 text-accent"
                    : "text-ink/90 hover:bg-canvas hover:text-ink",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span className="flex-1">{option.label}</span>
                {selected ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.2} aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
