import { Input, Textarea } from "@/ui/Fields";
import { ConfirmDelete } from "@/ui/ConfirmDelete";
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Bookmark,
  Eye,
  EyeOff,
  Heart,
  Lightbulb,
  Lock,
  MessageSquare,
  Quote,
  Smile,
  Trash2,
  Users,
} from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, ErrorBanner, SelectMenu, cx } from "@/ui";

export type ChapterComment = components["schemas"]["ChapterComment"];
export type ReadingNote = components["schemas"]["ReadingNote"];
export type BookDiscussions = components["schemas"]["BookDiscussions"];
export type ReactionEmoji = "heart" | "lightbulb" | "laugh" | "bookmark";

const REACTION_OPTIONS: readonly { emoji: ReactionEmoji; label: string }[] = [
  { emoji: "heart", label: "Love" },
  { emoji: "lightbulb", label: "Insightful" },
  { emoji: "laugh", label: "Funny" },
  { emoji: "bookmark", label: "Save" },
];

function ReactionIcon({ emoji }: { emoji: ReactionEmoji }) {
  switch (emoji) {
    case "heart":
      return <Heart className="h-3 w-3" aria-hidden="true" />;
    case "lightbulb":
      return <Lightbulb className="h-3 w-3" aria-hidden="true" />;
    case "laugh":
      return <Smile className="h-3 w-3" aria-hidden="true" />;
    case "bookmark":
      return <Bookmark className="h-3 w-3" aria-hidden="true" />;
  }
}

export interface ChapterOption {
  id: string;
  title: string;
  position: number;
  checked: boolean;
}

export interface BookDiscussionsSectionProps {
  spaceId: string;
  bookId: string;
  editionId: string | null;
  chapters: readonly ChapterOption[];
  currentUserId: string | null;
  isOwner?: boolean;
  onCommentCountsChange?: (counts: Readonly<Record<string, number>>) => void;
}

export function BookDiscussionsSection({
  spaceId,
  bookId,
  editionId,
  chapters,
  currentUserId,
  isOwner = false,
  onCommentCountsChange,
}: BookDiscussionsSectionProps) {
  const headingId = useId();
  const [tab, setTab] = useState<"chat" | "notes">("chat");
  const [data, setData] = useState<BookDiscussions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedChapterId, setSelectedChapterId] = useState<string>("");
  const [revealedChapters, setRevealedChapters] = useState<ReadonlySet<string>>(() => new Set());
  const [commentBody, setCommentBody] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);

  const [noteKind, setNoteKind] = useState<"note" | "highlight">("note");
  const [noteBody, setNoteBody] = useState("");
  const [noteQuote, setNoteQuote] = useState("");
  const [notePage, setNotePage] = useState("");
  const [noteShared, setNoteShared] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);

  useEffect(() => {
    if (chapters.length === 0) {
      setSelectedChapterId("");
      return;
    }
    setSelectedChapterId((current) => {
      if (current && chapters.some((c) => c.id === current)) return current;
      const lastChecked = [...chapters].reverse().find((c) => c.checked);
      return lastChecked?.id ?? chapters[0]!.id;
    });
  }, [chapters]);

  const loadDiscussions = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const { data: payload, response } = await api.GET(
          "/spaces/{spaceId}/books/{bookId}/discussions",
          {
            params: { path: { spaceId, bookId } },
            cache: "no-store",
            signal,
          },
        );
        if (signal?.aborted) return;
        if (response.status === 200 && payload) {
          setData(payload);
          onCommentCountsChange?.(payload.comment_counts);
        } else {
          setData(null);
        }
      } catch (cause: unknown) {
        if (signal?.aborted) return;
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setError(cause instanceof ApiError ? cause.message : "Unable to load discussions.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [spaceId, bookId, onCommentCountsChange],
  );

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setRevealedChapters(new Set());
    void loadDiscussions(controller.signal);
    return () => controller.abort();
  }, [loadDiscussions]);

  const activeChapter = useMemo(
    () => chapters.find((c) => c.id === selectedChapterId) ?? null,
    [chapters, selectedChapterId],
  );

  const chapterComments = useMemo(
    () => (data?.comments ?? []).filter((c) => c.chapter_id === selectedChapterId),
    [data?.comments, selectedChapterId],
  );

  const isChapterSpoilersGated =
    Boolean(activeChapter) &&
    !activeChapter!.checked &&
    !revealedChapters.has(activeChapter!.id) &&
    chapterComments.some((c) => c.user_id !== currentUserId);

  function updateData(next: BookDiscussions) {
    setData(next);
    onCommentCountsChange?.(next.comment_counts);
  }

  async function handlePostComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed || !editionId || !selectedChapterId || commentBusy) return;
    setCommentBusy(true);
    setError(null);
    try {
      const { data: created, response } = await api.POST(
        "/spaces/{spaceId}/books/{bookId}/editions/{editionId}/chapters/{chapterId}/comments",
        {
          params: {
            path: { spaceId, bookId, editionId, chapterId: selectedChapterId },
          },
          body: { body: trimmed },
          cache: "no-store",
        },
      );
      if (response.status !== 201 || !created) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to post comment.",
        });
      }
      setCommentBody("");
      const prev = data ?? { comment_counts: {}, comments: [], notes: [] };
      const counts = { ...prev.comment_counts };
      counts[created.chapter_id] = (counts[created.chapter_id] ?? 0) + 1;
      updateData({ ...prev, comment_counts: counts, comments: [...prev.comments, created] });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to post comment.");
    } finally {
      setCommentBusy(false);
    }
  }

  async function handleDeleteComment(comment: ChapterComment) {
    setError(null);
    try {
      const { response } = await api.DELETE(
        "/spaces/{spaceId}/books/{bookId}/comments/{commentId}",
        {
          params: { path: { spaceId, bookId, commentId: comment.id } },
          cache: "no-store",
        },
      );
      if (response.status !== 204 && response.status !== 200) return;
      if (!data) return;
      const counts = { ...data.comment_counts };
      const nextCount = Math.max(0, (counts[comment.chapter_id] ?? 1) - 1);
      if (nextCount === 0) delete counts[comment.chapter_id];
      else counts[comment.chapter_id] = nextCount;
      updateData({
        ...data,
        comment_counts: counts,
        comments: data.comments.filter((c) => c.id !== comment.id),
      });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to delete comment.");
    }
  }

  async function handleToggleReaction(commentId: string, emoji: ReactionEmoji) {
    setError(null);
    try {
      const { data: reactions, response } = await api.PUT(
        "/spaces/{spaceId}/books/{bookId}/comments/{commentId}/reactions",
        {
          params: { path: { spaceId, bookId, commentId } },
          body: { emoji },
          cache: "no-store",
        },
      );
      if (response.status !== 200 || !reactions || !data) return;
      updateData({
        ...data,
        comments: data.comments.map((c) => (c.id === commentId ? { ...c, reactions } : c)),
      });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to update reaction.");
    }
  }

  async function handleCreateNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = noteBody.trim();
    if (!trimmed || noteBusy) return;
    const trimmedPage = notePage.trim();
    let pageNumber: number | null = null;
    if (trimmedPage) {
      const num = Number.parseInt(trimmedPage, 10);
      if (!Number.isFinite(num) || num < 1) {
        setError("Page number must be a positive whole number.");
        return;
      }
      pageNumber = num;
    }

    setNoteBusy(true);
    setError(null);
    try {
      const { data: created, response } = await api.POST(
        "/spaces/{spaceId}/books/{bookId}/notes",
        {
          params: { path: { spaceId, bookId } },
          body: {
            kind: noteKind,
            body: trimmed,
            quote: noteQuote.trim() || null,
            page_number: pageNumber,
            edition_id: selectedChapterId && editionId ? editionId : null,
            chapter_id: selectedChapterId || null,
            is_shared: noteShared,
          },
          cache: "no-store",
        },
      );
      if (response.status !== 201 || !created) {
        throw new ApiError(response, {
          code: "unexpected_response",
          message: "Unable to save note.",
        });
      }
      setNoteBody("");
      setNoteQuote("");
      setNotePage("");
      setNoteShared(false);
      const prev = data ?? { comment_counts: {}, comments: [], notes: [] };
      updateData({ ...prev, notes: [created, ...prev.notes] });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to save note.");
    } finally {
      setNoteBusy(false);
    }
  }

  async function handleToggleNoteShared(note: ReadingNote) {
    setError(null);
    try {
      const { data: updated, response } = await api.PATCH(
        "/spaces/{spaceId}/books/{bookId}/notes/{noteId}",
        {
          params: { path: { spaceId, bookId, noteId: note.id } },
          body: { is_shared: !note.is_shared },
          cache: "no-store",
        },
      );
      if (response.status !== 200 || !updated || !data) return;
      updateData({ ...data, notes: data.notes.map((n) => (n.id === note.id ? updated : n)) });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to update note.");
    }
  }

  async function handleDeleteNote(noteId: string) {
    setError(null);
    try {
      const { response } = await api.DELETE(
        "/spaces/{spaceId}/books/{bookId}/notes/{noteId}",
        {
          params: { path: { spaceId, bookId, noteId } },
          cache: "no-store",
        },
      );
      if (response.status !== 204 && response.status !== 200) return;
      if (!data) return;
      updateData({ ...data, notes: data.notes.filter((n) => n.id !== noteId) });
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to delete note.");
    }
  }

  const notes = data?.notes ?? [];
  const totalComments = data?.comments.length ?? 0;

  return (
    <section aria-labelledby={headingId} className="mt-6 border-t border-line/80 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={headingId} className="font-serif text-lg font-medium tracking-[-0.018em] text-ink">
          Discussions &amp; Notes
        </h4>
        <div role="tablist" aria-label="Discussions and notes" className="inline-flex rounded-lg border border-line bg-canvas p-0.5 text-xs">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "chat"}
            onClick={() => setTab("chat")}
            className={cx(
              "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
              tab === "chat" ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink",
            )}
          >
            <MessageSquare className="h-3 w-3" aria-hidden="true" />
            <span>Chapter chat</span>
            {totalComments > 0 ? <span className="tabular-nums opacity-75">({totalComments})</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "notes"}
            onClick={() => setTab("notes")}
            className={cx(
              "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
              tab === "notes" ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink",
            )}
          >
            <Quote className="h-3 w-3" aria-hidden="true" />
            <span>Notes</span>
            {notes.length > 0 ? <span className="tabular-nums opacity-75">({notes.length})</span> : null}
          </button>
        </div>
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} className="mt-3" /> : null}

      {loading && !data ? (
        <p className="mt-3 text-xs text-muted">Loading discussions...</p>
      ) : tab === "chat" ? (
        <div className="mt-3 space-y-3">
          {chapters.length === 0 || !editionId ? (
            <p className="text-xs text-muted">Add chapters to start spoiler-free chapter discussions.</p>
          ) : (
            <>
              <SelectMenu
                aria-label="Select chapter for discussion"
                value={selectedChapterId}
                onChange={(value) => setSelectedChapterId(value)}
                options={chapters.map((chapter) => {
                  const count = data?.comment_counts[chapter.id] ?? 0;
                  return {
                    value: chapter.id,
                    label: `${chapter.position + 1}. ${chapter.title}${count > 0 ? ` (${count})` : ""}${!chapter.checked ? " — unread" : ""}`,
                  };
                })}
                className="w-full"
              />

              {isChapterSpoilersGated && activeChapter ? (
                <div className="rounded-xl border border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-text">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {chapterComments.length}{" "}
                        {chapterComments.length === 1 ? "comment hidden" : "comments hidden"} until you check off this chapter.
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedChapters((prev) => new Set(prev).add(activeChapter.id))
                      }
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold text-warning-text hover:bg-ink/[0.06]"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Reveal anyway</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {activeChapter && !activeChapter.checked && revealedChapters.has(activeChapter.id) ? (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedChapters((prev) => {
                          const next = new Set(prev);
                          next.delete(activeChapter.id);
                          return next;
                        })
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-warning-text hover:underline"
                    >
                      <EyeOff className="h-3 w-3" aria-hidden="true" />
                      <span>Hide spoilers again</span>
                    </button>
                  ) : null}

                  {chapterComments.length === 0 ? (
                    <p className="text-xs text-muted">No comments on this chapter yet.</p>
                  ) : (
                    <ul className="divide-y divide-line/65">
                      {chapterComments.map((comment) => {
                        const canDelete = comment.user_id === currentUserId || isOwner;
                        return (
                          <li key={comment.id} className="py-2.5 first:pt-0">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <Avatar name={comment.display_name} avatarUrl={comment.avatar_url} size="sm" />
                                <span className="truncate text-xs font-medium text-ink">{comment.display_name}</span>
                              </div>
                              {canDelete ? (
                                <ConfirmDelete
                                  type="button"
                                  aria-label="Delete comment"
                                  question="Delete this comment?"
                                  onConfirm={() => void handleDeleteComment(comment)}
                                  className="text-muted hover:text-danger-text"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </ConfirmDelete>
                              ) : null}
                            </div>
                            <p dir="auto" className="mt-1.5 pl-9 text-xs leading-relaxed whitespace-pre-line text-ink/85">
                              {comment.body}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1 pl-9">
                              {REACTION_OPTIONS.map(({ emoji, label }) => {
                                const rx = comment.reactions.find((r) => r.emoji === emoji);
                                return (
                                  <button
                                    key={emoji}
                                    type="button"
                                    aria-label={`${label} reaction`}
                                    aria-pressed={Boolean(rx?.mine)}
                                    onClick={() => void handleToggleReaction(comment.id, emoji)}
                                    className={cx(
                                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] tabular-nums transition-colors",
                                      rx?.mine
                                        ? "border-accent/40 bg-accent/10 text-accent"
                                        : "border-line bg-canvas text-muted hover:text-ink",
                                    )}
                                  >
                                    <ReactionIcon emoji={emoji} />
                                    {rx && rx.count > 0 ? <span>{rx.count}</span> : null}
                                  </button>
                                );
                              })}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}

              <form onSubmit={(event) => void handlePostComment(event)} className="flex gap-2">
                <Input
                  type="text"
                  aria-label="Chapter comment"
                  placeholder="Share a spoiler-free thought for this chapter..."
                  maxLength={2000}
                  value={commentBody}
                  disabled={commentBusy}
                  onChange={(event) => setCommentBody(event.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                />
                <Button type="submit" size="sm" variant="primary" disabled={commentBusy || !commentBody.trim()} className="h-9 shrink-0 px-3 text-xs">
                  Post
                </Button>
              </form>
            </>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <form onSubmit={(event) => void handleCreateNote(event)} className="space-y-2 rounded-xl border border-line/85 bg-surface/70 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <SelectMenu
                aria-label="Note type"
                size="sm"
                value={noteKind}
                onChange={(value) => setNoteKind(value as "note" | "highlight")}
                options={[
                  { value: "note", label: "Personal note" },
                  { value: "highlight", label: "Saved quote / highlight" },
                ]}
              />
              <Input
                type="number"
                aria-label="Page number"
                placeholder="Page #"
                min={1}
                max={100000}
                value={notePage}
                onChange={(event) => setNotePage(event.target.value)}
                className="h-8 w-20 rounded-lg border border-line bg-canvas px-2 text-xs text-ink focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
              <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted select-none hover:text-ink">
                <input
                  type="checkbox"
                  checked={noteShared}
                  onChange={(event) => setNoteShared(event.target.checked)}
                  className="h-3.5 w-3.5 rounded border-line accent-accent"
                />
                <span>Share with space</span>
              </label>
            </div>
            {noteKind === "highlight" ? (
              <Textarea
                aria-label="Quote text"
                rows={2}
                maxLength={2000}
                placeholder="Paste a favorite passage or quote..."
                value={noteQuote}
                onChange={(event) => setNoteQuote(event.target.value)}
                className="w-full resize-y rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs italic text-ink placeholder:not-italic placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
            ) : null}
            <Textarea
              aria-label="Note body"
              rows={2}
              maxLength={4000}
              placeholder={noteKind === "highlight" ? "Why did this quote stand out?" : "Jot a thought or takeaway..."}
              value={noteBody}
              onChange={(event) => setNoteBody(event.target.value)}
              className="w-full resize-y rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
            <div className="flex justify-end">
              <Button type="submit" size="sm" variant="primary" disabled={noteBusy || !noteBody.trim()} className="min-h-8 px-3 text-xs">
                {noteBusy ? "Saving..." : noteKind === "highlight" ? "Save highlight" : "Save note"}
              </Button>
            </div>
          </form>

          {notes.length === 0 ? (
            <p className="text-xs text-muted">No notes or highlights yet. Notes stay private unless shared.</p>
          ) : (
            <ul className="space-y-2.5">
              {notes.map((note) => {
                const mine = note.user_id === currentUserId;
                return (
                  <li key={note.id} className="rounded-xl border border-line/75 bg-canvas/55 p-3">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-ink">{note.display_name}</span>
                        {note.page_number ? <span className="tabular-nums">· p. {note.page_number}</span> : null}
                        <span className="inline-flex items-center gap-1 rounded-full bg-surface px-1.5 py-0.5 text-[10px]">
                          {note.is_shared ? <Users className="h-2.5 w-2.5" aria-hidden="true" /> : <Lock className="h-2.5 w-2.5" aria-hidden="true" />}
                          {note.is_shared ? "Shared" : "Private"}
                        </span>
                      </div>
                      {mine ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleNoteShared(note)}
                            className="font-medium text-accent hover:underline"
                          >
                            {note.is_shared ? "Make private" : "Share"}
                          </button>
                          <ConfirmDelete
                            type="button"
                            aria-label="Delete note"
                            question="Delete this note?"
                            onConfirm={() => void handleDeleteNote(note.id)}
                            className="hover:text-danger-text"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </ConfirmDelete>
                        </div>
                      ) : null}
                    </div>
                    {note.quote ? (
                      <blockquote className="mt-2 border-l-2 border-accent/50 pl-2.5 text-xs italic text-ink/80">
                        “{note.quote}”
                      </blockquote>
                    ) : null}
                    <p dir="auto" className="mt-1.5 text-xs leading-relaxed whitespace-pre-line text-ink/90">
                      {note.body}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
