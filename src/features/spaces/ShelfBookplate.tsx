import { BookOpen } from "lucide-react";
import { cx } from "@/ui";
import bookplate from "./shelf-bookplate.webp";

export function ShelfBrand() {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 font-serif text-[1.35rem] leading-none tracking-tight text-accent">
      <BookOpen className="h-[1.05rem] w-[1.05rem]" strokeWidth={1.5} aria-hidden="true" />
      Shelf
    </span>
  );
}

export function ShelfBookplate({ className }: { className?: string }) {
  return (
    <div className={cx("relative overflow-hidden border border-line bg-[#ece7d7]", className)} aria-hidden="true">
      <img src={bookplate} alt="" width={1000} height={1000} className="block h-auto w-full" />
      <span className="pointer-events-none absolute inset-2.5 border border-[#6b6948]/25 sm:inset-3.5" />
    </div>
  );
}
