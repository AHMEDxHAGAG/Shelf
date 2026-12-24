import { useId, useRef, useState, type FormEvent } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/ui";

interface PageBookmarkProps {
  page?: number;
  maxPage: number;
  disabled: boolean;
  onSave?: (page: number | null) => Promise<boolean>;
  suggestChapter?: (page: number) => { id: string; number: number; title: string } | null;
  onMoveToChapterAndSave?: (chapterId: string, page: number) => Promise<boolean>;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  draft?: string;
  onDraftChange?: (draft: string) => void;
  error?: string;
  onErrorChange?: (error: string) => void;
  announcement?: string;
  onAnnouncementChange?: (announcement: string) => void;
}

export function PageBookmark({
  page,
  maxPage,
  disabled,
  onSave,
  suggestChapter,
  onMoveToChapterAndSave,
  editing: controlledEditing,
  onEditingChange,
  draft: controlledDraft,
  onDraftChange,
  error: controlledError,
  onErrorChange,
  announcement: controlledAnnouncement,
  onAnnouncementChange,
}: PageBookmarkProps) {
  const inputId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [localEditing, setLocalEditing] = useState(false);
  const [localDraft, setLocalDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState("");
  const [localAnnouncement, setLocalAnnouncement] = useState("");

  const editing = controlledEditing ?? localEditing;
  const setEditing = onEditingChange ?? setLocalEditing;
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const error = controlledError ?? localError;
  const setError = onErrorChange ?? setLocalError;
  const announcement = controlledAnnouncement ?? localAnnouncement;
  const setAnnouncement = onAnnouncementChange ?? setLocalAnnouncement;

  const trimmedDraft = draft.trim();
  const numericDraft = /^\d+$/.test(trimmedDraft) ? Number(trimmedDraft) : NaN;
  const validDraftPage =
    Number.isInteger(numericDraft) && numericDraft >= 1 && numericDraft <= maxPage
      ? numericDraft
      : null;
  const suggestedChapter =
    editing && validDraftPage !== null && suggestChapter && onMoveToChapterAndSave
      ? suggestChapter(validDraftPage)
      : null;

  function closeEditor() {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function save(value: number | null) {
    if (disabled || saving || !onSave) return;
    setSaving(true);
    setError("");
    try {
      if (await onSave(value)) {
        setAnnouncement(value === null ? "Page bookmark removed." : `Page ${value} saved.`);
        closeEditor();
      } else {
        setError("Couldn’t save the page. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function moveAndSave(target: { id: string; number: number; title: string }, value: number) {
    if (disabled || saving || !onMoveToChapterAndSave) return;
    setSaving(true);
    setError("");
    try {
      if (await onMoveToChapterAndSave(target.id, value)) {
        setAnnouncement(`Moved to Ch. ${target.number}, page ${value} saved.`);
        closeEditor();
      } else {
        setError("Couldn’t move chapters and save the page. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (validDraftPage === null) {
      setError(`Enter a whole page number from 1 to ${maxPage.toLocaleString()}.`);
      return;
    }
    void save(validDraftPage);
  }

  if (!onSave) {
    return page === undefined ? null : <p className="mt-1 text-sm text-accent">Page {page}</p>;
  }

  return (
    <div className="mt-1">
      <span role="status" className="sr-only">{announcement}</span>
      {editing ? (
        <form
          noValidate
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !saving) {
              event.preventDefault();
              event.stopPropagation();
              closeEditor();
            }
          }}
          className="border-l-2 border-accent/30 pl-2"
        >
          <div className="flex flex-wrap items-end gap-1.5">
            <div>
              <label htmlFor={inputId} className="block text-xs font-medium text-muted">Current page</label>
              <input
                autoFocus
                id={inputId}
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={draft}
                readOnly={saving}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${inputId}-error` : `${inputId}-hint`}
                onChange={(event) => { setDraft(event.target.value); setError(""); }}
                className="mt-1 h-10 w-24 rounded-lg border border-line bg-surface px-2.5 text-base tabular-nums"
              />
            </div>
            <Button type="submit" size="sm" variant="primary" disabled={disabled || saving || !draft.trim()}>
              {saving ? "Saving…" : "Save"}
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={closeEditor}>Cancel</Button>
          </div>
          {error && <p id={`${inputId}-error`} role="alert" className="mt-1 text-xs text-danger-text">{error}</p>}
          {suggestedChapter && validDraftPage !== null && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-2.5 py-1.5 text-xs text-ink">
              <span className="min-w-0">
                Page {validDraftPage} is in{" "}
                <strong className="font-semibold">
                  Ch. {suggestedChapter.number} · {suggestedChapter.title}
                </strong>
              </span>
              <button
                type="button"
                disabled={disabled || saving}
                onClick={() => void moveAndSave(suggestedChapter, validDraftPage)}
                className="font-semibold text-accent underline underline-offset-2 disabled:opacity-50"
              >
                Move to Ch. {suggestedChapter.number} &amp; save
              </button>
            </div>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted">
            <p id={`${inputId}-hint`}>Visible to readers in this space.</p>
            {page !== undefined && (
              <button
                type="button"
                disabled={disabled || saving}
                onClick={() => void save(null)}
                className="min-h-9 font-medium underline underline-offset-2 disabled:opacity-50"
              >
                Remove page
              </button>
            )}
          </div>
        </form>
      ) : (
        <button
          ref={trigger}
          type="button"
          aria-label={page === undefined ? undefined : `Edit page bookmark, page ${page}`}
          disabled={disabled}
          onClick={() => {
            setDraft(page === undefined ? "" : String(page));
            setError("");
            setAnnouncement("");
            setEditing(true);
          }}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-accent transition-colors hover:bg-accent/8 disabled:opacity-50"
        >
          {page === undefined ? <Plus size={14} aria-hidden="true" /> : <Pencil size={13} aria-hidden="true" />}
          {page === undefined ? "Add page" : `Page ${page}`}
        </button>
      )}
    </div>
  );
}
