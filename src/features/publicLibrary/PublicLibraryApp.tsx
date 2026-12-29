import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { components } from "@/api/generated/schema";
import {
  LiveLibraryView,
  type PublicLibraryGuestConfig,
} from "@/features/library/LiveLibraryView";
import {
  loadRoomManifest,
  type RoomManifest,
} from "@/features/library/manifest";
import type { RoomPresenceValue } from "@/features/library/useRoomPresence";
import type { useRoomAudio } from "@/features/library/roomAudio";
import type { WalkSpawnPose } from "@/features/library/sceneController";
import { prefersReducedMotion } from "@/lib/audio";
import { Button, ErrorBanner, LoadingState, useToast } from "@/ui";
import {
  buildPublicLibraryPlan,
  loadPublicCatalog,
  type PublicEdition,
} from "./publicCatalog";
import { PublicBookReader } from "./PublicBookReader";
import "./publicLibrary.css";

type Space = components["schemas"]["Space"];
type Member = components["schemas"]["Member"];

const GUEST_USER_ID = "guest-visitor";
const GUEST_SPACE_ID = "public-midnight-shelf";

const GUEST_SPACE: Space = {
  id: GUEST_SPACE_ID,
  name: "The Public Library",
  revision: "0",
  book_count: 0,
  member_count: 1,
  max_members: 36,
  my_membership: {
    profile: {
      id: GUEST_USER_ID,
      display_name: "Visitor",
      avatar_url: null,
      handle: null,
      portfolio_public: false,
    },
    is_owner: false,
    flags: {
      can_add_books: false,
      can_edit_books: false,
      can_delete_books: false,
      can_invite: false,
      can_track_progress: false,
    },
    version: "1",
    // Purely client-side local physics slot so the visitor can walk the room;
    // zero network requests or authenticated multiplayer seats are ever used.
    room_slot: 0,
    joined_at: "2026-01-01T00:00:00Z",
  },
};

const GUEST_MEMBERS: Member[] = [GUEST_SPACE.my_membership];
const GUEST_MEMBERS_BY_ID: Readonly<Record<string, Member>> = {
  [GUEST_USER_ID]: GUEST_SPACE.my_membership,
};

const NOOP = () => {};
const NOOP_ASYNC_FALSE = () => Promise.resolve(false);

const GUEST_PRESENCE: RoomPresenceValue = {
  roster: [],
  handoffs: [],
  onlineCount: 0,
  status: "unavailable",
  voiceLeaseValid: false,
  hasPose: false,
  myState: "browsing",
  manualReading: false,
  pdfReading: false,
  serverTime: null,
  startManualReading: NOOP,
  stopManualReading: NOOP,
  setPdfReadingActive: NOOP,
  command: NOOP_ASYNC_FALSE,
  share: NOOP,
  updatePose: NOOP,
  sendMessage: NOOP_ASYNC_FALSE,
  setTyping: NOOP,
  sendEmote: NOOP_ASYNC_FALSE,
  blockTargetedEmotes: true,
  setBlockTargetedEmotes: NOOP,
  retry: NOOP,
};

const GUEST_AUDIO = {
  cameraTracks: new Map(),
  camera: false,
  cameraPending: false,
  cameraError: "",
  toggleCamera: NOOP,
  join: NOOP,
  leave: NOOP,
  setSilent: NOOP,
  selectInput: NOOP,
  near: false,
  dial: false,
  setDial: NOOP,
  locate: NOOP,
  unlock: NOOP,
  muted: new Set<string>(),
  transportId: undefined,
  mic: false,
  pending: false,
  connected: 0,
  enabled: false,
  error: "",
  joined: false,
  silent: true,
  volume: 0,
  voices: 0,
  levels: new Map<string, number>(),
  station: "off",
  playing: false,
  hosting: false,
  loop: null,
  input: "auto",
  inputs: [],
  toggleMic: NOOP_ASYNC_FALSE,
  toggleUser: NOOP,
  toggleSilent: NOOP,
  toggleJoined: NOOP,
  setVolume: NOOP,
  setVoices: NOOP,
  setUserLevel: NOOP,
  setInput: NOOP,
  tune: NOOP_ASYNC_FALSE,
  playLoop: NOOP_ASYNC_FALSE,
  refreshInputs: NOOP,
} as unknown as ReturnType<typeof useRoomAudio>;

/**
 * Curated opening vantage point in the main North Stacks aisle:
 * standing on the clear runner facing slightly northwest across Bays 1-4
 * so book covers, shelf-edge category labels, walnut piers, and the room depth
 * are immediately visible without any login or modal overlay.
 */
export const PUBLIC_INITIAL_WALK_SPAWN: WalkSpawnPose = {
  x: 5.45,
  z: 1.72,
  yaw: Math.atan2(4.45 - 5.45, 0.0 - 1.72),
  pitch: -0.13,
  upper: false,
};

export function PublicLibraryApp({
  ids,
  name,
}: {
  ids: string[];
  name: string;
}) {
  const { showToast } = useToast();
  const [manifest, setManifest] = useState<RoomManifest | null>(null);
  const [editions, setEditions] = useState<PublicEdition[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [query, setQuery] = useState("");
  const [selectedSubject, setSelectedSubject] = useState("");
  const [activeEditionId, setActiveEditionId] = useState<string | null>(null);
  const [findOpenSignal, setFindOpenSignal] = useState(0);
  const [linkCopied, setLinkCopied] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    Promise.all([
      loadRoomManifest(controller.signal),
      loadPublicCatalog(controller.signal),
    ])
      .then(([loadedManifest, loadedEditions]) => {
        if (controller.signal.aborted) return;
        setManifest(loadedManifest);
        setEditions(loadedEditions.filter((e) => ids.includes(e.id)));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Public library unavailable. Refresh to try again.",
        );
      });
    return () => controller.abort();
  }, [reloadTick, ids]);

  // Global `/` and Cmd/Ctrl+K shortcut opens the accessible Find drawer.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (activeEditionId) return;
      const target = event.target as HTMLElement | null;
      const editable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);
      if (
        (!editable &&
          event.key === "/" &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey) ||
        ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")
      ) {
        event.preventDefault();
        setFindOpenSignal((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeEditionId]);

  const plan = useMemo(() => {
    if (!manifest || !editions) return null;
    return buildPublicLibraryPlan(editions, manifest);
  }, [editions, manifest]);

  const space = useMemo<Space>(
    () => ({
      ...GUEST_SPACE,
      name,
      book_count: plan?.cards.length ?? 0,
    }),
    [plan?.cards.length, name],
  );

  const hasFilters = Boolean(query.trim() || selectedSubject);

  const filteredBooks = useMemo(() => {
    if (!plan) return undefined;
    const normalizedQuery = query.trim().toLowerCase();
    return plan.cards.filter((card) => {
      const edition = plan.editionById.get(card.id);
      if (!edition) return false;
      if (selectedSubject && edition.subject !== selectedSubject) return false;
      if (normalizedQuery) {
        const hay =
          `${edition.title} ${edition.author} ${edition.displaySubject}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    });
  }, [plan, query, selectedSubject]);

  const resultSummary = useMemo(() => {
    const total = plan?.cards.length ?? 0;
    const count = filteredBooks?.length ?? total;
    if (!hasFilters) return `${total} verified open editions`;
    return `${count} of ${total} books`;
  }, [filteredBooks?.length, hasFilters, plan?.cards.length]);

  const activeEdition =
    activeEditionId && plan
      ? (plan.editionById.get(activeEditionId) ?? null)
      : null;

  const handleCopyLink = useCallback(() => {
    const shareUrl = window.location.href;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareUrl).then(
        () => {
          setLinkCopied(true);
          showToast("Public library link copied", { tone: "info" });
          window.setTimeout(() => setLinkCopied(false), 2000);
        },
        () => {
          window.prompt("Copy public library link", shareUrl);
        },
      );
    } else {
      window.prompt("Copy public library link", shareUrl);
    }
  }, [showToast]);

  const handleOpenEdition = useCallback((bookId: string) => {
    setActiveEditionId(bookId);
  }, []);

  const handleCloseReader = useCallback(() => {
    setActiveEditionId(null);
  }, []);

  const handleClearFilters = useCallback(() => {
    setQuery("");
    setSelectedSubject("");
  }, []);

  const guestConfig = useMemo<PublicLibraryGuestConfig | undefined>(() => {
    if (!plan) return undefined;
    return {
      faceOutBookIds: plan.faceOutBookIds,
      shelfLabels: plan.shelfLabels,
      subjectAnchors: plan.subjectAnchors,
      bayTitles: plan.bayTitles,
      rowSubjects: plan.rowSubjects,
      selectedSubject,
      onSelectSubject: setSelectedSubject,
      initialWalkSpawn: PUBLIC_INITIAL_WALK_SPAWN,
      onCopyLink: handleCopyLink,
      linkCopied,
      onOpenEdition: handleOpenEdition,
    };
  }, [handleCopyLink, handleOpenEdition, linkCopied, plan, selectedSubject]);

  if (loadError) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-center text-ink">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-md)]">
          <ErrorBanner message={loadError} />
          <div className="flex flex-wrap justify-center gap-3">
            <Button
              variant="primary"
              onClick={() => setReloadTick((t) => t + 1)}
            >
              Try again
            </Button>
            <a
              href="/"
              className="inline-flex min-h-10 items-center rounded-lg border border-line px-4 text-sm text-ink hover:bg-canvas"
            >
              Back to Shelf
            </a>
          </div>
        </div>
      </main>
    );
  }

  if (!plan || !guestConfig) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 text-ink">
        <LoadingState label="Opening the 3D public library…" />
      </main>
    );
  }

  return (
    <div className="public-library-root" data-testid="public-library-root">
      <LiveLibraryView
        guestMode={guestConfig}
        space={space}
        currentUserId={GUEST_USER_ID}
        allBooks={plan.cards}
        filteredBooks={filteredBooks}
        members={GUEST_MEMBERS}
        membersById={GUEST_MEMBERS_BY_ID}
        presence={GUEST_PRESENCE}
        audio={GUEST_AUDIO}
        canJoinVoice={false}
        browsing={!activeEdition}
        headingRef={headingRef}
        searchInputRef={searchInputRef}
        query={query}
        onQueryChange={setQuery}
        statusFilter="all"
        onStatusFilterChange={NOOP}
        readerFilter="all"
        onReaderFilterChange={NOOP}
        noChaptersOnly={false}
        onToggleNoChapters={NOOP}
        collectionFilter="all"
        onCollectionFilterChange={NOOP}
        collections={[]}
        tagFilter="all"
        onTagFilterChange={NOOP}
        availableTags={[]}
        sort="title"
        onSortChange={NOOP}
        hasFilters={hasFilters}
        resultSummary={resultSummary}
        myProgressCounts={{
          all: plan.cards.length,
          inProgress: 0,
          finished: 0,
        }}
        onClearAllFilters={handleClearFilters}
        canAddBooks={false}
        canSeeInvites={false}
        canTransferCatalog={false}
        canExportCatalog={false}
        canDeleteBooks={false}
        isOwner={false}
        trashCount={0}
        hasActivityUnread={false}
        sound={false}
        reducedMotion={reducedMotion}
        continueReading={null}
        onToggleSound={NOOP}
        onSelectBook={(bookId) => handleOpenEdition(bookId)}
        onBookOpenSound={NOOP}
        onOpenAdd={NOOP}
        onOpenMembers={NOOP}
        onOpenInvites={NOOP}
        onOpenTrash={NOOP}
        onOpenActivity={NOOP}
        onOpenStudy={NOOP}
        onOpenCollections={NOOP}
        onOpenTransfer={NOOP}
        onOpenRename={NOOP}
        onOpenDeleteSpace={NOOP}
        onOpenShortcuts={NOOP}
        onOpenSpaceSwitcher={NOOP}
        onOpenPortfolio={NOOP}
        findOpenSignal={findOpenSignal}
        lastClosedBookId={null}
        onRestoreHandled={NOOP}
      />

      {activeEdition && (
        <PublicBookReader edition={activeEdition} onClose={handleCloseReader} />
      )}
    </div>
  );
}
