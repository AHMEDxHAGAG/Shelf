import { Input } from "@/ui/Fields";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageCircle, Minus, Send } from "lucide-react";
import { hasKeyboardOverlay, isEditableTarget } from "@/features/shortcuts/useGlobalShortcuts";
import { Avatar, Button } from "@/ui";
import type { components } from "@/api/generated/schema";
import { formatRestrictionExpiry, isChatMuted } from "@/features/members/presets";
import type { RoomPresenceValue } from "./useRoomPresence";

type Member = components["schemas"]["Member"];

interface Message {
  id: string;
  userId: string;
  text: string;
  until: string;
}

const TYPING_IDLE_MS = 2_500;

function isImeEvent(event: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return Boolean(native.isComposing || (native as KeyboardEvent).keyCode === 229);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'button, a[href], summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [data-bay-book]',
    ),
  );
}

function isBlockedOpenTarget(target: EventTarget | null): boolean {
  if (isEditableTarget(target) || isInteractiveTarget(target)) return true;
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('[role="dialog"], .library-guide, .room-dial, .library-seated-prompt'));
}

export function RoomChat({
  presence, members, currentUserId, hidden,
}: {
  presence: RoomPresenceValue;
  members: Readonly<Record<string, Member>>;
  currentUserId: string;
  hidden: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [error, setError] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [lastRead, setLastRead] = useState<string>();
  const [typingTick, setTypingTick] = useState(0);
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const typingIdleTimer = useRef<number | undefined>(undefined);
  const typingExpiriesRef = useRef(new Map<string, number>());
  const follow = useRef(true);
  const transcript = useRef<HTMLDivElement>(null);
  const setTypingRef = useRef(presence.setTyping);
  setTypingRef.current = presence.setTyping;

  const connected = presence.status === "live" && Boolean(presence.sendMessage);
  const chatMuted = isChatMuted(presence.myRestrictions);
  const chatMutedLabel = chatMuted
    ? `Muted in chat ${formatRestrictionExpiry(presence.myRestrictions?.chat_muted_until, Boolean(presence.myRestrictions?.chat_muted_forever))}`
    : null;

  const stopTyping = useCallback(() => {
    window.clearTimeout(typingIdleTimer.current);
    typingIdleTimer.current = undefined;
    setTypingRef.current?.(false);
  }, []);

  const focusInput = useCallback(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const openChat = useCallback(() => {
    follow.current = true;
    setOpen(true);
    focusInput();
  }, [focusInput]);

  const minimize = useCallback(() => {
    stopTyping();
    composingRef.current = false;
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus());
  }, [stopTyping]);

  useEffect(() => {
    const incoming = presence.roster.flatMap(({ user_id, message, message_until }) =>
      message && message_until ? [{ id: `${user_id}:${message_until}`, userId: user_id, text: message, until: message_until }] : [],
    );
    if (!incoming.length) return;
    setMessages(previous => {
      const ids = new Set(previous.map(message => message.id));
      const fresh = incoming.filter(message => !ids.has(message.id));
      if (!fresh.length) return previous;
      return [...previous, ...fresh].sort((a, b) => Date.parse(a.until) - Date.parse(b.until)).slice(-40);
    });
  }, [presence.roster]);

  useEffect(() => {
    if (!open) return;
    setLastRead(messages.at(-1)?.id);
    const el = transcript.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [open, messages]);

  useEffect(() => {
    if (hidden) {
      stopTyping();
      composingRef.current = false;
      setOpen(false);
    }
  }, [hidden, stopTyping]);

  useEffect(() => {
    if (!open || !connected) stopTyping();
  }, [open, connected, stopTyping]);

  useEffect(() => () => stopTyping(), [stopTyping]);

  // Presence accepts one message per user every three seconds.
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 3000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  // Enter opens and focuses when closed; Escape closes when open. Respect other inputs and IME.
  useEffect(() => {
    if (hidden) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isImeEvent(event) || composingRef.current) return;
      if (!open) {
        if (event.key !== "Enter") return;
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (hasKeyboardOverlay() || isBlockedOpenTarget(event.target)) return;
        event.preventDefault();
        openChat();
        return;
      }
      if (event.key !== "Escape") return;
      if (hasKeyboardOverlay(false)) return;
      const inPanel = event.target instanceof Node && Boolean(panel.current?.contains(event.target));
      if (!inPanel && isEditableTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      minimize();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hidden, minimize, open, openChat]);

  // Track other browsing members who are currently typing, anchored to local clock for offline expiry.
  const activeTypers = useMemo(() => {
    const serverNow = Date.parse(presence.serverTime ?? "");
    if (!Number.isFinite(serverNow)) {
      typingExpiriesRef.current.clear();
      return [];
    }
    const now = Date.now();
    const seen = new Set<string>();
    const results: Array<{ userId: string; name: string; ms: number }> = [];
    for (const entry of presence.roster) {
      if (entry.user_id === currentUserId || entry.state === "reading" || !entry.typing_until) continue;
      const key = `${entry.user_id}:${entry.typing_until}`;
      seen.add(key);
      let expiry = typingExpiriesRef.current.get(key);
      if (expiry === undefined) {
        const remaining = Math.min(10_000, Date.parse(entry.typing_until) - serverNow);
        if (!(remaining > 0)) continue;
        expiry = now + remaining;
        typingExpiriesRef.current.set(key, expiry);
      }
      const ms = expiry - now;
      if (ms > 0) {
        const name = members[entry.user_id]?.profile?.display_name ?? "Someone";
        results.push({ userId: entry.user_id, name, ms });
      }
    }
    for (const key of [...typingExpiriesRef.current.keys()]) {
      if (!seen.has(key)) typingExpiriesRef.current.delete(key);
    }
    return results;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserId, members, presence.roster, presence.serverTime, typingTick]);

  const typingSignature = presence.roster
    .map(entry => (entry.user_id !== currentUserId && entry.state !== "reading" ? entry.typing_until ?? "" : ""))
    .join("|");

  useEffect(() => {
    if (!activeTypers.length) return;
    const soonest = Math.min(...activeTypers.map(t => t.ms));
    const timer = window.setTimeout(() => setTypingTick(tick => tick + 1), Math.min(10_000, soonest + 25));
    return () => window.clearTimeout(timer);
    // Re-arm whenever the roster's typing timestamps change.
  }, [activeTypers.length, typingSignature, presence.serverTime]);

  const submitMessage = useCallback(async () => {
    const message = draft.trim();
    if (!message || !connected || chatMuted || cooldown || sending) return;
    setError(false);
    setSending(true);
    window.clearTimeout(typingIdleTimer.current);
    typingIdleTimer.current = undefined;
    try {
      if (await presence.sendMessage?.(message)) {
        follow.current = true;
        setDraft("");
        setCooldown(true);
        const el = transcript.current;
        if (el) el.scrollTop = el.scrollHeight;
        focusInput();
      } else {
        setError(true);
      }
    } catch {
      setError(true);
    } finally {
      setSending(false);
    }
  }, [connected, cooldown, draft, focusInput, presence, sending]);

  const unread = open ? 0 : messages.slice(messages.findIndex(message => message.id === lastRead) + 1)
    .filter(message => message.userId !== currentUserId).length;

  const typingLabel =
    activeTypers.length === 1
      ? `${activeTypers[0]!.name} is typing…`
      : activeTypers.length > 1
        ? `${activeTypers.length} people are typing…`
        : null;

  if (hidden) return null;

  return (
    <div className="library-room-chat">
      {open && (
        <section
          ref={panel}
          className="library-plaque library-chat-panel"
          aria-label="Room chat"
          onKeyDown={event => {
            if (event.key === "Escape" && !isImeEvent(event) && !composingRef.current) {
              event.preventDefault();
              event.stopPropagation();
              minimize();
            }
          }}
        >
          <header>
            <MessageCircle size={17} className="shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <h2 className="font-serif text-base font-semibold text-ink">Room chat</h2>
              <p className="text-xs text-muted">{connected ? `${presence.onlineCount} online` : presence.status === "connecting" ? "Connecting…" : "Offline"}</p>
            </div>
            <button type="button" className="library-pill-btn" aria-label="Minimize chat" onClick={minimize}><Minus size={16} /></button>
          </header>
          <div className="library-chat-transcript" role="log" aria-label="Recent room messages" ref={transcript}
            onScroll={event => {
              const el = event.currentTarget;
              follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
            }}>
            {messages.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted">No messages yet. Say hello to the room.</p>}
            {messages.map(message => {
              const self = message.userId === currentUserId;
              const profile = members[message.userId]?.profile;
              const name = self ? "You" : profile?.display_name ?? "Reader";
              return (
                <article key={message.id} data-self={self} className="library-chat-message">
                  {!self && <Avatar name={name} avatarUrl={profile?.avatar_url} size="xs" />}
                  <div className="min-w-0">
                    <p className="mb-0.5 text-[11px] font-semibold text-muted" dir="auto">{name}</p>
                    <p className="library-chat-bubble text-sm text-ink" dir="auto">{message.text}</p>
                  </div>
                </article>
              );
            })}
          </div>
          {typingLabel && (
            <p className="library-chat-typing" role="status" aria-live="polite" dir="auto">
              <span className="library-typing-dots" aria-hidden="true">
                <span className="library-typing-dot" />
                <span className="library-typing-dot" />
                <span className="library-typing-dot" />
              </span>
              <span>{typingLabel}</span>
            </p>
          )}
          <form onSubmit={event => {
            event.preventDefault();
            if (composingRef.current) return;
            void submitMessage();
          }}>
            <div className="flex items-center gap-2">
              <Input
                ref={inputRef}
                autoFocus
                dir="auto"
                maxLength={160}
                value={draft}
                disabled={chatMuted}
                readOnly={sending}
                placeholder={chatMuted ? "Chat muted" : "Message the room"}
                aria-label="Message the room"
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={event => {
                  if (event.key !== "Enter") return;
                  if (isImeEvent(event) || composingRef.current) {
                    event.preventDefault();
                    return;
                  }
                  if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
                  event.preventDefault();
                  if (!event.nativeEvent.repeat) void submitMessage();
                }}
                onChange={event => {
                  const next = event.target.value;
                  setDraft(next);
                  setError(false);
                  if (!connected || hidden || !open) return;
                  if (next.trim().length > 0) {
                    presence.setTyping?.(true);
                    window.clearTimeout(typingIdleTimer.current);
                    typingIdleTimer.current = window.setTimeout(() => {
                      typingIdleTimer.current = undefined;
                      setTypingRef.current?.(false);
                    }, TYPING_IDLE_MS);
                  } else {
                    stopTyping();
                  }
                }}
              />
              <Button type="submit" variant="primary" size="sm" aria-label="Send" className="min-h-10 px-3"
                disabled={!connected || chatMuted || !draft.trim() || cooldown || sending}><Send size={16} aria-hidden="true" /></Button>
            </div>
            {chatMuted && chatMutedLabel
              ? <p className="text-xs text-warning-text" role="status">{chatMutedLabel}</p>
              : error
                ? <p className="text-xs text-danger-text" role="alert">Couldn’t send. Try again in a few seconds.</p>
                : <p className="text-[11px] text-muted">{cooldown ? "Sent · Ready to send again shortly" : draft.length >= 130 ? `${draft.length} / 160` : "Messages stay here until you leave."}</p>}
          </form>
        </section>
      )}
      <button
        type="button"
        className="library-plaque library-pill-btn"
        ref={launcher}
        aria-expanded={open}
        aria-keyshortcuts="Enter"
        onClick={() => (open ? minimize() : openChat())}
        aria-label={unread ? `Chat in this library, ${unread} unread` : "Chat in this library"}
      >
        <MessageCircle size={16} aria-hidden="true" /> <span>Chat</span>
        {unread > 0
          ? <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] text-surface">{unread}</span>
          : !open && <kbd className="library-desktop-only library-chat-kbd" aria-hidden="true">Enter</kbd>}
      </button>
    </div>
  );
}
