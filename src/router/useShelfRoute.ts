import { useCallback, useEffect, useState } from "react";

function readRoute() {
  const { pathname, search } = window.location;
  const query = new URLSearchParams(search);
  const isRoot = pathname === "/";
  const isLogin = /^\/login\/?$/.test(pathname);
  const isSpacesRoot = /^\/spaces\/?$/.test(pathname);
  const join = /^\/join\/?$/.test(pathname);
  const profile = /^\/profile\/?$/.test(pathname);
  const spacePath = /^\/spaces\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  const portfolioPath = /^\/u\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  const known =
    isRoot ||
    isLogin ||
    isSpacesRoot ||
    join ||
    profile ||
    Boolean(spacePath) ||
    Boolean(portfolioPath);
  return {
    join,
    profile,
    notFound: !known,
    portfolioHandle: portfolioPath?.[1]?.toLowerCase() ?? null,
    spaceId: spacePath?.[1] ?? (isRoot || isSpacesRoot ? query.get("space") : null),
    bookId: query.get("book"),
  };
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

  const navigate = useCallback((spaceId?: string, bookId?: string, replace = false, state: unknown = null) => {
    const path = spaceId ? `/spaces/${encodeURIComponent(spaceId)}` : "/";
    const query = bookId ? `?${new URLSearchParams({ book: bookId })}` : "";
    pushHref(path + query, replace, state);
  }, [pushHref]);

  const navigateToProfile = useCallback((replace = false) => {
    pushHref("/profile", replace);
  }, [pushHref]);

  const navigateToPortfolio = useCallback((handle: string, replace = false) => {
    pushHref(`/u/${encodeURIComponent(handle.toLowerCase())}`, replace);
  }, [pushHref]);

  return { route, navigate, navigateToProfile, navigateToPortfolio };
}
