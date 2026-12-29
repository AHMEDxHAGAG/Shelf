import { useEffect, useRef, useState } from "react";
import { Wifi, WifiOff } from "lucide-react";
import { cx } from "./cx";

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return online;
}

export function OfflineBanner({ className }: { className?: string }) {
  const online = useOnlineStatus();
  const [justReconnected, setJustReconnected] = useState(false);
  const wasOfflineRef = useRef(!online);

  useEffect(() => {
    if (!online) {
      wasOfflineRef.current = true;
      setJustReconnected(false);
      return;
    }
    if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      setJustReconnected(true);
      const timer = window.setTimeout(() => setJustReconnected(false), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [online]);

  if (online && !justReconnected) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        "border-b px-4 py-2 text-center text-xs font-medium",
        online
          ? "border-accent/30 bg-accent/10 text-accent"
          : "border-warning-border bg-warning-soft text-warning-text",
        className,
      )}
    >
      <span className="inline-flex items-center justify-center gap-2">
        {online ? (
          <>
            <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Back online — syncing your shelf.</span>
          </>
        ) : (
          <>
            <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>You&apos;re offline. {navigator.serviceWorker?.controller && (
              <button type="button" className="underline" onClick={() => window.location.reload()}>Open downloaded books</button>
            )}</span>
          </>
        )}
      </span>
    </div>
  );
}
