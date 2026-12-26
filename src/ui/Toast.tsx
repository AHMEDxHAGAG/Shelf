import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { cx } from "./cx";

export type ToastTone = "success" | "info" | "error";

export interface ToastOptions {
  tone?: ToastTone;
  durationMs?: number;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
  durationMs: number;
}

export interface ToastContextValue {
  toasts: readonly ToastItem[];
  showToast: (message: string, options?: ToastOptions) => string;
  dismissToast: (id: string) => void;
}

const DEFAULT_DURATION_MS = 4000;
const MAX_TOASTS = 4;

const noopContext: ToastContextValue = {
  toasts: [],
  showToast: () => "",
  dismissToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(noopContext);

let toastSeq = 0;

export function ToastProvider({
  children,
  defaultDurationMs = DEFAULT_DURATION_MS,
}: {
  children: ReactNode;
  defaultDurationMs?: number;
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, options?: ToastOptions) => {
      const trimmed = message.trim();
      if (!trimmed) return "";
      const id = `toast-${++toastSeq}`;
      const tone = options?.tone ?? "success";
      const durationMs = options?.durationMs ?? defaultDurationMs;
      setToasts((current) => {
        const next = [...current, { id, message: trimmed, tone, durationMs }];
        if (next.length > MAX_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_TOASTS);
          for (const item of evicted) {
            const timer = timersRef.current.get(item.id);
            if (timer !== undefined) {
              window.clearTimeout(timer);
              timersRef.current.delete(item.id);
            }
          }
          return next.slice(-MAX_TOASTS);
        }
        return next;
      });
      if (durationMs > 0) {
        const timer = window.setTimeout(() => dismissToast(id), durationMs);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [defaultDurationMs, dismissToast],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, showToast, dismissToast }),
    [toasts, showToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

function ToastIcon({ tone }: { tone: ToastTone }) {
  switch (tone) {
    case "error":
      return <AlertCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />;
    case "info":
      return <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />;
    case "success":
    default:
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />;
  }
}

function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      role="region"
      aria-label="Notifications"
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-[var(--z-toast)] flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:items-end"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={cx(
            "pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm shadow-[var(--shelf-shadow-popover)] backdrop-blur-md transition-opacity reduce-motion",
            toast.tone === "error"
              ? "border-danger-border bg-surface text-danger-text"
              : "border-line bg-surface/96 text-ink",
          )}
        >
          <span className="mt-0.5">
            <ToastIcon tone={toast.tone} />
          </span>
          <p className="min-w-0 flex-1 leading-snug break-words">{toast.message}</p>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="-mr-1 -mt-0.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-ink/8 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
