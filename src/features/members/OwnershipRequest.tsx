import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { authorizeDrive, driveEnabled } from "@/features/pdfs/drive";
import { Button } from "@/ui";

type Status = components["schemas"]["DriveTransfer"];
const path = "/spaces/{spaceId}/drive/transfer";

export function OwnershipRequest({ spaceId, userId, version }: {
  spaceId: string; userId: string; version: number;
}) {
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!driveEnabled) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    setStatus(undefined);
    setError("");
    void api.GET(path, { params: { path: { spaceId } }, signal }).then(({ data }) => {
      if (!signal.aborted) setStatus(data);
    }).catch(() => {
      if (!signal.aborted) setError("Couldn’t check ownership requests. Reopen Members to retry.");
    });
    return () => controller.abort();
  }, [spaceId, userId, version]);

  async function proceed(cancel: boolean) {
    if (!request.current || !status?.id || busy) return;
    const { signal } = request.current;
    const id = status.id;
    setBusy(true);
    setError("");
    try {
      let action: "cancel" | "accept" | "next" = cancel ? "cancel" : status.connected ? "next" : "accept";
      while (!signal.aborted) {
        const auth = action === "accept" ? await authorizeDrive(signal) : {};
        const { data } = await api.POST(path, {
          params: { path: { spaceId } }, body: { id, action, ...auth }, signal,
        });
        if (!data) throw new Error("Couldn’t check transfer progress.");
        if (signal.aborted) return;
        setStatus(data);
        if (cancel || data.finished) break;
        action = "next";
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Transfer interrupted. Reopen Members to resume.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  if (status?.finished) return (
    <div role="status" className="space-y-2">
      <p>You now own this space. The books are connected to your Drive.</p>
      <Button onClick={() => location.reload()}>Refresh permissions</Button>
    </div>
  );
  if (!status?.id) return error ? <p role="alert">{error}</p> : null;
  const incoming = status.target === userId;
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4 text-sm">
      <h3 className="font-semibold">{incoming ? "Take ownership of this space" : "Ownership transfer pending"}</h3>
      <p className="text-muted">{incoming
        ? "Connect your Drive to store all PDFs, including archived books. You become the only owner after every copy is verified. The original files stay with the previous owner."
        : "The recipient can accept in Members within 24 hours. You remain the owner until the copies are verified."}</p>
      <p role="status">{status.copied} of {status.total} PDFs verified{busy ? "…" : ""}</p>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {incoming && <Button disabled={busy} onClick={() => void proceed(false)}>
          {status.connected ? "Resume transfer" : "Accept and connect Drive"}
        </Button>}
        <Button variant="ghost" disabled={busy} onClick={() => void proceed(true)}>
          {incoming ? "Decline" : "Cancel transfer"}
        </Button>
      </div>
    </section>
  );
}
