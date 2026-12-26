import { Input } from "@/ui/Fields";
import { useEffect, useRef, useState } from "react";
import { MessageCircle, Minus, Send } from "lucide-react";
import { Avatar, Button } from "@/ui";
import type { components } from "@/api/generated/schema";
import type { RoomPresenceValue } from "./useRoomPresence";

type Member = components["schemas"]["Member"];

interface Message {
  id: string;
  userId: string;
  text: string;
  until: string;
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
  const launcher = useRef<HTMLButtonElement>(null);
  const follow = useRef(true);
  const transcript = useRef<HTMLDivElement>(null);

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
    if (hidden) setOpen(false);
  }, [hidden]);

  // Presence accepts one message per user every three seconds.
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 3000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const unread = open ? 0 : messages.slice(messages.findIndex(message => message.id === lastRead) + 1)
    .filter(message => message.userId !== currentUserId).length;
  const connected = presence.status === "live" && Boolean(presence.sendMessage);
  const minimize = () => {
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus());
  };

  if (hidden) return null;

  return (
    <div className="library-room-chat">
        <button type="button" className="library-plaque library-pill-btn" ref={launcher} aria-expanded={open} onClick={() => { follow.current = true; setOpen(!open); }}
          aria-label={unread ? `Chat in this library, ${unread} unread` : "Chat in this library"}>
          <MessageCircle size={16} aria-hidden="true" /> <span className="library-desktop-only">Chat</span>
          {unread > 0 && <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] text-surface">{unread}</span>}
        </button>
      {open && (
        <section className="library-plaque library-chat-panel" aria-label="Room chat" onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); minimize(); }
        }}>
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
          <form onSubmit={async event => {
            event.preventDefault();
            const message = draft.trim();
            if (!message || !connected || cooldown || sending) return;
            setError(false);
            setSending(true);
            try {
              if (await presence.sendMessage?.(message)) {
                follow.current = true;
                setDraft("");
                setCooldown(true);
                const el = transcript.current;
                if (el) el.scrollTop = el.scrollHeight;
              }
              else setError(true);
            } catch {
              setError(true);
            } finally {
              setSending(false);
            }
          }}>
            <div className="flex items-center gap-2">
              <Input autoFocus dir="auto" maxLength={160} value={draft} readOnly={sending} placeholder="Message the room"
                aria-label="Message the room" onChange={event => { setDraft(event.target.value); setError(false); }} />
              <Button type="submit" variant="primary" size="sm" aria-label="Send" className="min-h-10 px-3"
                disabled={!connected || !draft.trim() || cooldown || sending}><Send size={16} aria-hidden="true" /></Button>
            </div>
            {error
              ? <p className="text-xs text-danger-text" role="alert">Couldn’t send. Try again in a few seconds.</p>
              : <p className="text-[11px] text-muted">{cooldown ? "Sent · Ready to send again shortly" : draft.length >= 130 ? `${draft.length} / 160` : "Messages stay here until you leave."}</p>}
          </form>
        </section>
      )}
    </div>
  );
}
