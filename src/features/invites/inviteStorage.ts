export const INVITE_STORAGE_KEY = "shelf.pending_invite_token";

export function extractTokenFromHash(hash: string): string | null {
  if (!hash || !hash.startsWith("#")) return null;
  const params = new URLSearchParams(hash.slice(1));
  const token = params.get("token")?.trim() ?? "";
  return token.length > 0 ? token : null;
}

export function saveInviteToken(token: string): void {
  try {
    sessionStorage.setItem(INVITE_STORAGE_KEY, token);
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

export function getStoredInviteToken(): string | null {
  try {
    const value = sessionStorage.getItem(INVITE_STORAGE_KEY)?.trim() ?? "";
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function clearInviteToken(): void {
  try {
    sessionStorage.removeItem(INVITE_STORAGE_KEY);
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

/**
 * Reads `#token=` from the current URL hash, IMMEDIATELY strips the fragment via
 * `window.history.replaceState`, stores the token in `sessionStorage` only, and returns it.
 * Falls back to any previously stored token when no hash fragment is present.
 */
export function captureInviteTokenFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const hashToken = extractTokenFromHash(window.location.hash);
  if (window.location.hash) {
    const strippedUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(window.history.state, "", strippedUrl);
    if (hashToken) saveInviteToken(hashToken);
    else clearInviteToken();
    return hashToken;
  }
  return getStoredInviteToken();
}
