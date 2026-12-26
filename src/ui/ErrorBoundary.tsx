import { StandaloneHeader } from "@/ui/StandaloneHeader";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "./Button";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: (props: { error: Error; reset: () => void }) => ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  private handleReset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    if (this.props.fallback) {
      return this.props.fallback({ error, reset: this.handleReset });
    }

    return (
      <main
        role="alert"
        className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-center text-ink"
      >
        <StandaloneHeader />
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-md)] sm:p-10">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-danger-border bg-danger-soft text-danger">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="font-serif text-3xl font-normal tracking-tight text-ink">
              Something went wrong
            </h1>
            <p className="text-sm leading-relaxed text-muted">
              Shelf ran into an unexpected error. Try recovering below or reload the page.
            </p>
          </div>
          {error.message ? (
            <details className="rounded-lg border border-line bg-canvas/70 px-3 py-2 text-left text-xs text-muted">
              <summary className="cursor-pointer font-medium text-ink">Error details</summary>
              <p className="mt-1.5 break-words font-mono">{error.message}</p>
            </details>
          ) : null}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button variant="primary" onClick={this.handleReset}>
              Try again
            </Button>
            <Button variant="secondary" onClick={this.handleReload}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Reload page
            </Button>
          </div>
        </div>
      </main>
    );
  }
}
