import { ArrowRightLeft, Check, X } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Avatar, BookCover, Button } from "@/ui";
import type { IncomingHandoffOffer, PendingOutgoingHandoff } from "./useBookHandoff";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

export function BookHandoffOverlay({
  incoming,
  outgoing,
  cardsById,
  membersById,
  busy,
  onAccept,
  onDecline,
  onCancelOutgoing,
}: {
  incoming: IncomingHandoffOffer[];
  outgoing: PendingOutgoingHandoff | null;
  cardsById: ReadonlyMap<string, Card>;
  membersById: Readonly<Record<string, Member>>;
  busy: boolean;
  onAccept: (offer: IncomingHandoffOffer) => void;
  onDecline: (offer: IncomingHandoffOffer) => void;
  onCancelOutgoing: () => void;
}) {
  const offer = incoming[0];
  if (!offer && !outgoing) return null;

  if (offer) {
    const sender = membersById[offer.from]?.profile;
    const senderName = sender?.display_name ?? "A reader";
    const book = cardsById.get(offer.book_id);
    if (!book) return null;
    return (
      <section
        className="library-plaque library-handoff-card"
        role="region"
        aria-label={`Book offer from ${senderName}`}
        aria-live="polite"
        data-testid="book-handoff-incoming"
      >
        <div className="flex items-start gap-3">
          <BookCover
            id={book.id}
            title={book.title}
            cover={book.cover}
            size="sm"
            decorative
            className="h-14 w-10 shrink-0 rounded-[3px] shadow-md"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <Avatar name={senderName} avatarUrl={sender?.avatar_url} size="xs" />
              <span className="truncate font-medium text-ink" dir="auto">{senderName}</span>
              <span className="shrink-0">offers you</span>
            </div>
            <p className="mt-0.5 truncate font-serif text-sm font-semibold text-ink" dir="auto">
              {book.title}
            </p>
            <p className="mt-0.5 text-[11px] text-muted tabular-nums">
              {book.author ? `${book.author} · ` : ""}{offer.remainingSeconds}s left
            </p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => onDecline(offer)}
          >
            <X size={13} aria-hidden="true" /> Decline
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => onAccept(offer)}
          >
            <Check size={13} aria-hidden="true" /> Take book
          </Button>
        </div>
      </section>
    );
  }

  if (outgoing) {
    const recipientName = membersById[outgoing.to]?.profile.display_name ?? "reader";
    const title = cardsById.get(outgoing.bookId)?.title ?? "book";
    return (
      <section
        className="library-plaque library-handoff-status"
        role="status"
        aria-live="polite"
        data-testid="book-handoff-outgoing"
      >
        <ArrowRightLeft size={14} className="shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-xs text-ink">
          Offering <span className="font-serif font-semibold" dir="auto">{title}</span> to{" "}
          <span className="font-medium" dir="auto">{recipientName}</span>
          <span className="ml-1.5 text-muted tabular-nums">{outgoing.remainingSeconds}s</span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onCancelOutgoing}
          className="px-2 py-1 text-xs"
        >
          Cancel
        </Button>
      </section>
    );
  }

  return null;
}
