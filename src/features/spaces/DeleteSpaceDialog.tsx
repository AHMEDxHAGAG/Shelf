import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner } from "@/ui";

type Space = components["schemas"]["Space"];

export interface DeleteSpaceDialogProps {
  space: Space;
  /** Newest known revision (e.g. shelf snapshot revision); falls back to `space.revision`. */
  latestRevision?: string;
  memberCount?: number;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onDeleted: () => void;
  /** Called with the refetched space after a stale-version response, so the parent can resync. */
  onSpaceUpdated?: (space: Space) => void;
  /** Seam for tests; defaults to `DELETE /spaces/{spaceId}?revision=...` expecting 204. */
  onDelete?: (spaceId: string, revision: string) => Promise<void>;
}

const STALE_VERSION_MESSAGE =
  "This space changed since you opened this dialog. Review the latest details and try again.";

async function deleteSpace(spaceId: string, revision: string): Promise<void> {
  const { response } = await api.DELETE("/spaces/{spaceId}", {
    params: { path: { spaceId }, query: { revision } },
  });
  if (response.status !== 204) throw new Error("Could not delete the space.");
}

function isRevisionNewer(candidate: string, baseline: string): boolean {
  try {
    return BigInt(candidate) > BigInt(baseline);
  } catch {
    return false;
  }
}

export function DeleteSpaceDialog({
  space,
  latestRevision,
  memberCount,
  returnFocusRef,
  onClose,
  onDeleted,
  onSpaceUpdated,
  onDelete,
}: DeleteSpaceDialogProps) {
  const initialRevision =
    latestRevision && isRevisionNewer(latestRevision, space.revision) ? latestRevision : space.revision;
  const [confirmation, setConfirmation] = useState("");
  const [revision, setRevision] = useState(initialRevision);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();
  const deletingRef = useRef(false);

  // Keep the revision fresh while the dialog is open (mirrors RenameSpaceDialog).
  useEffect(() => {
    const candidates = [latestRevision, space.revision].filter((value): value is string => Boolean(value));
    for (const candidate of candidates) {
      setRevision((current) => (isRevisionNewer(candidate, current) ? candidate : current));
    }
  }, [latestRevision, space.revision]);

  const matches = confirmation === space.name;
  const isSoloOwner = memberCount === 1;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (deletingRef.current) return;
    if (!matches) {
      setError(`Type "${space.name}" exactly to confirm deletion.`);
      input.current?.focus();
      return;
    }
    deletingRef.current = true;
    setDeleting(true);
    setError(undefined);
    try {
      await (onDelete ?? deleteSpace)(space.id, revision);
      onDeleted();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "stale_version") {
        setError(STALE_VERSION_MESSAGE);
        // Force retyping against the latest name and retry with the latest revision.
        setConfirmation("");
        try {
          const { data } = await api.GET("/spaces/{spaceId}", {
            params: { path: { spaceId: space.id } },
          });
          if (data) {
            setRevision(data.revision);
            onSpaceUpdated?.(data);
          }
        } catch {
          // Keep the dialog open; the stale message explains what to do next.
        }
      } else {
        setError(cause instanceof ApiError ? cause.message : "Could not delete the space. Please try again.");
      }
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  return (
    <Dialog
      open
      title="Delete space"
      onClose={onClose}
      initialFocusRef={input}
      returnFocusRef={returnFocusRef}
      dismissible={!deleting}
    >
      <form className="space-y-4" noValidate onSubmit={(event) => void handleSubmit(event)}>
        {error ? <ErrorBanner message={error} /> : null}

        <p className="text-sm leading-relaxed text-ink/90">
          This permanently deletes{" "}
          <strong dir="auto" className="font-semibold text-ink">{space.name}</strong>
          {memberCount && memberCount > 1
            ? ` and its shelf for all ${memberCount} members`
            : " and its shelf"}
          . Books, covers, and reading progress in this space will be removed. This cannot be undone.
        </p>

        {isSoloOwner ? (
          <div
            role="region"
            aria-label="Solo owner guidance"
            className="space-y-2 rounded-xl border border-line bg-canvas/60 p-4 text-sm leading-relaxed text-ink/90"
          >
            <p className="font-semibold text-ink">You&apos;re the only member of this space.</p>
            <p>
              As its last owner you can&apos;t leave it — leaving is blocked so a space always keeps an
              owner. Deleting the space is how a solo owner removes it instead.
            </p>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-ink">
            Type <span dir="auto">&quot;{space.name}&quot;</span> to confirm
          </label>
          <input
            ref={input}
            id={inputId}
            type="text"
            value={confirmation}
            dir="auto"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            readOnly={deleting}
            aria-describedby={hintId}
            onChange={(event) => {
              setConfirmation(event.target.value);
              if (error) setError(undefined);
            }}
            className="min-h-11 w-full rounded-lg border border-line bg-canvas px-3 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          <p id={hintId} className="text-xs text-muted">
            Deletion stays disabled until the name matches exactly.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="danger" disabled={!matches || deleting}>
            {deleting ? "Deleting…" : "Delete space"}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={deleting}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
