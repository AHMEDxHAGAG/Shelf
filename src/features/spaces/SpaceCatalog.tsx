import { useState, type MouseEvent } from "react";
import { ArrowUpRight, BookOpen, Link2, Plus, Users } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Button } from "@/ui";
import { derivePreset } from "../members/presets";
import { extractTokenFromHash } from "../invites/inviteStorage";
import { buildSpaceHref } from "@/router/useShelfRoute";
import { PUBLIC_SPACE } from "@/router/publicSpace";
import { CatalogStudy } from "../study/CatalogStudy";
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
  spaces: components["schemas"]["Space"][];
  user?: string;
  onSelect(id: string): void;
  onCreate(event: MouseEvent<HTMLButtonElement>): void;
};

export function SpaceCatalog({ spaces, user, onSelect, onCreate }: Props) {
  let recent: string | null = null;
  try {
    if (user) recent = localStorage.getItem("shelf.recent." + user);
  } catch {
    /* Storage disabled */
  }
  const [query, setQuery] = useState("");
  const filtered = spaces.filter((space) =>
    space.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <main className="space-catalog mx-auto w-full max-w-6xl px-5 py-10 text-ink sm:px-10 sm:py-16">
      <div className="mb-7 flex flex-wrap items-start justify-between gap-5 border-b border-line pb-6">
        <h1 className="font-serif text-4xl tracking-tight sm:text-5xl">
          Your spaces
        </h1>
        <div className="flex max-w-full flex-wrap items-start gap-2">
          <JoinLink />
          <Button variant="primary" onClick={onCreate}>
            <Plus size={17} aria-hidden />
            New space
          </Button>
        </div>
      </div>
      {user && spaces.length > 0 && <CatalogStudy key={user} spaces={spaces} recent={recent} />}
      {spaces.length > 6 && (
        <input
          type="search"
          aria-label="Filter spaces"
          placeholder="Find a space"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="mb-6 w-full rounded-lg border border-line bg-surface p-3 sm:max-w-sm"
        />
      )}
      {!filtered.length && <p role="status">No spaces match your search.</p>}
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
                          {member_count} / {max_members ?? 36} members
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
    </main>
  );
}
