import { useEffect, useState } from "react";
import { cx } from "./cx";

export interface AvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

const sizeClasses: Record<NonNullable<AvatarProps["size"]>, string> = {
  xs: "h-5 w-5 text-[10px]",
  sm: "h-7 w-7 text-xs",
  md: "h-9 w-9 text-sm",
  lg: "h-12 w-12 text-base",
};

const tonePalette = [
  "bg-[var(--shelf-reader-0-soft)] text-[var(--shelf-reader-0-text)]",
  "bg-[var(--shelf-reader-self-soft)] text-[var(--shelf-reader-self-text)]",
  "bg-[var(--shelf-reader-1-soft)] text-[var(--shelf-reader-1-text)]",
  "bg-[var(--shelf-reader-2-soft)] text-[var(--shelf-reader-2-text)]",
  "bg-[var(--shelf-reader-3-soft)] text-[var(--shelf-reader-3-text)]",
] as const;

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = Array.from(parts[0] ?? "")[0] ?? "";
  if (parts.length === 1) return first.toUpperCase();
  const last = Array.from(parts[parts.length - 1] ?? "")[0] ?? "";
  return `${first}${last}`.toUpperCase();
}

export function Avatar({ name, avatarUrl, size = "sm", className }: AvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedUrl(null);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl) && failedUrl !== avatarUrl;
  const tone = tonePalette[hashString(name) % tonePalette.length] ?? tonePalette[0];

  if (showImage && avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        onError={() => setFailedUrl(avatarUrl)}
        className={cx(
          "shrink-0 rounded-full object-cover ring-1 ring-line",
          sizeClasses[size],
          className,
        )}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={name}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-full font-medium ring-1 ring-line/70 select-none",
        sizeClasses[size],
        tone,
        className,
      )}
    >
      {getInitials(name)}
    </span>
  );
}
