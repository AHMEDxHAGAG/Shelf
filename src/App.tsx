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
import { SignInScreen, useAuth, type AccountInfo } from "@/auth";
import { SelectedBook } from "@/features/bookDetail/SelectedBook";
import { AddBookDialog } from "@/features/bookForm";
import { InvitesPanel, JoinSpacePage, clearInviteToken } from "@/features/invites";
import { MembersPanel } from "@/features/members";
import { PortfolioPage } from "@/features/portfolio";
import { BookSearchPanel, CoverPicker } from "@/features/search";
import { BookLaunchOverlay } from "@/features/shelf/BookLaunchOverlay";
import { BookIndex } from "@/features/shelf/BookIndex";
import {
  READING_STATUS_FILTER_OPTIONS,
  resolveReadingStatus,
  type ReadingStatusFilter,
} from "@/features/shelf/readingStatus";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import {
  SHELF_SORT_OPTIONS,
  filterAndSortBooks,
  formatShelfResultSummary,
  hasActiveShelfFilters,
  parseShelfSort,
  type ReaderFilter,
  type ShelfSort,
} from "@/features/shelf/shelfQuery";
import type { BookLaunchOrigin } from "@/features/shelf/types";
import { DeleteSpaceDialog, SPACE_NAME_MAX_LENGTH, SpaceSwitcher } from "@/features/spaces";
import { TrashPanel, useTrashCount } from "@/features/trash";
import { createBookSounds, prefersReducedMotion, type BookSounds } from "@/lib/audio";
import { useShelfPolling, type ShelfCache } from "@/queries/useShelfPolling";
import { useSpaceMembers } from "@/queries/useSpaceMembers";
import { useShelfRoute } from "@/router/useShelfRoute";
import { Button, Dialog, ErrorBanner, LoadingState } from "@/ui";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Invite = components["schemas"]["Invite"];
type Card = components["schemas"]["Card"];
type Panel = "members" | "invites" | "trash" | "rename" | "delete-space";
type ShelfView = "shelf" | "index";
type Navigation = ReturnType<typeof useShelfRoute>["navigate"];

function parseShelfView(value: string | null): ShelfView {
  return value === "index" || value === "list" ? "index" : "shelf";
}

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

function isRevisionNewer(candidate: string, baseline: string): boolean {
  try {
    return BigInt(candidate) > BigInt(baseline);
  } catch {
    return false;
  }
}

export default function App() {
  const {
    status,
    profile,
    accountInfo,
    isSigningOut = false,
    sessionGeneration,
    signOut,
    completeAccountDeletion,
  } = useAuth();
  const { route, navigate, navigateToProfile, navigateToPortfolio } = useShelfRoute();
  const [joinedSpace, setJoinedSpace] = useState<{ space: Space; generation: number }>();
  const [lastSpaceId, setLastSpaceId] = useState<{ generation: number; id: string }>();
  const [portfolioFromProfile, setPortfolioFromProfile] = useState(false);
  const cache = useMemo<ShelfCache>(() => new Map(), [sessionGeneration]);

  useEffect(() => () => cache.clear(), [cache]);

  const joined = useCallback((space: Space) => {
    setJoinedSpace({ space, generation: sessionGeneration });
    navigate(space.id, undefined, true);
  }, [navigate, sessionGeneration]);

  useEffect(() => {
    if (!route.join) clearInviteToken();
  }, [route.join]);

  useEffect(() => {
    if (!route.portfolioHandle) setPortfolioFromProfile(false);
  }, [route.portfolioHandle]);

  useEffect(() => {
    setJoinedSpace((current) => current?.generation === sessionGeneration ? current : undefined);
    setLastSpaceId((current) => current?.generation === sessionGeneration ? current : undefined);
    setPortfolioFromProfile(false);
  }, [sessionGeneration]);

  useEffect(() => {
    if (status === "authenticated" && route.spaceId) {
      setLastSpaceId({ generation: sessionGeneration, id: route.spaceId });
    }
  }, [route.spaceId, sessionGeneration, status]);

  const activeLastSpaceId = lastSpaceId?.generation === sessionGeneration ? lastSpaceId.id : undefined;

  if (route.notFound) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-center text-ink">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-line bg-surface p-8 shadow-sm sm:p-10">
          <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
            404
          </p>
          <h1 className="font-serif text-3xl font-normal tracking-tight text-ink">
            Page not found
          </h1>
          <p className="text-sm leading-relaxed text-muted">
            We couldn&apos;t find the page you were looking for.
          </p>
          <Button variant="primary" onClick={() => navigate(undefined, undefined, true)}>
            Back to Shelf
          </Button>
        </div>
      </main>
    );
  }
  if (route.portfolioHandle) {
    const authReady = status !== "loading";
    return (
      <PortfolioPage
        mode="public"
        handle={route.portfolioHandle}
        isAuthenticated={status === "authenticated" && Boolean(profile)}
        onBack={authReady ? () => {
          if (portfolioFromProfile) {
            setPortfolioFromProfile(false);
            navigateToProfile(true);
          } else {
            navigate(activeLastSpaceId);
          }
        } : undefined}
        onStartOwnShelf={authReady ? () => navigate(undefined) : undefined}
      />
    );
  }
  if (route.join) return <JoinSpacePage onJoined={joined} onCancel={() => navigate(undefined, undefined, true)} />;
  if (status === "loading") return <main><LoadingState label="Checking your session..." /></main>;
  if (!profile || status !== "authenticated") return <SignInScreen />;
  return <AuthenticatedShelf
    key={sessionGeneration}
    profile={profile}
    accountInfo={accountInfo}
    cache={cache}
    isSigningOut={isSigningOut}
    lastSpaceId={activeLastSpaceId}
    onSpaceRemoved={(id) => setLastSpaceId((current) => current?.id === id ? undefined : current)}
    onSignOut={() => {
      setJoinedSpace(undefined);
      clearInviteToken();
      navigate(undefined, undefined, true);
      return signOut();
    }}
    onAccountDeleted={() => {
      setJoinedSpace(undefined);
      clearInviteToken();
      navigate(undefined, undefined, true);
      completeAccountDeletion?.();
    }}
    joinedSpace={joinedSpace?.generation === sessionGeneration ? joinedSpace.space : undefined}
    route={route}
    navigate={navigate}
    navigateToProfile={navigateToProfile}
    onOpenPortfolio={(handle) => {
      setPortfolioFromProfile(false);
      navigateToPortfolio(handle);
    }}
    onOpenPublicPortfolio={(handle) => {
      setPortfolioFromProfile(true);
      navigateToPortfolio(handle);
    }}
  />;
}

function AuthenticatedShelf({
  profile,
  accountInfo,
  cache,
  isSigningOut,
  lastSpaceId,
  onSpaceRemoved,
  onSignOut,
  onAccountDeleted,
  joinedSpace,
  route,
  navigate,
  navigateToProfile,
  onOpenPortfolio,
  onOpenPublicPortfolio,
}: {
  profile: Profile;
  accountInfo?: AccountInfo | null;
  cache: ShelfCache;
  isSigningOut: boolean;
  lastSpaceId?: string;
  onSpaceRemoved: (id: string) => void;
  onSignOut: () => Promise<void>;
  onAccountDeleted: () => void;
  joinedSpace?: Space;
  route: ReturnType<typeof useShelfRoute>["route"];
  navigate: Navigation;
  navigateToProfile: ReturnType<typeof useShelfRoute>["navigateToProfile"];
  onOpenPortfolio: (handle: string) => void;
  onOpenPublicPortfolio: (handle: string) => void;
}) {
  const { updateProfileIdentity } = useAuth();
  const [spaces, setSpaces] = useState<Space[] | undefined>(() => joinedSpace ? [joinedSpace] : undefined);
  const [error, setError] = useState<string>();
  const [panelResetTick, setPanelResetTick] = useState(0);
  const [shelfView, setShelfView] = useState<ShelfView>(() => parseShelfView(readPreference("shelf.view")));
  const [shelfSort, setShelfSort] = useState<ShelfSort>(() => parseShelfSort(readPreference("shelf.sort")));
  const [sound, setSound] = useState(() => readPreference("shelf.sound") === "on");
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const audio = useRef<BookSounds>(null);
  const localSpaces = useRef(new Map<string, Space>(joinedSpace ? [[joinedSpace.id, joinedSpace]] : []));
  const unavailableSpaces = useRef(new Set<string>());
  const spacesRequest = useRef<AbortController>(null);

  useEffect(() => {
    if (!joinedSpace) return;
    unavailableSpaces.current.delete(joinedSpace.id);
    localSpaces.current.set(joinedSpace.id, joinedSpace);
  }, [joinedSpace]);

  const refreshSpaces = useCallback(() => {
    spacesRequest.current?.abort();
    const controller = new AbortController();
    spacesRequest.current = controller;
    void api.GET("/spaces", { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not load your spaces.");
      const merged = new Map(data.map((space) => [space.id, space]));
      for (const [id, local] of localSpaces.current) {
        const remote = merged.get(id);
        if (!remote || isRevisionNewer(local.revision, remote.revision)) {
          merged.set(id, local);
        } else {
          localSpaces.current.delete(id);
        }
      }
      for (const id of unavailableSpaces.current) merged.delete(id);
      setSpaces([...merged.values()]);
      setError(undefined);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiError ? cause.message : "Could not load your spaces.");
      }
    });
  }, []);

  useEffect(() => {
    refreshSpaces();
    window.addEventListener("focus", refreshSpaces);
    window.addEventListener("online", refreshSpaces);
    return () => {
      spacesRequest.current?.abort();
      window.removeEventListener("focus", refreshSpaces);
      window.removeEventListener("online", refreshSpaces);
    };
  }, [refreshSpaces]);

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

  const handleBookOpenSound = useCallback(() => {
    audio.current?.pull();
  }, []);
  const handleBookCloseSound = useCallback(() => {
    audio.current?.push();
  }, []);

  const activeSpaceId = route.spaceId ?? (route.profile ? lastSpaceId : undefined);
  const space = activeSpaceId
    ? spaces?.find((item) => item.id === activeSpaceId) ?? (route.profile ? spaces?.[0] : undefined)
    : spaces?.[0];
  const showWelcome = !route.profile && spaces?.length === 0 && !error && !route.spaceId;

  function saveSpace(saved: Space) {
    unavailableSpaces.current.delete(saved.id);
    localSpaces.current.set(saved.id, saved);
    setSpaces((items) => {
      if (!items?.some((item) => item.id === saved.id)) return [...(items ?? []), saved];
      return items.map((item) => item.id === saved.id ? saved : item);
    });
    setError(undefined);
  }

  const updateSpaceMembership = useCallback((spaceId: string, membership: Space["my_membership"]) => {
    setSpaces((items) => items?.map((item) => item.id === spaceId
      ? { ...item, my_membership: membership }
      : item));
    const local = localSpaces.current.get(spaceId);
    if (local) {
      localSpaces.current.set(spaceId, { ...local, my_membership: membership });
    }
  }, []);

  function removeSpace(id: string) {
    localSpaces.current.delete(id);
    unavailableSpaces.current.add(id);
    cache.delete(id);
    onSpaceRemoved(id);
    setSpaces((items) => items?.filter((item) => item.id !== id));
  }

  // After a successful DELETE, land on the next remaining space (replace, so Back does
  // not return to the deleted space) or on "/" where the welcome view shows when none remain.
  function handleSpaceDeleted(id: string) {
    const next = spaces?.find((item) => item.id !== id);
    removeSpace(id);
    navigate(next?.id, undefined, true);
  }

  return (
    <>
      <SpaceSwitcher
        spaces={spaces ?? []}
        currentSpaceId={space?.id ?? null}
        onSelectSpace={(id) => {
          if (id === space?.id && !route.profile) {
            setPanelResetTick((tick) => tick + 1);
          }
          navigate(id);
        }}
        onSpaceCreated={(created) => {
          saveSpace(created);
          navigate(created.id);
        }}
        profile={profile}
        onOpenProfile={() => navigateToProfile()}
        profileActive={route.profile}
        onSignOut={onSignOut}
        isSigningOut={isSigningOut}
        showWelcome={showWelcome}
      />
      {route.profile ? (
        <PortfolioPage
          mode="self"
          onIdentitySaved={updateProfileIdentity}
          accountInfo={accountInfo}
          onSignOut={onSignOut}
          onAccountDeleted={onAccountDeleted}
          onOpenSpace={(id) => navigate(id)}
          onOpenBook={(spaceId, bookId) => navigate(spaceId, bookId)}
          isAuthenticated
          onBack={() => navigate(space?.id)}
          onOpenPublicPortfolio={onOpenPublicPortfolio}
        />
      ) : space ? (
        <SpaceWorkspace
          key={space.id}
          space={space}
          profile={profile}
          cache={cache}
          panelResetTick={panelResetTick}
          selectedBookId={route.bookId}
          onSelectBook={(id, fromShelf) => {
            if (id) {
              navigate(space.id, id, false, fromShelf ? { shelfBookFromShelf: true } : null);
            } else {
              navigate(space.id, undefined, true);
            }
          }}
          indexView={shelfView === "index"}
          onViewChange={(next) => {
            setShelfView(next);
            writePreference("shelf.view", next);
          }}
          sort={shelfSort}
          onSortChange={(next) => {
            setShelfSort(next);
            writePreference("shelf.sort", next);
          }}
          sound={sound && !reducedMotion}
          reducedMotion={reducedMotion}
          onToggleSound={() => {
            setSound(!sound);
            writePreference("shelf.sound", sound ? "off" : "on");
          }}
          onBookOpenSound={handleBookOpenSound}
          onBookCloseSound={handleBookCloseSound}
          onSpaceSaved={saveSpace}
          onRefreshSpaces={refreshSpaces}
          onMembershipChanged={updateSpaceMembership}
          onOpenPortfolio={onOpenPortfolio}
          onDeleted={handleSpaceDeleted}
          onLeft={() => {
            removeSpace(space.id);
            navigate(undefined, undefined, true);
          }}
          onUnavailable={() => {
            removeSpace(space.id);
            navigate(undefined, undefined, true);
          }}
        />
      ) : error ? (
        <main className={workspaceLayout}>
          <ErrorBanner message={error} onRetry={refreshSpaces} />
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
  panelResetTick: number;
  selectedBookId: string | null;
  onSelectBook: (id: string | null, fromShelf?: boolean) => void;
  indexView: boolean;
  onViewChange: (next: ShelfView) => void;
  sort: ShelfSort;
  onSortChange: (next: ShelfSort) => void;
  sound: boolean;
  reducedMotion: boolean;
  onToggleSound: () => void;
  onBookOpenSound: () => void;
  onBookCloseSound: () => void;
  onSpaceSaved: (space: Space) => void;
  onRefreshSpaces: () => void;
  onMembershipChanged: (spaceId: string, membership: Space["my_membership"]) => void;
  onOpenPortfolio: (handle: string) => void;
  onDeleted: (spaceId: string) => void;
  onLeft: () => void;
  onUnavailable: () => void;
}

function SpaceWorkspace({
  space, profile, cache, panelResetTick, selectedBookId, onSelectBook,
  indexView, onViewChange, sort, onSortChange,
  sound, reducedMotion, onToggleSound, onBookOpenSound, onBookCloseSound,
  onSpaceSaved, onRefreshSpaces, onMembershipChanged, onOpenPortfolio, onDeleted, onLeft, onUnavailable,
}: SpaceWorkspaceProps) {
  const { snapshot, error, unavailable, invalidate } = useShelfPolling(space.id, cache);
  const directory = useSpaceMembers(space.id, space.my_membership);
  const membersById = useMemo(() => Object.fromEntries(
    directory.members.map((member) => [
      member.profile.id,
      member.profile.id === profile.id
        ? { ...member, profile: { ...member.profile, ...profile } }
        : member,
    ]),
  ), [directory.members, profile]);
  const memberReadingStats = useMemo(() => {
    const stats: Record<string, { inProgress: number; finished: number }> = {};
    for (const book of snapshot?.books ?? []) {
      for (const reader of book.readers) {
        const status = resolveReadingStatus(reader);
        if (status !== "reading" && status !== "finished") continue;
        const entry = stats[reader.user_id] ?? { inProgress: 0, finished: 0 };
        if (status === "finished") entry.finished += 1;
        else entry.inProgress += 1;
        stats[reader.user_id] = entry;
      }
    }
    return stats;
  }, [snapshot?.books]);
  const memberList = useMemo(() => Object.values(membersById), [membersById]);
  const membership = membersById[profile.id] ?? space.my_membership;
  const flags = membership.flags;
  const trashCount = useTrashCount(space.id, flags.can_delete_books);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ReadingStatusFilter>("all");
  const [readerFilter, setReaderFilter] = useState<ReaderFilter>("all");
  const [noChaptersOnly, setNoChaptersOnly] = useState(false);
  const [settings, setSettings] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [restoreCandidate, setRestoreCandidate] = useState<Card>();
  const [launchOrigin, setLaunchOrigin] = useState<BookLaunchOrigin | null>(null);
  const clearLaunchOrigin = useCallback(() => setLaunchOrigin(null), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const manageRef = useRef<HTMLDivElement>(null);
  const manageButtonRef = useRef<HTMLButtonElement>(null);
  const manageMenuRef = useRef<HTMLDivElement>(null);
  const shelfScroll = useRef(0);
  const shelfTrigger = useRef<HTMLElement>(null);
  const openedFromShelfRef = useRef(false);
  const deletedBookRef = useRef(false);
  const prevBookIdRef = useRef<string | null>(selectedBookId);
  const closeSoundRef = useRef(onBookCloseSound);
  const lastMemberRevision = useRef<string>(null);
  const lostAccess = unavailable || directory.unavailable;
  const canSeeInvites = flags.can_invite || membership.is_owner;

  useEffect(() => {
    closeSoundRef.current = onBookCloseSound;
  }, [onBookCloseSound]);

  useEffect(() => {
    if (panelResetTick === 0) return;
    setAddOpen(false);
    setPanel(undefined);
    setRestoreCandidate(undefined);
    setSettings(false);
  }, [panelResetTick]);

  useEffect(() => {
    if (lostAccess) onUnavailable();
  }, [lostAccess, onUnavailable]);

  const refreshMembers = directory.refresh;
  const refreshTrashCount = trashCount.refresh;
  useEffect(() => {
    if (!snapshot?.revision || lostAccess) return;
    if (lastMemberRevision.current && lastMemberRevision.current !== snapshot.revision) {
      void refreshMembers();
      void refreshTrashCount();
      onRefreshSpaces();
    }
    lastMemberRevision.current = snapshot.revision;
  }, [lostAccess, onRefreshSpaces, refreshMembers, refreshTrashCount, snapshot?.revision]);

  useEffect(() => {
    const current = membersById[profile.id];
    if (!current) return;
    const prev = space.my_membership;
    const changed =
      current.is_owner !== prev.is_owner ||
      current.version !== prev.version ||
      current.profile.display_name !== prev.profile.display_name ||
      current.profile.avatar_url !== prev.profile.avatar_url ||
      current.profile.handle !== prev.profile.handle ||
      current.profile.portfolio_public !== prev.profile.portfolio_public ||
      current.flags.can_add_books !== prev.flags.can_add_books ||
      current.flags.can_edit_books !== prev.flags.can_edit_books ||
      current.flags.can_delete_books !== prev.flags.can_delete_books ||
      current.flags.can_invite !== prev.flags.can_invite ||
      current.flags.can_track_progress !== prev.flags.can_track_progress;
    if (changed) {
      onMembershipChanged(space.id, current);
    }
  }, [membersById, onMembershipChanged, profile.id, space.id, space.my_membership]);

  useEffect(() => {
    if (!flags.can_add_books) setAddOpen(false);
    if ((panel === "invites" && !canSeeInvites) || (panel === "trash" && !flags.can_delete_books) ||
        ((panel === "rename" || panel === "delete-space") && !membership.is_owner)) setPanel(undefined);
  }, [canSeeInvites, flags.can_add_books, flags.can_delete_books, membership.is_owner, panel]);

  useEffect(() => {
    const previous = prevBookIdRef.current;
    prevBookIdRef.current = selectedBookId;
    if (!previous || selectedBookId) return;
    const wasDeleted = deletedBookRef.current;
    deletedBookRef.current = false;
    openedFromShelfRef.current = false;
    setLaunchOrigin(null);
    closeSoundRef.current();
    // Deep links and deleted books have no opener.
    requestAnimationFrame(() => {
      if (shelfScroll.current !== window.scrollY) window.scrollTo(0, shelfScroll.current);
      if (document.activeElement !== document.body) return;
      const trigger = shelfTrigger.current;
      if (!wasDeleted && trigger?.isConnected) trigger.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  }, [selectedBookId]);

  function closePanel() {
    setPanel(undefined);
    setRestoreCandidate(undefined);
  }

  function selectBook(id: string, origin?: BookLaunchOrigin) {
    const fromShelf = !selectedBookId;
    if (fromShelf) {
      shelfScroll.current = window.scrollY;
      shelfTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openedFromShelfRef.current = true;
    }
    setLaunchOrigin(origin ?? null);
    onSelectBook(id, fromShelf);
  }

  function closeBook(deleted = false) {
    setLaunchOrigin(null);
    deletedBookRef.current = deleted;
    const fromShelf =
      openedFromShelfRef.current ||
      Boolean((window.history.state as { shelfBookFromShelf?: boolean } | null)?.shelfBookFromShelf);
    openedFromShelfRef.current = false;
    if (fromShelf) {
      window.history.back();
    } else {
      onSelectBook(null);
    }
  }

  function afterBookMutation(bookId?: string) {
    setAddOpen(false);
    setQuery("");
    closePanel();
    invalidate();
    void trashCount.refresh();
    if (bookId) selectBook(bookId);
  }

  useEffect(() => {
    if (readerFilter === "all" || readerFilter === "active") return;
    if (directory.members.length > 0 && !membersById[readerFilter]) {
      setReaderFilter("all");
    }
  }, [directory.members.length, membersById, readerFilter]);

  function clearAllFilters() {
    setQuery("");
    setStatusFilter("all");
    setReaderFilter("all");
    setNoChaptersOnly(false);
  }

  const hasNonSearchFilters =
    statusFilter !== "all" || readerFilter !== "all" || noChaptersOnly;
  const hasFilters = hasActiveShelfFilters({
    query,
    statusFilter,
    readerFilter,
    noChaptersOnly,
  });
  const books = useMemo(() => {
    if (!snapshot) return undefined;
    return filterAndSortBooks(snapshot.books, {
      userId: profile.id,
      query,
      statusFilter,
      readerFilter,
      noChaptersOnly,
      sort,
    });
  }, [noChaptersOnly, profile.id, query, readerFilter, snapshot, sort, statusFilter]);
  const resultSummary = snapshot && books
    ? formatShelfResultSummary(books.length, snapshot.books.length, hasFilters)
    : "";
  const browsing = !addOpen && !selectedBookId && !panel;

  useEffect(() => {
    if (!browsing) setSettings(false);
  }, [browsing]);

  useEffect(() => {
    if (!settings) return;
    const frame = requestAnimationFrame(() => {
      const first = manageMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      first?.focus();
    });
    function onMouseDown(event: MouseEvent) {
      if (manageRef.current && !manageRef.current.contains(event.target as Node)) {
        setSettings(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSettings(false);
        manageButtonRef.current?.focus();
        return;
      }
      if (!manageMenuRef.current?.contains(event.target as Node)) return;
      const items = Array.from(
        manageMenuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[(activeIdx + 1) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[(activeIdx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        items[items.length - 1]?.focus();
      } else if (event.key === "Tab") {
        event.preventDefault();
        setSettings(false);
        manageButtonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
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
            <button aria-label="Shelf view" aria-pressed={!indexView} onClick={() => onViewChange("shelf")}>
              <Library size={17} aria-hidden="true" /><span className="hidden sm:inline">Shelf</span>
            </button>
            <button aria-label="Index view" aria-pressed={indexView} onClick={() => onViewChange("index")}>
              <List size={17} aria-hidden="true" /><span className="hidden sm:inline">Index</span>
            </button>
          </div>
        </div>

        <div className="mb-5 flex flex-wrap items-center gap-2">
          <label className="shelf-search flex h-10 w-full items-center gap-2 text-muted sm:w-64 lg:w-80">
            <Search size={15} className="shrink-0" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search shelf"
              placeholder="Search title or author..."
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-transparent forced-colors:focus-visible:outline-[Highlight]"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter by reading status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as ReadingStatusFilter)}
            className="h-10 rounded-lg border border-line bg-surface/90 px-2.5 text-xs font-medium text-ink focus:border-accent focus:outline-none"
          >
            {READING_STATUS_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by reader"
            value={readerFilter}
            onChange={(event) => setReaderFilter(event.target.value as ReaderFilter)}
            className="h-10 rounded-lg border border-line bg-surface/90 px-2.5 text-xs font-medium text-ink focus:border-accent focus:outline-none"
          >
            <option value="all">All readers</option>
            <option value="active">With active readers</option>
            {memberList.length > 0 && (
              <optgroup label="Space members">
                {memberList.map((member) => (
                  <option key={member.profile.id} value={member.profile.id}>
                    {member.profile.id === profile.id
                      ? `${member.profile.display_name} (you)`
                      : member.profile.display_name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button
            type="button"
            aria-pressed={noChaptersOnly}
            title="Show only books without chapters"
            onClick={() => setNoChaptersOnly((current) => !current)}
            className={
              noChaptersOnly
                ? "h-10 shrink-0 rounded-lg border border-accent/40 bg-accent/10 px-2.5 text-xs font-medium text-accent transition-colors focus:border-accent focus:outline-none"
                : "h-10 shrink-0 rounded-lg border border-line bg-surface/90 px-2.5 text-xs font-medium text-muted transition-colors hover:text-ink focus:border-accent focus:outline-none"
            }
          >
            No chapters
          </button>
          <select
            aria-label="Sort books"
            value={sort}
            onChange={(event) => onSortChange(event.target.value as ShelfSort)}
            className="h-10 rounded-lg border border-line bg-surface/90 px-2.5 text-xs font-medium text-ink focus:border-accent focus:outline-none sm:mr-auto"
          >
            {SHELF_SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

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
              aria-haspopup="menu"
              aria-expanded={settings}
              onClick={() => setSettings((open) => !open)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setSettings(true);
                }
              }}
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
              <div
                ref={manageMenuRef}
                role="menu"
                aria-label="Shelf settings"
                className="shelf-menu absolute left-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-line bg-surface p-1.5 shadow-[var(--shelf-shadow-menu)] sm:left-auto sm:right-0"
              >
                {membership.is_owner && (
                  <Button
                    role="menuitem"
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
                  role="menuitem"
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
                    role="menuitem"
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
                    role="menuitem"
                    size="sm"
                    variant="ghost"
                    aria-label={
                      trashCount.count
                        ? `Trash, ${trashCount.count} ${trashCount.count === 1 ? "deleted book" : "deleted books"}`
                        : undefined
                    }
                    onClick={() => {
                      setSettings(false);
                      setPanel("trash");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <Trash2 size={14} className="text-muted" aria-hidden="true" /> Trash
                    {trashCount.count ? (
                      <span
                        aria-hidden="true"
                        className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-surface tabular-nums"
                      >
                        {trashCount.count}
                      </span>
                    ) : null}
                  </Button>
                )}
                {membership.is_owner && (
                  <Button
                    role="menuitem"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSettings(false);
                      setPanel("delete-space");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-danger-text hover:bg-danger-soft hover:text-danger-text"
                  >
                    <Trash2 size={14} aria-hidden="true" /> Delete space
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
        <div className={hasFilters && snapshot ? "mb-3 flex flex-wrap items-center gap-x-3 gap-y-1" : "sr-only"}>
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="text-xs font-medium text-muted tabular-nums"
          >
            {resultSummary}
          </p>
          {hasFilters && books && books.length > 0 && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs font-medium text-accent underline underline-offset-4 hover:opacity-80"
            >
              Clear filters
            </button>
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
            onOpenPortfolio={onOpenPortfolio}
          />
        </BookDetailEntrance>
      )}
      <BookLaunchOverlay
        origin={launchOrigin}
        reducedMotion={reducedMotion}
        onDone={clearLaunchOrigin}
      />
      {!selectedBookId && panel === "rename" && membership.is_owner && (
        <RenameSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          returnFocusRef={manageButtonRef} onClose={closePanel} onSaved={(saved) => {
          onSpaceSaved(saved);
          invalidate();
        }} />
      )}
      {!selectedBookId && panel === "delete-space" && membership.is_owner && (
        <DeleteSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          memberCount={memberList.length} returnFocusRef={manageButtonRef}
          onClose={closePanel} onSpaceUpdated={onSpaceSaved}
          onDeleted={() => onDeleted(space.id)} />
      )}
      {!selectedBookId && panel === "members" && (
        <Dialog open onClose={closePanel} returnFocusRef={manageButtonRef} title="Space members" size="lg">
          {directory.error && <ErrorBanner message={directory.error} onRetry={() => void directory.refresh()} />}
          <MembersPanel spaceId={space.id} members={memberList} currentUserId={profile.id}
            spaceRevision={snapshot?.revision ?? space.revision}
            readingStatsByUserId={memberReadingStats}
            onOpenPortfolio={onOpenPortfolio}
            canManage={membership.is_owner} hideHeading onLeftSpace={onLeft} onRefresh={directory.refresh}
            onMemberUpdated={(member) => { directory.update(member); invalidate(); }}
            onMemberRemoved={(id) => { directory.remove(id); invalidate(); }}
            onOwnershipTransferred={({ space: transferredSpace }) => {
              if (transferredSpace) {
                onSpaceSaved(transferredSpace);
                invalidate();
              }
            }} />
        </Dialog>
      )}
      {!selectedBookId && panel === "invites" && canSeeInvites && (
        <Dialog open onClose={closePanel} returnFocusRef={manageButtonRef} title="Space invites" size="lg">
          <SpaceInvites spaceId={space.id} membersById={membersById} canInvite={flags.can_invite} onChanged={invalidate} />
        </Dialog>
      )}
      {!selectedBookId && panel === "trash" && flags.can_delete_books && (
        <Dialog open onClose={closePanel} returnFocusRef={manageButtonRef} title="Deleted books" size="lg">
          <TrashPanel spaceId={space.id} canDeleteBooks hideHeading candidate={restoreCandidate}
            membersById={membersById}
            onTrashCountChange={trashCount.setCount}
            onRestored={(book) => afterBookMutation(book.id)} onSelectExisting={afterBookMutation} />
        </Dialog>
      )}
      <div hidden={!browsing}>
        {books ? books.length ? (
          indexView ? (
            <BookIndex
              books={books}
              userId={profile.id}
              membersById={membersById}
              onSelect={selectBook}
              onBookSound={onBookOpenSound}
            />
          ) : <Shelf3D books={books} membersById={membersById} selectedBookId={selectedBookId}
            onSelectBook={selectBook} onBookSound={onBookOpenSound} />
        ) : (
          <div className="shelf3d" role="status">
            <div className="shelf3d-bay">
              <div className="shelf3d-row">
                <div className="m-auto text-center font-serif text-xl text-[#f5e7cb] italic">
                  {hasFilters ? (
                    <>
                      No matching books{" "}
                      <button
                        className="underline underline-offset-4 hover:text-white"
                        onClick={clearAllFilters}
                      >
                        {hasNonSearchFilters ? "Clear filters" : "Clear search"}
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

function SpaceInvites({ spaceId, membersById, canInvite, onChanged }: {
  spaceId: string; membersById: Readonly<Record<string, components["schemas"]["Member"]>>; canInvite: boolean; onChanged: () => void;
}) {
  const [invites, setInvites] = useState<Invite[]>();
  const [error, setError] = useState<string>();
  const current = useRef<AbortController>(null);

  const refresh = useCallback(() => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    void api.GET("/spaces/{spaceId}/invites", {
      params: { path: { spaceId } },
      signal: controller.signal,
    }).then(({ data }) => {
      if (controller.signal.aborted || !data) return;
      setInvites(data);
      setError(undefined);
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof ApiError ? cause.message : "Could not load invites.");
    });
  }, [spaceId]);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  function changed() {
    refresh();
    onChanged();
  }
  if (!invites && !error) return <LoadingState label="Loading invites..." />;
  return <>
    {error && <ErrorBanner message={error} onRetry={refresh} />}
    {invites && <InvitesPanel spaceId={spaceId} invites={invites} membersById={membersById} canInvite={canInvite} hideHeading
      onInviteCreated={changed} onInviteRevoked={changed} />}
  </>;
}

function RenameSpaceDialog({ space, latestRevision, returnFocusRef, onClose, onSaved }: {
  space: Space;
  latestRevision: string;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: (space: Space) => void;
}) {
  const [name, setName] = useState(space.name);
  const [revision, setRevision] = useState(latestRevision);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRevision((current) => isRevisionNewer(latestRevision, current) ? latestRevision : current);
  }, [latestRevision]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Please enter a space name.");
      input.current?.focus();
      return;
    }
    if (Array.from(trimmed).length > SPACE_NAME_MAX_LENGTH) {
      setError(`Space name must be ${SPACE_NAME_MAX_LENGTH} characters or fewer.`);
      input.current?.focus();
      return;
    }
    if (trimmed === space.name) {
      onClose();
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const { data } = await api.PATCH("/spaces/{spaceId}", {
        params: { path: { spaceId: space.id } },
        body: { name: trimmed, revision },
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
    <Dialog open title="Rename space" onClose={onClose} initialFocusRef={input} returnFocusRef={returnFocusRef} dismissible={!saving}>
      <form className="space-y-4" noValidate onSubmit={(event) => void save(event)}>
        {error && <ErrorBanner message={error} />}
        <label className="block space-y-1.5">
          <span>Space name</span>
          <input ref={input} value={name} required dir="auto" maxLength={SPACE_NAME_MAX_LENGTH} readOnly={saving}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(undefined);
            }}
            className="min-h-11 w-full rounded-lg border border-line bg-canvas px-3" />
        </label>
        <Button type="submit" variant="primary" disabled={saving}>Save name</Button>
      </form>
    </Dialog>
  );
}
