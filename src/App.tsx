import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { ArrowLeftRight, Bell, BookOpen, ChevronDown, FolderOpen, Keyboard, Library, List, Mail, Pencil, Plus, Search, Settings2, SlidersHorizontal, Timer, Trash2, Users, Volume2, VolumeX } from "lucide-react";
import { animate } from "motion";
import { ApiError, api, onSessionInvalidated } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { SignInScreen, useAuth, type AccountInfo } from "@/auth";
import {
  createBookDetailCache,
  type BookDetailCache,
} from "@/features/bookDetail/bookDetailCache";
import { useCollections } from "@/features/collections/useCollections";
import { clearInviteToken } from "@/features/invites/inviteStorage";
import { PdfUploadTray, pdfUploadManager } from "@/features/pdfs";
import { useActivityUnread } from "@/features/activity/useActivityUnread";
import { ShortcutsDialog, useGlobalShortcuts } from "@/features/shortcuts";
import { BookLaunchOverlay } from "@/features/shelf/BookLaunchOverlay";
import { BookIndex } from "@/features/shelf/BookIndex";
import { ContinueReadingCard } from "@/features/shelf/ContinueReadingCard";
import { LiveLibraryView, useRoomPresence } from "@/features/library";
import { useContinueReading } from "@/features/shelf/continueReading";
import {
  resolveReadingStatus,
  type ReadingStatusFilter,
} from "@/features/shelf/readingStatus";
import {
  SHELF_SORT_OPTIONS,
  collectShelfTags,
  describeActiveShelfFilters,
  filterAndSortBooks,
  formatShelfResultSummary,
  hasActiveShelfFilters,
  parseShelfSort,
  type ReaderFilter,
  type ShelfSort,
} from "@/features/shelf/shelfQuery";
import type { BookLaunchOrigin } from "@/features/shelf/types";
import {
  DeleteSpaceDialog,
  SPACE_NAME_MAX_LENGTH,
  ShelfBrandNavigationProvider,
  SpaceSwitcher,
} from "@/features/spaces";
import { formatClock } from "@/features/study/format";
import { useStudyTimer } from "@/features/study/useStudyTimer";
import { useTrashCount } from "@/features/trash/useTrashCount";
import { createBookSounds, prefersReducedMotion, type BookSounds } from "@/lib/audio";
import { useShelfPolling, type ShelfCache } from "@/queries/useShelfPolling";
import { useSpaceMembers } from "@/queries/useSpaceMembers";
import {
  APP_TITLE,
  formatDocumentTitle,
  formatPortfolioTitle,
  formatSpaceTitle,
  useDocumentTitle,
} from "@/router/documentTitle";
import { buildSpaceHref, useShelfRoute, type RoutePanel } from "@/router/useShelfRoute";
import {
  Button,
  Dialog,
  ErrorBanner,
  LoadingState,
  OfflineBanner,
  SegmentedControl,
  SelectMenu,
  useToast,
} from "@/ui";

const LazyPortfolioPage = lazy(() =>
  import("@/features/portfolio/PortfolioPage").then((m) => ({ default: m.PortfolioPage })),
);
const LazySelectedBook = lazy(() =>
  import("@/features/bookDetail/SelectedBook").then((m) => ({ default: m.SelectedBook })),
);
const LazyAddBookDialog = lazy(() =>
  import("@/features/bookForm/AddBookDialog").then((m) => ({ default: m.AddBookDialog })),
);
const LazyBookSearchPanel = lazy(() =>
  import("@/features/search/BookSearchPanel").then((m) => ({ default: m.BookSearchPanel })),
);
const LazyCoverPicker = lazy(() =>
  import("@/features/search/CoverPicker").then((m) => ({ default: m.CoverPicker })),
);
const LazyCatalogTransferDialog = lazy(() =>
  import("@/features/catalogTransfer/CatalogTransferDialog").then((m) => ({ default: m.CatalogTransferDialog })),
);
const LazyStudyPanel = lazy(() =>
  import("@/features/study/StudyPanel").then((m) => ({ default: m.StudyPanel })),
);
const LazyTrashPanel = lazy(() =>
  import("@/features/trash/TrashPanel").then((m) => ({ default: m.TrashPanel })),
);
const LazyActivityPanel = lazy(() =>
  import("@/features/activity/ActivityPanel").then((m) => ({ default: m.ActivityPanel })),
);
const LazyMembersPanel = lazy(() =>
  import("@/features/members/MembersPanel").then((m) => ({ default: m.MembersPanel })),
);
const LazyInvitesPanel = lazy(() =>
  import("@/features/invites/InvitesPanel").then((m) => ({ default: m.InvitesPanel })),
);
const LazyCollectionsDialogContent = lazy(() =>
  import("@/features/collections/CollectionsDialog").then((m) => ({ default: m.CollectionsDialogContent })),
);
const LazyJoinSpacePage = lazy(() =>
  import("@/features/invites/JoinSpacePage").then((m) => ({ default: m.JoinSpacePage })),
);

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Invite = components["schemas"]["Invite"];
type Card = components["schemas"]["Card"];
type ModalPanel = "rename" | "delete-space" | "transfer" | "activity" | "collections" | "study-timer" | "study-leaderboard";
type Panel = RoutePanel | ModalPanel;
type ShelfView = "shelf" | "index";
type Navigation = ReturnType<typeof useShelfRoute>["navigate"];
type PanelNavigation = ReturnType<typeof useShelfRoute>["navigateToPanel"];

function parseShelfView(value: string | null): ShelfView {
  return value === "index" || value === "list" ? "index" : "shelf";
}

const workspaceLayout = "mx-auto w-full max-w-[1760px] px-5 py-4 sm:px-8 sm:py-5 xl:px-12";
const readingDeskLayout = "mx-auto w-full max-w-[1760px] px-5 py-6 sm:px-8 has-[.reading-desk-viewport]:py-0 xl:px-12";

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
  const { route, navigate, navigateToPanel, navigateToProfile, navigateToPortfolio } = useShelfRoute();
  const [joinedSpace, setJoinedSpace] = useState<{ space: Space; generation: number }>();
  const [lastSpaceId, setLastSpaceId] = useState<{ generation: number; id: string }>();
  const [portfolioFromProfile, setPortfolioFromProfile] = useState(false);
  const cache = useMemo<ShelfCache>(() => new Map(), [sessionGeneration]);
  const bookDetailCache = useMemo<BookDetailCache>(() => createBookDetailCache(), [sessionGeneration]);

  useEffect(() => () => {
    cache.clear();
    bookDetailCache.clear();
  }, [bookDetailCache, cache]);

  useEffect(() => onSessionInvalidated(() => {
    cache.clear();
    bookDetailCache.clear();
    pdfUploadManager.abortAll();
  }), [bookDetailCache, cache]);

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

  const topLevelTitle = route.notFound
    ? formatDocumentTitle("Page Not Found")
    : route.portfolioHandle
      ? formatPortfolioTitle(
          status === "authenticated" && profile?.handle?.toLowerCase() === route.portfolioHandle
            ? profile.display_name
            : `@${route.portfolioHandle}`,
        )
      : route.join
        ? formatDocumentTitle("Join a Space")
        : APP_TITLE;
  useDocumentTitle(topLevelTitle);

  if (route.notFound) {
    return (
      <ShelfBrandNavigationProvider
        value={{
          href: "/",
          onNavigateHome: () => navigate(undefined, undefined, true),
        }}
      >
        <OfflineBanner />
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
      </ShelfBrandNavigationProvider>
    );
  }
  const uploadTray = status === "authenticated" && profile ? (
    <PdfUploadTray
      currentUserId={profile.id}
      onOpenBook={(spaceId, bookId) => navigate(spaceId, bookId)}
    />
  ) : null;

  if (route.portfolioHandle) {
    const authReady = status !== "loading";
    return (
      <ShelfBrandNavigationProvider
        value={{
          href: buildSpaceHref(activeLastSpaceId),
          onNavigateHome: () => {
            setPortfolioFromProfile(false);
            navigate(activeLastSpaceId);
          },
        }}
      >
        <OfflineBanner />
        {uploadTray}
        <Suspense fallback={<main className={workspaceLayout}><LoadingState label="Loading reading portfolio..." /></main>}>
          <LazyPortfolioPage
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
        </Suspense>
      </ShelfBrandNavigationProvider>
    );
  }
  if (route.join) {
    return (
      <ShelfBrandNavigationProvider
        value={{
          href: "/",
          onNavigateHome: () => navigate(undefined, undefined, true),
        }}
      >
        <OfflineBanner />
        <Suspense fallback={<main className={workspaceLayout}><LoadingState label="Loading invite..." /></main>}>
          <LazyJoinSpacePage onJoined={joined} onCancel={() => navigate(undefined, undefined, true)} />
        </Suspense>
      </ShelfBrandNavigationProvider>
    );
  }
  if (status === "loading") {
    return (
      <>
        <OfflineBanner />
        <main><LoadingState label="Checking your session..." /></main>
      </>
    );
  }
  if (!profile || status !== "authenticated") {
    return (
      <>
        <OfflineBanner />
        <SignInScreen />
      </>
    );
  }
  return (
    <>
      <OfflineBanner />
      {uploadTray}
      <AuthenticatedShelf
        key={sessionGeneration}
        profile={profile}
        accountInfo={accountInfo}
        cache={cache}
        bookDetailCache={bookDetailCache}
        isSigningOut={isSigningOut}
        lastSpaceId={activeLastSpaceId}
        onSpaceRemoved={(id) => setLastSpaceId((current) => current?.id === id ? undefined : current)}
        onSignOut={() => {
          cache.clear();
          bookDetailCache.clear();
          pdfUploadManager.abortAll();
          setJoinedSpace(undefined);
          clearInviteToken();
          navigate(undefined, undefined, true);
          return signOut();
        }}
        onAccountDeleted={() => {
          cache.clear();
          bookDetailCache.clear();
          pdfUploadManager.abortAll();
          setJoinedSpace(undefined);
          clearInviteToken();
          navigate(undefined, undefined, true);
          completeAccountDeletion?.();
        }}
        joinedSpace={joinedSpace?.generation === sessionGeneration ? joinedSpace.space : undefined}
        route={route}
        navigate={navigate}
        navigateToPanel={navigateToPanel}
        navigateToProfile={navigateToProfile}
        onOpenPortfolio={(handle) => {
          setPortfolioFromProfile(false);
          navigateToPortfolio(handle);
        }}
        onOpenPublicPortfolio={(handle) => {
          setPortfolioFromProfile(true);
          navigateToPortfolio(handle);
        }}
      />
    </>
  );
}

function AuthenticatedShelf({
  profile,
  accountInfo,
  cache,
  bookDetailCache,
  isSigningOut,
  lastSpaceId,
  onSpaceRemoved,
  onSignOut,
  onAccountDeleted,
  joinedSpace,
  route,
  navigate,
  navigateToPanel,
  navigateToProfile,
  onOpenPortfolio,
  onOpenPublicPortfolio,
}: {
  profile: Profile;
  accountInfo?: AccountInfo | null;
  cache: ShelfCache;
  bookDetailCache: BookDetailCache;
  isSigningOut: boolean;
  lastSpaceId?: string;
  onSpaceRemoved: (id: string) => void;
  onSignOut: () => Promise<void>;
  onAccountDeleted: () => void;
  joinedSpace?: Space;
  route: ReturnType<typeof useShelfRoute>["route"];
  navigate: Navigation;
  navigateToPanel: PanelNavigation;
  navigateToProfile: ReturnType<typeof useShelfRoute>["navigateToProfile"];
  onOpenPortfolio: (handle: string) => void;
  onOpenPublicPortfolio: (handle: string) => void;
}) {
  const { updateProfileIdentity } = useAuth();
  const { showToast } = useToast();
  const [spaces, setSpaces] = useState<Space[] | undefined>(() => joinedSpace ? [joinedSpace] : undefined);
  const [error, setError] = useState<string>();
  const [panelResetTick, setPanelResetTick] = useState(0);
  const [spaceSwitcherSignal, setSpaceSwitcherSignal] = useState(0);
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

  useDocumentTitle(
    route.profile
      ? formatPortfolioTitle(profile.display_name)
      : space
        ? formatSpaceTitle({ spaceName: space.name })
        : APP_TITLE,
  );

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
    bookDetailCache.invalidateSpace(id);
    onSpaceRemoved(id);
    setSpaces((items) => items?.filter((item) => item.id !== id));
  }

  // After a successful DELETE, land on the next remaining space (replace, so Back does
  // not return to the deleted space) or on "/" where the welcome view shows when none remain.
  function handleSpaceDeleted(id: string) {
    const next = spaces?.find((item) => item.id !== id);
    removeSpace(id);
    showToast("Space deleted");
    navigate(next?.id, undefined, true);
  }

  const handleNavigateHome = useCallback(() => {
    setPanelResetTick((tick) => tick + 1);
    navigate(space?.id);
  }, [navigate, space?.id]);

  return (
    <ShelfBrandNavigationProvider
      value={{
        href: buildSpaceHref(space?.id),
        onNavigateHome: handleNavigateHome,
      }}
    >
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
        openMenuSignal={spaceSwitcherSignal}
      />
      {route.profile ? (
        <Suspense fallback={<main className={workspaceLayout}><LoadingState label="Loading your reading portfolio..." /></main>}>
          <LazyPortfolioPage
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
        </Suspense>
      ) : space ? (
        <SpaceWorkspace
          key={space.id}
          space={space}
          profile={profile}
          cache={cache}
          bookDetailCache={bookDetailCache}
          panelResetTick={panelResetTick}
          routePanel={route.panel}
          onSelectPanel={(nextPanel, fromShelf, replace = false) => {
            navigateToPanel(
              space.id,
              nextPanel,
              replace,
              nextPanel && fromShelf ? { shelfPanelFromShelf: true } : null,
            );
          }}
          selectedBookId={route.bookId}
          onSelectBook={(id, fromShelf, replace = false) => {
            if (id) {
              navigate(space.id, id, replace, fromShelf ? { shelfBookFromShelf: true } : null);
            } else {
              navigate(space.id, undefined, true);
            }
          }}
          indexView={shelfView === "index"}
          onViewChange={(next, options) => {
            setShelfView(next);
            if (options?.persist !== false) {
              writePreference("shelf.view", next);
            }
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
          onOpenSpaceSwitcher={() => setSpaceSwitcherSignal((tick) => tick + 1)}
          onDeleted={handleSpaceDeleted}
          onLeft={() => {
            showToast(`Left "${space.name}"`);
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
    </ShelfBrandNavigationProvider>
  );
}

interface SpaceWorkspaceProps {
  space: Space;
  profile: Profile;
  cache: ShelfCache;
  bookDetailCache: BookDetailCache;
  panelResetTick: number;
  routePanel: RoutePanel | null;
  onSelectPanel: (panel: RoutePanel | null, fromShelf?: boolean, replace?: boolean) => void;
  selectedBookId: string | null;
  onSelectBook: (id: string | null, fromShelf?: boolean, replace?: boolean) => void;
  indexView: boolean;
  onViewChange: (next: ShelfView, options?: { persist?: boolean }) => void;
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
  onOpenSpaceSwitcher: () => void;
  onDeleted: (spaceId: string) => void;
  onLeft: () => void;
  onUnavailable: () => void;
}

function SpaceWorkspace({
  space, profile, cache, bookDetailCache, panelResetTick, routePanel, onSelectPanel, selectedBookId, onSelectBook,
  indexView, onViewChange, sort, onSortChange,
  sound, reducedMotion, onToggleSound, onBookOpenSound, onBookCloseSound,
  onSpaceSaved, onRefreshSpaces, onMembershipChanged, onOpenPortfolio, onOpenSpaceSwitcher, onDeleted, onLeft, onUnavailable,
}: SpaceWorkspaceProps) {
  const { showToast } = useToast();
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
  const activityUnread = useActivityUnread(space.id, snapshot?.revision ?? space.revision);
  const { collections, setCollections } = useCollections(space.id, snapshot?.revision ?? space.revision);
  const [collectionFilter, setCollectionFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ReadingStatusFilter>("all");
  const [readerFilter, setReaderFilter] = useState<ReaderFilter>("all");
  const [noChaptersOnly, setNoChaptersOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [modalPanel, setModalPanel] = useState<ModalPanel>();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [loadedBookTitle, setLoadedBookTitle] = useState<{ bookId: string; title: string } | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<Card>();
  const [launchOrigin, setLaunchOrigin] = useState<BookLaunchOrigin | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ bookId: string; chapterId: string | null } | null>(null);
  const clearLaunchOrigin = useCallback(() => setLaunchOrigin(null), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const shortcutsButtonRef = useRef<HTMLButtonElement>(null);
  const activityButtonRef = useRef<HTMLButtonElement>(null);
  const studyTimerButtonRef = useRef<HTMLButtonElement>(null);
  const manageRef = useRef<HTMLDivElement>(null);
  const manageButtonRef = useRef<HTMLButtonElement>(null);
  const manageMenuRef = useRef<HTMLDivElement>(null);
  const shelfScroll = useRef(0);
  const shelfTrigger = useRef<HTMLElement>(null);
  const openedFromShelfRef = useRef(false);
  const openedPanelFromShelfRef = useRef(false);
  const deletedBookRef = useRef(false);
  const prevBookIdRef = useRef<string | null>(selectedBookId);
  const closeSoundRef = useRef(onBookCloseSound);
  const lastMemberRevision = useRef<string>(null);
  const lostAccess = unavailable || directory.unavailable;
  const presence = useRoomPresence({
    spaceId: space.id,
    enabled: !lostAccess,
    onUnauthorizedSpace: () => {
      invalidate();
      void directory.refresh();
    },
  });
  const [findOpenSignal, setFindOpenSignal] = useState(0);
  const [shelfTarget, setShelfTarget] = useState<import("@/features/library/layout").ShelfTarget>();
  const [placedBookId, setPlacedBookId] = useState<string>();
  const [roomUnavailable, setRoomUnavailable] = useState(false);
  const [lastClosedBookId, setLastClosedBookId] = useState<string | null>(null);
  const [returnToShelfBookId, setReturnToShelfBookId] = useState<string | null>(null);
  const studyTimer = useStudyTimer({ enabled: !lostAccess, spaceId: space.id });
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);
  const canSeeInvites = flags.can_invite || membership.is_owner;
  const canExportCatalog = membership.is_owner || flags.can_edit_books;
  const canTransferCatalog = canExportCatalog || flags.can_add_books;

  useEffect(() => {
    setRoomUnavailable(false);
  }, [space.id, indexView]);

  const inLibraryDesk = Boolean(selectedBookId && !indexView && !roomUnavailable);

  const addOpen = !selectedBookId && !modalPanel && routePanel === "add" && flags.can_add_books;
  useEffect(() => {
    if (!addOpen) setShelfTarget(undefined);
  }, [addOpen, space.id]);
  const urlPanel =
    !selectedBookId &&
    routePanel &&
    routePanel !== "add" &&
    (routePanel !== "invites" || canSeeInvites) &&
    (routePanel !== "trash" || flags.can_delete_books)
      ? routePanel
      : undefined;
  const panel: Panel | undefined = modalPanel ?? urlPanel;

  const snapshotBookTitle = selectedBookId
    ? snapshot?.books.find((item) => item.id === selectedBookId)?.title
    : undefined;
  const activeBookTitle =
    selectedBookId
      ? (snapshotBookTitle ?? (loadedBookTitle?.bookId === selectedBookId ? loadedBookTitle.title : undefined))
      : undefined;

  useDocumentTitle(
    formatSpaceTitle({
      spaceName: space.name,
      bookTitle: activeBookTitle,
      panel: addOpen ? "add" : panel,
    }),
  );

  useEffect(() => {
    closeSoundRef.current = onBookCloseSound;
  }, [onBookCloseSound]);

  useEffect(() => {
    if (panelResetTick === 0) return;
    setModalPanel(undefined);
    setRestoreCandidate(undefined);
    setSettings(false);
    setShortcutsOpen(false);
    setLastClosedBookId(null);
    openedPanelFromShelfRef.current = false;
  }, [panelResetTick]);

  useEffect(() => {
    if (!routePanel) {
      openedPanelFromShelfRef.current = false;
    }
  }, [routePanel]);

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
    if (selectedBookId) return;
    if (
      (routePanel === "add" && !flags.can_add_books) ||
      (routePanel === "invites" && !canSeeInvites) ||
      (routePanel === "trash" && !flags.can_delete_books)
    ) {
      openedPanelFromShelfRef.current = false;
      onSelectPanel(null, false, true);
    }
    if ((modalPanel === "rename" || modalPanel === "delete-space") && !membership.is_owner) {
      setModalPanel(undefined);
    }
    if (modalPanel === "transfer" && !canTransferCatalog) {
      setModalPanel(undefined);
    }
  }, [
    canSeeInvites,
    canTransferCatalog,
    flags.can_add_books,
    flags.can_delete_books,
    membership.is_owner,
    modalPanel,
    onSelectPanel,
    routePanel,
    selectedBookId,
  ]);

  useEffect(() => {
    const previous = prevBookIdRef.current;
    prevBookIdRef.current = selectedBookId;
    if (!previous || selectedBookId) return;
    const wasDeleted = deletedBookRef.current;
    deletedBookRef.current = false;
    openedFromShelfRef.current = false;
    setLaunchOrigin(null);
    setLastClosedBookId(wasDeleted || indexView || !roomUnavailable ? null : previous);
    closeSoundRef.current();
    // Deep links and deleted books have no opener.
    requestAnimationFrame(() => {
      if (shelfScroll.current !== window.scrollY) window.scrollTo(0, shelfScroll.current);
      if (document.activeElement !== document.body) return;
      const trigger = shelfTrigger.current;
      if (!wasDeleted && trigger?.isConnected) trigger.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  }, [selectedBookId, indexView, roomUnavailable]);

  const openRoutePanel = useCallback(
    (nextPanel: RoutePanel, replace = false) => {
      setModalPanel(undefined);
      setSettings(false);
      if (!replace) openedPanelFromShelfRef.current = true;
      onSelectPanel(nextPanel, !replace, replace);
    },
    [onSelectPanel],
  );

  function closePanel(replace = false) {
    setRestoreCandidate(undefined);
    if (modalPanel) {
      setModalPanel(undefined);
      return;
    }
    if (!routePanel) return;
    const fromShelf =
      !replace &&
      (openedPanelFromShelfRef.current ||
        Boolean((window.history.state as { shelfPanelFromShelf?: boolean } | null)?.shelfPanelFromShelf));
    openedPanelFromShelfRef.current = false;
    if (fromShelf) {
      window.history.back();
    } else {
      onSelectPanel(null, false, true);
    }
  }

  function selectBook(
    id: string,
    origin?: BookLaunchOrigin,
    replace = false,
    nextResumeTarget: { bookId: string; chapterId: string | null } | null = null,
  ) {
    const fromShelf = !selectedBookId && !replace;
    if (fromShelf) {
      shelfScroll.current = window.scrollY;
      shelfTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openedFromShelfRef.current = true;
    }
    setModalPanel(undefined);
    setLaunchOrigin(origin ?? null);
    setResumeTarget(nextResumeTarget);
    onSelectBook(id, fromShelf, replace);
  }

  function closeBook(deleted = false) {
    setLaunchOrigin(null);
    setResumeTarget(null);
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
    setQuery("");
    setRestoreCandidate(undefined);
    setModalPanel(undefined);
    openedPanelFromShelfRef.current = false;
    invalidate();
    void trashCount.refresh();
    if (bookId) {
      bookDetailCache.invalidateBook(space.id, bookId);
      selectBook(bookId, undefined, true);
    } else if (routePanel) {
      onSelectPanel(null, false, true);
    }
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
    setCollectionFilter("all");
    setTagFilter("all");
  }

  const availableTags = useMemo(
    () => collectShelfTags(snapshot?.books ?? []),
    [snapshot?.books],
  );
  const activeCollection = useMemo(
    () => (collectionFilter !== "all" ? collections.find((c) => c.id === collectionFilter) : undefined),
    [collectionFilter, collections],
  );
  const collectionBookIds = useMemo(
    () => (activeCollection ? new Set(activeCollection.book_ids) : null),
    [activeCollection],
  );

  const hasNonSearchFilters =
    statusFilter !== "all" ||
    readerFilter !== "all" ||
    noChaptersOnly ||
    collectionFilter !== "all" ||
    tagFilter !== "all";
  const hasFilters = hasActiveShelfFilters({
    query,
    statusFilter,
    readerFilter,
    noChaptersOnly,
    tagFilter,
    collectionBookIds,
  });
  const activeFilterLabels = useMemo(() => {
    const labels = describeActiveShelfFilters(
      { query, statusFilter, readerFilter, noChaptersOnly },
      membersById,
    );
    if (activeCollection) labels.push(`Collection: ${activeCollection.name}`);
    if (tagFilter !== "all") labels.push(`#${tagFilter}`);
    return labels;
  }, [activeCollection, membersById, noChaptersOnly, query, readerFilter, statusFilter, tagFilter]);
  const advancedFilterCount =
    (readerFilter !== "all" ? 1 : 0) +
    (noChaptersOnly ? 1 : 0) +
    (activeCollection ? 1 : 0) +
    (tagFilter !== "all" ? 1 : 0);
  const myProgressCounts = useMemo(() => {
    const allBooks = snapshot?.books ?? [];
    let inProgress = 0;
    let finished = 0;
    for (const book of allBooks) {
      const mine = book.readers.find((reader) => reader.user_id === profile.id);
      if (!mine) continue;
      const status = resolveReadingStatus(mine);
      if (status === "reading") inProgress += 1;
      else if (status === "finished") finished += 1;
    }
    return { all: allBooks.length, inProgress, finished };
  }, [profile.id, snapshot?.books]);
  const continueReading = useContinueReading(
    space.id,
    profile.id,
    snapshot?.books,
    snapshot?.revision,
  );
  const books = useMemo(() => {
    if (!snapshot) return undefined;
    return filterAndSortBooks(snapshot.books, {
      userId: profile.id,
      query,
      statusFilter,
      readerFilter,
      noChaptersOnly,
      tagFilter,
      collectionBookIds,
      sort,
    });
  }, [collectionBookIds, noChaptersOnly, profile.id, query, readerFilter, snapshot, sort, statusFilter, tagFilter]);
  const resultSummary = snapshot && books
    ? formatShelfResultSummary(books.length, snapshot.books.length, hasFilters)
    : "";
  const browsing = !addOpen && !selectedBookId && !panel;

  useGlobalShortcuts({
    enabled: !lostAccess && !inLibraryDesk,
    browsing: browsing && !shortcutsOpen && !settings,
    canAddBooks: indexView && flags.can_add_books,
    onFocusSearch: () => {
      if (!indexView) {
        setFindOpenSignal((n) => n + 1);
      } else {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    },
    onToggleView: () => onViewChange(indexView ? "shelf" : "index"),
    onAddBook: () => openRoutePanel("add"),
    onToggleHelp: () => setShortcutsOpen((open) => !open),
  });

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
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"], dialog[open], [role="listbox"]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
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

  const totalMembersCount = Math.max(memberList.length, space.member_count ?? memberList.length);
  const maxMembers = space.max_members ?? 20;
  const fullPageBookDetail = Boolean(selectedBookId && !inLibraryDesk);
  const fullBleedLibrary = !indexView && !fullPageBookDetail;

  const selectedBookNode = selectedBookId ? (
    <Suspense fallback={<LoadingState compact label="Opening book..." />}>
      <LazySelectedBook
        key={selectedBookId}
        inLibrary={inLibraryDesk}
        bookId={selectedBookId}
        spaceId={space.id}
        userId={profile.id}
        membersById={membersById}
        canTrackProgress={flags.can_track_progress}
        canAddBooks={flags.can_add_books}
        canEditBooks={flags.can_edit_books}
        canDeleteBooks={flags.can_delete_books}
        shelfRevision={snapshot?.revision}
        bookDetailCache={bookDetailCache}
        onBookTitleLoaded={(loadedId, title) => setLoadedBookTitle({ bookId: loadedId, title })}
        onClose={closeBook}
        onOpenShelf={
          inLibraryDesk && selectedBookId
            ? () => {
                presence.stopManualReading();
                setReturnToShelfBookId(selectedBookId);
                closeBook(false);
              }
            : undefined
        }
        onChanged={invalidate}
        onOpenPortfolio={onOpenPortfolio}
        collections={collections}
        onCollectionsChange={setCollections}
        initialChapterId={resumeTarget?.bookId === selectedBookId ? resumeTarget.chapterId : null}
        openToChapters={resumeTarget?.bookId === selectedBookId}
        onPdfReadingChange={presence.setPdfReadingActive}
        manualReading={presence.manualReading}
        onStartManualReading={presence.startManualReading}
        onStopManualReading={presence.stopManualReading}
      />
    </Suspense>
  ) : null;

  return (
    <main className={fullPageBookDetail ? readingDeskLayout : fullBleedLibrary ? "flex flex-1 min-h-0 w-full flex-col" : workspaceLayout}>
      {error && (
        <div className={fullBleedLibrary ? "mx-auto w-full max-w-[1760px] shrink-0 px-4 pt-3" : undefined}>
          <ErrorBanner className={fullPageBookDetail ? "my-3" : "mb-4"} message={error} onRetry={invalidate} />
        </div>
      )}
      {indexView && (
      <div hidden={Boolean(selectedBookId)}>
        <div className="shelf-heading flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 ref={heading} tabIndex={-1} dir="auto"
              className="font-serif text-[clamp(2rem,3.6vw,3.1rem)] leading-none tracking-[-0.035em] text-accent wrap-anywhere">
              {space.name}
            </h1>
            <p className="mt-1.5 text-xs font-medium text-muted tabular-nums">
              {snapshot ? `${snapshot.books.length} ${snapshot.books.length === 1 ? "book" : "books"} · ` : ""}
              {presence.status === "live" ? `${presence.onlineCount} online · ` : ""}
              {totalMembersCount}/{maxMembers} {totalMembersCount === 1 ? "member" : "members"}
            </p>
          </div>

          {/* Space Actions (separated from Catalog Controls below) */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <SegmentedControl
              ariaLabel="Collection view"
              value={indexView ? "index" : "shelf"}
              onChange={(next) => onViewChange(next)}
              options={[
                {
                  value: "shelf",
                  label: "Library",
                  ariaLabel: "Library view",
                  icon: <Library size={14} aria-hidden="true" />,
                  keyShortcuts: "v",
                  hideLabelOnMobile: true,
                },
                {
                  value: "index",
                  label: "Index",
                  ariaLabel: "Index view",
                  icon: <List size={14} aria-hidden="true" />,
                  keyShortcuts: "v",
                  hideLabelOnMobile: true,
                },
              ]}
            />

            <Button
              ref={studyTimerButtonRef}
              size="sm"
              variant={studyTimer.session ? "secondary" : "ghost"}
              aria-label={
                studyTimer.session
                  ? `Study timer, ${formatClock(studyTimer.elapsedSeconds)}`
                  : "Study"
              }
              title="Study timer & leaderboard"
              onClick={() => setModalPanel("study-timer")}
              className={
                studyTimer.session
                  ? "gap-1.5 border-accent/35 bg-accent/[0.08] px-2.5 text-xs font-semibold text-accent shadow-none tabular-nums"
                  : "gap-1.5 px-2.5 text-xs font-medium text-muted hover:text-ink"
              }
            >
              {studyTimer.session?.status === "running" ? (
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
              ) : (
                <Timer size={15} aria-hidden="true" />
              )}
              <span className={studyTimer.session ? "font-mono tabular-nums" : ""}>
                {studyTimer.session ? formatClock(studyTimer.elapsedSeconds) : "Study"}
              </span>
            </Button>

            <Button
              ref={activityButtonRef}
              size="sm"
              variant="ghost"
              aria-label={activityUnread.hasUnread ? "Activity feed, new updates" : "Activity feed"}
              title="Activity"
              onClick={() => {
                activityUnread.markSeen();
                setModalPanel("activity");
              }}
              className="relative px-2 text-muted hover:text-ink"
            >
              <Bell size={16} aria-hidden="true" />
              {activityUnread.hasUnread ? (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-surface"
                />
              ) : null}
            </Button>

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
                  className="shelf-menu absolute right-0 top-full z-[var(--z-dropdown)] mt-1.5 w-48 rounded-xl border border-line bg-surface p-1.5 shadow-[var(--shelf-shadow-menu)]"
                >
                  {membership.is_owner && (
                    <Button
                      role="menuitem"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSettings(false);
                        setModalPanel("rename");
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
                      setModalPanel("collections");
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <FolderOpen size={14} className="text-muted" aria-hidden="true" /> Collections
                  </Button>
                  <Button
                    role="menuitem"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSettings(false);
                      openRoutePanel("members");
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
                        openRoutePanel("invites");
                      }}
                      className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                    >
                      <Mail size={14} className="text-muted" aria-hidden="true" /> Invites
                    </Button>
                  )}
                  {canTransferCatalog && (
                    <Button
                      role="menuitem"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSettings(false);
                        setModalPanel("transfer");
                      }}
                      className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                    >
                      <ArrowLeftRight size={14} className="text-muted" aria-hidden="true" />{" "}
                      {flags.can_add_books && canExportCatalog
                        ? "Import / export"
                        : canExportCatalog
                          ? "Export catalog"
                          : "Import books"}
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
                        openRoutePanel("trash");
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
                  <div className="my-1 border-t border-line/80" />
                  {!reducedMotion && (
                    <Button
                      role="menuitem"
                      size="sm"
                      variant="ghost"
                      aria-pressed={sound}
                      onClick={() => {
                        onToggleSound();
                      }}
                      className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                    >
                      {sound ? <Volume2 size={14} className="text-muted" aria-hidden="true" /> : <VolumeX size={14} className="text-muted" aria-hidden="true" />}
                      {sound ? "Sound: On" : "Sound: Off"}
                    </Button>
                  )}
                  <Button
                    ref={shortcutsButtonRef}
                    role="menuitem"
                    size="sm"
                    variant="ghost"
                    aria-keyshortcuts="?"
                    onClick={() => {
                      setSettings(false);
                      setShortcutsOpen(true);
                    }}
                    className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-ink/90 hover:bg-canvas hover:text-ink"
                  >
                    <Keyboard size={14} className="text-muted" aria-hidden="true" /> Keyboard shortcuts
                  </Button>
                  {membership.is_owner && (
                    <>
                      <div className="my-1 border-t border-line/80" />
                      <Button
                        role="menuitem"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSettings(false);
                          setModalPanel("delete-space");
                        }}
                        className="min-h-9 w-full justify-start rounded-lg px-2.5 text-xs font-medium text-danger-text hover:bg-danger-soft hover:text-danger-text"
                      >
                        <Trash2 size={14} aria-hidden="true" /> Delete space
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>

            {flags.can_add_books && (
              <Button
                size="sm"
                variant="primary"
                aria-label="Add Book"
                aria-keyshortcuts="a"
                className="add-volume shrink-0 whitespace-nowrap px-3.5"
                onClick={() => openRoutePanel("add")}
              >
                <Plus size={15} aria-hidden="true" /> Add book
              </Button>
            )}
          </div>
        </div>

        {continueReading && (
          <ContinueReadingCard
            className="mb-4"
            book={continueReading.book}
            meta={continueReading.meta}
            onOpen={() => {
              onBookOpenSound();
              selectBook(continueReading.book.id, undefined, false, {
                bookId: continueReading.book.id,
                chapterId: continueReading.reader.current_chapter_id ?? null,
              });
            }}
          />
        )}

        {/* Catalog Controls (Search, Reading Progress, Sort, collapsible Filters) */}
        <div className="mb-4 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="shelf-search flex h-10 w-full items-center gap-2 text-muted sm:w-64 lg:w-80">
              <Search size={15} className="shrink-0" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Search shelf"
                aria-keyshortcuts="/ Control+k Meta+k"
                placeholder="Search title, author, tag, or series..."
                className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-transparent forced-colors:focus-visible:outline-[Highlight]"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>

            <div
              role="group"
              aria-label="My reading progress"
              className="flex flex-wrap items-center gap-1.5 sm:mr-auto"
            >
              {(
                [
                  { value: "all", label: "All books", count: myProgressCounts.all },
                  { value: "reading", label: "In progress", count: myProgressCounts.inProgress },
                  { value: "finished", label: "Finished", count: myProgressCounts.finished },
                ] as const
              ).map((item) => {
                const active = readerFilter === "all" && statusFilter === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setReaderFilter("all");
                      setStatusFilter(item.value);
                    }}
                    className={
                      active
                        ? "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-accent bg-accent px-3.5 text-xs font-medium text-surface transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        : "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface/90 px-3.5 text-xs font-medium text-muted transition-colors hover:border-accent/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    }
                  >
                    <span>{item.label}</span>
                    {snapshot && (
                      <span aria-hidden="true" className="text-[11px] opacity-75 tabular-nums">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-expanded={filtersOpen || advancedFilterCount > 0}
              onClick={() => setFiltersOpen((open) => !open)}
              className={
                filtersOpen || advancedFilterCount > 0
                  ? "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3 text-xs font-medium text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  : "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface/95 px-3 text-xs font-medium text-muted shadow-[var(--shelf-shadow-sm)] transition-colors hover:border-accent/45 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              }
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Filters</span>
              {advancedFilterCount > 0 && (
                <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-surface tabular-nums">
                  {advancedFilterCount}
                </span>
              )}
            </button>

            <SelectMenu
              aria-label="Sort books"
              value={sort}
              onChange={(value) => onSortChange(value as ShelfSort)}
              options={SHELF_SORT_OPTIONS}
            />
          </div>

          {(filtersOpen || advancedFilterCount > 0) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-surface/70 p-2.5">
              <SelectMenu
                aria-label="Filter by reader"
                value={readerFilter}
                onChange={(value) => setReaderFilter(value as ReaderFilter)}
                options={[
                  { value: "all", label: "All readers" },
                  { value: "active", label: "With active readers" },
                ]}
                groups={
                  memberList.length > 0
                    ? [
                        {
                          label: "Space members",
                          options: memberList.map((member) => ({
                            value: member.profile.id,
                            label:
                              member.profile.id === profile.id
                                ? `${member.profile.display_name} (you)`
                                : member.profile.display_name,
                          })),
                        },
                      ]
                    : undefined
                }
              />
              <button
                type="button"
                aria-pressed={noChaptersOnly}
                title="Show only books without chapters"
                onClick={() => setNoChaptersOnly((current) => !current)}
                className={
                  noChaptersOnly
                    ? "h-10 shrink-0 rounded-lg border border-accent/40 bg-accent/10 px-2.5 text-xs font-medium text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    : "h-10 shrink-0 rounded-lg border border-line bg-surface/95 px-2.5 text-xs font-medium text-muted shadow-[var(--shelf-shadow-sm)] transition-colors hover:border-accent/45 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                }
              >
                No chapters
              </button>
              {collections.length > 0 && (
                <SelectMenu
                  aria-label="Filter by collection"
                  value={activeCollection ? activeCollection.id : "all"}
                  onChange={(value) => setCollectionFilter(value)}
                  options={[
                    { value: "all", label: "All collections" },
                    ...collections.map((collection) => ({
                      value: collection.id,
                      label: `${collection.name} (${collection.book_count})`,
                    })),
                  ]}
                />
              )}
              {availableTags.length > 0 && (
                <SelectMenu
                  aria-label="Filter by tag"
                  value={tagFilter}
                  onChange={(value) => setTagFilter(value)}
                  options={[
                    { value: "all", label: "All tags" },
                    ...availableTags.map((tag) => ({
                      value: tag,
                      label: `#${tag}`,
                    })),
                  ]}
                />
              )}
            </div>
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
      )}
      {addOpen && !selectedBookId && flags.can_add_books && (
        <Suspense fallback={null}>
          <LazyAddBookDialog
            shelfTarget={shelfTarget}
            open
            spaceId={space.id}
            canEditBooks={flags.can_edit_books}
            canTrackProgress={flags.can_track_progress}
            onClose={() => closePanel()}
            onCreated={(book) => {
              if (shelfTarget) setPlacedBookId(book.id);
              showToast("Book added to shelf");
              afterBookMutation();
            }}
            onEditionAdded={(bookId) => {
              showToast("Edition added");
              afterBookMutation(bookId);
            }}
            onTrackExisting={afterBookMutation}
            onRestoreDeleted={flags.can_delete_books ? (_id, candidate) => {
              setRestoreCandidate(candidate);
              openRoutePanel("trash", true);
            } : undefined}
            renderSearchStep={({ onSelectPrefill, onSwitchToManual }) => (
              <Suspense fallback={<LoadingState compact label="Loading search..." />}>
                <LazyBookSearchPanel initialQuery={query} spaceId={space.id} onSelectPrefill={onSelectPrefill} onManualEntry={onSwitchToManual} />
              </Suspense>
            )}
            renderCoverPicker={({ cover, title, providerCover, onChange, onBusyChange, disabled }) => (
              <Suspense fallback={<LoadingState compact label="Loading cover picker..." />}>
                <LazyCoverPicker spaceId={space.id} title={title} value={cover} providerCover={providerCover}
                  onChange={onChange} onBusyChange={onBusyChange} disabled={disabled} />
              </Suspense>
            )}
          />
        </Suspense>
      )}
      {fullPageBookDetail && (
        <BookDetailEntrance key={selectedBookId} reducedMotion={reducedMotion}>
          {selectedBookNode}
        </BookDetailEntrance>
      )}
      <BookLaunchOverlay
        origin={launchOrigin}
        reducedMotion={reducedMotion}
        onDone={clearLaunchOrigin}
      />
      <ShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        canAddBooks={flags.can_add_books}
        returnFocusRef={shortcutsButtonRef}
      />
      {!selectedBookId && panel === "collections" && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={manageButtonRef} title="Collections" size="md">
          <Suspense fallback={<LoadingState compact label="Loading collections..." />}>
            <LazyCollectionsDialogContent
              spaceId={space.id}
              collections={collections}
              canEditBooks={flags.can_edit_books}
              activeCollectionId={collectionFilter}
              onSelectCollection={setCollectionFilter}
              onCollectionsChange={setCollections}
              onClose={() => closePanel()}
            />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && panel === "activity" && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={activityButtonRef} title="Activity" size="md">
          <Suspense fallback={<LoadingState compact label="Loading activity..." />}>
            <LazyActivityPanel
              spaceId={space.id}
              onSeen={(latestId) => activityUnread.markSeen(latestId)}
              onSelectBook={(bookId) => {
                closePanel();
                selectBook(bookId);
              }}
            />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && (panel === "study-timer" || panel === "study-leaderboard") && (
        <Dialog
          open
          onClose={() => closePanel()}
          returnFocusRef={studyTimerButtonRef}
          title="Study"
          description="Log private focus sessions and optionally share this space's total time."
          size="md"
        >
          <Suspense fallback={<LoadingState compact label="Loading study timer..." />}>
            <LazyStudyPanel
              spaceId={space.id}
              currentUserId={profile.id}
              initialTab={panel === "study-leaderboard" ? "leaderboard" : "timer"}
              session={studyTimer.session}
              elapsedSeconds={studyTimer.elapsedSeconds}
              shareStudyTime={studyTimer.shareStudyTime}
              history={studyTimer.history}
              books={snapshot?.books.map((book) => ({ id: book.id, title: book.title }))}
              busy={studyTimer.busy}
              error={studyTimer.error}
              refreshKey={leaderboardRefreshKey}
              onStart={(label, bookId) => studyTimer.start(label, bookId)}
              onPause={() => studyTimer.pause()}
              onResume={() => studyTimer.resume()}
              onFinish={async () => {
                const finished = await studyTimer.finish();
                if (finished) {
                  setLeaderboardRefreshKey((k) => k + 1);
                  showToast("Study session saved");
                }
                return finished;
              }}
              onDelete={async (sessionId) => {
                const deleted = await studyTimer.remove(sessionId);
                if (deleted) {
                  setLeaderboardRefreshKey((k) => k + 1);
                  showToast("Study session removed");
                }
                return deleted;
              }}
              onTogglePrivacy={async (nextShare) => {
                const updated = await studyTimer.setPrivacy(nextShare);
                if (updated !== null) {
                  setLeaderboardRefreshKey((k) => k + 1);
                  showToast(
                    updated
                      ? "Sharing your study time in this space"
                      : "Study time set to private",
                  );
                }
                return updated;
              }}
            />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && panel === "rename" && membership.is_owner && (
        <RenameSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          returnFocusRef={manageButtonRef} onClose={() => closePanel()} onSaved={(saved) => {
          onSpaceSaved(saved);
          showToast(`Renamed space to "${saved.name}"`);
          invalidate();
        }} />
      )}
      {!selectedBookId && panel === "delete-space" && membership.is_owner && (
        <DeleteSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          memberCount={memberList.length} returnFocusRef={manageButtonRef}
          onClose={() => closePanel()} onSpaceUpdated={onSpaceSaved}
          onDeleted={() => onDeleted(space.id)} />
      )}
      {!selectedBookId && panel === "members" && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={manageButtonRef} title="Space members" size="lg">
          {directory.error && <ErrorBanner message={directory.error} onRetry={() => void directory.refresh()} />}
          <Suspense fallback={<LoadingState compact label="Loading members..." />}>
            <LazyMembersPanel spaceId={space.id} members={memberList} maxMembers={maxMembers} currentUserId={profile.id}
              spaceRevision={snapshot?.revision ?? space.revision}
              readingStatsByUserId={memberReadingStats}
              onOpenPortfolio={onOpenPortfolio}
              canManage={membership.is_owner} hideHeading onLeftSpace={onLeft} onRefresh={directory.refresh}
              onMemberUpdated={(member) => {
                directory.update(member);
                showToast(`Permissions updated for ${member.profile.display_name}`);
                invalidate();
              }}
              onMemberRemoved={(id) => {
                const removedName = membersById[id]?.profile.display_name;
                directory.remove(id);
                showToast(removedName ? `Removed ${removedName}` : "Member removed");
                invalidate();
              }}
              onOwnershipTransferred={({ space: transferredSpace, successor }) => {
                if (transferredSpace) {
                  onSpaceSaved(transferredSpace);
                  invalidate();
                }
                showToast(`Transferred ownership to ${successor.profile.display_name}`);
              }} />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && panel === "invites" && canSeeInvites && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={manageButtonRef} title="Space invites" size="lg">
          <Suspense fallback={<LoadingState compact label="Loading invites..." />}>
            <SpaceInvites
              spaceId={space.id}
              membersById={membersById}
              memberCount={totalMembersCount}
              maxMembers={maxMembers}
              canInvite={flags.can_invite}
              onChanged={invalidate}
              onInviteCreated={() => showToast("Invite link created")}
              onInviteRevoked={() => showToast("Invite revoked")}
            />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && panel === "transfer" && canTransferCatalog && (
        <Suspense fallback={null}>
          <LazyCatalogTransferDialog
            open
            spaceId={space.id}
            spaceName={space.name}
            canImport={flags.can_add_books}
            canExport={canExportCatalog}
            canTrackProgress={flags.can_track_progress}
            returnFocusRef={manageButtonRef}
            onClose={() => closePanel()}
            onImported={() => {
              invalidate();
            }}
          />
        </Suspense>
      )}
      {!selectedBookId && panel === "trash" && flags.can_delete_books && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={manageButtonRef} title="Deleted books" size="lg">
          <Suspense fallback={<LoadingState compact label="Loading trash..." />}>
            <LazyTrashPanel spaceId={space.id} canDeleteBooks hideHeading candidate={restoreCandidate}
              membersById={membersById}
              onTrashCountChange={trashCount.setCount}
              onRestored={(book) => {
                showToast(`Restored "${book.title}"`);
                afterBookMutation(book.id);
              }} onSelectExisting={afterBookMutation} />
          </Suspense>
        </Dialog>
      )}
      <div
        hidden={fullPageBookDetail}
        className={!fullPageBookDetail && fullBleedLibrary ? "flex flex-1 min-h-0 w-full flex-col" : undefined}
      >
        {!indexView ? (
          <LiveLibraryView
            readingBookId={inLibraryDesk ? selectedBookId : null}
            onStandUp={() => closeBook(false)}
            readingPanel={inLibraryDesk ? selectedBookNode : null}
            panelResetTick={panelResetTick}
            onRoomUnavailableChange={setRoomUnavailable}
            space={space}
            currentUserId={profile.id}
            allBooks={snapshot?.books}
            filteredBooks={books}
            members={memberList}
            membersById={membersById}
            presence={presence}
            browsing={browsing && !shortcutsOpen}
            indexView={indexView}
            onViewChange={onViewChange}
            headingRef={heading}
            searchInputRef={searchInputRef}
            query={query}
            onQueryChange={setQuery}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            readerFilter={readerFilter}
            onReaderFilterChange={setReaderFilter}
            noChaptersOnly={noChaptersOnly}
            onToggleNoChapters={() => setNoChaptersOnly((c) => !c)}
            collectionFilter={activeCollection ? activeCollection.id : "all"}
            onCollectionFilterChange={setCollectionFilter}
            collections={collections}
            tagFilter={tagFilter}
            onTagFilterChange={setTagFilter}
            availableTags={availableTags}
            sort={sort}
            onSortChange={onSortChange}
            hasFilters={hasFilters}
            resultSummary={resultSummary}
            myProgressCounts={myProgressCounts}
            onClearAllFilters={clearAllFilters}
            canAddBooks={flags.can_add_books}
            canSeeInvites={canSeeInvites}
            canTransferCatalog={canTransferCatalog}
            canExportCatalog={canExportCatalog}
            canDeleteBooks={flags.can_delete_books}
            isOwner={membership.is_owner}
            trashCount={trashCount.count ?? 0}
            hasActivityUnread={activityUnread.hasUnread}
            studyElapsedSeconds={studyTimer.elapsedSeconds}
            studyRunning={studyTimer.session?.status === "running"}
            hasActiveStudySession={Boolean(studyTimer.session)}
            sound={sound}
            reducedMotion={reducedMotion}
            continueReading={continueReading}
            onToggleSound={onToggleSound}
            onSelectBook={selectBook}
            onBookOpenSound={onBookOpenSound}
            placedBookId={placedBookId}
            onPlacementShown={() => setPlacedBookId(undefined)}
            onOpenAdd={(target) => {
              setShelfTarget(target);
              openRoutePanel("add");
            }}
            onOpenMembers={() => openRoutePanel("members")}
            onOpenInvites={() => openRoutePanel("invites")}
            onOpenTrash={() => openRoutePanel("trash")}
            onOpenActivity={() => {
              activityUnread.markSeen();
              setModalPanel("activity");
            }}
            onOpenStudy={() => setModalPanel("study-timer")}
            onOpenCollections={() => setModalPanel("collections")}
            onOpenTransfer={() => setModalPanel("transfer")}
            onOpenRename={() => setModalPanel("rename")}
            onOpenDeleteSpace={() => setModalPanel("delete-space")}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenSpaceSwitcher={onOpenSpaceSwitcher}
            onOpenPortfolio={onOpenPortfolio}
            findOpenSignal={findOpenSignal}
            lastClosedBookId={lastClosedBookId}
            onRestoreHandled={() => setLastClosedBookId(null)}
            returnToShelfBookId={returnToShelfBookId}
            onReturnToShelfHandled={() => setReturnToShelfBookId(null)}
          />
        ) : books ? books.length ? (
          <BookIndex
            books={books}
            userId={profile.id}
            membersById={membersById}
            onSelect={selectBook}
            onBookSound={onBookOpenSound}
          />
        ) : (
          <div className="rounded-2xl border border-line bg-surface/85 px-6 py-12 text-center" role="status">
            <div className="font-serif text-xl text-ink italic">
              {hasFilters ? (
                <div className="space-y-2">
                  <div>
                    No matching books{" "}
                    <button
                      className="text-accent underline underline-offset-4 hover:opacity-80"
                      onClick={clearAllFilters}
                    >
                      {hasNonSearchFilters ? "Clear filters" : "Clear search"}
                    </button>
                  </div>
                  {activeFilterLabels.length > 0 && (
                    <p className="font-sans text-xs font-normal not-italic text-muted">
                      {activeFilterLabels.length === 1 ? "Active filter: " : "Active filters: "}
                      {activeFilterLabels.join(", ")}
                    </p>
                  )}
                </div>
              ) : (
                "No books yet"
              )}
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

function SpaceInvites({
  spaceId,
  membersById,
  memberCount,
  maxMembers,
  canInvite,
  onChanged,
  onInviteCreated,
  onInviteRevoked,
}: {
  spaceId: string;
  membersById: Readonly<Record<string, components["schemas"]["Member"]>>;
  memberCount: number;
  maxMembers: number;
  canInvite: boolean;
  onChanged: () => void;
  onInviteCreated?: () => void;
  onInviteRevoked?: () => void;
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
    {invites && <LazyInvitesPanel spaceId={spaceId} invites={invites} membersById={membersById} memberCount={memberCount} maxMembers={maxMembers} canInvite={canInvite} hideHeading
      onInviteCreated={() => {
        onInviteCreated?.();
        changed();
      }}
      onInviteRevoked={() => {
        onInviteRevoked?.();
        changed();
      }} />}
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
