import { useCallback, useEffect, useState } from "react";
import { PUBLIC_SPACE, PUBLIC_SPACE_HREF } from "./publicSpace";

const panelNames = [
  "add", "bulk-pdfs", "members", "invites", "trash", "rename", "delete-space", "transfer",
  "activity", "collections", "study-timer", "study-leaderboard",
] as const;
export type RoutePanel = typeof panelNames[number];
const VALID_ROUTE_PANELS = new Set<string>(panelNames);

export function parseRoutePanel(value: string | null): RoutePanel | null {
  if (!value || !VALID_ROUTE_PANELS.has(value)) return null;
  return value as RoutePanel;
}

export interface ShelfRoute {
  join: boolean;
  profile: boolean;
  admin: boolean;
  adminTab: string | null;
  notFound: boolean;
  portfolioHandle: string | null;
  spaceId: string | null;
  bookId: string | null;
  panel: RoutePanel | null;
}

function readRoute(): ShelfRoute {
  const { pathname, search } = window.location;
  const query = new URLSearchParams(search);
  const isRoot = pathname === "/";
  const isLogin = /^\/login\/?$/.test(pathname);
  const isSpacesRoot = /^\/spaces\/?$/.test(pathname);
  const isLibrary = pathname === PUBLIC_SPACE_HREF || pathname === PUBLIC_SPACE_HREF + "/";
  const join = /^\/join\/?$/.test(pathname);
  const profile = /^\/profile\/?$/.test(pathname);
  const admin = /^\/admin\/?$/.test(pathname);
  const spacePath = /^\/spaces\/([A-Za-z0-9_-]+)(?:\/books\/([A-Za-z0-9_-]+))?\/?$/.exec(pathname);
  const portfolioPath = /^\/u\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  const known =
    isRoot ||
    isLogin ||
    isSpacesRoot ||
    isLibrary ||
    join ||
    profile ||
    admin ||
    Boolean(spacePath) ||
    Boolean(portfolioPath);
  const bookId = spacePath?.[2] ?? query.get("book");
  return {
    join,
    profile,
    admin,
    adminTab: admin ? query.get("tab") : null,
    notFound: !known,
    portfolioHandle: portfolioPath?.[1]?.toLowerCase() ?? null,
    spaceId: isLibrary ? PUBLIC_SPACE : spacePath?.[1] ?? (isRoot || isSpacesRoot ? query.get("space") : null),
    bookId,
    panel: bookId ? null : parseRoutePanel(query.get("panel")),
  };
}

export function buildSpaceHref(
  spaceId?: string,
  bookId?: string | null,
  panel?: RoutePanel | null,
): string {
  const path = spaceId === PUBLIC_SPACE ? PUBLIC_SPACE_HREF
    : spaceId ? `/spaces/${encodeURIComponent(spaceId)}` : "/";
  const params = new URLSearchParams();
  if (bookId) {
    params.set("book", bookId);
  } else if (panel) {
    params.set("panel", panel);
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

export function useShelfRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const sync = () => setRoute(readRoute());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  const pushHref = useCallback((href: string, replace = false, state: unknown = null) => {
    if (window.location.pathname + window.location.search + window.location.hash !== href) {
      if (replace) window.history.replaceState(state, "", href);
      else window.history.pushState(state, "", href);
    }
    setRoute(readRoute());
  }, []);

  const navigate = useCallback(
    (
      spaceId?: string,
      bookId?: string,
      replace = false,
      state: unknown = null,
      panel?: RoutePanel | null,
    ) => {
      pushHref(buildSpaceHref(spaceId, bookId, panel), replace, state);
    },
    [pushHref],
  );

  const navigateToPanel = useCallback(
    (
      spaceId: string,
      panel: RoutePanel | null,
      replace = false,
      state: unknown = null,
    ) => {
      pushHref(buildSpaceHref(spaceId, null, panel), replace, state);
    },
    [pushHref],
  );

  const navigateToProfile = useCallback((replace = false) => {
    pushHref("/profile", replace);
  }, [pushHref]);

  const navigateToPortfolio = useCallback((handle: string, replace = false) => {
    pushHref(`/u/${encodeURIComponent(handle.toLowerCase())}`, replace);
  }, [pushHref]);

  const navigateToAdmin = useCallback((tab?: string | null, replace = false) => {
    const href = tab && tab !== "overview" ? `/admin?tab=${encodeURIComponent(tab)}` : "/admin";
    pushHref(href, replace);
  }, [pushHref]);

  return { route, navigate, navigateToPanel, navigateToProfile, navigateToPortfolio, navigateToAdmin };
}
