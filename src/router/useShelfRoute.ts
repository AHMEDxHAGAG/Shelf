import { useCallback, useEffect, useState } from "react";

function readRoute() {
  const { pathname, search } = window.location;
  const query = new URLSearchParams(search);
  const spacePath = /^\/spaces\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return {
    join: /^\/join\/?$/.test(pathname),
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

  const navigate = useCallback((spaceId?: string, bookId?: string, replace = false) => {
    const path = spaceId ? `/spaces/${encodeURIComponent(spaceId)}` : "/";
    const query = bookId ? `?${new URLSearchParams({ book: bookId })}` : "";
    const href = path + query;
    if (window.location.pathname + window.location.search + window.location.hash !== href) {
      if (replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    }
    setRoute(readRoute());
  }, []);
  return { route, navigate };
}
