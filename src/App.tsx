import { GraphicsProvider } from "./features/library/GraphicsPreferences";
import { catalog as publicCatalog, guest, publicSpace, PUBLIC_SPACE } from "@/features/publicLibrary/libraryCatalog";
import { GuestDirectory, PublicPreview } from "./features/spaces/Discover";
import { Input } from "@/ui/Fields";
import { StandaloneHeader } from "@/ui/StandaloneHeader";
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
import { createPortal } from "react-dom";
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
import { watchReaderDrafts } from "@/features/pdfs/readerSync";
import { watchOfflineAccess } from "@/features/pdfs/OfflineShelf";
import { removeDownloads } from "@/features/pdfs/offline";
import { forgetReaderDrafts } from "@/features/pdfs/readerDrafts";
import { PdfUploadTray, pdfUploadManager } from "@/features/pdfs";
import { useActivityUnread } from "@/features/activity/useActivityUnread";
import { ShortcutsDialog, useGlobalShortcuts } from "@/features/shortcuts";
import { BookLaunchOverlay } from "@/features/shelf/BookLaunchOverlay";
import { LiveLibraryView, useRoomPresence } from "@/features/library";
import { ReaderDeskContext } from "@/features/library/deskTransition";
import { useRoomAudio } from "@/features/library/roomAudio";
import { usePersonalMusic } from "@/features/library/usePersonalMusic";
import { useAtmosphere } from "@/features/library/RoomAtmosphere";
import { useContinueReading } from "@/features/shelf/continueReading";
import {
  resolveReadingStatus,
  type ReadingStatusFilter,
} from "@/features/shelf/readingStatus";
import {
  collectShelfTags,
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
import { StudyScope } from "@/features/study/StudyScope";
import { canDeleteSpaceBooks } from "@/features/trash/permissions";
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
const LazyBulkPdfImportDialog = lazy(() =>
  import("@/features/bulkPdfImport/BulkPdfImportDialog").then((m) => ({ default: m.BulkPdfImportDialog })),
);
const LazyStudyPanel = lazy(() =>
  import("@/features/study/StudyPanel").then((m) => ({ default: m.WorkspaceStudyPanel })),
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
const LazyAdminShell = lazy(() =>
  import("@/features/admin/AdminShell").then((m) => ({ default: m.AdminShell })),
);

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Invite = components["schemas"]["Invite"];
type Card = components["schemas"]["Card"];
type Navigation = ReturnType<typeof useShelfRoute>["navigate"];
type PanelNavigation = ReturnType<typeof useShelfRoute>["navigateToPanel"];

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

const CommunityPanel=lazy(()=>import("./features/spaces/CommunityPanel").then(m=>({default:m.CommunityPanel})));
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
  const { route, navigate, navigateToPanel, navigateToProfile, navigateToPortfolio, navigateToAdmin } = useShelfRoute();
  const [joinedSpace, setJoinedSpace] = useState<{ space: Space; generation: number }>();
  const [lastSpaceId, setLastSpaceId] = useState<{ generation: number; id: string }>();
  const [portfolioFromProfile, setPortfolioFromProfile] = useState(false);
  const cache = useMemo<ShelfCache>(() => new Map(), [sessionGeneration]);
  const bookDetailCache = useMemo<BookDetailCache>(() => createBookDetailCache(), [sessionGeneration]);

  useEffect(() => () => {
    cache.clear();
    bookDetailCache.clear();
  }, [bookDetailCache, cache]);

  useEffect(() => {
    if (status !== "authenticated" || !profile || isSigningOut) return;
    const stopDrafts = watchReaderDrafts(profile.id);
    const stopDownloads = watchOfflineAccess(profile.id);
    return () => { stopDrafts(); stopDownloads(); };
  }, [status, profile?.id, sessionGeneration, isSigningOut]);

  useEffect(() => onSessionInvalidated(() => {
    if (profile) void forgetReaderDrafts(profile.id);
    cache.clear();
    bookDetailCache.clear();
    pdfUploadManager.abortAll();
  }), [bookDetailCache, cache, profile?.id]);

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

  const publicSlug = /^\/s\/([a-z0-9-]+)\/?$/.exec(location.pathname)?.[1];
  const topLevelTitle = publicSlug
    ? formatDocumentTitle("Public space")
    : route.notFound
    ? formatDocumentTitle("Page Not Found")
    : route.portfolioHandle
      ? formatPortfolioTitle(
          status === "authenticated" && profile?.handle?.toLowerCase() === route.portfolioHandle
            ? profile.display_name
            : `@${route.portfolioHandle}`,
        )
      : route.join
        ? formatDocumentTitle("Join a Space")
        : route.admin
          ? formatDocumentTitle("Platform Admin")
          : APP_TITLE;
  useDocumentTitle(topLevelTitle);

  useEffect(()=>{
    if(status!=="authenticated")return;
    try {
      const slug=sessionStorage.getItem("shelf.pendingPublic");
      sessionStorage.removeItem("shelf.pendingPublic");
      if(slug&&/^[a-z0-9-]+$/.test(slug)&&location.pathname==="/")location.replace("/s/"+slug);
    } catch { /* Storage unavailable */ }
  },[status]);
  if (publicSlug) {
    const preview = <PublicPreview key={publicSlug} slug={publicSlug} onJoined={joined} />;
    return status === "authenticated" && profile
      ? <GraphicsProvider userId={profile.id}>{preview}</GraphicsProvider>
      : preview;
  }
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
          <StandaloneHeader />
          <div className="w-full max-w-md space-y-5 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-md)] sm:p-10">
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
            backLabel={portfolioFromProfile ? "Back to profile" : "Back to my shelf"}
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
  if ((!profile || status !== "authenticated") && route.spaceId !== PUBLIC_SPACE) {
    if (/^\/spaces\/?$/.test(location.pathname) && new URLSearchParams(location.search).get("view")==="public") return <GuestDirectory />;
    return (
      <>
        <OfflineBanner />
        <SignInScreen />
      </>
    );
  }
  if (route.admin && profile) {
    return (
      <ShelfBrandNavigationProvider
        value={{
          href: buildSpaceHref(activeLastSpaceId),
          onNavigateHome: () => navigate(activeLastSpaceId),
        }}
      >
        <OfflineBanner />
        <Suspense fallback={<main className={workspaceLayout}><LoadingState label="Loading admin console..." /></main>}>
          <LazyAdminShell
            profile={profile}
            initialTab={route.adminTab}
            onTabChange={(tab) => navigateToAdmin(tab, true)}
            onBack={() => navigate(activeLastSpaceId)}
            onSignOut={() => {
              cache.clear();
              bookDetailCache.clear();
              pdfUploadManager.abortAll();
              void forgetReaderDrafts(profile.id);
              setJoinedSpace(undefined);
              clearInviteToken();
              navigate(undefined, undefined, true);
              return signOut();
            }}
          />
        </Suspense>
      </ShelfBrandNavigationProvider>
    );
  }
  return (
    <>
      <OfflineBanner />
      {profile?.maintenance_banner ? (
        <div
          role="status"
          className="border-b border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-4 py-2 text-center text-xs font-medium text-[var(--shelf-warning-text)]"
        >
          {profile.maintenance_banner}
        </div>
      ) : null}
      {uploadTray}
      <GraphicsProvider userId={profile?.id}>
        <AuthenticatedShelf
          key={sessionGeneration}
          profile={profile ?? guest}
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
            void forgetReaderDrafts((profile ?? guest).id);
            setJoinedSpace(undefined);
            clearInviteToken();
            navigate(undefined, undefined, true);
            return signOut();
          }}
          onAccountDeleted={() => {
            cache.clear();
            bookDetailCache.clear();
            pdfUploadManager.abortAll();
            void forgetReaderDrafts((profile ?? guest).id);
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
          navigateToAdmin={navigateToAdmin}
          onOpenPortfolio={(handle) => {
            setPortfolioFromProfile(false);
            navigateToPortfolio(handle);
          }}
          onOpenPublicPortfolio={(handle) => {
            setPortfolioFromProfile(true);
            navigateToPortfolio(handle);
          }}
        />
      </GraphicsProvider>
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
  navigateToAdmin,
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
  navigateToAdmin: ReturnType<typeof useShelfRoute>["navigateToAdmin"];
  onOpenPortfolio: (handle: string) => void;
  onOpenPublicPortfolio: (handle: string) => void;
}) {
  const { updateProfileIdentity } = useAuth();
  const { showToast } = useToast();
  const [spaces, setSpaces] = useState<Space[] | undefined>(() => joinedSpace ? [joinedSpace] : undefined);
  const [error, setError] = useState<string>();
  const [panelResetTick, setPanelResetTick] = useState(0);
  const [roomToolbar, setRoomToolbar] = useState<HTMLDivElement | null>(null);
  const [spaceSwitcherSignal, setSpaceSwitcherSignal] = useState(0);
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
    if (profile === guest) { setSpaces([publicSpace(guest)]); return; }
    spacesRequest.current?.abort();
    const controller = new AbortController();
    spacesRequest.current = controller;
    void api.GET("/spaces", { signal: controller.signal }).then(async ({ data, response }) => {
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not load your spaces.");
      const merged = new Map(data.map((space) => [space.id, space]));
      let cursor = response?.headers.get("X-Next-Cursor");
      while (cursor) {
        const page = await api.GET("/spaces", { params: { query: { cursor } }, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!page.data) throw new Error("Could not load your spaces.");
        for (const item of page.data) merged.set(item.id, item);
        cursor = page.response.headers.get("X-Next-Cursor");
      }
      const activeSpaces = new Set(merged.keys());
      void removeDownloads(profile.id, book => !activeSpaces.has(book.spaceId)).catch(() => {});
      for (const [id, local] of localSpaces.current) {
        const remote = merged.get(id);
        if (!remote || isRevisionNewer(local.revision, remote.revision)) {
          merged.set(id, local);
        } else {
          localSpaces.current.delete(id);
        }
      }
      for (const id of unavailableSpaces.current) merged.delete(id);
      setSpaces([...merged.values(), publicSpace(profile)]);
      setError(undefined);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiError ? cause.message : "Could not load your spaces.");
      }
    });
  }, [profile]);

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

  // Refresh counts when returning from a room, including via browser Back.
  const inCatalog = !route.spaceId && !route.profile;
  const wasInCatalog = useRef(inCatalog);
  useEffect(() => {
    if (inCatalog && !wasInCatalog.current) refreshSpaces();
    wasInCatalog.current = inCatalog;
  }, [inCatalog, refreshSpaces]);

  const [publicName, setPublicName] = useState<string>();
  useEffect(() => {
    if (route.spaceId !== PUBLIC_SPACE) return;
    void publicCatalog().then(data => setPublicName(data.name)).catch(() => {});
  }, [route.spaceId]);
  const visibleSpaces = useMemo(() => spaces?.map(item =>
    item.id === PUBLIC_SPACE && publicName ? { ...item, name: publicName + " · Public" } : item
  ), [spaces, publicName]);

  const activeSpaceId = route.spaceId ?? (route.profile ? lastSpaceId : undefined);
  const space = activeSpaceId
    ? visibleSpaces?.find((item) => item.id === activeSpaceId) ?? (route.profile ? spaces?.[0] : undefined)
    : route.profile ? spaces?.[0] : undefined;
  const showWelcome = !route.profile && spaces?.every(item=>item.id===PUBLIC_SPACE) === true && !error && !route.spaceId;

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
    void removeDownloads(profile.id, book => book.spaceId === id).catch(() => {});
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
    const next = spaces?.find((item) => item.id !== id && item.id !== PUBLIC_SPACE);
    removeSpace(id);
    showToast("Space deleted");
    navigate(next?.id, undefined, true);
  }

  const handleNavigateHome = useCallback(() => {
    setPanelResetTick((tick) => tick + 1);
    navigate(undefined);
  }, [navigate]);

  return (
    <ShelfBrandNavigationProvider
      value={{
        href: buildSpaceHref(),
        onNavigateHome: handleNavigateHome,
      }}
    >
      <SpaceSwitcher
        toolbarRef={setRoomToolbar}
        spaces={visibleSpaces ?? []}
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
        onOpenProfile={profile === guest ? undefined : () => navigateToProfile()}
        onOpenAdmin={profile.is_platform_admin === true ? () => navigateToAdmin() : undefined}
        profileActive={route.profile}
        onSignOut={profile === guest ? async () => navigate(undefined) : onSignOut}
        isSigningOut={isSigningOut}
        catalog={inCatalog && !!spaces && !error}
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
          roomToolbar={roomToolbar}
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
  roomToolbar: HTMLDivElement | null;
  space: Space;
  profile: Profile;
  cache: ShelfCache;
  bookDetailCache: BookDetailCache;
  panelResetTick: number;
  routePanel: RoutePanel | null;
  onSelectPanel: (panel: RoutePanel | null, fromShelf?: boolean, replace?: boolean) => void;
  selectedBookId: string | null;
  onSelectBook: (id: string | null, fromShelf?: boolean, replace?: boolean) => void;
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
  roomToolbar,
  space, profile, cache, bookDetailCache, panelResetTick, routePanel, onSelectPanel, selectedBookId, onSelectBook,
  sort, onSortChange,
  sound, reducedMotion, onToggleSound, onBookOpenSound, onBookCloseSound,
  onSpaceSaved, onRefreshSpaces, onMembershipChanged, onOpenPortfolio, onOpenSpaceSwitcher, onDeleted, onLeft, onUnavailable,
}: SpaceWorkspaceProps) {
  const { showToast } = useToast();
  const { snapshot, error, unavailable, invalidate, removeBook } = useShelfPolling(space.id, cache);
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
  const canDeleteBooks = canDeleteSpaceBooks(membership);
  const trashCount = useTrashCount(space.id, canDeleteBooks);
  const activityUnread = useActivityUnread(space.id, snapshot?.revision ?? space.revision);
  const { collections, setCollections } = useCollections(space.id, snapshot?.revision ?? space.revision);
  const [collectionFilter, setCollectionFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ReadingStatusFilter>("all");
  const [readerFilter, setReaderFilter] = useState<ReaderFilter>("all");
  const [noChaptersOnly, setNoChaptersOnly] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [loadedBookTitle, setLoadedBookTitle] = useState<{ bookId: string; title: string } | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<Card>();
  const [launchOrigin, setLaunchOrigin] = useState<BookLaunchOrigin | null>(null);
  const [resumeTarget, setResumeTarget] = useState<{ bookId: string; chapterId: string | null } | null>(null);
  const clearLaunchOrigin = useCallback(() => setLaunchOrigin(null), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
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
    userId: profile.id,
    enabled: !lostAccess && space.id !== PUBLIC_SPACE,
    onUnauthorizedSpace: () => {
      invalidate();
      void directory.refresh();
    },
  });
  const hasSlot = space.id !== PUBLIC_SPACE && (space.community || (space.max_members ?? 36) > 36
    ? presence.voiceLeaseValid && presence.roster.some(p => p.user_id === profile.id && p.slot != null)
    : membership.room_slot != null);
  const audio = useRoomAudio(presence, profile.id, space.id, !lostAccess && !!hasSlot, !!space.community,membership.permissions);
  const music = usePersonalMusic(profile.id, audio.silent);
  const atmosphere = useAtmosphere(profile.id, audio.silent, Boolean(audio.voiceId));
  const canJoinVoice = presence.status === "live" && !!hasSlot;
  const [findOpenSignal, setFindOpenSignal] = useState(0);
  const [shelfTarget, setShelfTarget] = useState<import("@/features/library/layout").ShelfTarget>();
  const [placedBookId, setPlacedBookId] = useState<string>();
  const [roomUnavailable, setRoomUnavailable] = useState(false);
  const [lastClosedBookId, setLastClosedBookId] = useState<string | null>(null);
  const [returnToShelfBookId, setReturnToShelfBookId] = useState<string | null>(null);
  const canSeeInvites = flags.can_invite || membership.is_owner;
  const canExportCatalog = membership.is_owner || flags.can_edit_books;
  const canTransferCatalog = canExportCatalog || flags.can_add_books;

  useEffect(() => {
    setRoomUnavailable(false);
  }, [space.id]);

  const inLibraryDesk = Boolean(selectedBookId && !roomUnavailable);
  const [readerTarget, setReaderTarget] = useState<string | null>(null);
  const openingReader = !!readerTarget && readerTarget === selectedBookId;
  const finishSwitch = useCallback(() => setReaderTarget(null), []);
  useEffect(() => {
    if (readerTarget && readerTarget !== selectedBookId) setReaderTarget(null);
  }, [readerTarget, selectedBookId]);

  const addOpen = !selectedBookId && routePanel === "add" && flags.can_add_books;
  useEffect(() => {
    if (!addOpen) setShelfTarget(undefined);
  }, [addOpen, space.id]);
  const urlPanel =
    !selectedBookId &&
    routePanel &&
    routePanel !== "add" &&
    (routePanel !== "invites" || canSeeInvites) &&
    (routePanel !== "trash" || canDeleteBooks)
      ? routePanel
      : undefined;
  const panel = urlPanel;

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
    setRestoreCandidate(undefined);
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
      JSON.stringify(current.permissions) !== JSON.stringify(prev.permissions) ||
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
      ((routePanel === "add" || routePanel === "bulk-pdfs") && !flags.can_add_books) ||
      (routePanel === "invites" && !canSeeInvites) ||
      (routePanel === "trash" && !canDeleteBooks) ||
      (routePanel === "transfer" && !canTransferCatalog) ||
      ((routePanel === "rename" || routePanel === "delete-space") && !membership.is_owner)
    ) {
      openedPanelFromShelfRef.current = false;
      onSelectPanel(null, false, true);
    }
  }, [
    canDeleteBooks,
    canSeeInvites,
    canTransferCatalog,
    flags.can_add_books,
    membership.is_owner,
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
    setLastClosedBookId(wasDeleted || !roomUnavailable ? null : previous);
    closeSoundRef.current();
    // Deep links and deleted books have no opener.
    requestAnimationFrame(() => {
      if (shelfScroll.current !== window.scrollY) window.scrollTo(0, shelfScroll.current);
      if (document.activeElement !== document.body) return;
      const trigger = shelfTrigger.current;
      if (!wasDeleted && trigger?.isConnected) trigger.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  }, [selectedBookId, roomUnavailable]);

  const openRoutePanel = useCallback(
    (nextPanel: RoutePanel, replace = false) => {
      if (!replace) openedPanelFromShelfRef.current = true;
      onSelectPanel(nextPanel, !replace, replace);
    },
    [onSelectPanel],
  );

  function closePanel(replace = false) {
    setRestoreCandidate(undefined);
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

  const handleBookRemoved = useCallback(
    (bookId: string) => {
      removeBook(bookId);
      bookDetailCache.invalidateBook(space.id, bookId);
      invalidate();
      void trashCount.refresh();
    },
    [bookDetailCache, invalidate, removeBook, space.id, trashCount.refresh],
  );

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

  const hasFilters = hasActiveShelfFilters({
    query,
    statusFilter,
    readerFilter,
    noChaptersOnly,
    tagFilter,
    collectionBookIds,
  });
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
    browsing: browsing && !shortcutsOpen,
    onFocusSearch: () => setFindOpenSignal(n => n + 1),
    onToggleHelp: () => setShortcutsOpen((open) => !open),
  });

  if (lostAccess) return <main className={workspaceLayout}><ErrorBanner message="This space is unavailable." /></main>;

  if (presence.roomFull) return <main className="mx-auto grid max-w-lg gap-4 px-6 py-16 text-ink">
    <h1 className="font-serif text-3xl">{space.name} is full right now</h1>
    <p>All 36 seats are taken. You’re a member and we’ll keep checking for a free spot.</p>
    <div className="flex gap-3"><Button onClick={presence.retry}>Check again</Button><a className="self-center text-accent" href={space.community?.public ? "/spaces?view=public" : "/spaces"}>Back to spaces</a></div></main>;
  const totalMembersCount = Math.max(memberList.length, space.member_count ?? memberList.length);
  const maxMembers = space.max_members ?? 36;
  const fullPageBookDetail = Boolean(selectedBookId && !inLibraryDesk);

  const selectedBookNode = selectedBookId ? (
    <ReaderDeskContext.Provider value={{
      audio,
      music,
      ambience: { playing: atmosphere.playing, toggle: () => void atmosphere.toggle() },
      canJoin: canJoinVoice, userId: profile.id, roster: presence.roster,
      members: membersById, books: snapshot?.books ?? [], opening: openingReader, finishSwitch,
      switchBook: id => {
        if (id === selectedBookId || !snapshot?.books.some(book => book.id === id)) return;
        setReaderTarget(id);
        selectBook(id, undefined, true);
      },
    }}>
      {openingReader && createPortal(
        <div role="status" className="fixed inset-0 z-[var(--z-reader)] grid place-items-center bg-[#241e14] px-6 text-center font-serif text-[#f5efe6]">
          <div>
            <p className="mb-2 font-sans text-xs text-[#dcd1bc]">Opening book…</p>
            <p className="text-xl" dir="auto">{snapshotBookTitle}</p>
          </div>
        </div>, document.body,
      )}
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
          canDeleteBooks={canDeleteBooks}
          shelfRevision={snapshot?.revision}
          bookDetailCache={bookDetailCache}
          onBookTitleLoaded={(loadedId, title) => setLoadedBookTitle({ bookId: loadedId, title })}
          onClose={closeBook}
          onTrashed={handleBookRemoved}
          onPurged={(_result, purgedId) => handleBookRemoved(purgedId)}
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
          onPdfReadingChange={active => {
            presence.setPdfReadingActive(active);
            if (active && openingReader) finishSwitch();
          }}
          manualReading={presence.manualReading}
          onStartManualReading={presence.startManualReading}
          onStopManualReading={presence.stopManualReading}
        />
      </Suspense>
    </ReaderDeskContext.Provider>
  ) : null;

  return (
    <StudyScope
      key={profile.id}
      spaceId={space.id}
      userId={profile.id}
      books={snapshot?.books ?? []}
      studying={presence.roster.filter(entry => entry.user_id !== profile.id && (entry.state === "reading" || entry.pose?.study)).length}
      openBook={id => selectBook(id, undefined, Boolean(selectedBookId))}
    >
    <main className={fullPageBookDetail ? readingDeskLayout : "flex flex-1 min-h-0 w-full flex-col"}>
      {error && (
        <div className={!fullPageBookDetail ? "mx-auto w-full max-w-[1760px] shrink-0 px-4 pt-3" : undefined}>
          <ErrorBanner className={fullPageBookDetail ? "my-3" : "mb-4"} message={error} onRetry={invalidate} />
        </div>
      )}
      {addOpen && !selectedBookId && flags.can_add_books && (
        <Suspense fallback={null}>
          <LazyAddBookDialog
            currentUserId={profile.id}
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
            onRestoreDeleted={canDeleteBooks ? (_id, candidate) => {
              setRestoreCandidate(candidate);
              openRoutePanel("trash", true);
            } : undefined}
            onOpenBulkPdfImport={flags.can_add_books ? () => openRoutePanel("bulk-pdfs", true) : undefined}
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
        <BookDetailEntrance key={selectedBookId} reducedMotion={reducedMotion || !!launchOrigin}>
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
        returnFocusRef={heading}
      />
      {!selectedBookId && panel === "collections" && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={heading} title="Collections" size="md">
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
        <Dialog open onClose={() => closePanel()} returnFocusRef={heading} title="Activity" size="md">
          <Suspense fallback={<LoadingState compact label="Loading activity..." />}>
            <LazyActivityPanel
              spaceId={space.id}
              onSeen={(latestId) => activityUnread.markSeen(latestId)}
              onSelectBook={(bookId) => {
                selectBook(bookId, undefined, true);
              }}
            />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && (panel === "study-timer" || panel === "study-leaderboard") && (
        <Dialog
          open
          onClose={() => closePanel()}
          returnFocusRef={heading}
          title="Study"
          description="Log private focus sessions and optionally share this space's total time."
          size="md"
        >
          <Suspense fallback={<LoadingState compact label="Loading study timer..." />}>
            <LazyStudyPanel initialTab={panel === "study-leaderboard" ? "leaderboard" : "timer"} />
          </Suspense>
        </Dialog>
      )}
      {!selectedBookId && panel === "rename" && membership.is_owner && (
        <RenameSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          returnFocusRef={heading} onClose={() => closePanel()} onSaved={(saved) => {
          onSpaceSaved(saved);
          showToast(`Renamed space to "${saved.name}"`);
          invalidate();
        }} />
      )}
      {!selectedBookId && panel === "delete-space" && membership.is_owner && (
        <DeleteSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision}
          memberCount={memberList.length} returnFocusRef={heading}
          onClose={() => closePanel()} onSpaceUpdated={onSpaceSaved}
          onDeleted={() => onDeleted(space.id)} />
      )}
      {!selectedBookId && panel === "members" && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={heading} title="Space members" size="lg">
          <Suspense fallback={null}><CommunityPanel space={space} members={memberList} revision={snapshot?.revision??space.revision}
            save={onSpaceSaved} refresh={()=>{invalidate();void directory.refresh();onRefreshSpaces()}}/></Suspense>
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
        <Dialog open onClose={() => closePanel()} returnFocusRef={heading} title="Space invites" size="lg">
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
            returnFocusRef={heading}
            onClose={() => closePanel()}
            onImported={() => {
              invalidate();
            }}
            onOpenBulkPdfImport={flags.can_add_books ? () => openRoutePanel("bulk-pdfs", true) : undefined}
          />
        </Suspense>
      )}
      {!selectedBookId && panel === "bulk-pdfs" && flags.can_add_books && (
        <Suspense fallback={null}>
          <LazyBulkPdfImportDialog
            open
            books={snapshot?.books}
            spaceId={space.id}
            spaceName={space.name}
            currentUserId={profile.id}
            canAddBooks={flags.can_add_books}
            canEditBooks={flags.can_edit_books}
            canDeleteBooks={canDeleteBooks}
            canTrackProgress={flags.can_track_progress}
            returnFocusRef={heading}
            onClose={() => closePanel()}
            onImported={() => {
              invalidate();
              void trashCount.refresh();
            }}
            onOpenTrash={canDeleteBooks ? () => openRoutePanel("trash", true) : undefined}
          />
        </Suspense>
      )}
      {!selectedBookId && panel === "trash" && canDeleteBooks && (
        <Dialog open onClose={() => closePanel()} returnFocusRef={heading} title="Deleted books" size="lg">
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
        className={!fullPageBookDetail ? "flex flex-1 min-h-0 w-full flex-col" : undefined}
      >
        <LiveLibraryView
          roomToolbar={roomToolbar}
          voiceOnly={fullPageBookDetail}
          audio={audio}
          music={music}
          atmosphere={atmosphere}
          canJoinVoice={canJoinVoice}
          readingBookId={inLibraryDesk ? selectedBookId : null}
          onStandUp={() => closeBook(false)}
          readingPanel={inLibraryDesk ? selectedBookNode : null}
          panelResetTick={panelResetTick}
          onRoomUnavailableChange={setRoomUnavailable}
          space={space}
          currentUserId={profile.id}
          allBooks={snapshot?.books}
          shelfRevision={snapshot?.revision}
          shelfEditor={snapshot && flags.can_edit_books ? {
            revision: snapshot.revision, refresh: invalidate,
          } : undefined}
          filteredBooks={books}
          members={memberList}
          membersById={membersById}
          presence={openingReader ? { ...presence, pdfReading: true } : presence}
          browsing={browsing && !shortcutsOpen}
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
          canDeleteBooks={canDeleteBooks}
          isOwner={membership.is_owner}
          onBookTrashed={handleBookRemoved}
          onBookPurged={(_result, purgedId) => handleBookRemoved(purgedId)}
          trashCount={trashCount.count ?? 0}
          hasActivityUnread={activityUnread.hasUnread}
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
            openRoutePanel("activity");
          }}
          onOpenStudy={() => openRoutePanel("study-timer")}
          onOpenCollections={() => openRoutePanel("collections")}
          onOpenTransfer={() => openRoutePanel("transfer")}
          onOpenBulkPdfImport={flags.can_add_books ? () => openRoutePanel("bulk-pdfs") : undefined}
          onOpenRename={() => openRoutePanel("rename")}
          onOpenDeleteSpace={() => openRoutePanel("delete-space")}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenSpaceSwitcher={onOpenSpaceSwitcher}
          onOpenPortfolio={onOpenPortfolio}
          findOpenSignal={findOpenSignal}
          lastClosedBookId={lastClosedBookId}
          onRestoreHandled={() => setLastClosedBookId(null)}
          returnToShelfBookId={returnToShelfBookId}
          onReturnToShelfHandled={() => setReturnToShelfBookId(null)}
        />
      </div>
    </main>
    </StudyScope>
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

  // Finishing a cover flight must not start a second entrance.
  const skipEntrance = useRef(reducedMotion).current;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || skipEntrance || reducedMotion) return;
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
  }, [reducedMotion, skipEntrance]);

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
          <Input ref={input} value={name} required dir="auto" maxLength={SPACE_NAME_MAX_LENGTH} readOnly={saving}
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
