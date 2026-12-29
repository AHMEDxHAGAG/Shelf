import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Bug, CheckCircle2, ExternalLink, Lightbulb, MessageSquareHeart, Send } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { Button, Dialog, ErrorBanner } from "@/ui";
import { Input, Textarea } from "@/ui/Fields";

export type FeedbackCategory = components["schemas"]["FeedbackCategory"];
export type FeedbackDiagnostics = components["schemas"]["FeedbackDiagnostics"];
export type FeedbackResponse = components["schemas"]["FeedbackResponse"];

export const FEEDBACK_TITLE_MIN = 3;
export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_DESCRIPTION_MIN = 10;
export const FEEDBACK_DESCRIPTION_MAX = 4000;

const CATEGORIES: ReadonlyArray<{
  value: FeedbackCategory;
  label: string;
  hint: string;
  icon: typeof Bug;
}> = [
  { value: "bug", label: "Bug report", hint: "Something looks broken or stuck", icon: Bug },
  { value: "feature", label: "Feature suggestion", hint: "An idea to make Shelf better", icon: Lightbulb },
  { value: "ux", label: "UX feedback", hint: "Layout, wording, or polish", icon: MessageSquareHeart },
];

export function collectClientDiagnostics(input: {
  cameraMode?: "first-person" | "third-person";
  graphics?: "low" | "medium" | "high" | "standard";
  view?: string;
}): FeedbackDiagnostics {
  const viewport =
    typeof window !== "undefined" && window.innerWidth > 0 && window.innerHeight > 0
      ? `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`
      : undefined;
  const sanitizedView =
    input.view && /^\/[A-Za-z0-9/_-]{0,119}$/.test(input.view) && !input.view.includes("..")
      ? input.view
      : "/library";
  return {
    ...(viewport ? { viewport } : {}),
    ...(input.cameraMode ? { camera_mode: input.cameraMode } : {}),
    ...(input.graphics ? { graphics: input.graphics } : {}),
    view: sanitizedView,
  };
}

export interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
  cameraMode?: "first-person" | "third-person";
  graphics?: "low" | "medium" | "high" | "standard";
  currentView?: string;
}

export function FeedbackDialog({
  open,
  onClose,
  cameraMode,
  graphics,
  currentView = "/library",
}: FeedbackDialogProps) {
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [descError, setDescError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<FeedbackResponse | null>(null);

  const titleRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const categoryGroupId = useId();
  const titleId = useId();
  const descId = useId();
  const diagId = useId();
  const diagDescId = useId();

  const diagnostics = useMemo(
    () => collectClientDiagnostics({ cameraMode, graphics, view: currentView }),
    [cameraMode, currentView, graphics, open],
  );

  const diagnosticsSummary = useMemo(() => {
    const parts: string[] = [];
    if (diagnostics.viewport) parts.push(`viewport ${diagnostics.viewport}`);
    if (diagnostics.camera_mode) parts.push(diagnostics.camera_mode === "third-person" ? "3rd person" : "1st person");
    if (diagnostics.graphics) parts.push(`${diagnostics.graphics} graphics`);
    if (diagnostics.view) parts.push(`view ${diagnostics.view}`);
    return parts.join(" · ");
  }, [diagnostics]);

  useEffect(() => {
    if (!open) {
      setError(null);
      setTitleError(null);
      setDescError(null);
    }
  }, [open]);

  function resetDraft() {
    setTitle("");
    setDescription("");
    setTitleError(null);
    setDescError(null);
    setError(null);
    setSubmitted(null);
    requestAnimationFrame(() => titleRef.current?.focus());
  }

  function validate(): boolean {
    const trimmedTitle = title.trim();
    const trimmedDesc = description.trim();
    let valid = true;

    if (trimmedTitle.length < FEEDBACK_TITLE_MIN) {
      setTitleError(`Enter a short title (at least ${FEEDBACK_TITLE_MIN} characters).`);
      valid = false;
    } else if (Array.from(trimmedTitle).length > FEEDBACK_TITLE_MAX) {
      setTitleError(`Title must be ${FEEDBACK_TITLE_MAX} characters or fewer.`);
      valid = false;
    } else {
      setTitleError(null);
    }

    if (trimmedDesc.length < FEEDBACK_DESCRIPTION_MIN) {
      setDescError(`Please share a bit more detail (at least ${FEEDBACK_DESCRIPTION_MIN} characters).`);
      valid = false;
    } else if (Array.from(trimmedDesc).length > FEEDBACK_DESCRIPTION_MAX) {
      setDescError(`Description must be ${FEEDBACK_DESCRIPTION_MAX} characters or fewer.`);
      valid = false;
    } else {
      setDescError(null);
    }

    if (!valid) {
      if (trimmedTitle.length < FEEDBACK_TITLE_MIN || Array.from(trimmedTitle).length > FEEDBACK_TITLE_MAX) {
        titleRef.current?.focus();
      } else {
        descRef.current?.focus();
      }
    }
    return valid;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (!validate()) return;

    setSubmitting(true);
    try {
      const { data, error: apiErr } = await api.POST("/feedback", {
        body: {
          category,
          title: title.trim(),
          description: description.trim(),
          include_diagnostics: includeDiagnostics,
          ...(includeDiagnostics ? { diagnostics } : {}),
        },
      });
      if (apiErr || !data) {
        throw new Error("Could not submit feedback right now. Please try again.");
      }
      setSubmitted(data);
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message);
      } else {
        setError(cause instanceof Error ? cause.message : "Could not submit feedback right now.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={submitted ? "Feedback received" : "Send feedback"}
      description={
        submitted
          ? "Thanks for helping shape Shelf. Your note is now tracked by the team."
          : "Report a bug, suggest a feature, or share UX feedback directly with the team."
      }
      size="md"
      initialFocusRef={submitted ? undefined : titleRef}
      dismissible={!submitting}
    >
      {submitted ? (
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-accent/35 bg-accent/10 p-4">
            <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0 space-y-1.5">
              <p className="text-sm font-medium text-ink">
                Logged as{" "}
                <a
                  href={submitted.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-canvas px-2 py-0.5 font-mono text-xs font-semibold text-accent hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {submitted.identifier}
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </p>
              <p className="text-xs leading-relaxed text-muted">
                You can keep this reference if you want to follow up later.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={resetDraft}>
              Send another
            </Button>
            <Button type="button" variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" noValidate onSubmit={(e) => void handleSubmit(e)}>
          {error && <ErrorBanner message={error} />}

          <fieldset className="space-y-2" disabled={submitting}>
            <legend id={categoryGroupId} className="text-xs font-semibold tracking-wider text-muted uppercase">
              Category
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-labelledby={categoryGroupId}>
              {CATEGORIES.map((item) => {
                const Icon = item.icon;
                const active = category === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setCategory(item.value)}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      active
                        ? "border-accent bg-accent/12 text-ink"
                        : "border-line bg-canvas/70 text-muted hover:border-accent/45 hover:text-ink"
                    }`}
                  >
                    <Icon size={16} className={active ? "text-accent" : "text-muted"} aria-hidden="true" />
                    <span className="text-xs font-semibold text-ink">{item.label}</span>
                    <span className="text-[11px] leading-snug text-muted">{item.hint}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={titleId} className="text-sm font-medium text-ink">
                Title
              </label>
              <span className="text-[11px] text-muted tabular-nums">
                {Array.from(title).length}/{FEEDBACK_TITLE_MAX}
              </span>
            </div>
            <Input
              ref={titleRef}
              id={titleId}
              value={title}
              maxLength={FEEDBACK_TITLE_MAX}
              disabled={submitting}
              aria-invalid={Boolean(titleError)}
              aria-describedby={titleError ? `${titleId}-err` : undefined}
              placeholder="Short summary of the issue or idea"
              onChange={(e) => {
                setTitle(e.target.value);
                if (titleError) setTitleError(null);
                if (error) setError(null);
              }}
              className="min-h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm"
            />
            {titleError && (
              <p id={`${titleId}-err`} role="alert" className="text-xs font-medium text-danger-text">
                {titleError}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={descId} className="text-sm font-medium text-ink">
                Description
              </label>
              <span className="text-[11px] text-muted tabular-nums">
                {Array.from(description).length}/{FEEDBACK_DESCRIPTION_MAX}
              </span>
            </div>
            <Textarea
              ref={descRef}
              id={descId}
              rows={4}
              value={description}
              maxLength={FEEDBACK_DESCRIPTION_MAX}
              disabled={submitting}
              aria-invalid={Boolean(descError)}
              aria-describedby={descError ? `${descId}-err` : undefined}
              placeholder="What happened, what did you expect, or what would you love to see?"
              onChange={(e) => {
                setDescription(e.target.value);
                if (descError) setDescError(null);
                if (error) setError(null);
              }}
              className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm"
            />
            {descError && (
              <p id={`${descId}-err`} role="alert" className="text-xs font-medium text-danger-text">
                {descError}
              </p>
            )}
          </div>

          <label
            htmlFor={diagId}
            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line/80 bg-canvas/50 p-3 text-xs"
          >
            <input
              id={diagId}
              type="checkbox"
              checked={includeDiagnostics}
              disabled={submitting}
              aria-describedby={diagDescId}
              onChange={(e) => setIncludeDiagnostics(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-line accent-accent"
            />
            <span className="min-w-0 space-y-0.5">
              <span className="block font-medium text-ink">Include basic diagnostics (optional)</span>
              <span id={diagDescId} className="block text-[11px] leading-relaxed text-muted">
                Shares only {diagnosticsSummary}. No tokens, cookies, or private space content.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="ghost" disabled={submitting} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              <Send size={14} aria-hidden="true" />
              <span>{submitting ? "Sending…" : "Send feedback"}</span>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
