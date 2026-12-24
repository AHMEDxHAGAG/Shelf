import { useCallback, useEffect, useState } from "react";

function readRoute() {
  const { pathname, search } = window.location;
  const query = new URLSearchParams(search);
  const spacePath = /^\/spaces\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  const portfolioPath = /^\/u\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return {
    join: /^\/join\/?$/.test(pathname),
    profile: /^\/profile\/?$/.test(pathname),
    portfolioHandle: portfolioPath?.[1]?.toLowerCase() ?? null,
    spaceId: spacePath?.[1] ?? query.get("space"),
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

  const pushHref = useCallback((href: string, replace = false) => {
    if (window.location.pathname + window.location.search + window.location.hash !== href) {
      if (replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    }
    setRoute(readRoute());
  }, []);

  const navigate = useCallback((spaceId?: string, bookId?: string, replace = false) => {
    const path = spaceId ? `/spaces/${encodeURIComponent(spaceId)}` : "/";
    const query = bookId ? `?${new URLSearchParams({ book: bookId })}` : "";
    pushHref(path + query, replace);
  }, [pushHref]);

  const navigateToProfile = useCallback((replace = false) => {
    pushHref("/profile", replace);
  }, [pushHref]);

  const navigateToPortfolio = useCallback((handle: string, replace = false) => {
    pushHref(`/u/${encodeURIComponent(handle.toLowerCase())}`, replace);
  }, [pushHref]);

  return { route, navigate, navigateToProfile, navigateToPortfolio };
}
