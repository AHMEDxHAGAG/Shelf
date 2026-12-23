import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { useAuth } from "@/auth";
import { Button, ErrorBanner, LoadingState } from "@/ui";
import { captureInviteTokenFromUrl, clearInviteToken } from "./inviteStorage";

type Space = components["schemas"]["Space"];

export interface JoinSpacePageProps {
  onJoined?: (space: Space) => void;
  onCancel?: () => void;
}

function acceptInvite(token: string) {
  return api.POST("/invites/accept", { body: { token }, signal: AbortSignal.timeout(15_000) });
}

const INVITE_UNAVAILABLE_MESSAGE = "This invite link is invalid, expired, or revoked.";

export function JoinSpacePage({ onJoined, onCancel }: JoinSpacePageProps) {
  const { status, profile, signInWithGoogle, isSigningIn, error: authError } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinedSpace, setJoinedSpace] = useState<Space | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ token: string; result: ReturnType<typeof acceptInvite> }>(null);
  const profileId = profile?.id;

  function capture() {
    setToken(captureInviteTokenFromUrl());
    setTokenChecked(true);
    setError(null);
  }

  useEffect(() => {
    capture();
    window.addEventListener("hashchange", capture);
    return () => window.removeEventListener("hashchange", capture);
  }, []);

  useEffect(() => {
    function leave() {
      if (!isSigningIn) clearInviteToken();
    }
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [isSigningIn]);

  useEffect(() => {
    if (!tokenChecked || status !== "authenticated" || !profileId || !token) return;
    if (pending.current?.token !== token) {
      clearInviteToken();
      pending.current = { token, result: acceptInvite(token) };
    }

    let cancelled = false;
    setJoining(true);
    setError(null);

    void pending.current.result.then(({ data }) => {
      if (cancelled) return;
      if (!data) throw new Error("Could not join the space.");
      setJoinedSpace(data);
      onJoined?.(data);
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(cause instanceof ApiError
        ? cause.code === "invite_unavailable" ? INVITE_UNAVAILABLE_MESSAGE : cause.message
        : "Could not accept this invite link.");
    }).finally(() => {
      if (!cancelled) {
        setToken(null);
        setJoining(false);
      }
    });

    return () => { cancelled = true; };
  }, [tokenChecked, status, profileId, token, onJoined]);

  function handleCancel() {
    clearInviteToken();
    setToken(null);
    onCancel?.();
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-16 sm:px-10">
      <div className="w-full max-w-md space-y-6 rounded-2xl border border-line bg-surface p-8 shadow-sm sm:p-10">
        <div>
          <p className="text-xs font-medium tracking-[0.2em] text-muted uppercase">
            Space Invite
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Join a shared shelf
          </h1>
        </div>

        {!tokenChecked || status === "loading" || joining ? (
          <LoadingState label={joining ? "Joining space..." : "Checking invite..."} compact />
        ) : joinedSpace ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-ink">
              You joined <strong className="font-semibold">{joinedSpace.name}</strong>.
            </p>
            {onJoined ? (
              <Button variant="primary" onClick={() => onJoined(joinedSpace)}>
                Open shelf
              </Button>
            ) : null}
          </div>
        ) : error ? (
          <div className="space-y-4">
            <ErrorBanner message={error} />
            {onCancel ? (
              <Button variant="secondary" onClick={handleCancel}>
                Back to Shelf
              </Button>
            ) : null}
          </div>
        ) : !token ? (
          <div className="space-y-4">
            <ErrorBanner message={INVITE_UNAVAILABLE_MESSAGE} />
            {onCancel ? (
              <Button variant="secondary" onClick={handleCancel}>
                Back to Shelf
              </Button>
            ) : null}
          </div>
        ) : status === "unauthenticated" ? (
          <div className="space-y-4">
            {authError && <ErrorBanner message={authError} />}
            <p className="text-sm leading-relaxed text-muted">
              Sign in with Google to accept this invitation. You will join as a Reader.
            </p>
            <Button
              variant="primary"
              size="lg"
              disabled={isSigningIn}
              onClick={() => void signInWithGoogle("/join")}
              className="w-full"
            >
              {isSigningIn ? "Redirecting to Google..." : "Sign in with Google to join"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCancel}
              className="w-full"
            >
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
