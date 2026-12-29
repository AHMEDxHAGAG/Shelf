import { useState, type FormEvent } from "react";
import { api, ApiError } from "@/api/client";
import { formatClock } from "./format";
import { calendarFile, meetingTime, type ClubInput, type ClubSession } from "./group";
import { useStudy } from "./StudyScope";
import type { StudyBookOption } from "./StudyTimerPanel";

const button =
  "min-h-10 rounded-lg border border-line bg-surface px-3 text-xs font-medium hover:border-accent disabled:opacity-50";
const field = "mt-1 block min-h-10 w-full min-w-0 rounded-lg border border-line bg-surface p-2 text-base";
const meetings = "/spaces/{spaceId}/study-room/sessions";
const meeting = "/spaces/{spaceId}/study-room/sessions/{id}";

function localInput(startsAt?: string) {
  if (!startsAt) return "";
  const date = new Date(startsAt);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function ClubForm({
  books,
  initial,
  busy,
  save,
  dismiss,
}: {
  books: readonly StudyBookOption[];
  initial?: ClubSession;
  busy: boolean;
  save(input: ClubInput): void;
  dismiss(): void;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const values = new FormData(event.currentTarget);
    save({
      book_id: String(values.get("book")),
      chapter: String(values.get("chapter")).trim(),
      starts_at: new Date(String(values.get("time"))).toISOString(),
      agenda: String(values.get("agenda")).trim(),
      weekly: values.has("weekly"),
    });
  };
  return (
    <form className="grid min-w-0 gap-3 rounded-lg border border-line p-3" onSubmit={submit}>
      <label>
        Book
        <select className={field} name="book" defaultValue={initial?.book_id ?? ""} required>
          <option value="" disabled>
            Choose a book
          </option>
          {books.map((book) => (
            <option key={book.id} value={book.id}>
              {book.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        Target chapter
        <input className={field} name="chapter" defaultValue={initial?.chapter} required maxLength={120} />
      </label>
      <label>
        Local start time
        <input
          className={field}
          type="datetime-local"
          name="time"
          required
          min={localInput(new Date().toISOString())}
          defaultValue={localInput(initial?.starts_at)}
        />
      </label>
      <label>
        Agenda
        <textarea className={field} rows={2} name="agenda" maxLength={500} defaultValue={initial?.agenda} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="weekly" defaultChecked={initial?.weekly} />
        Repeat weekly at the same UTC time
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={busy}>
          Save session
        </button>
        <button type="button" className={button} disabled={busy} onClick={dismiss}>
          Discard
        </button>
      </div>
    </form>
  );
}

function download(session: ClubSession) {
  const blob = new Blob([calendarFile(session)], { type: "text/calendar;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "shelf-book-club.ics";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function GroupStudy() {
  const study = useStudy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<ClubSession | "new">();
  const [cancel, setCancel] = useState<string>();
  if (!study) return null;
  const { spaceId, group, timer, books, chime } = study;
  const { room, clock, refresh } = group;
  if (!room)
    return group.error ? (
      <button type="button" className={button} onClick={() => void refresh()}>
        Retry book club and room sprint
      </button>
    ) : null;
  const { sprint, sessions, can_schedule: canSchedule } = room;
  const params = { path: { spaceId } };
  const identify = (id: string) => ({ path: { spaceId, id } });
  const change = async (apply: () => Promise<unknown>, syncTimer = false) => {
    setBusy(true);
    setError("");
    try {
      await apply();
      setEditing(undefined);
      setCancel(undefined);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save the room update.");
    } finally {
      await Promise.all([refresh(), syncTimer ? timer.refresh() : undefined]);
      setBusy(false);
    }
  };

  const join = (body: { minutes: 25 | 50 } | { sprint_id: string }) => {
    if (chime.sound) chime.prepare();
    void change(() => api.POST("/spaces/{spaceId}/study-room/sprint", { params, body }), true);
  };
  const disabled = busy || timer.busy || timer.loading || Boolean(timer.session);

  return (
    <section
      aria-label="Study together"
      className="space-y-3 rounded-xl border border-line bg-canvas p-3 text-start text-sm text-ink"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Room sprint</h3>
        {clock && (
          <span role="timer" className="font-medium tabular-nums text-accent">
            {clock.phase} · {formatClock(clock.seconds).slice(3)}
          </span>
        )}
      </div>
      <p className="text-xs text-muted">
        {timer.session && !timer.session.sprint_id
          ? "Finish your personal timer to join a sprint."
          : "Only focus time counts. Your leaderboard sharing choice stays the same."}
      </p>
      {!clock ? (
        <div className="flex flex-wrap gap-2">
          {([25, 50] as const).map((minutes) => (
            <button
              key={minutes}
              type="button"
              className={button}
              disabled={disabled}
              onClick={() => join({ minutes })}
            >
              Start &amp; join · {minutes}/{minutes / 5}
            </button>
          ))}
        </div>
      ) : clock.phase === "Focus" && sprint ? (
        timer.session?.sprint_id === sprint.id ? (
          <p className="text-xs">You’re in. Finish your timer to leave early.</p>
        ) : (
          <button
            type="button"
            disabled={disabled}
            className={button}
            onClick={() => join({ sprint_id: sprint.id })}
          >
            Join sprint
          </button>
        )
      ) : (
        <p className="text-xs">The next sprint can start after the break.</p>
      )}
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={chime.sound}
          onChange={(e) => {
            chime.setSound(e.target.checked);
            if (e.target.checked) chime.prepare();
          }}
        />
        Chime when my sprint changes phase
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <h3 className="font-semibold">Book club</h3>
        {canSchedule && books.length > 0 && !editing && (
          <button type="button" className={button} disabled={busy} onClick={() => setEditing("new")}>
            Schedule session
          </button>
        )}
      </div>
      {(error || group.error) && (
        <p role="alert" className="text-danger-text">
          {error || "Could not refresh the schedule."}
        </p>
      )}
      {canSchedule && editing && (
        <ClubForm
          books={books}
          initial={editing === "new" ? undefined : editing}
          busy={busy}
          save={(body) =>
            void change(() =>
              editing === "new"
                ? api.POST(meetings, { params, body })
                : api.PUT(meeting, { params: identify(editing.id), body }),
            )
          }
          dismiss={() => setEditing(undefined)}
        />
      )}
      {!sessions.length && !editing && (
        <p className="text-xs text-muted">
          {canSchedule && !books.length ? "Add a book to schedule a session." : "No upcoming sessions."}
        </p>
      )}
      {!editing &&
        sessions.map((item) => (
          <article key={item.id} className="space-y-2 border-t border-line pt-3 [overflow-wrap:anywhere]">
            <p className="font-medium" dir="auto">
              {item.title} · {item.chapter}
            </p>
            <p className="text-xs text-muted">
              <time dateTime={item.starts_at}>{meetingTime(item.starts_at)}</time>
              {item.weekly && " · Weekly series"} · {item.going} going
            </p>
            {item.agenda && (
              <p className="whitespace-pre-line" dir="auto">
                {item.agenda}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                className={button}
                aria-pressed={item.attending}
                onClick={() =>
                  void change(() =>
                    api.PUT("/spaces/{spaceId}/study-room/sessions/{id}/rsvp", {
                      params: identify(item.id),
                      body: { attending: !item.attending },
                    }),
                  )
                }
              >
                {item.attending ? "Withdraw RSVP" : "RSVP"}
                {item.weekly && " for series"}
              </button>
              <button type="button" className={button} onClick={() => download(item)}>
                Calendar (.ics)
              </button>
              {canSchedule && (
                <>
                  <button type="button" className={button} disabled={busy} onClick={() => setEditing(item)}>
                    Edit{item.weekly && " series"}
                  </button>
                  {cancel !== item.id ? (
                    <button
                      type="button"
                      className={button}
                      disabled={busy}
                      onClick={() => setCancel(item.id)}
                    >
                      Cancel {item.weekly ? "series" : "session"}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        className={button + " text-danger-text"}
                        onClick={() => void change(() => api.DELETE(meeting, { params: identify(item.id) }))}
                      >
                        Confirm cancellation
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className={button}
                        onClick={() => setCancel(undefined)}
                      >
                        Keep
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </article>
        ))}
    </section>
  );
}
