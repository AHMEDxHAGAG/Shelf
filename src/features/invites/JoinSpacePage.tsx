import { StandaloneHeader } from "@/ui/StandaloneHeader";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { useAuth } from "@/auth";
import { Button, ErrorBanner, LoadingState } from "@/ui";
import { captureInviteTokenFromUrl, clearInviteToken, saveInviteToken, subscribeInviteTokenCleared } from "./inviteStorage";

type InvitePreview = components["schemas"]["InvitePreview"];
type Space = components["schemas"]["Space"];

export interface JoinSpacePageProps {
  onJoined?: (space: Space) => void;
  onCancel?: () => void;
}

const INVITE_UNAVAILABLE_MESSAGE = "This invite link is invalid, expired, or revoked.";

function formatPreviewExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function JoinSpacePage({ onJoined, onCancel }: JoinSpacePageProps) {
  const { status, signInWithGoogle, isSigningIn, error: authError, clearError } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinedSpace, setJoinedSpace] = useState<Space | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const previewedTokenRef = useRef<string | null>(null);
  const captured = useRef(false);
  const previewRequest = useRef<AbortController>(null);
  const acceptance = useRef<AbortController>(null);
  const handoff = useRef<AbortController>(null);

  const updateToken = useCallback((nextToken: string | null) => {
    tokenRef.current = nextToken;
    setToken(nextToken);
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = subscribeInviteTokenCleared(() => {
      updateToken(null);
      previewedTokenRef.current = null;
      previewRequest.current?.abort();
      handoff.current?.abort();
      acceptance.current?.abort();
      previewRequest.current = null;
      handoff.current = null;
      acceptance.current = null;
      setPreview(null);
      setPreviewLoading(false);
      setJoining(false);
    });
    if (!captured.current) {
      captured.current = true;
      updateToken(captureInviteTokenFromUrl());
      setTokenChecked(true);
    }
    function captureNewLink() {
      previewedTokenRef.current = null;
      previewRequest.current?.abort();
      handoff.current?.abort();
      acceptance.current?.abort();
      previewRequest.current = null;
      handoff.current = null;
      acceptance.current = null;
      setPreview(null);
      setPreviewLoading(false);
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
      previewRequest.current?.abort();
      handoff.current?.abort();
      acceptance.current?.abort();
      clearInviteToken();
    };
  }, [clearError, updateToken]);

  useEffect(() => {
    if (status === "loading" || !token || previewedTokenRef.current === token) return;
    previewedTokenRef.current = token;
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreviewLoading(true);
    setError(null);

    void api.POST("/invites/preview", {
      body: { token },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data?.valid) {
        clearInviteToken();
        setError(INVITE_UNAVAILABLE_MESSAGE);
        return;
      }
      setPreview(data);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.code === "invite_unavailable") {
        clearInviteToken();
        setError(INVITE_UNAVAILABLE_MESSAGE);
        return;
      }
      // Keep the token so a transient preview failure does not block signing in or redeeming.
      setPreview(null);
    }).finally(() => {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setPreviewLoading(false);
      }
    });
  }, [status, token]);

  async function acceptInvite() {
    const activeToken = tokenRef.current;
    if (status !== "authenticated" || !activeToken || acceptance.current) return;
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreviewLoading(false);
    const controller = new AbortController();
    acceptance.current = controller;
    updateToken(null);
    setJoining(true);
    setError(null);

    try {
      const { data } = await api.POST("/invites/accept", {
        body: { token: activeToken },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not join the space.");
      setJoinedSpace(data);
      onJoined?.(data);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof ApiError
        ? cause.code === "invite_unavailable"
          ? INVITE_UNAVAILABLE_MESSAGE
          : cause.code === "space_banned"
            ? "You are banned from this space."
            : cause.code === "space_full"
              ? "This space is full. A spot opens when someone leaves."
              : cause.message
        : "Could not accept this invite link.");
    } finally {
      if (acceptance.current === controller) {
        clearInviteToken();
      }
    }
  }

  async function startSignIn() {
    if (!token || tokenRef.current !== token || handoff.current) return;
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreviewLoading(false);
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
    setPreview(null);
    setJoinedSpace(null);
    onCancel?.();
  }

  const displayError = (status === "unauthenticated" ? authError : null) ?? error;

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-ink sm:px-10">
      <StandaloneHeader />
      <div className="w-full max-w-md space-y-6 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-md)] sm:p-10">
        <div>
          <p className="text-xs font-medium tracking-[0.2em] text-muted uppercase">
            Space Invite
          </p>
          <h1 dir="auto" className="mt-2 font-serif text-3xl font-normal tracking-tight text-ink wrap-anywhere">
            {preview ? preview.space_name : "Join a shared shelf"}
          </h1>
          {preview ? (
            <p className="mt-1.5 text-xs text-muted">
              Valid invite · Expires {formatPreviewExpiry(preview.expires_at)}
            </p>
          ) : null}
        </div>

        {!tokenChecked || status === "loading" || joining || (previewLoading && !displayError) ? (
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
        ) : status === "authenticated" ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-muted">
              {preview ? (
                <>
                  You&apos;re invited to join{" "}
                  <strong className="font-semibold text-ink">{preview.space_name}</strong> as a
                  Reader.
                </>
              ) : (
                "Accept this invitation to join the space as a Reader."
              )}
            </p>
            <Button
              variant="primary"
              size="lg"
              disabled={joining}
              onClick={() => void acceptInvite()}
              className="w-full"
            >
              {preview ? `Join ${preview.space_name}` : "Join space"}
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
        ) : status === "unauthenticated" ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-muted">
              {preview ? (
                <>
                  Sign in with Google to join{" "}
                  <strong className="font-semibold text-ink">{preview.space_name}</strong> as a
                  Reader.
                </>
              ) : (
                "Sign in with Google to accept this invitation. You will join as a Reader."
              )}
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
