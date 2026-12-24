import { useId } from "react";
import { ArrowUpRight } from "lucide-react";
import { Avatar, BookCover, cx } from "@/ui";
import { formatReaderStatusLabel, READING_STATUS_META } from "./readingStatus";
import type { Card, Member, Reader } from "./types";

interface BookIndexProps {
  books: Card[];
  userId: string;
  membersById?: Readonly<Record<string, Member>>;
  onSelect: (id: string) => void;
  onBookSound?: () => void;
}

const MAX_SHOWN_OTHER_AVATARS = 3;
const MAX_SHOWN_OTHER_SUMMARY = 2;

function readerName(
  reader: Reader,
  membersById?: Readonly<Record<string, Member>>,
): string {
  return membersById?.[reader.user_id]?.profile?.display_name ?? "Reader";
}

function readerSummary(
  readers: Reader[],
  membersById?: Readonly<Record<string, Member>>,
): string {
  const details = readers.slice(0, 3).map((reader) => {
    return `${readerName(reader, membersById)}: ${formatReaderStatusLabel(reader)}`;
  });
  if (readers.length > 3) details.push(`and ${readers.length - 3} more readers`);
  return details.join(". ");
}

function formatVisibleOtherSummary(
  others: Reader[],
  membersById?: Readonly<Record<string, Member>>,
): string {
  const details = others
    .slice(0, MAX_SHOWN_OTHER_SUMMARY)
    .map((reader) => `${readerName(reader, membersById)}: ${formatReaderStatusLabel(reader)}`);
  const remaining = others.length - MAX_SHOWN_OTHER_SUMMARY;
  if (remaining > 0) details.push(`+${remaining} more`);
  return details.join(" · ");
}

function OtherReaderAvatar({
  name,
  avatarUrl,
  reader,
}: {
  name: string;
  avatarUrl?: string | null;
  reader: Reader;
}) {
  const ringColor =
    reader.status === "paused"
      ? "var(--shelf-reader-2-ring)"
      : reader.status === "dnf"
        ? "var(--shelf-reader-0-ring)"
        : "var(--shelf-accent)";
  const progress =
    reader.status === "finished"
      ? 100
      : Math.max(0, Math.min(100, reader.percent ?? 0));

  return (
    <span
      className="inline-flex rounded-full p-[1.5px] ring-1 ring-canvas transition-colors group-hover:ring-surface"
      style={{
        background: `conic-gradient(${ringColor} ${progress}%, var(--shelf-line) 0)`,
      }}
      title={`${name}: ${formatReaderStatusLabel(reader)}`}
    >
      <Avatar
        name={name}
        avatarUrl={avatarUrl}
        size="xs"
        className="h-[18px] w-[18px] text-[9px] ring-0"
      />
    </span>
  );
}

export function BookIndex({
  books,
  userId,
  membersById,
  onSelect,
  onBookSound,
}: BookIndexProps) {
  const indexId = useId();
  return (
    <ul aria-label="Book index" className="divide-y divide-line border-y border-line">
      {books.map((book, index) => {
        const mine = book.readers.find((reader) => reader.user_id === userId);
        const others = book.readers.filter((reader) => reader.user_id !== userId);
        const percent = mine?.percent;
        const statusMeta = mine?.status ? READING_STATUS_META[mine.status] : null;
        const descriptionId = `${indexId}-${book.id}`;
        const hasReaders = book.readers.length > 0;
        const shownOthers = others.slice(0, MAX_SHOWN_OTHER_AVATARS);
        const extraAvatars = others.length - shownOthers.length;
        const fullOtherSummary = others.length > 0 ? readerSummary(others, membersById) : "";
        const visibleOtherSummary =
          others.length > 0 ? formatVisibleOtherSummary(others, membersById) : "";

        return (
          <li key={book.id} className="index-entry" style={{ animationDelay: `${Math.min(index, 10) * 25}ms` }}>
            <button
              className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-surface sm:gap-5 sm:px-3"
              aria-describedby={hasReaders ? descriptionId : undefined}
              onClick={() => {
                onBookSound?.();
                onSelect(book.id);
              }}
            >
              <BookCover id={book.id} title={book.title} cover={book.cover} size="sm" decorative />
              <span className="min-w-0 flex-1 wrap-anywhere" dir="auto">
                <span className="block font-serif text-xl leading-tight text-accent sm:text-2xl">{book.title}</span>
                <span className="block text-xs text-muted sm:text-sm">{book.author}</span>
                {others.length > 0 && (
                  <span className="mt-1.5 flex min-w-0 items-center gap-2" aria-hidden="true">
                    <span className="flex shrink-0 items-center -space-x-1.5">
                      {shownOthers.map((reader) => {
                        const profile = membersById?.[reader.user_id]?.profile;
                        return (
                          <OtherReaderAvatar
                            key={`${reader.user_id}:${profile?.avatar_url ?? ""}`}
                            name={readerName(reader, membersById)}
                            avatarUrl={profile?.avatar_url}
                            reader={reader}
                          />
                        );
                      })}
                      {extraAvatars > 0 && (
                        <span
                          className="inline-flex h-[21px] min-w-[21px] items-center justify-center rounded-full border border-canvas bg-canvas px-1 text-[10px] font-semibold text-muted ring-1 ring-line tabular-nums group-hover:border-surface group-hover:bg-surface"
                          title={fullOtherSummary}
                        >
                          +{extraAvatars}
                        </span>
                      )}
                    </span>
                    <span
                      className="min-w-0 truncate text-xs text-muted"
                      title={fullOtherSummary}
                    >
                      {visibleOtherSummary}
                    </span>
                  </span>
                )}
              </span>
              {statusMeta && (
                <span
                  className={cx(
                    "shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
                    statusMeta.badgeClass,
                  )}
                >
                  {statusMeta.shortLabel}
                </span>
              )}
              {percent != null && (
                <span className="w-16 text-right text-xs font-medium text-accent tabular-nums sm:w-32">
                  <span className="sr-only">Your progress </span>{percent}%
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-line">
                    <span className="index-progress block h-full bg-accent" style={{ width: `${percent}%` }} />
                  </span>
                </span>
              )}
              <ArrowUpRight aria-hidden="true" size={17} className="text-muted motion-safe:transition-transform motion-safe:group-hover:translate-x-1" />
            </button>
            {hasReaders && (
              <span id={descriptionId} className="sr-only">
                {readerSummary(book.readers, membersById)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
