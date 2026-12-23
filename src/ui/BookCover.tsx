import { useEffect, useState } from "react";
import type { components } from "@/api/generated/schema";
import { cx } from "./cx";

type Cover = components["schemas"]["Cover"];

export interface BookCoverProps {
  id: string;
  title: string;
  cover: Cover | null;
  size?: "sm" | "md" | "lg";
  decorative?: boolean;
  className?: string;
}

const spineSwatches = [
  { bg: "#6f3326", fg: "#f9ece2", accent: "#c77d64" },
  { bg: "#2f4a3f", fg: "#ecf3ef", accent: "#7ea393" },
  { bg: "#324461", fg: "#ecf0f7", accent: "#8098bd" },
  { bg: "#6c4f28", fg: "#f7f0e4", accent: "#c9a26b" },
  { bg: "#573952", fg: "#f5edf3", accent: "#b189aa" },
  { bg: "#4a433d", fg: "#f3eee8", accent: "#a89d91" },
] as const;

export function getBookSwatch(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return spineSwatches[Math.abs(hash) % spineSwatches.length] ?? spineSwatches[0];
}

const sizeClasses: Record<NonNullable<BookCoverProps["size"]>, string> = {
  sm: "h-14 w-10 text-xs rounded-[3px]",
  md: "h-28 w-20 text-sm rounded-[4px]",
  lg: "h-44 w-30 text-base rounded-[5px]",
};

export function BookCover({ id, title, cover, size = "md", decorative = false, className }: BookCoverProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const coverUrl = cover?.public_url ?? null;

  useEffect(() => {
    setFailedUrl(null);
  }, [coverUrl]);

  const showImage = Boolean(coverUrl) && failedUrl !== coverUrl;
  const swatch = getBookSwatch(`${id}:${title}`);

  if (showImage && coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={decorative ? "" : `Cover of ${title}`}
        aria-hidden={decorative || undefined}
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        onError={() => setFailedUrl(coverUrl)}
        className={cx(
          "shrink-0 object-cover shadow-sm ring-1 ring-ink/15",
          sizeClasses[size],
          className,
        )}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      style={{ backgroundColor: swatch.bg, color: swatch.fg }}
      className={cx(
        "relative flex shrink-0 flex-col items-center justify-between overflow-hidden px-1.5 py-2 text-center shadow-sm ring-1 ring-ink/20 select-none",
        sizeClasses[size],
        className,
      )}
    >
      <span
        className="absolute inset-y-0 left-0 w-1 opacity-30"
        style={{ background: "linear-gradient(90deg, rgba(0,0,0,0.45), transparent)" }}
      />
      <span
        className="h-0.5 w-3/4 rounded-full opacity-70"
        style={{ backgroundColor: swatch.accent }}
      />
      {decorative ? (
        <span
          className="h-2.5 w-2.5 rotate-45 border opacity-55"
          style={{ borderColor: swatch.accent }}
        />
      ) : (
        <span
          dir="auto"
          className={cx(
            "font-serif leading-tight font-medium",
            size === "sm" ? "line-clamp-2 text-[9px]" : "line-clamp-4 text-xs",
          )}
        >
          {title}
        </span>
      )}
      <span
        className="h-0.5 w-1/2 rounded-full opacity-70"
        style={{ backgroundColor: swatch.accent }}
      />
    </div>
  );
}
