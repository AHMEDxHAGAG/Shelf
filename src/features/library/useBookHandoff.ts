import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "@/api/generated/schema";
import type { BookHandoff, RoomPresenceValue } from "./useRoomPresence";

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];

export const HANDOFF_OFFER_TTL_MS = 30_000;
const MAX_TRACKED_IDS = 64;

export interface PendingOutgoingHandoff {
  id: string;
  to: string;
  bookId: string;
  sentAtMs: number;
  expiresAtMs: number;
  remainingSeconds: number;
}

export interface IncomingHandoffOffer extends BookHandoff {
  remainingSeconds: number;
}

function createHandoffId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // Fallback below.
  }
  return `ho_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

function rememberId(set: Set<string>, id: string) {
  set.add(id);
  if (set.size > MAX_TRACKED_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

export interface UseBookHandoffOptions {
  spaceId: string;
  currentUserId: string;
  presence: RoomPresenceValue;
  heldBookId?: string;
  cardsById: ReadonlyMap<string, Card>;
  membersById: Readonly<Record<string, Member>>;
  onAcceptBook: (bookId: string) => void;
  onReleaseHeldBook: (bookId: string) => void;
  notify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function useBookHandoff({
  spaceId,
  currentUserId,
  presence,
  heldBookId,
  cardsById,
  membersById,
  onAcceptBook,
  onReleaseHeldBook,
  notify,
}: UseBookHandoffOptions) {
  const [outgoing, setOutgoing] = useState<Omit<PendingOutgoingHandoff, "remainingSeconds"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [clockTick, setClockTick] = useState(0);
  const [handledTick, setHandledTick] = useState(0);

  const serverOffsetRef = useRef(0);
  const handledIncomingRef = useRef<Set<string>>(new Set());
  const seenResponseRef = useRef<Set<string>>(new Set());
  const outgoingRef = useRef(outgoing);
  outgoingRef.current = outgoing;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const onAcceptRef = useRef(onAcceptBook);
  onAcceptRef.current = onAcceptBook;
  const onReleaseRef = useRef(onReleaseHeldBook);
  onReleaseRef.current = onReleaseHeldBook;
  const cardsRef = useRef(cardsById);
  cardsRef.current = cardsById;
  const membersRef = useRef(membersById);
  membersRef.current = membersById;

  useEffect(() => {
    if (!presence.serverTime) return;
    const parsed = Date.parse(presence.serverTime);
    if (Number.isFinite(parsed)) serverOffsetRef.current = parsed - Date.now();
  }, [presence.serverTime]);

  const serverNow = useCallback(() => Date.now() + serverOffsetRef.current, []);

  // Reset handoff state when switching spaces.
  useEffect(() => {
    setOutgoing(null);
    setBusy(false);
    handledIncomingRef.current = new Set();
    seenResponseRef.current = new Set();
    setHandledTick((t) => t + 1);
  }, [spaceId]);

  const memberName = useCallback(
    (userId: string) => membersRef.current[userId]?.profile.display_name ?? "Reader",
    [],
  );

  const bookTitle = useCallback(
    (bookId: string) => cardsRef.current.get(bookId)?.title ?? "book",
    [],
  );

  // Process recipient-only responses and cancellations from the presence snapshot.
  useEffect(() => {
    const items = presence.handoffs;
    if (!items || items.length === 0) return;

    let incomingChanged = false;
    for (const h of items) {
      if (h.to !== currentUserId) continue;

      if (h.status === "cancelled") {
        if (!handledIncomingRef.current.has(h.id)) {
          rememberId(handledIncomingRef.current, h.id);
          incomingChanged = true;
          notifyRef.current(`${memberName(h.from)} cancelled the book offer`, "info");
        }
        continue;
      }

      if (h.status !== "accepted" && h.status !== "declined") continue;
      const responseKey = `${h.id}:${h.status}`;
      if (seenResponseRef.current.has(responseKey)) continue;
      const pending = outgoingRef.current;
      if (!pending || pending.id !== h.id || pending.to !== h.from) continue;

      rememberId(seenResponseRef.current, responseKey);
      setOutgoing(null);
      if (h.status === "accepted") {
        onReleaseRef.current(h.book_id);
        notifyRef.current(`${memberName(h.from)} took “${bookTitle(h.book_id)}”`, "success");
      } else {
        notifyRef.current(`${memberName(h.from)} declined “${bookTitle(h.book_id)}”`, "info");
      }
    }

    if (incomingChanged) setHandledTick((t) => t + 1);
  }, [bookTitle, currentUserId, memberName, presence.handoffs]);

  const rawIncoming = useMemo(() => {
    const items = presence.handoffs ?? [];
    const now = serverNow();
    return items.filter(
      (h) =>
        h.status === "offer" &&
        h.to === currentUserId &&
        h.from !== currentUserId &&
        !handledIncomingRef.current.has(h.id) &&
        cardsById.has(h.book_id) &&
        Date.parse(h.expires_at) > now,
    );
  }, [cardsById, clockTick, currentUserId, handledTick, presence.handoffs, serverNow]);

  // Tick countdowns only while an offer is active.
  useEffect(() => {
    if (!outgoing && rawIncoming.length === 0) return;
    const timer = window.setInterval(() => setClockTick((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [outgoing, rawIncoming.length]);

  // Clear expired outgoing offers on the client using the synced server clock.
  useEffect(() => {
    if (!outgoing) return;
    if (serverNow() < outgoing.expiresAtMs) return;
    const expired = outgoing;
    setOutgoing(null);
    notifyRef.current(
      `Offer of “${bookTitle(expired.bookId)}” to ${memberName(expired.to)} expired`,
      "info",
    );
  }, [bookTitle, clockTick, memberName, outgoing, serverNow]);

  // Cancel any pending offer if the sender puts down or swaps away from the offered book.
  useEffect(() => {
    if (!outgoing || heldBookId === outgoing.bookId || !presence.command) return;
    setOutgoing(null);
    rememberId(seenResponseRef.current, `${outgoing.id}:cancelled`);
    void presence.command({
      handoff: {
        id: outgoing.id,
        to: outgoing.to,
        book_id: outgoing.bookId,
        status: "cancelled",
      },
    });
  }, [heldBookId, outgoing, presence.command]);

  const pendingOutgoing: PendingOutgoingHandoff | null = useMemo(() => {
    if (!outgoing) return null;
    const remainingSeconds = Math.max(0, Math.ceil((outgoing.expiresAtMs - serverNow()) / 1000));
    if (remainingSeconds <= 0) return null;
    return { ...outgoing, remainingSeconds };
  }, [clockTick, outgoing, serverNow]);

  const incomingOffers: IncomingHandoffOffer[] = useMemo(() => {
    const now = serverNow();
    return rawIncoming
      .map((h) => ({
        ...h,
        remainingSeconds: Math.max(0, Math.ceil((Date.parse(h.expires_at) - now) / 1000)),
      }))
      .filter((h) => h.remainingSeconds > 0);
  }, [clockTick, rawIncoming, serverNow]);

  const offerBook = useCallback(
    async (recipientId: string): Promise<boolean> => {
      if (!heldBookId || !recipientId || recipientId === currentUserId) return false;
      if (presence.status !== "live" || !presence.command || busyRef.current) return false;

      const id = createHandoffId();
      const targetName = memberName(recipientId);
      const title = bookTitle(heldBookId);
      setBusy(true);
      try {
        const ok = await presence.command({
          handoff: { id, to: recipientId, book_id: heldBookId, status: "offer" },
        });
        if (!ok) {
          notifyRef.current(`${targetName} isn’t available for this book right now.`, "error");
          return false;
        }
        const now = serverNow();
        setOutgoing({
          id,
          to: recipientId,
          bookId: heldBookId,
          sentAtMs: now,
          expiresAtMs: now + HANDOFF_OFFER_TTL_MS,
        });
        notifyRef.current(`Offering “${title}” to ${targetName}`, "info");
        return true;
      } finally {
        setBusy(false);
      }
    },
    [bookTitle, currentUserId, heldBookId, memberName, presence.command, presence.status, serverNow],
  );

  const cancelOutgoing = useCallback(
    async (silent = false): Promise<boolean> => {
      const pending = outgoingRef.current;
      if (!pending || !presence.command) return false;
      setOutgoing(null);
      rememberId(seenResponseRef.current, `${pending.id}:cancelled`);
      const ok = await presence.command({
        handoff: {
          id: pending.id,
          to: pending.to,
          book_id: pending.bookId,
          status: "cancelled",
        },
      });
      if (!silent) {
        notifyRef.current(
          ok
            ? `Cancelled offer to ${memberName(pending.to)}`
            : `Offer to ${memberName(pending.to)} has already ended.`,
          "info",
        );
      }
      return ok;
    },
    [memberName, presence.command],
  );

  const cancelIfHolding = useCallback(
    (bookId?: string) => {
      const pending = outgoingRef.current;
      if (!pending) return;
      if (!bookId || pending.bookId === bookId) {
        void cancelOutgoing(true);
      }
    },
    [cancelOutgoing],
  );

  const acceptOffer = useCallback(
    async (offer: BookHandoff): Promise<boolean> => {
      if (!presence.command || busyRef.current) return false;
      if (!cardsRef.current.has(offer.book_id)) {
        rememberId(handledIncomingRef.current, offer.id);
        setHandledTick((t) => t + 1);
        notifyRef.current("That book is no longer in this library.", "error");
        return false;
      }
      setBusy(true);
      rememberId(handledIncomingRef.current, offer.id);
      setHandledTick((t) => t + 1);
      try {
        const ok = await presence.command({
          handoff: {
            id: offer.id,
            to: offer.from,
            book_id: offer.book_id,
            status: "accepted",
          },
        });
        if (!ok) {
          notifyRef.current("This book offer is no longer available.", "error");
          return false;
        }
        onAcceptRef.current(offer.book_id);
        notifyRef.current(
          `You took “${bookTitle(offer.book_id)}” from ${memberName(offer.from)}`,
          "success",
        );
        return true;
      } finally {
        setBusy(false);
      }
    },
    [bookTitle, memberName, presence.command],
  );

  const declineOffer = useCallback(
    async (offer: BookHandoff): Promise<boolean> => {
      if (!presence.command || busyRef.current) return false;
      setBusy(true);
      rememberId(handledIncomingRef.current, offer.id);
      setHandledTick((t) => t + 1);
      try {
        const ok = await presence.command({
          handoff: {
            id: offer.id,
            to: offer.from,
            book_id: offer.book_id,
            status: "declined",
          },
        });
        if (ok) {
          notifyRef.current(
            `Declined “${bookTitle(offer.book_id)}” from ${memberName(offer.from)}`,
            "info",
          );
        }
        return ok;
      } finally {
        setBusy(false);
      }
    },
    [bookTitle, memberName, presence.command],
  );

  return {
    pendingOutgoing,
    incomingOffers,
    busy,
    offerBook,
    cancelOutgoing,
    cancelIfHolding,
    acceptOffer,
    declineOffer,
  };
}
