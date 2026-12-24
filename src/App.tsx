import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { ChevronDown, Library, List, Mail, Pencil, Plus, Search, Settings2, Trash2, Users, Volume2, VolumeX } from "lucide-react";
import { animate } from "motion";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { SignInScreen, useAuth } from "@/auth";
import { SelectedBook } from "@/features/bookDetail/SelectedBook";
import { AddBookDialog } from "@/features/bookForm";
import { InvitesPanel, JoinSpacePage, clearInviteToken } from "@/features/invites";
import { MembersPanel } from "@/features/members";
import { PortfolioPage } from "@/features/portfolio";
import { BookSearchPanel, CoverPicker } from "@/features/search";
import { BookLaunchOverlay } from "@/features/shelf/BookLaunchOverlay";
import { BookIndex } from "@/features/shelf/BookIndex";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import type { BookLaunchOrigin } from "@/features/shelf/types";
import { SPACE_NAME_MAX_LENGTH, SpaceSwitcher } from "@/features/spaces";
import { TrashPanel } from "@/features/trash";
import { createBookSounds, prefersReducedMotion, type BookSounds } from "@/lib/audio";
import { useShelfPolling, type ShelfCache } from "@/queries/useShelfPolling";
import { useSpaceMembers } from "@/queries/useSpaceMembers";
import { useShelfRoute } from "@/router/useShelfRoute";
import { Button, Dialog, ErrorBanner, LoadingState } from "@/ui";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Invite = components["schemas"]["Invite"];
type Card = components["schemas"]["Card"];
type Panel = "members" | "invites" | "trash" | "rename";
type Navigation = ReturnType<typeof useShelfRoute>["navigate"];

const workspaceLayout = "mx-auto w-full max-w-[1760px] px-5 py-4 sm:px-8 sm:py-5 xl:px-12";
const readingDeskLayout = "mx-auto w-full max-w-[1760px] px-5 py-0 sm:px-8 lg:py-0 xl:px-12";

function readPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Settings still apply for this visit.
  }
}

export default function App() {
  const { status, profile, sessionGeneration, signOut } = useAuth();
  const { route, navigate, navigateToProfile, navigateToPortfolio } = useShelfRoute();
  const [joinedSpace, setJoinedSpace] = useState<{ space: Space; generation: number }>();
  const joined = useCallback((space: Space) => {
    setJoinedSpace({ space, generation: sessionGeneration });
    navigate(space.id, undefined, true);
  }, [navigate, sessionGeneration]);

  useEffect(() => {
    if (!route.join) clearInviteToken();
  }, [route.join]);

  useEffect(() => {
    setJoinedSpace((current) => current?.generation === sessionGeneration ? current : undefined);
  }, [sessionGeneration]);

  if (route.portfolioHandle) {
    return (
      <PortfolioPage
        mode="public"
        handle={route.portfolioHandle}
        isAuthenticated={status === "authenticated" && Boolean(profile)}
        onBack={() => navigate(undefined)}
        onStartOwnShelf={() => navigate(undefined)}
      />
    );
  }
  if (route.join) return <JoinSpacePage onJoined={joined} onCancel={() => navigate(undefined, undefined, true)} />;
  if (status === "loading") return <main><LoadingState label="Checking your session..." /></main>;
  if (!profile || status !== "authenticated") return <SignInScreen />;
  return <AuthenticatedShelf key={sessionGeneration} profile={profile} onSignOut={() => {
    setJoinedSpace(undefined);
    clearInviteToken();
    return signOut();
  }} joinedSpace={joinedSpace?.generation === sessionGeneration ? joinedSpace.space : undefined}
  route={route} navigate={navigate} navigateToProfile={navigateToProfile} navigateToPortfolio={navigateToPortfolio} />;
}

function AuthenticatedShelf({ profile, onSignOut, joinedSpace, route, navigate, navigateToProfile, navigateToPortfolio }: {
  profile: Profile;
  onSignOut: () => Promise<void>;
  joinedSpace?: Space;
  route: ReturnType<typeof useShelfRoute>["route"];
  navigate: Navigation;
  navigateToProfile: ReturnType<typeof useShelfRoute>["navigateToProfile"];
  navigateToPortfolio: ReturnType<typeof useShelfRoute>["navigateToPortfolio"];
}) {
  const { updateProfileIdentity } = useAuth();
  const [spaces, setSpaces] = useState<Space[] | undefined>(() => joinedSpace ? [joinedSpace] : undefined);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [sound, setSound] = useState(() => readPreference("shelf.sound") === "on");
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [cache] = useState<ShelfCache>(() => new Map());
  const audio = useRef<BookSounds>(null);
  const localSpaces = useRef(new Map<string, Space>(joinedSpace ? [[joinedSpace.id, joinedSpace]] : []));
  const unavailableSpaces = useRef(new Set<string>());

  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/spaces", { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not load your spaces.");
      const merged = new Map(data.map((space) => [space.id, space]));
      for (const [id, space] of localSpaces.current) {
        if (!merged.has(id)) merged.set(id, space);
      }
      for (const id of unavailableSpaces.current) merged.delete(id);
      setSpaces([...merged.values()]);
      setError(undefined);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiError ? cause.message : "Could not load your spaces.");
      }
    });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    if (!sound || reducedMotion) return;
    const sounds = createBookSounds({ enabled: true });
    audio.current = sounds;
    return () => {
      sounds.dispose();
      audio.current = null;
    };
  }, [sound, reducedMotion]);

  useEffect(() => () => cache.clear(), [cache]);

  const space = route.spaceId ? spaces?.find((item) => item.id === route.spaceId) : spaces?.[0];
  function saveSpace(saved: Space) {
    localSpaces.current.set(saved.id, saved);
    setSpaces((items) => {
      if (!items?.some((item) => item.id === saved.id)) return [...(items ?? []), saved];
      return items.map((item) => item.id === saved.id ? saved : item);
    });
    setError(undefined);
  }

  function removeSpace(id: string) {
    localSpaces.current.delete(id);
    unavailableSpaces.current.add(id);
    cache.delete(id);
    setSpaces((items) => items?.filter((item) => item.id !== id));
  }

  return (
    <>
      <SpaceSwitcher
        spaces={spaces ?? []}
        currentSpaceId={space?.id ?? null}
        onSelectSpace={(id) => navigate(id)}
        onSpaceCreated={(created) => {
          saveSpace(created);
          navigate(created.id);
        }}
        profile={profile}
        onOpenProfile={() => navigateToProfile()}
        profileActive={route.profile}
        onSignOut={onSignOut}
        showWelcome={!route.profile && spaces?.length === 0 && !error}
      />
      {route.profile ? (
        <PortfolioPage
          mode="self"
          onIdentitySaved={updateProfileIdentity}
          isAuthenticated
          onBack={() => navigate(space?.id)}
          onOpenPublicPortfolio={(handle) => navigateToPortfolio(handle)}
        />
      ) : space ? (
        <SpaceWorkspace
          key={space.id}
          space={space}
          profile={profile}
          cache={cache}
          selectedBookId={route.bookId}
          onSelectBook={(id) => navigate(space.id, id ?? undefined, id === null)}
          sound={sound && !reducedMotion}
          reducedMotion={reducedMotion}
          onToggleSound={() => {
            setSound(!sound);
            writePreference("shelf.sound", sound ? "off" : "on");
          }}
          onBookOpenSound={() => audio.current?.pull()}
          onBookCloseSound={() => audio.current?.push()}
          onSpaceSaved={saveSpace}
          onLeft={() => {
            removeSpace(space.id);
            navigate(undefined, undefined, true);
          }}
          onUnavailable={() => removeSpace(space.id)}
        />
      ) : error ? (
        <main className={workspaceLayout}>
          <ErrorBanner message={error} onRetry={() => setAttempt((value) => value + 1)} />
        </main>
      ) : !spaces ? (
        <main className={workspaceLayout}><LoadingState label="Loading your spaces..." /></main>
      ) : route.spaceId ? (
        <main className={workspaceLayout}>
          <ErrorBanner message="This space is unavailable." />
          <Button className="mt-4" onClick={() => navigate(undefined, undefined, true)}>Back to Shelf</Button>
        </main>
      ) : null}
    </>
  );
}

interface SpaceWorkspaceProps {
  space: Space;
  profile: Profile;
  cache: ShelfCache;
  selectedBookId: string | null;
  onSelectBook: (id: string | null) => void;
  sound: boolean;
  reducedMotion: boolean;
  onToggleSound: () => void;
  onBookOpenSound: () => void;
  onBookCloseSound: () => void;
  onSpaceSaved: (space: Space) => void;
  onLeft: () => void;
  onUnavailable: () => void;
}

function SpaceWorkspace({
  space, profile, cache, selectedBookId, onSelectBook,
  sound, reducedMotion, onToggleSound, onBookOpenSound, onBookCloseSound,
  onSpaceSaved, onLeft, onUnavailable,
}: SpaceWorkspaceProps) {
  const { snapshot, error, unavailable, invalidate } = useShelfPolling(space.id, cache);
  const directory = useSpaceMembers(space.id, space.my_membership);
  const membersById = useMemo(() => Object.fromEntries(
    directory.members.map((member) => [member.profile.id, member.profile.id === profile.id ? { ...member, profile } : member]),
  ), [directory.members, profile]);
  const membership = membersById[profile.id] ?? space.my_membership;
  const flags = membership.flags;
  const [query, setQuery] = useState("");
  const [indexView, setIndexView] = useState(false);
  const [settings, setSettings] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [restoreCandidate, setRestoreCandidate] = useState<Card>();
  const [launchOrigin, setLaunchOrigin] = useState<BookLaunchOrigin | null>(null);
  const clearLaunchOrigin = useCallback(() => setLaunchOrigin(null), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const manageRef = useRef<HTMLDivElement>(null);
  const manageButtonRef = useRef<HTMLButtonElement>(null);
  const shelfScroll = useRef(0);
  const shelfTrigger = useRef<HTMLElement>(null);
  const lastMemberRevision = useRef<string>(null);
  const lostAccess = unavailable || directory.unavailable;
  const canSeeInvites = flags.can_invite || membership.is_owner;

  useEffect(() => {
    if (lostAccess) onUnavailable();
  }, [lostAccess, onUnavailable]);

  const refreshMembers = directory.refresh;
  useEffect(() => {
    if (!snapshot?.revision || lostAccess) return;
    if (lastMemberRevision.current && lastMemberRevision.current !== snapshot.revision) {
      void refreshMembers();
    }
    lastMemberRevision.current = snapshot.revision;
  }, [lostAccess, refreshMembers, snapshot?.revision]);

  useEffect(() => {
    if (!flags.can_add_books) setAddOpen(false);
    if ((panel === "invites" && !canSeeInvites) || (panel === "trash" && !flags.can_delete_books) ||
        (panel === "rename" && !membership.is_owner)) setPanel(undefined);
  }, [canSeeInvites, flags.can_add_books, flags.can_delete_books, membership.is_owner, panel]);

  useEffect(() => {
    if (!selectedBookId) setLaunchOrigin(null);
  }, [selectedBookId]);

  function closePanel() {
    setPanel(undefined);
    setRestoreCandidate(undefined);
  }

  function selectBook(id: string, origin?: BookLaunchOrigin) {
    shelfScroll.current = window.scrollY;
    shelfTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLaunchOrigin(origin ?? null);
    onSelectBook(id);
  }

  function closeBook(deleted = false) {
    setLaunchOrigin(null);
    onBookCloseSound();
    onSelectBook(null);
    // Deep links and deleted books have no opener.
    requestAnimationFrame(() => {
      if (shelfScroll.current !== window.scrollY) window.scrollTo(0, shelfScroll.current);
      if (document.activeElement !== document.body) return;
      const trigger = shelfTrigger.current;
      if (!deleted && trigger?.isConnected) trigger.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  }

  function afterBookMutation(bookId?: string) {
    setAddOpen(false);
    setQuery("");
    closePanel();
    invalidate();
    if (bookId) selectBook(bookId);
  }

  const term = query.trim().toLocaleLowerCase();
  const books = snapshot?.books.filter(book =>
    !term || (book.title + " " + book.author).toLocaleLowerCase().includes(term));
  const browsing = !addOpen && !selectedBookId && !panel;

  useEffect(() => {
    if (!browsing) setSettings(false);
  }, [browsing]);

  useEffect(() => {
    if (!settings) return;
    function onMouseDown(event: MouseEvent) {
      if (manageRef.current && !manageRef.current.contains(event.target as Node)) {
        setSettings(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSettings(false);
        manageButtonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [settings]);

  if (lostAccess) return <main className={workspaceLayout}><ErrorBanner message="This space is unavailable." /></main>;

  return (
    <main className={selectedBookId ? readingDeskLayout : workspaceLayout}>
      {error && <ErrorBanner className={selectedBookId ? "my-3" : "mb-4"} message={error} onRetry={invalidate} />}
      <div hidden={!browsing}>
        <div className="shelf-heading flex items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 ref={heading} tabIndex={-1} dir="auto"
              className="font-serif text-[clamp(2.3rem,4.8vw,4.5rem)] leading-none tracking-[-0.045em] text-accent wrap-anywhere">
              {space.name}
            </h1>
            <p className="mt-1 text-xs font-medium text-muted tabular-nums">
              {snapshot ? `${snapshot.books.length} ${snapshot.books.length === 1 ? "book" : "books"} · ` : ""}
              {directory.members.length} {directory.members.length === 1 ? "reader" : "readers"}
            </p>
          </div>
          <div role="group" aria-label="Collection view" className="view-switch" data-index={indexView}>
            <button aria-label="Shelf view" aria-pressed={!indexView} onClick={() => setIndexView(false)}>
              <Library size={17} aria-hidden="true" /><span className="hidden sm:inline">Shelf</span>
            </button>
            <button aria-label="Index view" aria-pressed={indexView} onClick={() => setIndexView(true)}>
              <List size={17} aria-hidden="true" /><span className="hidden sm:inline">Index</span>
            </button>
          </div>
        </div>

        <div className="mb-5 flex flex-wrap items-center gap-2">
          <label className="shelf-search flex h-10 w-full items-center gap-2 text-muted sm:mr-auto sm:w-64 lg:w-80">
            <Search size={15} className="shrink-0" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search shelf"
              placeholder="Search title or author..."
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus:outline-none"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          {!reducedMotion && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Sound"
              title="Book sounds"
              aria-pressed={sound}
              onClick={onToggleSound}
              className="px-2 text-muted hover:text-ink"
            >
              {sound ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}
            </Button>
          )}

          <div ref={manageRef} className="relative">
            <Button
              ref={manageButtonRef}
              size="sm"
              variant="secondary"
              aria-label="Shelf settings"
              aria-expanded={settings}
              onClick={() => setSettings((open) => !open)}
              className={
                settings
                  ? "gap-1.5 border-ink/25 bg-surface px-2.5 text-xs font-medium text-ink shadow-none"
                  : "gap-1.5 bg-surface/90 px-2.5 text-xs font-medium text-muted shadow-none hover:text-ink"
              }
            >
              <Settings2 size={14} aria-hidden="true" />
              <span>Manage</span>
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={`transition-transform duration-150 reduce-motion ${settings ? "rotate-180" : ""}`}
              />
            </Button>

            {settings && (
              <div className="shelf-menu absolute left-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-line bg-surface p-1.5 shadow-[0_14px_32px_-12px_rgba(24,20,14,0.22)] sm:left-auto sm:right-0">
                {membership.is_owner && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSettings(false);
                      setPanel("rename");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <Pencil size={14} className="text-muted" aria-hidden="true" /> Rename space
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSettings(false);
                    setPanel("members");
                  }}
                  className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                >
                  <Users size={14} className="text-muted" aria-hidden="true" /> Members
                </Button>
                {canSeeInvites && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSettings(false);
                      setPanel("invites");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <Mail size={14} className="text-muted" aria-hidden="true" /> Invites
                  </Button>
                )}
                {flags.can_delete_books && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSettings(false);
                      setPanel("trash");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <Trash2 size={14} className="text-muted" aria-hidden="true" /> Trash
                  </Button>
                )}
              </div>
            )}
          </div>

          {flags.can_add_books && (
            <Button
              size="sm"
              variant="primary"
              aria-label="Add Book"
              className="add-volume ml-auto shrink-0 whitespace-nowrap px-3.5 sm:ml-0"
              onClick={() => setAddOpen(true)}
            >
              <Plus size={15} aria-hidden="true" /> Add book
            </Button>
          )}
        </div>
      </div>
      {addOpen && !selectedBookId && flags.can_add_books && (
        <AddBookDialog
          open
          spaceId={space.id}
          canEditBooks={flags.can_edit_books}
          canTrackProgress={flags.can_track_progress}
          onClose={() => setAddOpen(false)}
          onCreated={() => afterBookMutation()}
          onEditionAdded={afterBookMutation}
          onTrackExisting={afterBookMutation}
          onRestoreDeleted={flags.can_delete_books ? (_id, candidate) => {
            setAddOpen(false);
            setRestoreCandidate(candidate);
            setPanel("trash");
          } : undefined}
          renderSearchStep={({ onSelectPrefill, onSwitchToManual }) => (
            <BookSearchPanel initialQuery={query} spaceId={space.id} onSelectPrefill={onSelectPrefill} onManualEntry={onSwitchToManual} />
          )}
          renderCoverPicker={({ cover, title, providerCover, onChange, onBusyChange, disabled }) => (
            <CoverPicker spaceId={space.id} title={title} value={cover} providerCover={providerCover}
              onChange={onChange} onBusyChange={onBusyChange} disabled={disabled} />
          )}
        />
      )}
      {selectedBookId && (
        <BookDetailEntrance key={selectedBookId} reducedMotion={reducedMotion}>
          <SelectedBook
            bookId={selectedBookId}
            spaceId={space.id}
            userId={profile.id}
            membersById={membersById}
            canTrackProgress={flags.can_track_progress}
            canAddBooks={flags.can_add_books}
            canEditBooks={flags.can_edit_books}
            canDeleteBooks={flags.can_delete_books}
            shelfRevision={snapshot?.revision}
            onClose={closeBook}
            onChanged={invalidate}
          />
        </BookDetailEntrance>
      )}
      <BookLaunchOverlay
        origin={launchOrigin}
        reducedMotion={reducedMotion}
        onDone={clearLaunchOrigin}
      />
      {!selectedBookId && panel === "rename" && membership.is_owner && (
        <RenameSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision} onClose={closePanel} onSaved={(saved) => {
          onSpaceSaved(saved);
          invalidate();
        }} />
      )}
      {!selectedBookId && panel === "members" && (
        <Dialog open onClose={closePanel} title="Space members" size="lg">
          {directory.error && <ErrorBanner message={directory.error} onRetry={() => void directory.refresh()} />}
          <MembersPanel spaceId={space.id} members={directory.members} currentUserId={profile.id}
            canManage={membership.is_owner} onLeftSpace={onLeft} onRefresh={directory.refresh}
            onMemberUpdated={(member) => { directory.update(member); invalidate(); }}
            onMemberRemoved={(id) => { directory.remove(id); invalidate(); }} />
        </Dialog>
      )}
      {!selectedBookId && panel === "invites" && canSeeInvites && (
        <Dialog open onClose={closePanel} title="Space invites" size="lg">
          <SpaceInvites spaceId={space.id} canInvite={flags.can_invite} onChanged={invalidate} />
        </Dialog>
      )}
      {!selectedBookId && panel === "trash" && flags.can_delete_books && (
        <Dialog open onClose={closePanel} title="Deleted books" size="lg">
          <TrashPanel spaceId={space.id} canDeleteBooks candidate={restoreCandidate}
            onRestored={(book) => afterBookMutation(book.id)} onSelectExisting={afterBookMutation} />
        </Dialog>
      )}
      <div hidden={!browsing}>
        {books ? books.length ? (
          indexView ? (
            <BookIndex books={books} userId={profile.id} onSelect={selectBook} />
          ) : <Shelf3D books={books} membersById={membersById} selectedBookId={selectedBookId}
            onSelectBook={selectBook} onBookSound={onBookOpenSound} />
        ) : (
          <div className="shelf3d" role="status">
            <div className="shelf3d-bay">
              <div className="shelf3d-row">
                <div className="m-auto text-center font-serif text-xl text-[#f5e7cb] italic">
                  {term ? (
                    <>
                      No matching books{" "}
                      <button className="underline underline-offset-4 hover:text-white" onClick={() => setQuery("")}>
                        Clear search
                      </button>
                    </>
                  ) : (
                    "This shelf is empty"
                  )}
                </div>
              </div>
              <div className="shelf3d-plank" aria-hidden="true">
                <span className="shelf3d-plaque">Shelf 01 · 0 books</span>
              </div>
            </div>
          </div>
        ) : !error && <LoadingState label="Loading the shelf..." />}
      </div>
    </main>
  );
}

function BookDetailEntrance({
  reducedMotion,
  children,
}: {
  reducedMotion: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || reducedMotion) return;
    let cancelled = false;
    const controls = animate(
      node,
      { opacity: [0, 1], transform: ["translateY(12px)", "translateY(0px)"] },
      {
        duration: 0.28,
        ease: [0.22, 1, 0.36, 1],
        onComplete: () => {
          if (cancelled) return;
          node.style.opacity = "";
          node.style.transform = "";
        },
      },
    );
    return () => {
      cancelled = true;
      controls.stop();
      node.style.opacity = "";
      node.style.transform = "";
    };
  }, [reducedMotion]);

  return <div ref={ref}>{children}</div>;
}

function SpaceInvites({ spaceId, canInvite, onChanged }: {
  spaceId: string; canInvite: boolean; onChanged: () => void;
}) {
  const [invites, setInvites] = useState<Invite[]>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/spaces/{spaceId}/invites", {
      params: { path: { spaceId } },
      signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted && data) {
        setInvites(data);
        setError(undefined);
      }
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : "Could not load invites.");
    });
    return () => controller.abort();
  }, [spaceId, attempt]);

  function changed() {
    setAttempt((value) => value + 1);
    onChanged();
  }
  if (!invites && !error) return <LoadingState label="Loading invites..." />;
  return <>
    {error && <ErrorBanner message={error} onRetry={changed} />}
    {invites && <InvitesPanel spaceId={spaceId} invites={invites} canInvite={canInvite}
      onInviteCreated={changed} onInviteRevoked={changed} />}
  </>;
}

function RenameSpaceDialog({ space, latestRevision, onClose, onSaved }: {
  space: Space; latestRevision: string; onClose: () => void; onSaved: (space: Space) => void;
}) {
  const [name, setName] = useState(space.name);
  const [revision, setRevision] = useState(latestRevision);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}", {
        params: { path: { spaceId: space.id } },
        body: { name: name.trim(), revision },
      });
      if (!data) throw new Error("Could not rename the space.");
      onSaved(data);
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not rename the space.");
      if (cause instanceof ApiError && cause.code === "stale_version") {
        try {
          const { data } = await api.GET("/spaces/{spaceId}", { params: { path: { spaceId: space.id } } });
          if (data) {
            setRevision(data.revision);
            onSaved(data);
          }
        } catch {
          // Keep the form open so the typed name can be copied or retried.
        }
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open title="Rename space" onClose={onClose} initialFocusRef={input} dismissible={!saving}>
      <form className="space-y-4" onSubmit={(event) => void save(event)}>
        {error && <ErrorBanner message={error} />}
        <label className="block space-y-1.5">
          <span>Space name</span>
          <input ref={input} value={name} required maxLength={SPACE_NAME_MAX_LENGTH} readOnly={saving}
            onChange={(event) => setName(event.target.value)}
            className="min-h-11 w-full rounded-lg border border-line bg-canvas px-3" />
        </label>
        <Button type="submit" variant="primary" disabled={saving || !name.trim()}>Save name</Button>
      </form>
    </Dialog>
  );
}
