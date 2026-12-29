import { useState, type MouseEvent } from "react";
import { ArrowUpRight, BookOpen, Link2, Plus, Users } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Button } from "@/ui";
import { derivePreset } from "../members/presets";
import { extractTokenFromHash } from "../invites/inviteStorage";
import { buildSpaceHref } from "@/router/useShelfRoute";
import { PUBLIC_SPACE } from "@/router/publicSpace";
import { CatalogStudy } from "../study/CatalogStudy";
import { Discover } from "./Discover";
import "./catalog.css";

export function JoinLink() {
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  return (
    <div>
      <Button
        variant="secondary"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Link2 size={17} aria-hidden /> Join with invite
      </Button>
      {open && (
        <form
          className="mt-3 grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const url = new URL(
                String(new FormData(event.currentTarget).get("invite")),
                location.origin,
              );
              const token = extractTokenFromHash(url.hash);
              if (
                url.origin === location.origin &&
                /^\/join\/?$/.test(url.pathname) &&
                token
              ) {
                location.assign("/join#token=" + encodeURIComponent(token));
                return;
              }
            } catch {
              /* Show an inline error for malformed links. */
            }
            setInvalid(true);
          }}
        >
          <label className="text-sm">
            Shelf invite link
            <input
              autoFocus
              name="invite"
              required
              autoComplete="off"
              className="mt-1 block w-full min-w-0 rounded-lg border border-line bg-surface p-3 text-base"
              onChange={() => setInvalid(false)}
            />
          </label>
          {invalid && (
            <span role="alert" className="text-sm text-danger-text">
              Paste a full invite link from this Shelf site.
            </span>
          )}
          <Button type="submit">Review invitation</Button>
        </form>
      )}
    </div>
  );
}

type Props = {
  onJoined?: (space: components["schemas"]["Space"]) => void;
  spaces: components["schemas"]["Space"][];
  user?: string;
  onSelect(id: string): void;
  onCreate(event: MouseEvent<HTMLButtonElement>): void;
};

export function SpaceCatalog({
  spaces,
  user,
  onSelect,
  onCreate,
  onJoined,
}: Props) {
  let recent: string | null = null;
  try {
    if (user) recent = localStorage.getItem("shelf.recent." + user);
  } catch {
    /* Storage disabled */
  }
  const [discover, change] = useState(
    () =>
      new URLSearchParams(location.search).get("view") === "public" ||
      (!new URLSearchParams(location.search).has("view") && spaces.length > 0 && spaces.every((s) => s.id === PUBLIC_SPACE || s.community?.public)),
  );
  const [query, setQuery] = useState("");
  const mine = spaces.filter((s) => (s.id === PUBLIC_SPACE || Boolean(s.community?.public)) === discover);
  function selectView(isPublic: boolean) {
    change(isPublic);
    setQuery("");
    const url = new URL(location.href);
    url.searchParams.set("view", isPublic ? "public" : "private");
    history.replaceState(history.state, "", url);
  }
  const filtered = mine.filter((space) =>
    space.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <main className="space-catalog mx-auto w-full max-w-6xl px-5 py-10 text-ink sm:px-10 sm:py-16">
      <div className="mb-7 flex flex-wrap items-start justify-between gap-5 border-b border-line pb-6">
        <div>
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">
          Your spaces
        </h1>
        <p className="mt-2 text-sm text-muted">
          {discover ? "Explore open collections and rooms you’ve joined." : "Only invited readers can enter your private spaces."}
        </p>
        </div>
        <div className="flex max-w-full flex-wrap items-start gap-2">
          <JoinLink />
          <Button variant="primary" onClick={onCreate}>
            <Plus size={17} aria-hidden />
            New space
          </Button>
        </div>
      </div>
      <div className="mb-6 flex w-fit gap-1 rounded-xl border border-line bg-surface p-1">
        {["Private", "Public"].map((name, i) => (
          <button
            key={name}
            type="button"
            className="rounded-lg px-6 text-sm font-medium text-muted aria-pressed:bg-accent/15 aria-pressed:text-accent"
            aria-pressed={discover === !!i}
            onClick={() => selectView(Boolean(i))}
          >
            {name}
          </button>
        ))}
      </div>
      {user && !discover && mine.length > 0 && (
        <CatalogStudy key={user} spaces={mine} recent={recent} />
      )}
      {discover && mine.length > 0 && (
        <h2 className="mb-4 font-serif text-3xl">Your public spaces</h2>
      )}
      {mine.length > 6 && (
        <input
          type="search"
          aria-label="Filter spaces"
          placeholder="Find a space"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="mb-6 w-full rounded-lg border border-line bg-surface p-3 sm:max-w-sm"
        />
      )}
      {!mine.length && !discover && (
        <section className="space-empty">
          <BookOpen aria-hidden size={32} className="text-accent" />
          <h2 className="mt-3 font-serif text-2xl">Start your first shelf</h2>
          <p className="my-3 text-sm text-muted">Create a private space or join with an invitation.</p>
          <Button onClick={() => selectView(true)}>Explore public spaces</Button>
        </section>
      )}
      {mine.length > 0 && !filtered.length && (
        <div className="space-empty">
          <p role="status">No spaces match your search.</p>
          <Button variant="ghost" onClick={() => setQuery("")}>Clear search</Button>
        </div>
      )}
      <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {filtered.map(
          ({
            id,
            name,
            my_membership: m,
            book_count,
            member_count,
            max_members,
          }) => {
            const seed = Array.from(id).reduce(
              (total, ch) => total + ch.charCodeAt(0),
              0,
            );
            return (
              <li key={id} className="min-w-0">
                <a
                  data-recent={recent === id}
                  className="space-volume block h-full overflow-hidden rounded-xl border border-line bg-surface"
                  href={buildSpaceHref(id)}
                  onClick={(e) => {
                    if (
                      e.button === 0 &&
                      !e.metaKey &&
                      !e.ctrlKey &&
                      !e.shiftKey &&
                      !e.altKey
                    ) {
                      e.preventDefault();
                      onSelect(id);
                    }
                  }}
                >
                  <div
                    className="space-spines"
                    data-tone={seed % 4}
                    aria-hidden
                  >
                    {Array.from({ length: 19 }, (_, i) => (
                      <i
                        key={i}
                        style={{
                          height:
                            46 + ((seed * (i + 1) + i * i * 13) % 47) + "%",
                          flexGrow: 1 + ((i + seed) % 3),
                        }}
                      />
                    ))}
                  </div>
                  <div className="p-5">
                    <div className="flex items-center gap-2 text-xs font-medium text-muted">
                      {id === PUBLIC_SPACE ? "Public library" : derivePreset(m.is_owner, m.flags)}
                      {id === recent && <span>· Last visited</span>}
                      <ArrowUpRight className="ml-auto" size={19} aria-hidden />
                    </div>
                    <h2
                      dir="auto"
                      className="my-2 font-serif text-2xl [overflow-wrap:anywhere]"
                    >
                      {name}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted tabular-nums">
                      {book_count != null && (
                        <span>
                          <BookOpen aria-hidden size={15} />
                          {book_count} {book_count === 1 ? "book" : "books"}
                        </span>
                      )}
                      {member_count != null && (
                        <span>
                          <Users aria-hidden size={15} />
                          {member_count} / {max_members ?? 500} members
                        </span>
                      )}
                    </div>
                  </div>
                </a>
              </li>
            );
          },
        )}
      </ul>
      {discover && (
        <Discover
          spaces={spaces}
          onJoined={(s) => (onJoined ? onJoined(s) : onSelect(s.id))}
        />
      )}
    </main>
  );
}
