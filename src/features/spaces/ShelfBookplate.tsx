import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import { cx } from "@/ui";
import bookplate from "./shelf-bookplate.webp";

export interface ShelfBrandNavigation {
  href?: string;
  onNavigateHome?: () => void;
}

const ShelfBrandNavigationContext = createContext<ShelfBrandNavigation | null>(null);

export function ShelfBrandNavigationProvider({
  value,
  children,
}: {
  value: ShelfBrandNavigation;
  children: ReactNode;
}) {
  return (
    <ShelfBrandNavigationContext.Provider value={value}>
      {children}
    </ShelfBrandNavigationContext.Provider>
  );
}

export interface ShelfBrandProps {
  href?: string;
  onClick?: () => void;
  ariaLabel?: string;
  className?: string;
}

export function ShelfBrand({
  href,
  onClick,
  ariaLabel = "Shelf home",
  className,
}: ShelfBrandProps) {
  const nav = useContext(ShelfBrandNavigationContext);
  const resolvedHref = href ?? nav?.href ?? "/";
  const resolvedOnClick = onClick ?? nav?.onNavigateHome;

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (
      !resolvedOnClick ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    resolvedOnClick();
  }

  return (
    <a
      href={resolvedHref}
      aria-label={ariaLabel}
      onClick={handleClick}
      className={cx(
        "shelf-brand inline-flex shrink-0 items-center gap-2 rounded-lg font-serif text-[1.85rem] leading-none tracking-[-.045em] text-accent transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      <img src="/shelf-mark.svg" alt="" width="29" height="31" />
      <span>Shelf</span>
    </a>
  );
}

export function ShelfBookplate({ className }: { className?: string }) {
  return (
    <div className={cx("relative overflow-hidden border border-line bg-[var(--shelf-plinth)]", className)} aria-hidden="true">
      <img src={bookplate} alt="" width={1000} height={1000} className="block h-auto w-full dark:brightness-90 dark:contrast-105" />
      <span className="pointer-events-none absolute inset-2.5 border border-[var(--shelf-gold-border)] sm:inset-3.5" />
    </div>
  );
}
