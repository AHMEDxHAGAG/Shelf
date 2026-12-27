import { ConfirmDelete } from "@/ui/ConfirmDelete";
import { useState, type FormEvent } from "react";
import { ArrowRight, Calendar, Plus, RotateCw, Trash2 } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { ReadingRun } from "./ReadingGoalsCard";
import { Button, ErrorBanner } from "@/ui";

export interface BookReadingRunsSectionProps {
  spaceId: string;
  bookId: string;
  runs: ReadingRun[];
  onRunsChange: (updater: (prev: ReadingRun[]) => ReadingRun[]) => void;
}

export function BookReadingRunsSection({
  spaceId,
  bookId,
  runs,
  onRunsChange,
}: BookReadingRunsSectionProps) {
  const [saved, setSaved] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [startedAt, setStartedAt] = useState("");
  const [finishedAt, setFinishedAt] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bookRuns = runs.filter((r) => r.space_id === spaceId && r.book_id === bookId);

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyId) return;
    setBusyId("new");
    setError(null);
    try {
      const { data, response } = await api.POST("/me/reading-runs", {
        body: {
          space_id: spaceId,
          book_id: bookId,
          started_at: startedAt || null,
          finished_at: finishedAt || null,
        },
        cache: "no-store",
      });
      if (response.status !== 201 || !data) {
        throw new ApiError(response, { code: "unexpected_response", message: "Unable to log reading run." });
      }
      onRunsChange((prev) => [data, ...prev]);
      setStartedAt("");
      setFinishedAt("");
      setAdding(false);
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to log reading run.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdate(run: ReadingRun, nextStarted: string, nextFinished: string) {
    setSaved(undefined);
    setBusyId(run.id);
    setError(null);
    try {
      const { data, response } = await api.PATCH("/me/reading-runs/{runId}", {
        params: { path: { runId: run.id } },
        body: {
          started_at: nextStarted || null,
          finished_at: nextFinished || null,
        },
        cache: "no-store",
      });
      if (response.status !== 200 || !data) {
        throw new ApiError(response, { code: "unexpected_response", message: "Unable to update dates." });
      }
      setSaved(run.id);
      onRunsChange((prev) => prev.map((r) => (r.id === data.id ? data : r)));
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to update dates.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(runId: string) {
    setBusyId(runId);
    setError(null);
    try {
      const { response } = await api.DELETE("/me/reading-runs/{runId}", {
        params: { path: { runId } },
        cache: "no-store",
      });
      if (response.status !== 204 && response.status !== 200) return;
      onRunsChange((prev) => prev.filter((r) => r.id !== runId));
    } catch (cause: unknown) {
      setError(cause instanceof ApiError ? cause.message : "Unable to delete reading run.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-line/70 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.12em] text-muted uppercase">
          <Calendar className="h-3 w-3" aria-hidden="true" />
          <span>
            Dates &amp; re-reads
            {bookRuns.length > 1 ? ` · Read ${bookRuns.length}×` : ""}
          </span>
        </span>
        {!adding ? (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
          >
            {bookRuns.length > 0 ? <RotateCw className="h-3 w-3" aria-hidden="true" /> : <Plus className="h-3 w-3" aria-hidden="true" />}
            <span>{bookRuns.length > 0 ? "Log re-read" : "Set dates"}</span>
          </button>
        ) : null}
      </div>

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {adding ? (
        <form onSubmit={(event) => void handleAdd(event)} className="flex flex-wrap items-end gap-2 rounded-lg border border-line/80 bg-canvas/60 p-2.5">
          <label className="flex flex-col gap-0.5 text-[10px] text-muted">
            Started
            <input
              type="date"
              aria-label="Start date"
              value={startedAt}
              onChange={(event) => setStartedAt(event.target.value)}
              className="h-7 rounded border border-line bg-surface px-1.5 text-xs text-ink"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10px] text-muted">
            Finished
            <input
              type="date"
              aria-label="Finish date"
              value={finishedAt}
              onChange={(event) => setFinishedAt(event.target.value)}
              className="h-7 rounded border border-line bg-surface px-1.5 text-xs text-ink"
            />
          </label>
          <Button type="submit" size="sm" variant="primary" disabled={busyId === "new"} className="h-7 px-2.5 text-xs">
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)} className="h-7 px-2 text-xs">
            Cancel
          </Button>
        </form>
      ) : null}

      {bookRuns.length > 0 ? (
        <ul className="space-y-1.5">
          {bookRuns.map((run, idx) => (
            <li key={run.id} className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="font-medium text-ink tabular-nums">#{bookRuns.length - idx}</span>
              <RunDates key={JSON.stringify([run.started_at, run.finished_at])}
                run={run} number={bookRuns.length - idx} busy={busyId !== null}
                saved={saved === run.id} onSave={(start, finish) => void handleUpdate(run, start, finish)} />
              <ConfirmDelete
                type="button"
                aria-label="Delete reading run"
                disabled={busyId === run.id}
                question="Delete this reading run?"
                onConfirm={() => void handleDelete(run.id)}
                className="ml-auto text-muted hover:text-danger-text"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </ConfirmDelete>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RunDates({ run, number, busy, saved, onSave }: {
  run: ReadingRun;
  number: number;
  busy: boolean;
  saved: boolean;
  onSave: (start: string, finish: string) => void;
}) {
  const [start, setStart] = useState(run.started_at ?? "");
  const [finish, setFinish] = useState(run.finished_at ?? "");
  const dirty = start !== (run.started_at ?? "") || finish !== (run.finished_at ?? "");
  const style = "h-9 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink";
  return (
    <>
      <input type="date" className={style} aria-label={`Run ${number} start date`}
        value={start} disabled={busy} onChange={event => setStart(event.target.value)} />
      <ArrowRight size={14} aria-hidden="true" />
      <input type="date" className={style} aria-label={`Run ${number} finish date`}
        value={finish} disabled={busy} onChange={event => setFinish(event.target.value)} />
      {dirty ? (
        <Button type="button" size="sm" disabled={busy} onClick={() => onSave(start, finish)}>Save dates</Button>
      ) : saved && <span role="status">Dates saved</span>}
    </>
  );
}
