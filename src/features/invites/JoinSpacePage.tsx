import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { useAuth } from "@/auth";
import { Button, ErrorBanner, LoadingState, ThemeSwitcher } from "@/ui";
import { captureInviteTokenFromUrl, clearInviteToken, saveInviteToken, subscribeInviteTokenCleared } from "./inviteStorage";

type Space = components["schemas"]["Space"];

export interface JoinSpacePageProps {
  onJoined?: (space: Space) => void;
  onCancel?: () => void;
}

const INVITE_UNAVAILABLE_MESSAGE = "This invite link is invalid, expired, or revoked.";

export function JoinSpacePage({ onJoined, onCancel }: JoinSpacePageProps) {
  const { status, signInWithGoogle, isSigningIn, error: authError, clearError } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinedSpace, setJoinedSpace] = useState<Space | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const captured = useRef(false);
  const acceptance = useRef<AbortController>(null);
  const handoff = useRef<AbortController>(null);

  const updateToken = useCallback((nextToken: string | null) => {
    tokenRef.current = nextToken;
    setToken(nextToken);
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = subscribeInviteTokenCleared(() => {
      updateToken(null);
      handoff.current?.abort();
      acceptance.current?.abort();
      handoff.current = null;
      acceptance.current = null;
      setJoining(false);
    });
    if (!captured.current) {
      captured.current = true;
      updateToken(captureInviteTokenFromUrl());
      setTokenChecked(true);
    }
    function captureNewLink() {
      handoff.current?.abort();
      acceptance.current?.abort();
      handoff.current = null;
      acceptance.current = null;
      setJoining(false);
      setJoinedSpace(null);
      updateToken(captureInviteTokenFromUrl());
      setError(null);
      clearError();
    }
    function restorePage(event: PageTransitionEvent) {
      if (event.persisted) {
        clearInviteToken();
        captureNewLink();
      }
    }
    window.addEventListener("hashchange", captureNewLink);
    window.addEventListener("pageshow", restorePage);
    return () => {
      unsubscribe();
      window.removeEventListener("hashchange", captureNewLink);
      window.removeEventListener("pageshow", restorePage);
      handoff.current?.abort();
      acceptance.current?.abort();
      clearInviteToken();
    };
  }, [clearError, updateToken]);

  useEffect(() => {
    if (status !== "authenticated" || !token || tokenRef.current !== token || acceptance.current) return;
    const controller = new AbortController();
    acceptance.current = controller;
    updateToken(null);
    setJoining(true);
    setError(null);

    void api.POST("/invites/accept", {
      body: { token },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not join the space.");
      setJoinedSpace(data);
      onJoined?.(data);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof ApiError
        ? cause.code === "invite_unavailable" ? INVITE_UNAVAILABLE_MESSAGE : cause.message
        : "Could not accept this invite link.");
    }).finally(() => {
      if (acceptance.current === controller) {
        clearInviteToken();
      }
    });
  }, [status, token, onJoined, updateToken]);

  async function startSignIn() {
    if (!token || tokenRef.current !== token || handoff.current) return;
    const controller = new AbortController();
    handoff.current = controller;
    saveInviteToken(token);
    updateToken(null);
    let redirecting = false;
    try {
      redirecting = await signInWithGoogle("/join", controller.signal);
    } finally {
      if (!redirecting && handoff.current === controller) {
        clearInviteToken();
      }
    }
  }

  function handleCancel() {
    clearInviteToken();
    clearError();
    setJoinedSpace(null);
    onCancel?.();
  }

  const displayError = (status === "unauthenticated" ? authError : null) ?? error;

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-ink sm:px-10">
      <div className="fixed top-4 right-5 sm:right-8">
        <ThemeSwitcher />
      </div>
      <div className="w-full max-w-md space-y-6 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-sm)] sm:p-10">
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
        ) : displayError ? (
          <div className="space-y-4">
            <ErrorBanner message={displayError} />
            {onCancel ? (
              <Button variant="secondary" onClick={handleCancel}>
                Back to Shelf
              </Button>
            ) : null}
          </div>
        ) : !token && !isSigningIn ? (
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
            <p className="text-sm leading-relaxed text-muted">
              Sign in with Google to accept this invitation. You will join as a Reader.
            </p>
            <Button
              variant="primary"
              size="lg"
              disabled={isSigningIn}
              onClick={() => void startSignIn()}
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
