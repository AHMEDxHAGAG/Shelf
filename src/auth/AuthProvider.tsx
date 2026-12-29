import { PUBLIC_SPACE_HREF } from "@/router/publicSpace";
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { offlineSession } from "@/features/pdfs/offline";
import { ApiError, api, clearAccessToken, confirmSession, onSessionInvalidated, setAccessToken } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { clearInviteToken } from "@/features/invites/inviteStorage";
import { ShelfBrand } from "@/features/spaces/ShelfBookplate";
import { Button, ErrorBanner, cx } from "@/ui";
import { Loader2 } from "lucide-react";
import { LoginShelfWall } from "./LoginShelfWall";
import { useAuth } from "./useAuth";

type Profile = components["schemas"]["Profile"];
type AuthSessionResult = components["schemas"]["AuthSessionResult"];
type AuthToken = components["schemas"]["AuthToken"];
type SocialSignInResult = components["schemas"]["SocialSignInResult"];

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface AccountInfo {
  email?: string;
  emailVerified?: boolean;
  sessionExpiresAt?: string;
  sessionCreatedAt?: string;
}

export interface AuthContextValue {
  status: AuthStatus;
  profile: Profile | null;
  accountInfo?: AccountInfo | null;
  updateProfileIdentity?: (identity: Pick<Profile, "display_name" | "avatar_url">) => void;
  error: string | null;
  isSigningIn: boolean;
  isSigningOut?: boolean;
  sessionGeneration: number;
  signInWithGoogle: (callbackURL?: string, signal?: AbortSignal) => Promise<boolean>;
  signOut: () => Promise<void>;
  completeAccountDeletion?: () => void;
  retryAuth: () => Promise<void>;
  clearError: () => void;
}

export interface AuthProviderProps {
  children: ReactNode;
  onSignOut?: () => void;
  onNavigate?: (url: string) => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

const VERIFIER_PARAM = "neon_auth_session_verifier";
const INVITE_SIGN_IN_ERROR = "Google sign-in did not complete. Open the original invite link to try again.";
const SIGN_IN_ERROR = "Google sign-in did not complete. Please try again.";
let verifierExchange: { verifier: string; response: Promise<Response> } | undefined;

function isJoinPath(pathname = typeof window !== "undefined" ? window.location.pathname : "/"): boolean {
  return /^\/join\/?$/.test(pathname);
}

function getSignInFailedMessage(pathname?: string): string {
  return isJoinPath(pathname) ? INVITE_SIGN_IN_ERROR : SIGN_IN_ERROR;
}

function getSession(verifier: string | null, signal: AbortSignal) {
  const options: RequestInit = {
    credentials: "include",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    redirect: "error",
    headers: { Accept: "application/json" },
  };
  if (!verifier) {
    return fetch("/api/auth/get-session", {
      ...options,
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
  }

  // A verifier can only be consumed once, including during Strict Mode's effect replay.
  if (verifierExchange?.verifier !== verifier) {
    const query = new URLSearchParams({ [VERIFIER_PARAM]: verifier });
    const response = fetch(`/api/auth/get-session?${query}`, {
      ...options,
      signal: AbortSignal.timeout(12_000),
    }).finally(() => {
      if (verifierExchange?.response === response) verifierExchange = undefined;
    });
    verifierExchange = { verifier, response };
  }
  return verifierExchange.response.then((response) => response.clone());
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

const ALLOWED_CALLBACK_PATHS = new Set(["/", "/login", "/join", "/spaces", "/profile", "/admin"]);

function normalizeCallbackPath(pathname: string): string | null {
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  const normalized = pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
  if (ALLOWED_CALLBACK_PATHS.has(normalized)) return normalized;
  if (/^\/spaces\/[A-Za-z0-9_-]+$/.test(normalized)) return normalized;
  const portfolioMatch = /^\/u\/([A-Za-z0-9_-]+)$/.exec(normalized);
  if (portfolioMatch?.[1]) return `/u/${portfolioMatch[1].toLowerCase()}`;
  return null;
}

function getSafeCallbackURL(callbackURL?: string): string {
  const current = new URL(window.location.href);
  let url: URL;
  if (callbackURL === undefined) {
    url = new URL(current.href);
    if (url.pathname.startsWith("//") || url.pathname.includes("\\")) return "/";
  } else {
    if (
      !callbackURL ||
      callbackURL.includes("\\") ||
      callbackURL.includes("#") ||
      callbackURL.startsWith("//")
    ) {
      return "/";
    }
    try {
      url = new URL(callbackURL, current);
    } catch {
      return "/";
    }
    if (url.origin !== current.origin || url.username || url.password || url.hash) {
      return "/";
    }
    let rawPath: string;
    if (callbackURL.startsWith("/")) {
      const queryIndex = callbackURL.indexOf("?");
      rawPath = queryIndex === -1 ? callbackURL : callbackURL.slice(0, queryIndex);
    } else if (
      callbackURL === url.origin ||
      callbackURL.startsWith(`${url.origin}/`) ||
      callbackURL.startsWith(`${url.origin}?`)
    ) {
      const remainder = callbackURL.slice(url.origin.length);
      const queryIndex = remainder.indexOf("?");
      rawPath = (queryIndex === -1 ? remainder : remainder.slice(0, queryIndex)) || "/";
    } else {
      return "/";
    }
    if (rawPath !== url.pathname) return "/";
  }
  // Keep the callback within the existing server allowlist. The book in
  // the path takes precedence over any conflicting query parameters.
  const book = /^\/spaces\/([A-Za-z0-9_-]+)\/books\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (book) {
    url.pathname = "/spaces/" + book[1];
    url.searchParams.set("book", book[2]!);
    url.searchParams.delete("panel");
  }
  const path = normalizeCallbackPath(url.pathname);
  if (!path) return "/";
  url.searchParams.delete(VERIFIER_PARAM);
  return `${path}${url.search}`;
}

function isSafeRedirectURL(target: string): boolean {
  try {
    const parsed = new URL(target);
    // The same-origin proxy validates the Google URL or the configured Neon initializer.
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function stripVerifierFromURL(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(VERIFIER_PARAM)) return;
  url.searchParams.delete(VERIFIER_PARAM);
  window.history.replaceState(window.history.state, "", url);
}

function consumeOAuthCallbackError(): { error: string; isJoin: boolean } | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("error")) return null;
  const isJoin = isJoinPath(url.pathname);
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  url.searchParams.delete(VERIFIER_PARAM);
  window.history.replaceState(window.history.state, "", url);
  return { error: getSignInFailedMessage(url.pathname), isJoin };
}

type AuthFailure =
  | { kind: "hydrate" }
  | { kind: "sign_in"; callbackURL?: string }
  | { kind: "sign_out" };

export function AuthProvider({ children, onSignOut, onNavigate }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const activeAbortRef = useRef<AbortController | null>(null);
  const initialOAuthCallbackFailure = useRef<{ error: string; isJoin: boolean } | false | undefined>(undefined);
  const lastFailureRef = useRef<AuthFailure | null>(null);
  const onSignOutRef = useRef(onSignOut);
  const onNavigateRef = useRef(onNavigate);

  useEffect(() => {
    onSignOutRef.current = onSignOut;
  }, [onSignOut]);

  useEffect(() => {
    onNavigateRef.current = onNavigate;
  }, [onNavigate]);

  const endSession = useCallback(() => {
    void offlineSession().catch(() => {});
    activeAbortRef.current?.abort();
    setSessionGeneration(clearAccessToken());
    clearInviteToken();
    setProfile(null);
    setAccountInfo(null);
    setStatus("unauthenticated");
    setIsSigningIn(false);
    setIsSigningOut(false);
    onSignOutRef.current?.();
  }, []);

  const hydrateSession = useCallback(async (signal?: AbortSignal, retryOnSubjectMismatch = true) => {
    const controller = new AbortController();
    const linkedAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason);
      } else {
        signal.addEventListener("abort", linkedAbort, { once: true });
      }
    }

    activeAbortRef.current?.abort();
    activeAbortRef.current = controller;

    lastFailureRef.current = null;
    setSessionGeneration(clearAccessToken());
    setProfile(null);
    setAccountInfo(null);
    setStatus("loading");
    setError(null);

    const currentURL = typeof window !== "undefined" ? new URL(window.location.href) : null;
    const verifier = currentURL?.searchParams.get(VERIFIER_PARAM) ?? null;
    try {
      const sessionResponse = await getSession(verifier, controller.signal);

      if (controller.signal.aborted) return;

      // Keep the verifier available for retry on transient transport or service errors.
      if (verifier && (sessionResponse.ok ||
        (sessionResponse.status >= 400 && sessionResponse.status < 500 && sessionResponse.status !== 429))) {
        stripVerifierFromURL();
      }

      if (sessionResponse.status === 401) {
        void offlineSession().catch(() => {});
        if (verifier) throw new Error(getSignInFailedMessage(currentURL?.pathname));
        setSessionGeneration(clearAccessToken());
        setProfile(null);
        setStatus("unauthenticated");
        return;
      }

      if (!sessionResponse.ok) {
        throw await ApiError.fromResponse(sessionResponse);
      }

      const sessionData = (await sessionResponse.json()) as AuthSessionResult;
      if (controller.signal.aborted) return;

      if (!sessionData || !sessionData.session || !sessionData.user) {
        void offlineSession().catch(() => {});
        if (verifier) throw new Error(getSignInFailedMessage(currentURL?.pathname));
        setSessionGeneration(clearAccessToken());
        setProfile(null);
        setStatus("unauthenticated");
        return;
      }

      const expectedSubject = sessionData.user.id;
      if (!expectedSubject || sessionData.session.userId !== expectedSubject) {
        void offlineSession().catch(() => {});
        throw new Error("Sign-in session is missing a consistent user ID.");
      }
      void offlineSession(expectedSubject).catch(() => {});

      const tokenResponse = await fetch("/api/auth/token", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      });

      if (controller.signal.aborted) return;

      if (tokenResponse.status === 401) {
        void offlineSession().catch(() => {});
        if (verifier) throw new Error(getSignInFailedMessage(currentURL?.pathname));
        setSessionGeneration(clearAccessToken());
        setProfile(null);
        setStatus("unauthenticated");
        return;
      }

      if (!tokenResponse.ok) {
        throw await ApiError.fromResponse(tokenResponse);
      }

      const tokenData = (await tokenResponse.json()) as Partial<AuthToken>;
      controller.signal.throwIfAborted();
      if (!tokenData.token) {
        throw new Error("Auth token response is missing a token");
      }

      const generation = setAccessToken(tokenData.token, expectedSubject, retryOnSubjectMismatch);

      const { data: syncedProfile } = await api.POST("/me/sync", {
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (!syncedProfile) {
        throw new Error("Profile sync returned an empty response");
      }

      confirmSession(syncedProfile.id, generation, retryOnSubjectMismatch);
      void offlineSession(syncedProfile.id, sessionData.session.expiresAt).catch(() => {});
      setSessionGeneration(generation);
      setProfile(syncedProfile);
      setAccountInfo({
        email: sessionData.user.email,
        emailVerified: sessionData.user.emailVerified,
        sessionExpiresAt: sessionData.session.expiresAt,
        sessionCreatedAt: sessionData.session.createdAt,
      });
      setStatus("authenticated");
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && [401, 403].includes(err.status)) void offlineSession().catch(() => {});
      if (verifier) clearInviteToken();
      setSessionGeneration(clearAccessToken());
      setProfile(null);
      setAccountInfo(null);
      setStatus("unauthenticated");
      if (!(err instanceof ApiError && err.status === 401)) {
        lastFailureRef.current = { kind: "hydrate" };
        setError(getErrorMessage(err, "Unable to verify your sign-in session."));
      }
    } finally {
      signal?.removeEventListener("abort", linkedAbort);
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => onSessionInvalidated((reason) => {
    if (reason === "subject_changed") {
      void offlineSession().catch(() => {});
      clearInviteToken();
      onSignOutRef.current?.();
      void hydrateSession(undefined, false);
    } else {
      endSession();
    }
  }), [endSession, hydrateSession]);

  useEffect(() => {
    // Strict Mode replays this effect after the callback parameters are gone.
    initialOAuthCallbackFailure.current ??= consumeOAuthCallbackError() ?? false;
    if (initialOAuthCallbackFailure.current) {
      if (initialOAuthCallbackFailure.current.isJoin) clearInviteToken();
      setSessionGeneration(clearAccessToken());
      setStatus("unauthenticated");
      setError(initialOAuthCallbackFailure.current.error);
      return;
    }
    const controller = new AbortController();
    void hydrateSession(controller.signal);
    return () => {
      controller.abort();
      activeAbortRef.current?.abort();
    };
  }, [hydrateSession]);

  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setIsSigningIn(false);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const signInWithGoogle = useCallback(async (callbackURL?: string, signal?: AbortSignal) => {
    lastFailureRef.current = null;
    setError(null);
    setIsSigningIn(true);
    try {
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.any(signal ? [signal, AbortSignal.timeout(12_000)] : [AbortSignal.timeout(12_000)]),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          provider: "google",
          callbackURL: getSafeCallbackURL(callbackURL),
          disableRedirect: true,
        }),
      });

      if (!response.ok) {
        throw await ApiError.fromResponse(response);
      }

      const result = (await response.json()) as Partial<SocialSignInResult>;
      if (!result?.url || !isSafeRedirectURL(result.url)) {
        throw new Error("Sign-in response did not include a valid redirect URL.");
      }

      signal?.throwIfAborted();
      if (onNavigateRef.current) {
        onNavigateRef.current(result.url);
      } else {
        window.location.assign(result.url);
      }
      return true;
    } catch (err: unknown) {
      setIsSigningIn(false);
      if (!signal?.aborted) {
        if (callbackURL === "/join") clearInviteToken();
        lastFailureRef.current = { kind: "sign_in", callbackURL };
        setError(getErrorMessage(err, "Could not start Google sign-in."));
      }
      return false;
    }
  }, []);

  const signOut = useCallback(async () => {
    lastFailureRef.current = null;
    endSession();
    setIsSigningOut(true);
    setError(null);
    let signOutError: string | null = null;
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
        headers: { Accept: "application/json" },
      });
      if (!response.ok && response.status !== 401) {
        throw await ApiError.fromResponse(response);
      }
    } catch (err: unknown) {
      lastFailureRef.current = { kind: "sign_out" };
      signOutError = getErrorMessage(err, "Signed out locally, but the server request failed.");
    } finally {
      setIsSigningOut(false);
      if (signOutError) {
        setError(signOutError);
      }
    }
  }, [endSession]);

  const retryAuth = useCallback(async () => {
    const failure = lastFailureRef.current;
    if (failure?.kind === "sign_out") {
      await signOut();
      return;
    }
    if (failure?.kind === "sign_in") {
      await signInWithGoogle(failure.callbackURL);
      return;
    }
    await hydrateSession();
  }, [hydrateSession, signInWithGoogle, signOut]);

  const clearError = useCallback(() => {
    lastFailureRef.current = null;
    setError(null);
  }, []);

  const updateProfileIdentity = useCallback(({ display_name, avatar_url }: Pick<Profile, "display_name" | "avatar_url">) => {
    setProfile((current) => current ? { ...current, display_name, avatar_url } : current);
  }, []);

  const completeAccountDeletion = useCallback(() => {
    lastFailureRef.current = null;
    setError(null);
    endSession();
  }, [endSession]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      profile,
      accountInfo,
      updateProfileIdentity,
      sessionGeneration,
      error,
      isSigningIn,
      isSigningOut,
      signInWithGoogle,
      signOut,
      completeAccountDeletion,
      retryAuth,
      clearError,
    }),
    [status, profile, accountInfo, updateProfileIdentity, sessionGeneration, error, isSigningIn, isSigningOut, signInWithGoogle, signOut, completeAccountDeletion, retryAuth, clearError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export interface SignInScreenProps {
  callbackURL?: string;
  className?: string;
}

function GoogleMark() {
  return (
    <svg className="h-[18px] w-[18px] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.07.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29a7.17 7.17 0 0 1 0-4.58V6.62H1.29a12 12 0 0 0 0 10.76l3.99-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function SignInScreen({ callbackURL, className }: SignInScreenProps) {
  const { error, isSigningIn, isSigningOut, signInWithGoogle, retryAuth, clearError } = useAuth();

  return (
    <div className={cx("login-shell", className)}>
      <div className="login-pane">
        <header className="login-header">
          <ShelfBrand />
        </header>

        <main className="login-main">
          <p className="login-eyebrow">A 3D library for studying together</p>
          <h1 className="login-title">
            Pull a book. <em>Grab a chair.</em>
          </h1>
          <p className="login-description">
            Upload your PDFs and books to a shared 3D shelf, sit down in the room, and mark up pages while your friends read alongside you.
          </p>

          {error ? (
            <ErrorBanner
              message={error}
              onRetry={() => void retryAuth()}
              onDismiss={clearError}
              className="mt-7 w-full"
            />
          ) : null}

          <div className="login-action">
            <Button
              variant="secondary"
              size="lg"
              onClick={() => void signInWithGoogle(callbackURL)}
              disabled={isSigningIn || isSigningOut}
              aria-busy={isSigningIn || isSigningOut}
              aria-describedby="login-google-hint"
              className="login-google-button"
            >
              {isSigningIn || isSigningOut ? (
                <Loader2 className="h-[18px] w-[18px] shrink-0 motion-safe:animate-spin" aria-hidden="true" />
              ) : <GoogleMark />}
              <span aria-live="polite">{isSigningIn ? "Redirecting to Google…" : isSigningOut ? "Signing out…" : "Enter with Google"}</span>
            </Button>
            <p id="login-google-hint" className="login-google-hint">
              <a className="inline-flex min-h-10 items-center text-sm font-medium underline underline-offset-4" href={PUBLIC_SPACE_HREF}>
                Visit the public library as a guest
              </a>
            </p>
          </div>
        </main>

        <footer className="login-footer">
          <span className="login-footer-label">Save a seat.</span>
          <nav aria-label="Shelf policies" className="flex flex-wrap gap-x-4">
            <a className="py-1 underline underline-offset-4" href="/privacy.html">Privacy policy</a>
            <a className="py-1 underline underline-offset-4" href="/terms.html">Terms of service</a>
          </nav>
        </footer>
      </div>

      <LoginShelfWall />
    </div>
  );
}
