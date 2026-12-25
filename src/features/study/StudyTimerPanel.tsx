import { useMemo, useState, type FormEvent } from "react";
import { BookOpen, Eye, EyeOff, Pause, Play, Square, Trash2 } from "lucide-react";
import { Button, ErrorBanner, SelectMenu } from "@/ui";
import { formatClock, formatDurationSummary, type StudySession } from "./format";

export interface StudyBookOption {
  id: string;
  title: string;
}

export interface StudyTimerPanelProps {
  session: StudySession | null;
  elapsedSeconds: number;
  shareStudyTime: boolean;
  history: StudySession[];
  books?: StudyBookOption[];
  busy: boolean;
  error?: string;
  onStart: (label: string, bookId?: string | null) => Promise<unknown>;
  onPause: () => Promise<unknown>;
  onResume: () => Promise<unknown>;
  onFinish: () => Promise<unknown>;
  onDelete?: (sessionId: string) => Promise<unknown>;
  onTogglePrivacy: (nextShare: boolean) => Promise<unknown>;
}

export function StudyTimerPanel({
  session,
  elapsedSeconds,
  shareStudyTime,
  history,
  books = [],
  busy,
  error,
  onStart,
  onPause,
  onResume,
  onFinish,
  onDelete,
  onTogglePrivacy,
}: StudyTimerPanelProps) {
  const [label, setLabel] = useState("");
  const [selectedBookId, setSelectedBookId] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const bookTitlesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of books) map.set(b.id, b.title);
    return map;
  }, [books]);

  async function handleStart(event: FormEvent) {
    event.preventDefault();
    const created = await onStart(label, selectedBookId || null);
    if (created) {
      setLabel("");
      setSelectedBookId("");
    }
  }

  async function handleDiscard() {
    if (!session || !onDelete) return;
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    const deleted = await onDelete(session.id);
    if (deleted) {
      setConfirmDiscard(false);
    }
  }

  const isRunning = session?.status === "running";
  const isPaused = session?.status === "paused";
  const activeBookTitle = session?.book_id ? bookTitlesById.get(session.book_id) : undefined;

  return (
    <div className="space-y-6">
      {error && <ErrorBanner message={error} />}

      {/* Quiet desk-clock hero surface */}
      <section
        aria-label="Active study timer"
        className={
          session
            ? "rounded-r-xl border border-line/85 border-l-2 border-l-accent bg-surface/85 px-5 py-5 transition-colors duration-150 reduce-motion"
            : "rounded-xl border border-line/85 bg-surface/65 px-5 py-5 transition-colors duration-150 reduce-motion"
        }
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">
            <span
              aria-hidden="true"
              className={
                isRunning
                  ? "h-1.5 w-1.5 rounded-full bg-accent animate-pulse"
                  : isPaused
                    ? "h-1.5 w-1.5 rounded-full bg-[var(--shelf-gold)]"
                    : "h-1.5 w-1.5 rounded-full bg-line"
              }
            />
            {isRunning ? "Studying now" : isPaused ? "Paused" : "Ready to study"}
          </span>
          {activeBookTitle ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted">
              <BookOpen size={12} className="shrink-0 text-accent" aria-hidden="true" />
              <span dir="auto" className="truncate max-w-[14rem]">
                {activeBookTitle}
              </span>
            </span>
          ) : null}
        </div>

        <div
          aria-live="off"
          className="mt-2 font-serif text-[3.25rem] leading-none font-normal tracking-[-0.03em] text-ink tabular-nums sm:text-[3.5rem]"
        >
          {formatClock(elapsedSeconds)}
        </div>

        {session ? (
          <div className="mt-4 space-y-4">
            <p dir="auto" className="text-sm font-medium text-ink">
              {session.label ? session.label : <span className="font-normal text-muted italic">Untitled study session</span>}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {isRunning ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDiscard(false);
                    void onPause();
                  }}
                >
                  <Pause size={14} aria-hidden="true" />
                  Pause
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDiscard(false);
                    void onResume();
                  }}
                >
                  <Play size={14} aria-hidden="true" />
                  Resume
                </Button>
              )}
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  setConfirmDiscard(false);
                  void onFinish();
                }}
              >
                <Square size={12} aria-hidden="true" />
                Finish &amp; save
              </Button>
              {onDelete ? (
                <div className="ml-auto flex items-center gap-1.5">
                  {confirmDiscard ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirmDiscard(false)}
                      >
                        Keep
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => void handleDiscard()}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        Discard
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label="Discard session"
                      onClick={() => void handleDiscard()}
                      className="text-muted hover:text-danger-text"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      Discard
                    </Button>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleStart(e)} className="mt-5 space-y-2.5">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                aria-label="Study session name"
                maxLength={120}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="What are you reading? (stays private)"
                className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-canvas/80 px-3 text-sm text-ink placeholder:text-muted/75 focus:border-accent focus:outline-none"
              />
              <Button type="submit" size="sm" variant="primary" disabled={busy} className="h-10 px-4">
                <Play size={14} aria-hidden="true" />
                Start
              </Button>
            </div>
            {books.length > 0 ? (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-muted">Book</span>
                <SelectMenu
                  aria-label="Link a book to study session"
                  size="sm"
                  value={selectedBookId}
                  onChange={setSelectedBookId}
                  options={[
                    { value: "", label: "No book linked" },
                    ...books.map((book) => ({ value: book.id, label: book.title })),
                  ]}
                  className="min-w-0 max-w-xs flex-1"
                />
              </div>
            ) : null}
          </form>
        )}
      </section>

      {/* Hairline-divided recent sessions */}
      <section aria-label="Recent study sessions" className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">
            Recent sessions
          </h3>
          {history.length > 0 ? (
            <span className="text-[11px] text-muted tabular-nums">
              {history.length} logged
            </span>
          ) : null}
        </div>
        {history.length === 0 ? (
          <p className="border-t border-line/80 py-6 text-center text-xs text-muted">
            No completed sessions yet. Start the clock above to log your reading time.
          </p>
        ) : (
          <ul className="divide-y divide-line/80 border-t border-b border-line/80">
            {history.map((item) => {
              const linkedTitle = item.book_id ? bookTitlesById.get(item.book_id) : undefined;
              return (
                <li
                  key={item.id}
                  className="group flex items-center justify-between gap-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p dir="auto" className="truncate text-sm font-medium text-ink">
                      {item.label || "Untitled study session"}
                    </p>
                    <p className="truncate text-[11px] text-muted tabular-nums">
                      {new Date(item.updated_at).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                      })}
                      {linkedTitle ? ` · ${linkedTitle}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs font-medium text-ink tabular-nums">
                      {formatDurationSummary(item.accumulated_seconds)}
                    </span>
                    {onDelete ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Delete study session ${item.label || "Untitled study session"}`}
                        onClick={() => void onDelete(item.id)}
                        className="rounded-md p-1 text-muted/60 opacity-70 transition-colors hover:bg-danger-soft hover:text-danger-text hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-35 sm:opacity-0 sm:group-hover:opacity-100"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Quiet opt-in privacy toggle row */}
      <section
        aria-label="Leaderboard privacy"
        className="flex items-center justify-between gap-4 border-t border-line/80 pt-4"
      >
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">Share time on this space&apos;s leaderboard</p>
          <p className="mt-0.5 text-xs text-muted">
            Off by default. Only your total time in this space is visible; session names stay private.
          </p>
        </div>
        <Button
          size="sm"
          variant={shareStudyTime ? "secondary" : "ghost"}
          role="switch"
          aria-checked={shareStudyTime}
          aria-label="Share study time on leaderboards"
          disabled={busy}
          onClick={() => void onTogglePrivacy(!shareStudyTime)}
          className="shrink-0"
        >
          {shareStudyTime ? (
            <>
              <Eye size={14} className="text-accent" aria-hidden="true" />
              Sharing
            </>
          ) : (
            <>
              <EyeOff size={14} className="text-muted" aria-hidden="true" />
              Private
            </>
          )}
        </Button>
      </section>
    </div>
  );
}
