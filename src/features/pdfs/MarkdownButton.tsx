import { useState, useRef, useEffect } from "react";
import { FileDown } from "lucide-react";
import type { ExportInput } from "./markdown";

export function MarkdownButton(input: ExportInput) {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  useEffect(
    () => () => active.current?.abort(),
    [input.user, input.spaceId, input.bookId, input.edition.id],
  );
  async function save() {
    const job = new AbortController();
    active.current = job;
    setState("saving");
    try {
      const { downloadMarkdown } = await import("./markdown");
      await downloadMarkdown(input, job.signal);
      if (!job.signal.aborted) setState("idle");
    } catch {
      if (!job.signal.aborted) setState("failed");
    }
  }
  return (
    <button
      className="inline-flex items-center gap-2 text-xs underline-offset-4 hover:underline min-h-10"
      type="button"
      disabled={state === "saving"}
      onClick={save}
    >
      <FileDown size={15} aria-hidden />
      {state === "saving"
        ? "Collecting your notes…"
        : state === "failed"
          ? "Export failed · Retry Markdown"
          : "Export Markdown (.md)"}
    </button>
  );
}
