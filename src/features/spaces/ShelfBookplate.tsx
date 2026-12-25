import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import { BookOpen } from "lucide-react";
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
        "-my-1 -ml-2 inline-flex shrink-0 items-center gap-2 rounded-lg px-2 py-1 font-serif text-[1.65rem] leading-none tracking-tight text-accent transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      <BookOpen className="brand-ribbon h-9 w-7" strokeWidth={1.5} aria-hidden="true" />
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
