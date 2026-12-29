import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { PUBLIC_SPACE } from "@/router/publicSpace";
import { Button } from "@/ui";
type Space = components["schemas"]["Space"];

export function AddToShelf({ id, from }: { id: string; from: string }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Space[]>();
  const [message, tell] = useState("");
  const [saved, save] = useState<Space>();
  useEffect(() => () => request.current?.abort(), []);
  async function run(space?: Space) {
    if (busy) return;
    const ctrl = new AbortController();
    request.current = ctrl;
    setBusy(true);
    tell("");
    try {
      if (!space) {
        const available = new Map<string, Space>();
        let cursor: string | undefined;
        do {
          const page = await api.GET("/spaces", {
            signal: ctrl.signal,
            params: { query: { cursor } },
          });
          ctrl.signal.throwIfAborted();
          for (const s of page.data ?? [])
            if (
              s.id !== from &&
              s.id !== PUBLIC_SPACE &&
              !s.community?.public &&
              s.my_membership.flags.can_add_books
            )
              available.set(s.id, s);
          cursor = page.response.headers.get("X-Next-Cursor") ?? undefined;
        } while (cursor);
        const list = [...available.values()];
        if (list.length !== 1) {
          setChoices(list);
          return;
        }
        space = list[0]!;
      }
      await api.POST("/spaces/{spaceId}/open-books", {
        signal: ctrl.signal,
        params: { path: { spaceId: space.id } },
        body: { open_books: [id], private_only: true },
      });
      if (!ctrl.signal.aborted) {
        save(space);
        setChoices(undefined);
      }
    } catch (e) {
      if (!ctrl.signal.aborted)
        tell(
          e instanceof ApiError
            ? e.status === 409
              ? "This book is already on that shelf."
              : e.message
            : "Couldn't add this edition. Try again.",
        );
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  if (saved)
    return (
      <a
        className="inline-flex min-h-11 items-center text-sm break-words text-accent underline"
        role="status"
        href={"/spaces/" + saved.id}
      >
        On your shelf · {saved.name}
      </a>
    );
  return (
    <div className="grid min-w-0 gap-1">
      {choices ? (
        <>
          {choices.length ? (
            <label className="grid gap-1 text-sm">
              Choose a private space
              <select
                aria-label="Choose a private space"
                className="min-h-11 w-full rounded-lg border border-line bg-surface p-1"
                value=""
                disabled={busy}
                onChange={(e) => {
                  const chosen = choices.find((s) => s.id === e.target.value);
                  if (chosen) void run(chosen);
                }}
              >
                <option value="">Add to…</option>
                {choices.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <a
              className="text-sm text-accent underline"
              href="/spaces?view=private"
            >
              Create a private space to add books
            </a>
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              tell("");
              setChoices(undefined);
            }}
          >
            Cancel
          </Button>
        </>
      ) : (
        <Button disabled={busy} size="sm" onClick={() => void run()}>
          {busy ? "Adding…" : "Add to my shelf"}
        </Button>
      )}
      {message && (
        <span className="text-xs" role="status">
          {message}
        </span>
      )}
    </div>
  );
}
