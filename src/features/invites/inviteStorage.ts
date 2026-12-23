export const INVITE_STORAGE_KEY = "shelf.pending_invite_token";

const clearListeners = new Set<() => void>();

export function subscribeInviteTokenCleared(listener: () => void): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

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
  removeStoredInviteToken();
  for (const listener of clearListeners) listener();
}

function removeStoredInviteToken(): void {
  try {
    sessionStorage.removeItem(INVITE_STORAGE_KEY);
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

/** Strip the fragment and consume any OAuth handoff token as soon as the page reads it. */
export function captureInviteTokenFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const token = window.location.hash
    ? extractTokenFromHash(window.location.hash)
    : getStoredInviteToken();
  if (window.location.hash) {
    const strippedUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(window.history.state, "", strippedUrl);
  }
  removeStoredInviteToken();
  return token;
}
