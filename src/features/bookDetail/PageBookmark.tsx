import { useId, useRef, useState, type FormEvent } from "react";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/ui";

interface PageBookmarkProps {
  page?: number;
  maxPage: number;
  disabled: boolean;
  onSave?: (page: number | null) => Promise<boolean>;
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = draft.trim();
    const value = Number(trimmed);
    if (!/^\d+$/.test(trimmed) || !Number.isInteger(value) || value < 1 || value > maxPage) {
      setError(`Enter a whole page number from 1 to ${maxPage.toLocaleString()}.`);
      return;
    }
    void save(value);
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
          {error && <p id={`${inputId}-error`} role="alert" className="mt-1 text-xs text-[#8c3c29]">{error}</p>}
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
