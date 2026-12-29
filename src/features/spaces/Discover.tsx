import { AddToShelf } from "./AddToShelf";
import "./catalog.css";
import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Users } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { formatDocumentTitle, useDocumentTitle } from "@/router/documentTitle";
import { useAuth } from "@/auth";
import { Button, LoadingState } from "@/ui";
import {
  categories,
  languages,
  inputStyle,
  useOpenBooks,
} from "./CommunityFields";
type Preview = components["schemas"]["PublicSpace"];
type Space = components["schemas"]["Space"];
const Guest = lazy(() =>
  import("../publicLibrary/PublicLibraryApp").then((m) => ({
    default: m.PublicLibraryApp,
  })),
);

function Join({
  item,
  onJoined,
}: {
  item: Preview;
  onJoined: (s: Space) => void;
}) {
  const [busy, set] = useState(false),
    [error, fail] = useState("");
  return (
    <div>
      <Button
        variant="primary"
        disabled={busy || item.members >= 500}
        onClick={async () => {
          set(true);
          fail("");
          try {
            const { data } = await api.POST("/spaces/{spaceId}/join", {
              params: { path: { spaceId: item.id } },
            });
            if (data) onJoined(data);
          } catch (e) {
            fail(
              e instanceof ApiError ? e.message : "Could not join this space.",
            );
            set(false);
          }
        }}
      >
        {busy
          ? "Joining…"
          : item.members >= 500
            ? "Membership full"
            : item.online >= 36
              ? "Join · Room full"
              : "Join space"}
      </Button>
      {error && (
        <p role="alert" className="mt-2 text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
function Counts({ item: p }: { item: Preview }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted tabular-nums">
      {p.community.curator && (
        <span dir="auto" className="wrap-anywhere">
          Curated by {p.community.curator}
        </span>
      )}
      <span className="inline-flex items-center gap-1">
        <Users size={14} />
        {p.members} {p.members === 1 ? "member" : "members"}
      </span>
      <span className="inline-flex items-center gap-1">
        <BookOpen size={14} />
        {p.books} {p.books === 1 ? "book" : "books"}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <i
          className={
            "size-2 rounded-full " + (p.online ? "bg-accent" : "bg-muted/50")
          }
        />
        {p.online} / 36 online
      </span>
    </div>
  );
}
export function GuestDirectory() {
  useDocumentTitle(formatDocumentTitle("Explore public spaces"));
  return (
    <main className="space-catalog mx-auto max-w-6xl px-5 py-10 text-ink">
      <a href="/" className="text-accent">
        ← Shelf
      </a>
      <h1 className="my-5 font-serif text-4xl">Explore public spaces</h1>
      <a
        className="space-volume block rounded-xl border border-line bg-surface p-5"
        href="/library"
      >
        <h2 className="font-serif text-2xl">Midnight Shelf ↗</h2>
        <p className="my-2 text-sm">
          Curated by Mostafa Mahmoud and Ahmed Hagag
        </p>
        <p className="text-sm text-muted">
          800 open books · Classics, science, computing and more
        </p>
      </a>
      <Discover spaces={[]} guest onJoined={() => {}} />
    </main>
  );
}

export function Discover({
  guest = false,
  spaces,
  onJoined,
}: {
  guest?: boolean;
  spaces: Space[];
  onJoined: (s: Space) => void;
}) {
  const [q, search] = useState(""),
    [sort, order] = useState("active"),
    [category, choose] = useState(""),
    [language, select] = useState(""),
    [available, limit] = useState(false);
  const [page, go] = useState(0),
    [items, show] = useState<Preview[]>(),
    [error, fail] = useState(false),
    [tick, retry] = useState(0);
  const { books } = useOpenBooks();
  useEffect(() => {
    const controller = new AbortController();
    show(undefined);
    fail(false);
    const timer = setTimeout(() => {
      void api
        .GET("/discover", {
          params: { query: { q, sort, category, language, available, page } },
          signal: controller.signal,
        })
        .then(({ data }) => {
          if (!controller.signal.aborted) show(data ?? []);
        })
        .catch(() => {
          if (!controller.signal.aborted) fail(true);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, sort, category, language, available, page, tick]);
  const shown = items?.filter((p) => !spaces.some((s) => s.id === p.id));
  return (
    <section className="mt-8">
      <h2 className="mb-4 font-serif text-3xl">Discover spaces</h2>
      <div className="mb-6 grid grid-cols-2 items-center gap-2 sm:grid-cols-4 lg:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <input
          type="search"
          aria-label="Search public spaces"
          value={q}
          placeholder="Search by name or subject"
          maxLength={100}
          onChange={(e) => {
            search(e.target.value);
            go(0);
          }}
          className={inputStyle + " col-span-2 sm:col-span-1"}
        />
        <select
          className={inputStyle}
          aria-label="Category filter"
          value={category}
          onChange={(e) => {
            choose(e.target.value);
            go(0);
          }}
        >
          <option value="">All categories</option>
          {categories.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          className={inputStyle}
          aria-label="Language filter"
          value={language}
          onChange={(e) => {
            select(e.target.value);
            go(0);
          }}
        >
          <option value="">All languages</option>
          {languages.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          className={inputStyle}
          aria-label="Sort by"
          value={sort}
          onChange={(e) => {
            order(e.target.value);
            go(0);
          }}
        >
          <option value="active">Most active</option>
          <option value="popular">Most members</option>
          <option value="newest">Newest</option>
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={available}
            onChange={(e) => {
              limit(e.target.checked);
              go(0);
            }}
          />
          Seats available
        </label>
      </div>
      {error ? (
        <Button onClick={() => retry(tick + 1)}>Retry loading spaces</Button>
      ) : !shown ? (
        <LoadingState label="Finding spaces…" compact />
      ) : !shown.length ? (
        <p role="status" className="text-muted">
          No new spaces on this page. Try another subject or start your own.
        </p>
      ) : (
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((p) => (
            <li
              key={p.id}
              className="space-volume flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface"
            >
              <a href={"/s/" + p.community.slug} className="group block grow">
                <div
                  className="space-spines relative"
                  aria-hidden
                  data-tone={p.id.charCodeAt(0) % 4}
                >
                  {Array.from({ length: 19 }, (_, i) => (
                    <i
                      key={i}
                      style={{
                        height: 50 + ((p.id.charCodeAt(i) * i) % 45) + "%",
                        flexGrow: 1 + (i % 3),
                      }}
                    />
                  ))}
                  <div className="absolute right-5 bottom-0 flex items-end gap-1">
                    {p.open_books.map((id) => {
                      const b = books.find((b) => b.id === id);
                      return b?.art ? (
                        <img
                          alt=""
                          loading="lazy"
                          key={id}
                          className="h-20 w-14 rounded-sm object-cover shadow-xl"
                          src={b.art}
                        />
                      ) : null;
                    })}
                  </div>
                </div>
                <div className="p-5 pb-3">
                  <div className="text-xs text-muted">
                    {p.community.category} · {p.community.language}
                    <ArrowUpRight size={15} className="float-right" />
                  </div>
                  <h3
                    dir="auto"
                    className="my-2 font-serif text-2xl wrap-anywhere group-hover:underline"
                  >
                    {p.name}
                  </h3>
                  <p
                    dir="auto"
                    className="mb-3 line-clamp-3 text-sm text-muted wrap-anywhere"
                  >
                    {p.community.description}
                  </p>
                  <Counts item={p} />
                </div>
              </a>
              <div className="p-5 pt-1">
                {guest ? (
                  <a
                    className="inline-flex min-h-11 items-center text-accent"
                    href={"/s/" + p.community.slug}
                  >
                    Explore space
                  </a>
                ) : (
                  <Join item={p} onJoined={onJoined} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-between">
        {page > 0 && <Button onClick={() => go(page - 1)}>Previous</Button>}
        {items?.length === 24 && (
          <Button onClick={() => go(page + 1)}>Next</Button>
        )}
      </div>
    </section>
  );
}

export function PublicPreview({
  slug,
  onJoined,
}: {
  slug: string;
  onJoined: (s: Space) => void;
}) {
  const { status, signInWithGoogle, isSigningIn, error } = useAuth();
  const [p, show] = useState<Preview>(),
    [failed, fail] = useState(false),
    [guest, visit] = useState(false),
    [member, setMember] = useState(false);
  useDocumentTitle(
    formatDocumentTitle(
      p?.name ?? (failed ? "Space unavailable" : "Public space"),
    ),
  );
  const { books } = useOpenBooks(!!p?.open_books.length);
  useEffect(() => {
    const ac = new AbortController();
    void api
      .GET("/discover/{slug}", {
        params: { path: { slug } },
        signal: ac.signal,
      })
      .then(({ data }) => {
        if (!ac.signal.aborted) show(data);
      })
      .catch(() => {
        if (!ac.signal.aborted) fail(true);
      });
    return () => ac.abort();
  }, [slug]);
  useEffect(() => {
    if (p && status === "authenticated") {
      const ac = new AbortController();
      void api
        .GET("/spaces/{spaceId}", {
          params: { path: { spaceId: p.id } },
          signal: ac.signal,
        })
        .then(({ data }) => {
          if (data && !ac.signal.aborted) setMember(true);
        })
        .catch(() => {});
      return () => ac.abort();
    }
  }, [p, status]);
  if (guest && p)
    return (
      <Suspense fallback={<LoadingState label="Opening library…" />}>
        <Guest ids={p.open_books} name={p.name} />
      </Suspense>
    );
  return (
    <main className="mx-auto max-w-3xl px-5 py-12 text-ink">
      <a href="/spaces?view=public" className="text-accent">
        ← Shelf
      </a>
      {failed ? (
        <h1 className="mt-8 text-2xl">This space is no longer public.</h1>
      ) : !p ? (
        <LoadingState label="Loading space…" />
      ) : (
        <div className="mt-8 grid gap-5 rounded-2xl border border-line bg-surface p-6 sm:p-10">
          <p className="text-sm text-muted">
            {p.community.category} · {p.community.language}
          </p>
          <h1
            className="font-serif text-4xl wrap-anywhere sm:text-5xl"
            dir="auto"
          >
            {p.name}
          </h1>
          <p dir="auto" className="wrap-anywhere">
            {p.community.description}
          </p>
          <Counts item={p} />
          {!!p.open_books.length && (
            <>
              <h2 className="font-serif text-2xl">On the shelves</h2>
              <ul className="grid max-h-[42vh] grid-cols-2 gap-4 overflow-y-auto p-1 sm:grid-cols-4">
                {books
                  .filter((b) => p.open_books.includes(b.id))

                  .map((b) => (
                    <li key={b.id} className="text-sm">
                      {b.art ? (
                        <img
                          src={b.art}
                          className="mb-2 h-36 rounded shadow-md"
                          alt=""
                        />
                      ) : (
                        <BookOpen size={36} />
                      )}
                      <p className="mb-2 wrap-anywhere">{b.title}</p>
                      {status === "authenticated" && (
                        <AddToShelf key={b.id} id={b.id} from={p.id} />
                      )}
                    </li>
                  ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap gap-3">
            {status === "authenticated" ? (
              member ? (
                <Button onClick={() => location.assign("/spaces/" + p.id)}>
                  Open space
                </Button>
              ) : (
                <Join item={p} onJoined={onJoined} />
              )
            ) : (
              <Button
                disabled={status === "loading" || isSigningIn}
                onClick={() => {
                  try {
                    sessionStorage.setItem("shelf.pendingPublic", slug);
                  } catch {}
                  void signInWithGoogle("/");
                }}
              >
                Sign in to join
              </Button>
            )}
            <Button variant="secondary" onClick={() => visit(true)}>
              Explore in 3D
            </Button>
          </div>
          {error && <p role="alert">{error}</p>}
          <p className="text-xs text-muted">
            Guests explore a quiet copy with only open editions. Join to meet
            members and see shared books. The owner can allow chat after one day
            and saved reading progress. Voice and drawing require individual
            approval.
          </p>
        </div>
      )}
    </main>
  );
}
