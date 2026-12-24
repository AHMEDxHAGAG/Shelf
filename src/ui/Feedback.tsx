import type { ReactNode } from "react";
import { AlertCircle, Loader2, X } from "lucide-react";
import { Button } from "./Button";
import { cx } from "./cx";

export interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export function ErrorBanner({
  title,
  message,
  onRetry,
  onDismiss,
  className,
}: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className={cx(
        "flex flex-wrap items-start gap-3 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-text",
        className,
      )}
    >
      <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold text-danger-text">{title}</p> : null}
        <p className={cx("text-danger-text", title && "mt-0.5")}>{message}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
        {onDismiss ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="h-11 w-11 min-h-0 min-w-0 p-0 text-danger-text hover:bg-danger-soft sm:h-9 sm:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cx(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface/60 px-6 py-12 text-center",
        className,
      )}
    >
      {icon ? <div className="mb-3 text-muted" aria-hidden="true">{icon}</div> : null}
      <h3 className="font-serif text-xl font-medium text-ink">{title}</h3>
      {description ? <p className="mt-1.5 max-w-md text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export interface LoadingStateProps {
  label?: string;
  compact?: boolean;
  className?: string;
}

export function LoadingState({
  label = "Loading...",
  compact = false,
  className,
}: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        "flex items-center justify-center gap-2.5 text-sm text-muted",
        compact ? "py-4" : "py-12",
        className,
      )}
    >
      <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin text-accent" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
