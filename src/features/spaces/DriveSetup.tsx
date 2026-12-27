import { useEffect, useState, useRef } from "react";
import { api } from "@/api/client";
import { Button, Dialog } from "@/ui";
import { connectDrive, migrateBook, type DriveStorage } from "../pdfs/drive";

export function DriveSetup({ spaceId, name, close }: { spaceId: string; name: string; close: () => void }) {
  const [status, setStatus] = useState<DriveStorage>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const active = useRef<AbortController | null>(null);

  async function run(label: string, action: (signal: AbortSignal) => Promise<DriveStorage | undefined>) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(label);
    setError("");
    try {
      const result = await action(controller.signal);
      if (!result) throw new Error("Could not check Drive storage.");
      if (!controller.signal.aborted) setStatus(result);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "Try again in a moment.");
    } finally {
      if (!controller.signal.aborted) setBusy("");
    }
  }
  useEffect(() => {
    void run(
      "Checking storage…",
      async (signal) =>
        (await api.GET("/spaces/{spaceId}/drive", { params: { path: { spaceId } }, signal })).data,
    );
    return () => active.current?.abort();
  }, [spaceId]);

  async function migrate(signal: AbortSignal) {
    let current = status!;
    while (current.next) {
      setBusy("Copying " + current.next.original_filename + "…");
      current = await migrateBook(spaceId, current, signal);
      signal.throwIfAborted();
      setStatus(current);
    }
    return current;
  }

  return (
    <Dialog open title="Google Drive" onClose={close}>
      <div className="space-y-4 p-6 text-sm leading-relaxed text-muted">
        <h3 className="break-words font-serif text-xl text-ink">{name}</h3>
        {status && (
          <>
            <p>
              {status.connected
                ? "Connected. New PDFs go to your Drive."
                : "Shelf will create a private folder in your Google Drive for this space."}{" "}
              Members who can add PDFs use your storage, even while you’re away.
            </p>
            <p>
              Readers choose a Google account. You and readers may see each other’s names and email addresses.
              Keep the folder private. Removing a book from Shelf leaves your Drive copy in place.
            </p>
            {status.connected && status.remaining > 0 && (
              <p>
                Still on Shelf · {status.remaining} {status.remaining === 1 ? "PDF" : "PDFs"}. We check each
                copy before switching. You can close this window and resume later.
              </p>
            )}
          </>
        )}
        {busy && (
          <p role="status" className="break-words">
            {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="text-ink">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            {busy ? "Cancel" : "Close"}
          </Button>
          {status && (
            <Button
              disabled={!!busy}
              variant={status.connected ? "ghost" : "primary"}
              onClick={() => run("Waiting for Google…", (signal) => connectDrive(spaceId, signal))}
            >
              {status.connected ? "Reconnect" : "Connect Google Drive"}
            </Button>
          )}
          {status?.next && (
            <Button variant="primary" disabled={!!busy} onClick={() => run("Preparing…", migrate)}>
              Copy existing PDFs
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
