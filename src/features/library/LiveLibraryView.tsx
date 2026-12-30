import {useAtmosphere} from "./RoomAtmosphere";
import {useOpenBooks} from "../spaces/CommunityFields";
import {buildPublicLibraryPlan} from "../publicLibrary/publicCatalog";
import { createPortal } from "react-dom";
import { PUBLIC_SPACE, PUBLIC_SPACE_HREF } from "@/router/publicSpace";
import type { RoomAction } from "./roomControls";
import { savedActionKey, type ActionKey } from "./actionKey";
import { BookHandoffOverlay } from "./BookHandoffCard";
import { useBookHandoff } from "./useBookHandoff";
import { LibraryGuide } from "./LibraryGuide";
import { DeskBookPicker } from "./ReaderTools";
import { RoomChat } from "./RoomChat";
import { EmotePicker } from "./EmotePicker";
import { formatEmoteAnnouncement, type EmoteEvent } from "./emotes";
import type { RoomPose } from "./navigation";
import type { useRoomAudio } from "./roomAudio";
import { RoomMic, RoomSoundPanel, RadioDial } from "./AudioControls";
import { MusicMiniPlayer, MusicPanel } from "./MusicPanel";
import { usePersonalMusic, type PersonalMusicController } from "./usePersonalMusic";
import { EmptyState, LoadingState } from "@/ui/Feedback";
import { ScanEye, Eye, Link2, Mic, MicOff, Music2, PenTool, Radio, Video } from "lucide-react";
import {
  loadSavedCameraPerspective,
  saveCameraPerspective,
  type CameraPerspective,
} from "./cameraRig";
import { GraphicsSelector, useGraphics } from "./GraphicsPreferences";
import { DeskControls, DeskReadyContext } from "./deskTransition";
import { hasKeyboardOverlay, isEditableTarget } from "@/features/shortcuts/useGlobalShortcuts";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  Bell,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Footprints,
  CircleHelp,
  ArrowUpDown,
  Minus,
  Keyboard,
  Library,
  Mail,
  MapPin,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Timer,
  Trash2,
  UserRound,
  Users,
  Volume2,
  VolumeX,
  X,
  ArrowLeftRight,
} from "lucide-react";
import type { components } from "@/api/generated/schema";
import {
  READING_STATUS_FILTER_OPTIONS,
  READING_STATUS_META,
  resolveReadingStatus,
  type ReadingStatusFilter,
} from "@/features/shelf/readingStatus";
import {
  SHELF_SORT_OPTIONS,
  describeActiveShelfFilters,
  type ReaderFilter,
  type ShelfSort,
} from "@/features/shelf/shelfQuery";
import type { BookLaunchOrigin } from "@/features/shelf/types";
import { ContinueReadingCard } from "@/features/shelf/ContinueReadingCard";
import { NextClubSession } from "@/features/study/NextClubSession";
import { StudyControls, StudyMenuLabel } from "@/features/study/StudyControls";
import {
  BookDeleteMenu,
  MoveBookToTrashDialog,
  PurgeBookDialog,
  type DeleteBookTarget,
  type PurgeBookResult,
} from "@/features/trash/BookDeleteDialogs";
import { Avatar, BookCover, Button, SelectMenu, useToast } from "@/ui";
import { ShelfJump, ShelfLabelDialog, useShelfLabels } from "./ShelfLabels";
import { planShelfLabels } from "./shelfPlan";
import { MoveBookDialog } from "./MoveBookDialog";
import { RoomJoystick } from "./RoomJoystick";
import { buildLibraryCatalogLayout } from "./layout";
import type { LiveLibraryCanvasHandle } from "./LiveLibraryCanvas";
import type { SceneHoverHint, WalkSpawnPose } from "./sceneController";
import {
  ROOM_POSTER_URL,
  loadRoomManifest,
  type InteractiveVolume,
  type RoomManifest,
} from "./manifest";
import type { RoomPresenceValue } from "./useRoomPresence";
import { fetchSpaceWhiteboard } from "./whiteboardApi";
import type { ShelfEdgeLabelSpec, SubjectAnchor } from "@/features/publicLibrary/publicCatalog";
import "./library.css";

const LazyLiveLibraryCanvas = lazy(() => import("./LiveLibraryCanvas"));
const LazyWhiteboardModal = lazy(() => import("./WhiteboardModal"));
const LazyFeedbackDialog = lazy(() =>
  import("@/features/feedback/FeedbackDialog").then((m) => ({ default: m.FeedbackDialog })),
);

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];
type Space = components["schemas"]["Space"];
type Collection = components["schemas"]["Collection"];

export type LibrarySheet = null | "bay" | "find" | "music" | "people" | "more";

export interface PublicLibraryGuestConfig {
  faceOutBookIds: ReadonlySet<string>;
  shelfLabels: readonly ShelfEdgeLabelSpec[];
  subjectAnchors: readonly SubjectAnchor[];
  bayTitles: ReadonlyMap<string, string>;
  rowSubjects: ReadonlyMap<string, string>;
  selectedSubject: string;
  onSelectSubject: (subject: string) => void;
  initialWalkSpawn: WalkSpawnPose;
  onCopyLink: () => void;
  linkCopied: boolean;
  onOpenEdition: (bookId: string) => void;
}

export interface LiveLibraryViewProps {
  guestMode?: PublicLibraryGuestConfig;
  roomToolbar?: HTMLDivElement | null;
  voiceOnly?: boolean;
  audio: ReturnType<typeof useRoomAudio>;
  music?: PersonalMusicController;
  atmosphere?: ReturnType<typeof useAtmosphere>;
  canJoinVoice: boolean;
  readingBookId?: string | null;
  readingPanel?: ReactNode;
  onReadHere?: (id: string | null) => void;
  onStandUp?: () => void;
  panelResetTick?: number;
  onRoomUnavailableChange?: (unavailable: boolean) => void;
  space: Space;
  currentUserId: string;
  allBooks: Card[] | undefined;
  filteredBooks: Card[] | undefined;
  members: Member[];
  membersById: Readonly<Record<string, Member>>;
  presence: RoomPresenceValue;
  browsing: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  // Filters & sorting
  query: string;
  onQueryChange: (q: string) => void;
  statusFilter: ReadingStatusFilter;
  onStatusFilterChange: (next: ReadingStatusFilter) => void;
  readerFilter: ReaderFilter;
  onReaderFilterChange: (next: ReaderFilter) => void;
  noChaptersOnly: boolean;
  onToggleNoChapters: () => void;
  collectionFilter: string;
  onCollectionFilterChange: (next: string) => void;
  collections: Collection[];
  tagFilter: string;
  onTagFilterChange: (next: string) => void;
  availableTags: string[];
  sort: ShelfSort;
  onSortChange: (next: ShelfSort) => void;
  hasFilters: boolean;
  resultSummary: string;
  myProgressCounts: { all: number; inProgress: number; finished: number };
  onClearAllFilters: () => void;
  // Actions & secondary tools
  canAddBooks: boolean;
  shelfRevision?: string;
  shelfEditor?: { revision: string; refresh: () => void };
  canSeeInvites: boolean;
  canTransferCatalog: boolean;
  canExportCatalog: boolean;
  canDeleteBooks: boolean;
  isOwner: boolean;
  onBookTrashed?: (bookId: string) => void;
  onBookPurged?: (result: PurgeBookResult, bookId: string) => void;
  trashCount: number;
  hasActivityUnread: boolean;
  sound: boolean;
  reducedMotion: boolean;
  continueReading: {
    book: Card;
    reader: components["schemas"]["Reader"];
    meta: string;
  } | null;
  onToggleSound: () => void;
  onSelectBook: (
    bookId: string,
    origin?: BookLaunchOrigin,
    replace?: boolean,
    resumeTarget?: { bookId: string; chapterId: string | null } | null,
  ) => void;
  onBookOpenSound: () => void;
  onOpenAdd: (target?: import("./layout").ShelfTarget) => void;
  placedBookId?: string;
  onPlacementShown?: () => void;
  onOpenMembers: () => void;
  onOpenInvites: () => void;
  onOpenTrash: () => void;
  onOpenActivity: () => void;
  onOpenStudy: () => void;
  onOpenCollections: () => void;
  onOpenTransfer: () => void;
  onOpenBulkPdfImport?: () => void;
  onOpenRename: () => void;
  onOpenDeleteSpace: () => void;
  onOpenShortcuts: () => void;
  onOpenFeedback?: () => void;
  onOpenSpaceSwitcher: () => void;
  onOpenPortfolio: (handle: string) => void;
  findOpenSignal: number;
  lastClosedBookId: string | null;
  onRestoreHandled: () => void;
  returnToShelfBookId?: string | null;
  onReturnToShelfHandled?: () => void;
}

function SelectAtDesk({ books, userId, onPick }: {
  books: readonly Card[]; userId: string; onPick(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" variant="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <BookOpen size={14} aria-hidden="true" /> Select a book
    </Button>
    {open && <DeskBookPicker books={books} userId={userId} onDismiss={() => setOpen(false)}
      onPick={id => { setOpen(false); onPick(id); }} />}
  </>;
}

export function LiveLibraryView(props: LiveLibraryViewProps) {
  const {
    space,
    currentUserId,
    allBooks,
    filteredBooks,
    members,
    membersById,
    presence,
    browsing,
    headingRef,
    searchInputRef,
    query,
    onQueryChange,
    statusFilter,
    onStatusFilterChange,
    readerFilter,
    onReaderFilterChange,
    noChaptersOnly,
    onToggleNoChapters,
    collectionFilter,
    onCollectionFilterChange,
    collections,
    tagFilter,
    onTagFilterChange,
    availableTags,
    sort,
    onSortChange,
    hasFilters,
    resultSummary,
    myProgressCounts,
    onClearAllFilters,
    canAddBooks,
    canSeeInvites,
    canTransferCatalog,
    canExportCatalog,
    canDeleteBooks,
    isOwner,
    onBookTrashed,
    onBookPurged,
    trashCount,
    hasActivityUnread,
    sound,
    reducedMotion,
    continueReading,
    onToggleSound,
    onSelectBook,
    onBookOpenSound,
    onOpenAdd,
    onOpenMembers,
    onOpenInvites,
    onOpenTrash,
    onOpenActivity,
    onOpenStudy,
    onOpenCollections,
    onOpenTransfer,
    onOpenBulkPdfImport,
    onOpenRename,
    onOpenDeleteSpace,
    onOpenShortcuts,
    onOpenFeedback,
    onOpenSpaceSwitcher,
    onOpenPortfolio,
    findOpenSignal,
    lastClosedBookId,
    onRestoreHandled,
  } = props;

  const { readingBookId, onReadHere, onStandUp, panelResetTick, onRoomUnavailableChange } = props;
  const guest = props.guestMode;
  const isGuest = Boolean(guest);
  const [heldBook, setHeldBook] = useState<{ id: string; resume: { bookId: string; chapterId: string | null } | null }>();
  const { audio, canJoinVoice } = props;
  const localMood = useAtmosphere(currentUserId, audio.silent, Boolean(audio.voiceId), !props.atmosphere);
  const localMusic = usePersonalMusic(currentUserId, audio.silent, !props.music);
  const mood = props.atmosphere ?? localMood;
  const music = props.music ?? localMusic;
  const { showToast } = useToast();
  const seenOnlineRef = useRef<{ spaceId: string; initialized: boolean; ids: Set<string> }>({
    spaceId: space.id,
    initialized: false,
    ids: new Set(),
  });
  const [looking, setLooking] = useState(false);
  const [whiteboardOpen, setWhiteboardOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const boardRevisionRef = useRef<string | undefined>(undefined);
  const canDeleteWhiteboardAny = Boolean(
    !isGuest && (
      isOwner ||
      membersById[currentUserId]?.flags.can_edit_books ||
      space.my_membership?.flags.can_edit_books
    ),
  );
  const [study,setStudy] = useState("");
  const [draftStudy,setDraftStudy] = useState("");
  const guideKey = (space.id === PUBLIC_SPACE ? "shelf.guide.solo." : "shelf.guide.v2.") + currentUserId;
  const [guide, setGuide] = useState(() => {
    if (isGuest) return false;
    try { return !localStorage.getItem(guideKey); } catch { return true; }
  });
  const [footsteps, setFootsteps] = useState(() => {
    try { return localStorage.getItem("shelf.steps") !== "off"; } catch { return true; }
  });
  const [upstairs, setUpstairs] = useState(false);
  const [action, setAction] = useState<RoomAction | null>(null);
  const [actionKey, setActionKey] = useState<ActionKey>(savedActionKey);
  const [cameraPerspective, setCameraPerspective] = useState<CameraPerspective>(loadSavedCameraPerspective);
  const graphics = useGraphics();
  const [safeMode, setSafeMode] = useState(false);
  const graphicsTier = safeMode ? "low" : graphics.tier;
  const toggleCameraPerspective = useCallback(() => {
    setCameraPerspective((cur) => {
      const next: CameraPerspective = cur === "third-person" ? "first-person" : "third-person";
      saveCameraPerspective(next);
      return next;
    });
  }, []);
  const [localPose, setLocalPose] = useState<RoomPose | undefined>(undefined);
  const [emoteAnnouncement, setEmoteAnnouncement] = useState<string | null>(null);
  const handleEmotePlayed = useCallback((actorId: string, emote: EmoteEvent) => {
    const actorName = actorId === currentUserId
      ? "You"
      : membersById[actorId]?.profile.display_name ?? "A reader";
    const targetName = emote.target_user_id
      ? emote.target_user_id === currentUserId
        ? "you"
        : membersById[emote.target_user_id]?.profile.display_name ?? "a friend"
      : undefined;
    setEmoteAnnouncement(formatEmoteAnnouncement(actorName, emote, targetName));
  }, [currentUserId, membersById]);
  const [moved, setMoved] = useState(false);
  const startPosition = useRef<{x: number; z: number} | null>(null);
  const [walking, setWalking] = useState(isGuest);
  const rights=membersById[currentUserId]?.permissions??space.my_membership.permissions;
  const mySlot = space.community || (space.max_members ?? 36) > 36 ? presence.roster.find(p=>p.user_id===currentUserId)?.slot??null : membersById[currentUserId]?.room_slot ?? space.my_membership?.room_slot ?? null;
  const player = useMemo(() => ({
    id: currentUserId,
    slot: mySlot,
    reading: Boolean(readingBookId) || presence.myState === "reading",
    firstPerson: Boolean(readingBookId),
    looking: looking && !presence.pdfReading,
    carrying: Boolean(heldBook),
    pdfReading: presence.pdfReading,
    serverTime: presence.serverTime,
  }), [looking,currentUserId, mySlot, presence.myState, presence.pdfReading, presence.serverTime, readingBookId, heldBook]);

  useEffect(() => {
    setWhiteboardOpen(false);
    boardRevisionRef.current = undefined;
    setLocalPose(undefined);
    setEmoteAnnouncement(null);
    seenOnlineRef.current = { spaceId: space.id, initialized: false, ids: new Set() };
  }, [space.id]);

  // Notify when another member joins the live room (skipping the initial snapshot).
  useEffect(() => {
    if (presence.status !== "live") return;
    if (seenOnlineRef.current.spaceId !== space.id) {
      seenOnlineRef.current = { spaceId: space.id, initialized: false, ids: new Set() };
    }
    const nextIds = new Set(presence.roster.map((entry) => entry.user_id));
    if (!seenOnlineRef.current.initialized) {
      seenOnlineRef.current.initialized = true;
      seenOnlineRef.current.ids = nextIds;
      return;
    }
    for (const entry of presence.roster) {
      if (entry.user_id === currentUserId) continue;
      if (!seenOnlineRef.current.ids.has(entry.user_id)) {
        const name = membersById[entry.user_id]?.profile.display_name ?? "A member";
        showToast(`${name} joined the library`, { tone: "info" });
      }
    }
    seenOnlineRef.current.ids = nextIds;
  }, [currentUserId, membersById, presence.roster, presence.status, showToast, space.id]);

  const leaveDesk = useCallback(() => {
    presence.stopManualReading();
    setFocusedBayId(null);
    setFocusedBookId(null);
    if (onStandUp) onStandUp();
    else onReadHere?.(null);
  }, [onReadHere, onStandUp, presence.stopManualReading]);

  const prevReadingBookRef = useRef<string | null | undefined>(readingBookId);
  useEffect(() => {
    const prev = prevReadingBookRef.current;
    prevReadingBookRef.current = readingBookId;
    if (!readingBookId) {
      if (prev) {
        presence.stopManualReading();
        setFocusedBayId(null);
        setFocusedBookId(null);
      }
      return;
    }
    setActiveSheet(null);
    setHoveredBookId(null);
    if (prev && prev !== readingBookId) {
      setHeldBook(held => held ? { id: readingBookId, resume: null } : held);
      setFocusedBookId(readingBookId);
    }
    presence.startManualReading();
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat ||
          isEditableTarget(event.target) || hasKeyboardOverlay()) return;
      event.preventDefault();
      leaveDesk();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [readingBookId, leaveDesk, presence.startManualReading, presence.stopManualReading]);

  useEffect(() => {
    if (!panelResetTick) return;
    setLocalSeat(undefined);
    setActiveSheet(null);
    setSelectedReaderId(null);
    setHoveredBookId(null);
    setFocusedBayId(null);
    setFocusedBookId(null);
    canvasRef.current?.walkAround();
  }, [panelResetTick]);

  const canvasRef = useRef<LiveLibraryCanvasHandle>(null);
  const steer = useCallback((x: number, z: number) => canvasRef.current?.setStick(x, z), []);
  const sheetRef = useRef<HTMLElement>(null);

  const [manifest, setManifest] = useState<RoomManifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const [section, setSection] = useState(0);
  const [focusedBayId, setFocusedBayId] = useState<string | null>(null);
  const [selectedRowId, setSelectedRowId] = useState<string>();
  const [focusedBookId, setFocusedBookId] = useState<string | null>(null);
  const [hoveredBookId, setHoveredBookId] = useState<string | null>(null);
  const [hoverHint, setHoverHint] = useState<SceneHoverHint | null>(null);
  const [activeSheet, setActiveSheet] = useState<LibrarySheet>(null);
  const [selectedReaderId, setSelectedReaderId] = useState<string | null>(null);
  const [localSeat, setLocalSeat] = useState<number | undefined>(undefined);
  const publicBook = readingBookId || heldBook?.id;
  useEffect(() => {
    presence.share?.({ book_id: publicBook, study: !publicBook && localSeat!=null ? study || undefined : undefined,
      voice: audio.transportId, mic: audio.mic || undefined, camera: audio.camera || undefined });
  },[publicBook,localSeat,study,audio.transportId,audio.mic,audio.camera,presence.share,space.id]);
  useEffect(() => {
    setLooking(false);
    setStudy(""); setDraftStudy("");
  },[localSeat,readingBookId,space.id]);
  useEffect(() => {
    if (!audio.dial) return;
    const close = (e: KeyboardEvent) => { if (e.key==="Escape") audio.setDial(false); };
    window.addEventListener("keydown",close);
    return () => window.removeEventListener("keydown",close);
  },[audio.dial,audio.setDial]);
  const [deskReady, setDeskReady] = useState<boolean | import("./deskTransition").DeskSurface>(false);
  useEffect(() => {
    if (!presence.pdfReading) {
      setDeskReady(false);
      return;
    }
    // A lost WebGL context must never prevent access to the PDF.
    const fallback = window.setTimeout(() => setDeskReady(current => current || true), 3000);
    return () => window.clearTimeout(fallback);
  }, [presence.pdfReading]);
  const [debugVisible, setDebugVisible] = useState(() => {
    if (!import.meta.env.DEV || typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("debug3d") === "1";
  });
  const [sheetWidthPx, setSheetWidthPx] = useState(0);
  const [sheetHeightPx, setSheetHeightPx] = useState(0);

  // Load manifest once on mount (or retry)
  useEffect(() => {
    const controller = new AbortController();
    setManifestError(null);
    loadRoomManifest(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setManifest(loaded);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setManifestError(err instanceof Error ? err.message : "Could not load 3D library layout.");
        }
      });
    return () => controller.abort();
  }, [retryKey]);

  // Open Find sheet when keyboard shortcut `/` or `Cmd+K` fires
  useEffect(() => {
    if (findOpenSignal === 0) return;
    setActiveSheet("find");
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, [findOpenSignal, searchInputRef]);

  // Measure mobile bottom sheet height so the 3D camera reframes the active bay above the sheet
  useEffect(() => {
    if (!activeSheet || typeof window === "undefined") {
      setSheetWidthPx(0);
      setSheetHeightPx(0);
      return;
    }
    const el = sheetRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const bottom = rect.width >= window.innerWidth * .9;
      setSheetWidthPx(bottom ? 0 : rect.width);
      setSheetHeightPx(bottom ? rect.height : 0);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeSheet]);

  useEffect(() => {
    setLocalSeat(undefined);
    setHeldBook(undefined);
    setWalking(isGuest);
  }, [isGuest, space.id]);

  const shelfLauncherRef = useRef<HTMLButtonElement>(null);
  const musicLauncherRef = useRef<HTMLButtonElement>(null);
  const findLauncherRef = useRef<HTMLButtonElement>(null);
  const mobileFindRef = useRef<HTMLButtonElement>(null);
  const browseCatalogRef = useRef<HTMLButtonElement>(null);
  const findOrigin = useRef<"mobile" | "fallback" | null>(null);
  const closeActiveSheet = useCallback(() => {
    setActiveSheet(null);
    setSelectedReaderId(null);
    if (activeSheet === "bay") shelfLauncherRef.current?.focus();
    if (activeSheet === "music") musicLauncherRef.current?.focus();
    if (activeSheet === "find") {
      const origin = findOrigin.current;
      findOrigin.current = null;
      // The mobile dock remounts only after the sheet closes.
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        if (origin === "fallback") browseCatalogRef.current?.focus();
        if (origin === "mobile") mobileFindRef.current?.focus();
        if (document.activeElement === document.body) findLauncherRef.current?.focus();
        if (document.activeElement === document.body) mobileFindRef.current?.focus();
      });
    }
  }, [activeSheet]);
  // Escape closes a sheet without moving the player or changing the selected row.
  useEffect(() => {
    if (!browsing || !activeSheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || hasKeyboardOverlay(false)) return;
      event.preventDefault();
      closeActiveSheet();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSheet, browsing, closeActiveSheet]);

  // Reuse the cover loads the scene already requests, including for older catalogs.
  const [wideCovers, setWideCovers] = useState(() => new Set<string>());
  useEffect(() => {
    const detect = (event: Event) => {
      const url = (event as CustomEvent<string>).detail;
      setWideCovers(old => old.has(url) ? old : new Set(old).add(url));
    };
    window.addEventListener("shelf-wide-cover", detect);
    return () => window.removeEventListener("shelf-wide-cover", detect);
  }, []);
  const {books:openBooks}=useOpenBooks(!!allBooks?.some(b=>b.open_id));
  const openPlan=useMemo(()=>{
    if(!manifest||!openBooks.length||!allBooks?.length)return;
    const ids=new Map(allBooks.filter(b=>b.open_id).map(b=>[b.open_id,b.id]));
    const editions=openBooks.flatMap(e=>{const id=ids.get(e.id);return id?[{...e,id}]:[]});
    return editions.length ? buildPublicLibraryPlan(editions,manifest) : undefined;
  },[allBooks,openBooks,manifest]);
  const sharedShelf = !isGuest && space.id !== PUBLIC_SPACE;
  const [editingLabel, setEditingLabel] = useState(false);
  const sharedLabels = useShelfLabels(sharedShelf ? space.id : undefined, props.shelfRevision ?? props.shelfEditor?.revision);
  const signage = useMemo(() => planShelfLabels(manifest, sharedLabels.labels, collections),
    [manifest, sharedLabels.labels, collections]);
  const autoPlace = !!openPlan && !allBooks?.some(b => b.shelf_bay_id) && !signage.assignments.length;
  const layout = useMemo(() => {
    if (!manifest) return null;
    const arranged=new Map(openPlan?.cards.map(c=>[c.id,c]));
    const sized = (allBooks ?? []).map(book=>{
      const open=arranged.get(book.id);
      if(open)return {...book,cover:book.cover??open.cover,...(autoPlace?{shelf_row_id:open.shelf_row_id,shelf_bay_id:open.shelf_bay_id,shelf_position:open.shelf_position,shelf_section:0}:{})};
      return !book.book_size && book.cover && wideCovers.has(book.cover.public_url)
      ? { ...book, book_size: "landscape" as const } : book;});
    return buildLibraryCatalogLayout(
      sized,
      manifest,
      undefined,
      space.id === PUBLIC_SPACE ? { subjects: true } : guest ? { faceOutBookIds: guest.faceOutBookIds } : autoPlace ? { faceOutBookIds: openPlan?.faceOutBookIds } : { assignments: signage.assignments },
    );
  }, [allBooks, guest, manifest, wideCovers, openPlan, autoPlace, space.id, signage.assignments]);

  const shelfLabels = useMemo(() => {
    if (guest && space.id !== PUBLIC_SPACE) return guest.shelfLabels;
    if (space.id !== PUBLIC_SPACE || !layout) {
      const existing = autoPlace ? openPlan?.shelfLabels ?? [] : [];
      if (!signage.plaques.length) return existing;
      const occupied = new Set(signage.plaques.map(item => item.rowId));
      return [...signage.plaques, ...existing.filter(item => !occupied.has(item.rowId))];
    }
    return layout.getSectionPlacements(section).filter(p => p.faceOut).map(p => {
      const subject = p.card.tags?.[0] ?? "Books";
      return { id: p.address.rowId, bayId: p.address.bayId, rowId: p.address.rowId, subject, label: subject, centerFrac: 0.5 };
    });
  }, [space.id, layout, section, guest, autoPlace, openPlan, signage.plaques]);

  // Clamp section if catalog shrank
  useEffect(() => {
    if (!layout) return;
    setSection((cur) => Math.max(0, Math.min(layout.sectionsCount - 1, cur)));
  }, [layout]);

  // Restore bay & book focus when returning from book detail
  useEffect(() => {
    if (!lastClosedBookId || !layout || !allBooks || !browsing) return;
    // Consume this navigation once. A later poll creates a new layout.
    onRestoreHandled();
    // A return event can land while the reader is still seated. Restoring
    // shelf focus would cancel the desk camera and reopen the bay sheet.
    if (localSeat !== undefined) return;
    const placement = layout.byBookId.get(lastClosedBookId);
    if (placement) {
      setWalking(false);
      setActiveSheet("bay");
      setSection(placement.address.section);
      setSelectedRowId(placement.address.rowId);
      setFocusedBayId(placement.address.bayId);
      setFocusedBookId(placement.bookId);
      canvasRef.current?.focusBook(placement);
    } else if (layout.firstOccupiedBayId) {
      setFocusedBookId(null);
      setFocusedBayId(layout.firstOccupiedBayId);
    }
  }, [lastClosedBookId, layout, allBooks, browsing, localSeat, onRestoreHandled]);

  const matchingBookIds = useMemo<ReadonlySet<string> | null>(() => {
    if (!hasFilters || !filteredBooks) return null;
    return new Set(filteredBooks.map((b) => b.id));
  }, [filteredBooks, hasFilters]);

  const bayOccupancy = useMemo(
    () => (layout ? layout.getBayOccupancy(section) : []),
    [layout, section],
  );

  const primaryOccupiedBay = useMemo(() => {
    return bayOccupancy.find((b) => b.bookIds.length > 0) ?? bayOccupancy[0] ?? null;
  }, [bayOccupancy]);

  const focusedBayEntry = useMemo(() => {
    if (!focusedBayId) return null;
    return bayOccupancy.find((b) => b.bay.id === focusedBayId) ?? null;
  }, [bayOccupancy, focusedBayId]);

  const activeBayEntry = useMemo(() => {
    const targetId = focusedBayId ?? primaryOccupiedBay?.bay.id ?? null;
    return bayOccupancy.find((b) => b.bay.id === targetId) ?? primaryOccupiedBay ?? null;
  }, [bayOccupancy, focusedBayId, primaryOccupiedBay]);

  // Sort bay rows top-to-bottom so Row 1 is always the top shelf.
  const rows = useMemo(() => [...(activeBayEntry?.bay.rows ?? [])].sort(
    (a, b) => b.start[1] - a.start[1]), [activeBayEntry]);
  const selectedBook = focusedBookId ? layout?.byBookId.get(focusedBookId) : undefined;
  const row = rows.find(r => r.id === selectedRowId) ??
    rows.find(r => r.id === selectedBook?.address.rowId) ??
    rows[0];
  const rowIndex = row ? rows.indexOf(row) : -1;

  function openAdd() {
    const bay = activeBayEntry?.bay;
    onOpenAdd(bay && bay.id === focusedBayId ? {
      id: bay.id,
      label: row ? `${bay.label} · Row ${rowIndex + 1}` : bay.label,
      ...(row ? { rowId: row.id } : {}),
    } : undefined);
  }

  const cardsById = useMemo(() => {
    const map = new Map<string, Card>();
    for (const c of allBooks ?? []) map.set(c.id, c);
    return map;
  }, [allBooks]);

  const notifyHandoff = useCallback(
    (message: string, tone: "info" | "success" | "error" = "info") => {
      showToast(message, { tone });
    },
    [showToast],
  );

  const handoff = useBookHandoff({
    spaceId: space.id,
    currentUserId,
    presence,
    heldBookId: heldBook?.id,
    cardsById,
    membersById,
    onAcceptBook: (bookId) => {
      setHeldBook({ id: bookId, resume: null });
      setFocusedBookId(bookId);
      if (sceneReady && !roomFailed && localSeat === undefined && !readingBookId) {
        setActiveSheet(null);
        setHoveredBookId(null);
        canvasRef.current?.walkAround(true);
      }
    },
    onReleaseHeldBook: (bookId) => {
      setHeldBook((cur) => (cur?.id === bookId ? undefined : cur));
    },
    notify: notifyHandoff,
  });

  const rowBooks = useMemo(() => rows.map(row =>
    (activeBayEntry?.bookIds ?? [])
      .filter(id => layout?.byBookId.get(id)?.address.rowId === row.id)
      .map(id => cardsById.get(id))
      .filter((card): card is Card => Boolean(card))
  ), [rows, activeBayEntry, layout, cardsById]);
  const visibleBooks = rowBooks[rowIndex] ?? [];
  const [movingId, setMovingId] = useState<string | null>(null);
  const [trashTarget, setTrashTarget] = useState<DeleteBookTarget | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<DeleteBookTarget | null>(null);
  const movingBook = movingId ? layout?.byBookId.get(movingId) : undefined;

  useEffect(() => {
    setTrashTarget(null);
    setPurgeTarget(null);
  }, [space.id]);

  // Clear stale carried/focused/hovered/moving references if a book is purged or trashed remotely.
  useEffect(() => {
    if (!allBooks) return;
    if (heldBook && !cardsById.has(heldBook.id)) {
      handoff.cancelIfHolding(heldBook.id);
      setHeldBook(undefined);
    }
    if (focusedBookId && !cardsById.has(focusedBookId)) setFocusedBookId(null);
    if (hoveredBookId && !cardsById.has(hoveredBookId)) setHoveredBookId(null);
    if (movingId && !cardsById.has(movingId)) setMovingId(null);
  }, [allBooks, cardsById, focusedBookId, handoff, heldBook, hoveredBookId, movingId]);

  const clearLocalBookRefs = useCallback(
    (bookId: string) => {
      handoff.cancelIfHolding(bookId);
      setHeldBook((cur) => (cur?.id === bookId ? undefined : cur));
      setFocusedBookId((cur) => (cur === bookId ? null : cur));
      setHoveredBookId((cur) => (cur === bookId ? null : cur));
      setMovingId((cur) => (cur === bookId ? null : cur));
    },
    [handoff],
  );

  const hoveredBook = hoveredBookId ? cardsById.get(hoveredBookId) ?? null : null;

  const totalMembersCount = Math.max(members.length, space.member_count ?? members.length);
  const maxMembers = space.max_members ?? 36;
  const isSpaceFull = totalMembersCount >= maxMembers;

  const presenceByUserId = useMemo(() => {
    const map = new Map(presence.roster.map((entry) => [entry.user_id, entry]));
    return map;
  }, [presence.roster]);

  const onlineMembers = useMemo(
    () => members.filter((m) => presenceByUserId.has(m.profile.id)),
    [members, presenceByUserId],
  );
  const offlineMembers = useMemo(
    () => members.filter((m) => !presenceByUserId.has(m.profile.id)),
    [members, presenceByUserId],
  );

  const openedAtSeat = useRef<number | undefined>(undefined);
  const openBookFromRoom = useCallback(
    (
      bookId: string,
      rect?: { left: number; top: number; width: number; height: number } | null,
      resumeTarget: { bookId: string; chapterId: string | null } | null = null,
    ) => {
      const card = cardsById.get(bookId);
      if (!card) return;
      if (guest) {
        onBookOpenSound();
        setHoveredBookId(null);
        setFocusedBookId(bookId);
        guest.onOpenEdition(bookId);
        return;
      }
      onBookOpenSound();
      setFocusedBookId(bookId);
      const roomAvailable = sceneReady && !sceneError && !manifestError;
      if (roomAvailable) {
        setActiveSheet(null);
        setHoveredBookId(null);
      }
      if (roomAvailable && mySlot !== null) {
        setHeldBook({ id: bookId, resume: resumeTarget });
        if (localSeat === undefined) canvasRef.current?.walkAround(true);
        else {
          // A seated pickup has no carry animation. Open in the same render
          // so there is no empty frame or second launch from the arrival effect.
          openedAtSeat.current = localSeat;
          if (onReadHere && !resumeTarget) onReadHere(bookId);
          else onSelectBook(bookId, undefined, false, resumeTarget);
        }
        return;
      }
      const placement = layout?.byBookId.get(bookId);
      const launchRect = rect ?? canvasRef.current?.getBookScreenRect(bookId) ?? null;
      const origin: BookLaunchOrigin | undefined =
        !reducedMotion && launchRect && placement
          ? {
              book: card,
              rect: launchRect,
              cloth: placement.cloth,
              ink: placement.ink,
              foil: placement.foil,
            }
          : undefined;
      onSelectBook(bookId, origin, false, resumeTarget);
    },
    [cardsById, guest, layout, manifestError, mySlot, localSeat, onReadHere, onBookOpenSound, onSelectBook, reducedMotion, sceneReady, sceneError],
  );

  const handleWalk = useCallback(() => {
    startPosition.current = null;
    setMoved(false);
    setWalking(true);
    setFocusedBookId(null);
    setHoveredBookId(null);
    setActiveSheet((current) => current === "bay" ? null : current);
  }, []);

  useEffect(() => {
    if (localSeat === undefined) {
      openedAtSeat.current = undefined;
      return;
    }
    if (!heldBook || readingBookId || !browsing || openedAtSeat.current === localSeat) return;
    openedAtSeat.current = localSeat;
    if (onReadHere && !heldBook.resume) onReadHere(heldBook.id);
    else {
      const placement = layout?.byBookId.get(heldBook.id);
      const rect = !reducedMotion && canvasRef.current?.getHeldBookRect();
      const origin = rect && placement ? {
        fromHands: true, book: placement.card, rect, cloth: placement.cloth, ink: placement.ink, foil: placement.foil,
      } : undefined;
      onSelectBook(heldBook.id, origin, false, heldBook.resume);
    }
  }, [browsing, heldBook, layout, localSeat, onReadHere, onSelectBook, readingBookId, reducedMotion]);

  // While seated, browse the row list without moving the camera or avatar.
  const handleFocusBay = useCallback((bayId: string, rowId?: string, moveToBay = localSeat === undefined) => {
    handoff.cancelIfHolding();
    if (moveToBay) setWalking(false);
    setHeldBook(undefined);
    setHoveredBookId(null);
    setFocusedBayId(bayId);
    setFocusedBookId(null);
    const bay = manifest?.bays.find((b) => b.id === bayId);
    const topRowId = bay
      ? [...bay.rows].sort((a, b) => b.start[1] - a.start[1])[0]?.id
      : undefined;
    const targetRowId = rowId ?? topRowId;
    setSelectedRowId(targetRowId);
    setActiveSheet("bay");
    if (moveToBay) canvasRef.current?.focusBay(bayId, targetRowId);
  }, [localSeat, manifest, handoff]);

  // Choose the opening view once per canvas. Polls must preserve the user's camera.
  const openedCanvas = useRef<string | null>(null);
  useEffect(() => {
    const key = `${space.id}:${retryKey}`;
    if (!sceneReady || !allBooks || !primaryOccupiedBay || openedCanvas.current === key) return;
    openedCanvas.current = key;
    if (isGuest) {
      setWalking(true);
      return;
    }
    if (!browsing || readingBookId || lastClosedBookId || focusedBayId || activeSheet || walking) return;
    const bayId = primaryOccupiedBay.bay.id;
    setFocusedBayId(bayId);
    setSelectedRowId(rows[0]?.id);
    setActiveSheet("bay");
    canvasRef.current?.focusBay(bayId, rows[0]?.id, true);
  }, [sceneReady, allBooks, primaryOccupiedBay, space.id, retryKey, isGuest, browsing, readingBookId,
    lastClosedBookId, focusedBayId, activeSheet, walking, rows]);

  // Move keyboard focus after the next row has mounted, including empty rows.
  const pendingRowFocus = useRef(false);
  useLayoutEffect(() => {
    if (!pendingRowFocus.current) return;
    pendingRowFocus.current = false;
    const selector = focusedBookId ? `[data-bay-book="${focusedBookId}"]` : '[data-row][aria-pressed="true"]';
    const button = sheetRef.current?.querySelector<HTMLButtonElement>(selector);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView?.({ block: "nearest" });
  }, [focusedBookId, rowIndex]);

  const stepSelection = useCallback((dx: number, dy: number) => {
    const target = rows[rowIndex + dy];
    if (!target || !focusedBayId) return;
    const books = rowBooks[rowIndex + dy] ?? [];
    const current = books.findIndex(book => book.id === focusedBookId);
    const index = dy
      ? Math.min(books.length - 1, selectedBook?.address.slotIndex ?? 0)
      : current < 0 ? (dx < 0 ? books.length - 1 : 0)
      : Math.min(books.length - 1, Math.max(0, current + dx));
    const next = books[index]?.id ?? null;
    if (!dy && next === focusedBookId) return;
    pendingRowFocus.current = true;
    setSelectedRowId(target.id);
    setFocusedBookId(next);
    if (dy && localSeat === undefined) canvasRef.current?.focusBay(focusedBayId, target.id);
  }, [localSeat, rows, rowIndex, focusedBayId, rowBooks, focusedBookId, selectedBook]);

  useEffect(() => {
    if (!browsing || !focusedBayId || readingBookId || activeSheet !== "bay") return;
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
          isEditableTarget(event.target) || hasKeyboardOverlay(false)) return;
      if (!(event.target instanceof Element && event.target.closest("[data-library-bay]"))) return;
      const key = event.key;
      if (key === "Enter" || key === " ") {
        if (!focusedBookId || event.repeat ||
            (event.target instanceof Element && event.target.closest("button:not([data-bay-book]), a"))) return;
        event.preventDefault();
        openBookFromRoom(focusedBookId);
      } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
        event.preventDefault();
        stepSelection(Number(key === "ArrowRight") - Number(key === "ArrowLeft"),
          Number(key === "ArrowDown") - Number(key === "ArrowUp"));
      }
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [activeSheet, browsing, focusedBayId, focusedBookId, openBookFromRoom, readingBookId, stepSelection]);

  const handleStandUpFromSeat = useCallback(() => {
    canvasRef.current?.standUp?.();
    setLocalSeat(undefined);
    presence.stopManualReading();
  }, [presence]);

  useEffect(() => {
    const bookId = props.returnToShelfBookId;
    if (!bookId || readingBookId || !layout) return;
    setHeldBook(undefined);
    const placement = layout.byBookId.get(bookId);
    const targetBayId = placement?.address.bayId ?? layout.firstOccupiedBayId ?? manifest?.bays[0]?.id;
    const targetRowId = placement?.address.rowId;
    if (targetBayId) {
      if (placement) setSection(placement.address.section);
      // The reader's explicit Shelf action leaves the desk.
      handleFocusBay(targetBayId, targetRowId, true);
      if (placement) setFocusedBookId(placement.bookId);
    }
    props.onReturnToShelfHandled?.();
  }, [handleFocusBay, layout, manifest?.bays, props.onReturnToShelfHandled, props.returnToShelfBookId, readingBookId]);

  const seatedWithoutBook =
    localSeat !== undefined &&
    !readingBookId &&
    !heldBook &&
    !activeSheet;

  useEffect(() => {
    if (!browsing || !seatedWithoutBook) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.repeat && !hasKeyboardOverlay(false)) {
        e.preventDefault();
        handleStandUpFromSeat();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [browsing, handleStandUpFromSeat, seatedWithoutBook]);

  const handleStepBay = useCallback(
    (delta: number) => {
      const pool = isGuest
        ? bayOccupancy.filter((b) => b.bookIds.length > 0)
        : bayOccupancy;
      const list = pool.length > 0 ? pool : bayOccupancy;
      if (list.length === 0) return;
      const curIdx = list.findIndex((b) => b.bay.id === (focusedBayId ?? primaryOccupiedBay?.bay.id));
      const nextIdx = ((curIdx < 0 ? 0 : curIdx) + delta + list.length) % list.length;
      const target = list[nextIdx];
      if (target) handleFocusBay(target.bay.id);
    },
    [bayOccupancy, focusedBayId, handleFocusBay, isGuest, primaryOccupiedBay],
  );

  const handleLocateBook = useCallback(
    (bookId: string) => {
      const placement = layout?.byBookId.get(bookId);
      if (!placement) return;
      if (localSeat === undefined) setWalking(false);
      setSection(placement.address.section);
      setSelectedRowId(placement.address.rowId);
      setFocusedBayId(placement.address.bayId);
      setFocusedBookId(bookId);
      setActiveSheet("bay");
      if (localSeat === undefined) canvasRef.current?.focusBook(placement);
    },
    [layout, localSeat],
  );

  // The creation response can arrive before the refreshed shelf snapshot.
  useEffect(() => {
    if (!browsing || !props.placedBookId || !layout?.byBookId.has(props.placedBookId)) return;
    handleLocateBook(props.placedBookId);
    props.onPlacementShown?.();
  }, [browsing, layout, props.placedBookId, props.onPlacementShown, handleLocateBook]);

  const handleLocateReader = useCallback((userId: string) => {
    setSelectedReaderId(userId);
    setActiveSheet("people");
    canvasRef.current?.focusReader(userId);
  }, []);

  const handleInteractiveAction = useCallback(
    (action: InteractiveVolume["action"]) => {
      if (action === "spaces") {
        onOpenSpaceSwitcher();
      } else if (action === "search") {
        setActiveSheet("find");
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (action === "study") {
        onOpenStudy();
      }
    },
    [onOpenSpaceSwitcher, onOpenStudy, searchInputRef],
  );

  const handleRetryLibrary = useCallback(() => {
    // Leave the saved preference intact for future visits.
    if (sceneError) setSafeMode(true);
    setSceneError(null);
    setManifestError(null);
    setRestoring(false);
    setSceneReady(false);
    setRetryKey((k) => k + 1);
  }, [sceneError]);

  const roomFailed = Boolean(manifestError || sceneError);
  useEffect(() => {
    onRoomUnavailableChange?.(roomFailed);
  }, [onRoomUnavailableChange, roomFailed]);

  const nearbyReader = useMemo(() => {
    if (!heldBook || !localPose || handoff.pendingOutgoing || presence.status !== "live") return null;
    const sameFloorGallery = localPose.zone === "gallery";
    let best: { userId: string; name: string; distance: number } | null = null;
    for (const entry of presence.roster) {
      if (entry.user_id === currentUserId || !entry.pose) continue;
      if ((entry.pose.zone === "gallery") !== sameFloorGallery) continue;
      const d = Math.hypot(entry.pose.x - localPose.x, entry.pose.z - localPose.z);
      if (d <= 3.5 && (!best || d < best.distance)) {
        best = {
          userId: entry.user_id,
          name: membersById[entry.user_id]?.profile.display_name ?? "Reader",
          distance: d,
        };
      }
    }
    return best;
  }, [currentUserId, handoff.pendingOutgoing, heldBook, localPose, membersById, presence.roster, presence.status]);

  // Keep the 3D whiteboard synced with shared room edits while the modal is closed.
  useEffect(() => {
    if (!sharedShelf || !browsing || readingBookId || !sceneReady || roomFailed || whiteboardOpen) return;
    const controller = new AbortController();
    let timer: number | null = null;
    let cancelled = false;
    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          schedule();
          return;
        }
        try {
          const snapshot = await fetchSpaceWhiteboard(
            space.id,
            boardRevisionRef.current,
            controller.signal,
          );
          if (!cancelled && snapshot && !snapshot.unchanged) {
            boardRevisionRef.current = snapshot.revision;
            canvasRef.current?.applyWhiteboardSnapshot?.(space.id, snapshot);
          }
        } catch {
          // Ignore transient network errors while browsing the room.
        } finally {
          schedule();
        }
      }, 4_000);
    };
    schedule();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [browsing, sharedShelf, readingBookId, roomFailed, sceneReady, space.id, whiteboardOpen]);
  const sectionRange = layout?.sectionRange(section);
  const totalBooksCount = allBooks?.length ?? 0;

  const returnLabel = readingBookId ? "Show book info" : study ? "Edit status" : "Show study options";
  const lookControl = (
    <button type="button" className="library-pill-btn library-look" onClick={() => setLooking(true)}
      title="Hide the panel and drag to look around" aria-label="Look around">
      <ScanEye size={16} aria-hidden="true" /> Look around
    </button>
  );
  useEffect(() => {
    if (!looking || presence.pdfReading) return;
    const restore = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isEditableTarget(event.target) || document.querySelector(".desk-popup[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      setLooking(false);
    };
    window.addEventListener("keydown", restore, true);
    return () => window.removeEventListener("keydown", restore, true);
  }, [looking, presence.pdfReading]);

  // Press V to switch smoothly between third-person and first-person exploration.
  useEffect(() => {
    if ((!browsing && !looking) || presence.pdfReading || !sceneReady || roomFailed || whiteboardOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableTarget(event.target) ||
        hasKeyboardOverlay()
      ) return;
      if (event.code === "KeyV" || event.key.toLowerCase() === "v") {
        event.preventDefault();
        toggleCameraPerspective();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [browsing, looking, presence.pdfReading, roomFailed, sceneReady, toggleCameraPerspective, whiteboardOpen]);

  const handleJumpToSubject = useCallback(
    (subject: string) => {
      if (!guest) return;
      guest.onSelectSubject(subject);
      if (!subject) {
        setActiveSheet(null);
        canvasRef.current?.enterWalkView(guest.initialWalkSpawn);
        return;
      }
      const anchor = guest.subjectAnchors.find((item) => item.subject === subject);
      if (anchor) {
        handleFocusBay(anchor.bayId, anchor.rowId, true);
      }
    },
    [guest, handleFocusBay],
  );

  const roomTools = guest ? (
    <div className="library-hud-top" data-testid="public-library-hud-top">
      <div className="library-room-tools">
        <div className="library-plaque library-title-card public-brand-plaque">
          <h1 ref={headingRef} tabIndex={-1} dir="auto" className="sr-only">
            {space.name}
          </h1>
          <div className="library-title-row">
            <a
              href="/"
              className="public-brand-link"
              aria-label="Shelf home"
              title="Back to Shelf"
            >
              <img src="/shelf-mark.svg" width={20} height={20} alt="" aria-hidden="true" />
              <span>Shelf</span>
            </a>
            <span className="public-brand-sep" aria-hidden="true">·</span>
            <a className="public-brand-link" href="/spaces?view=public" aria-label="Explore public spaces">Explore</a>
            <span
              className="public-guest-badge library-desktop-only"
              title="Read-only guest mode: no microphone, chat, whiteboard, or shelf edits"
            >
              Read-only guest
            </span>
            <button
              type="button"
              ref={shelfLauncherRef}
              onClick={() => {
                if (activeSheet === "bay") return closeActiveSheet();
                const bay = focusedBayEntry?.bay ?? primaryOccupiedBay?.bay;
                if (bay) handleFocusBay(bay.id, row?.id);
                else setActiveSheet("find");
              }}
              aria-expanded={activeSheet === "bay"}
              aria-controls={activeSheet === "bay" ? "library-accessible-catalog" : undefined}
              aria-label={focusedBayEntry && !walking ? `Inspect ${guest.bayTitles.get(focusedBayEntry.bay.id) ?? focusedBayEntry.bay.label}` : "Browse shelves"}
              className="library-location-btn public-shelves-trigger text-left font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Library size={14} aria-hidden="true" />
              <span>Shelves</span>
            </button>
          </div>
        </div>

        <div className="library-plaque public-subject-jump library-desktop-only">
          <SelectMenu
            size="sm"
            aria-label="Jump to subject shelf"
            value={guest.selectedSubject}
            onChange={handleJumpToSubject}
            options={[
              { value: "", label: `All subjects (${totalBooksCount})` },
              ...guest.subjectAnchors.map((item) => ({
                value: item.subject,
                label: `${item.label} (${item.count})`,
              })),
            ]}
          />
        </div>
      </div>

      <div className="library-actions-cluster">
        <button
          type="button"
          aria-label="Find a book"
          aria-keyshortcuts="/ Control+k Meta+k"
          aria-pressed={activeSheet === "find"}
          onClick={(event) => {
            const trigger = event.currentTarget;
            const opening = activeSheet !== "find";
            setActiveSheet(opening ? "find" : null);
            if (opening) {
              requestAnimationFrame(() => {
                const active = document.activeElement;
                if (active === document.body || active === trigger) {
                  searchInputRef.current?.focus();
                }
              });
            }
          }}
          className="library-plaque library-pill-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Search size={14} aria-hidden="true" />
          <span>{hasFilters && filteredBooks ? `Find (${filteredBooks.length})` : "Find"}</span>
        </button>

        <button
          type="button"
          onClick={guest.onCopyLink}
          className="library-plaque library-pill-btn library-desktop-only focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span>{guest.linkCopied ? "Link copied" : "Copy link"}</span>
        </button>

        <a
          href={location.pathname}
          className="library-plaque library-pill-btn public-signin-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span>Join space</span>
        </a>
      </div>
    </div>
  ) : (
    <div
      className="library-hud-top"
      data-voice-only={readingBookId || props.voiceOnly ? "" : undefined}
    >
      <div className="library-room-tools">
        <div className="library-plaque library-title-card">
          <h1 ref={headingRef} tabIndex={-1} dir="auto" className="sr-only">
            {space.name}
          </h1>
          <div className="library-title-row">
            <button
              type="button"
              ref={shelfLauncherRef}
              onClick={() => {
                if (activeSheet === "bay") return closeActiveSheet();
                const bay = focusedBayEntry?.bay ?? primaryOccupiedBay?.bay;
                if (bay) handleFocusBay(bay.id, row?.id);
                else setActiveSheet("find");
              }}
              aria-expanded={activeSheet === "bay"}
              aria-controls={activeSheet === "bay" ? "library-accessible-catalog" : undefined}
              aria-label={focusedBayEntry && !walking ? `Focus ${focusedBayEntry.bay.label}` : "Open shelf"}
              title={focusedBayEntry && !walking ? `Focus ${focusedBayEntry.bay.label}` : "Browse shelves"}
              className="library-location-btn text-left font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Library size={15} aria-hidden="true" />
              <span>Shelves</span>
            </button>
          </div>
        </div>
        {space.id !== PUBLIC_SPACE && sceneReady && !roomFailed && rights?.emotes!==false && (
          <>
            <EmotePicker key={`emotes:${space.id}`} presence={presence} members={membersById}
              currentUserId={currentUserId} localPose={localPose} announcement={emoteAnnouncement}
              hidden={Boolean(readingBookId) || player.reading} />
          </>
        )}
      </div>

      <div className="library-actions-cluster">
        {/* Live session controls grouped calmly together */}
        <div className="library-live-group">
        {space.id === PUBLIC_SPACE ? (<>
          <a className="library-plaque library-pill-btn" href="/spaces?view=public" aria-label="Explore public spaces">Explore</a>
          <button
            type="button"
            className="library-plaque library-pill-btn"
            aria-label="Copy public library link"
            title="Copy public library link · Curated by Mostafa Mahmoud and Ahmed Hagag"
            onClick={async () => {
              const link = new URL(PUBLIC_SPACE_HREF, window.location.origin).href;
              try {
                await navigator.clipboard.writeText(link);
                showToast("Public library link copied", { tone: "info" });
              } catch {
                showToast(link, { tone: "info" });
              }
            }}
          >
            <Link2 size={16} aria-hidden /> Public
          </button></>
        ) : <>
          <button
            type="button"
            onClick={() => setActiveSheet((cur) => (cur === "people" ? null : "people"))}
            aria-pressed={activeSheet === "people"}
            title={`${presence.onlineCount} online · ${totalMembersCount}/${maxMembers} members`}
            className="library-plaque library-pill-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={`People in library: ${presence.onlineCount} online, ${totalMembersCount} of ${maxMembers} members`}
          >
            <span
              aria-hidden="true"
              className={`library-online-dot h-2 w-2 rounded-full ${
                presence.status === "live"
                  ? "bg-accent"
                  : presence.status === "connecting"
                    ? "bg-[var(--shelf-warning)]"
                    : "bg-muted/60"
              }`}
            />
            <span className="hidden min-[1280px]:inline tabular-nums">
              {presence.status === "unavailable"
                ? `${totalMembersCount}/${maxMembers} members`
                : `${presence.onlineCount} online`}
            </span>
            <span className="min-[1280px]:hidden tabular-nums">{presence.onlineCount} <span className="hidden min-[450px]:max-md:inline">online</span></span>
          </button>

          <RoomMic
            audio={audio}
            canJoin={canJoinVoice}
            showError={activeSheet !== "people"}
          />

          </>}
          {!readingBookId && !props.voiceOnly && <StudyControls />}
        </div>

        <span className="library-nav-divider library-desktop-only" aria-hidden="true" />

        <div className="library-catalog-group">
          {/* Find a book */}
          <button
            type="button"
            aria-label="Find a book"
            title="Find a book (/ or Ctrl+K)"
            ref={findLauncherRef}
            aria-keyshortcuts="/ Control+k Meta+k"
            aria-pressed={activeSheet === "find"}
            onClick={(event) => {
              const trigger = event.currentTarget;
              const opening = activeSheet !== "find";
              setActiveSheet(opening ? "find" : null);
              if (opening) {
                requestAnimationFrame(() => {
                  const active = document.activeElement;
                  if (active === document.body || active === trigger) {
                    searchInputRef.current?.focus();
                  }
                });
              }
            }}
            className="library-plaque library-pill-btn library-desktop-only focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Search size={15} aria-hidden="true" />
            <span>{hasFilters && filteredBooks ? `Find (${filteredBooks.length})` : "Find"}</span>
          </button>

          {/* Personal free music panel (never broadcast to voice or radio) */}
          <button
            type="button"
            ref={musicLauncherRef}
            title={music.isPlaying && music.currentTrack ? `Personal music · ${music.currentTrack.title}` : "Personal music"}
            aria-label={music.isPlaying && music.currentTrack ? `Personal music, playing ${music.currentTrack.title}` : "Personal music"}
            aria-pressed={activeSheet === "music"}
            onClick={() => setActiveSheet((cur) => (cur === "music" ? null : "music"))}
            className="library-plaque library-pill-btn library-desktop-only relative focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Music2 size={15} aria-hidden="true" />
            <span>Music</span>
            {music.isPlaying && (
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent animate-pulse" />
            )}
          </button>

          {/* Permission-aware Add book */}
          {canAddBooks && (
            <Button
              size="sm"
              variant="primary"
              aria-label="Add Book"
              title="Add a book to the library"
              onClick={openAdd}
              className="library-desktop-only library-add-book-btn min-h-[2.25rem] rounded-lg px-3 text-xs font-semibold shadow-sm"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Add book</span>
            </Button>
          )}

          {/* Secondary tools under clearly labelled More menu */}
          <button
            type="button"
            aria-label="More library tools"
            title="More library tools"
            aria-pressed={activeSheet === "more"}
            onClick={() => setActiveSheet((cur) => (cur === "more" ? null : "more"))}
            className="library-plaque library-pill-btn library-desktop-only relative focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <MoreHorizontal size={16} aria-hidden="true" />
            <span>More</span>
            {hasActivityUnread && (
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-accent"
              />
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <section
      className="library-workspace-shell"
      aria-label={`${space.name} 3D library`}
      data-reading={Boolean(readingBookId)}
      data-scene-ready={sceneReady ? "true" : "false"}
      data-perspective={cameraPerspective}
      data-graphics={graphicsTier}
    >
      {guide && sceneReady && !roomFailed && (
        <LibraryGuide key={guideKey} shared={sharedShelf} moved={moved} walking={walking} carrying={!!heldBook} seated={localSeat !== undefined || !!readingBookId}
          upstairs={upstairs} reading={!!readingBookId}
          hidden={looking || (!browsing && !readingBookId) || presence.pdfReading || audio.dial || (!!activeSheet && activeSheet!=="bay")}
          walk={()=>canvasRef.current?.walkAround(true)} stairs={()=>canvasRef.current?.goToStairs()}
          people={()=>setActiveSheet("people")} goRadio={()=>canvasRef.current?.goRadio()}
          actionKey={actionKey} hasBooks={!!totalBooksCount} close={() => {
          try { localStorage.setItem(guideKey, "seen"); } catch { /* session only */ }
          setGuide(false);
        }}/>
      )}
      {/* Accessible skip link past 3D canvas */}
      <a
        href="#library-accessible-catalog"
        onClick={(e) => {
          e.preventDefault();
          setActiveSheet("find");
          requestAnimationFrame(() => searchInputRef.current?.focus());
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-16 focus:z-[var(--z-modal)] focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-ink focus:shadow-lg"
      >
        Skip 3D room to catalog search
      </a>

      {/* Lightweight empty-room poster shown during load or fallback (zero fake shelf books) */}
      <img
        src={manifest?.assets.poster ?? ROOM_POSTER_URL}
        alt=""
        aria-hidden="true"
        className="library-poster-layer"
        data-hidden={sceneReady && !restoring && !roomFailed ? "true" : "false"}
      />

      {restoring && !roomFailed && (
        <div className="library-plaque library-restore" role="status">Restoring 3D graphics…</div>
      )}
      {/* Lazy-loaded Three.js WebGL room canvas */}
      {!roomFailed && manifest && layout && (
        <Suspense fallback={null}>
          <LazyLiveLibraryCanvas
            key={`${space.id}:${retryKey}`}
            ref={canvasRef}
            guestMode={isGuest}
            shelfLabels={shelfLabels}
            initialWalkSpawn={guest?.initialWalkSpawn}
            spaceId={space.id}
            manifest={manifest}
            layout={layout}
            section={section}
            matchingBookIds={matchingBookIds}
            scopeKey={`${currentUserId}:${space.id}`}
            player={player}
            cameraTracks={audio.cameraTracks}
            footsteps={footsteps}
            carriedBookId={heldBook?.id}
            onWalk={handleWalk}
            onAction={setAction}
            actionKey={actionKey}
            panelOpen={!!activeSheet || whiteboardOpen}
            onRadio={() => { if(!sharedShelf||rights?.radio===false)return; audio.unlock(); audio.setDial(v=>!v); }}
            onWhiteboard={() => {
              if(!sharedShelf||rights?.board===false)return;
              setActiveSheet(null);
              setHoveredBookId(null);
              setWhiteboardOpen(true);
            }}
            onPose={(pose) => {
              audio.locate(pose);
              if (guide && walking && !moved) {
                const start = startPosition.current ??= pose;
                if (Math.hypot(pose.x - start.x, pose.z - start.z) > .4) setMoved(true);
              }
              setUpstairs(pose.zone === "gallery");
              setLocalSeat(pose.seat);
              setLocalPose(pose);
              presence.updatePose?.(pose);
            }}
            onStand={() => {
              setLocalSeat(undefined);
              presence.stopManualReading();
            }}
            roster={presence.roster}
            noBonks={presence.blockTargetedEmotes}
            onEmotePlayed={handleEmotePlayed}
            membersById={membersById}
            hoveredBookId={hoveredBookId}
            focusedBookId={focusedBookId}
            paused={(!browsing && !readingBookId) || whiteboardOpen || (presence.pdfReading && !!deskReady)}
            onDeskReady={setDeskReady}
            reducedMotion={reducedMotion}
            cameraPerspective={cameraPerspective}
            graphicsTier={graphicsTier} mood={mood.mood}
            debugVisible={debugVisible}
            bottomInsetPx={sheetHeightPx}
            rightInsetPx={sheetWidthPx}
            onSelectBay={(bayId) => {
              const bay = bayId ? manifest?.bays.find((b) => b.id === bayId) : undefined;
              const topRowId = bay
                ? [...bay.rows].sort((a, b) => b.start[1] - a.start[1])[0]?.id
                : undefined;
              setSelectedRowId(topRowId);
              setFocusedBookId(null);
              setFocusedBayId(bayId);
              if (!bayId) {
                setActiveSheet(null);
                setFocusedBookId(null);
              }
              if (bayId) {
                setHeldBook(undefined);
                if (localSeat === undefined) setWalking(false);
                setActiveSheet("bay");
              }
            }}
            onHoverBook={setHoveredBookId}
            onHoverHint={setHoverHint}
            onSelectBook={(bookId, rect) => {
              if (guest) {
                openBookFromRoom(bookId, rect);
                return;
              }
              const address = layout.byBookId.get(bookId)?.address;
              if (!address) return;
              if ((walking && localSeat === undefined) || activeSheet !== "bay" || focusedBayId !== address.bayId) {
                handleFocusBay(address.bayId, address.rowId);
                return;
              }
              openBookFromRoom(bookId, rect);
            }}
            onSelectReader={(userId) => handleLocateReader(userId)}
            onInteractiveAction={handleInteractiveAction}
            onReady={() => { setRestoring(false); setSceneReady(true); }}
            onError={(msg) => setSceneError(msg)}
            onContextLost={(permanent) => {
              setRestoring(!permanent);
              if (permanent) {
                setSceneError("WebGL graphics context was lost. You can retry or browse the catalog.");
              }
            }}
          />
        </Suspense>
      )}

      {readingBookId && (
        <div
          className="library-desk-overlay"
          hidden={looking}
          role="region"
          aria-label="Reading at the library desk"
          data-testid="library-desk-overlay"
          data-pdf-reading={presence.pdfReading ? "true" : "false"}
        >
          <DeskReadyContext.Provider value={deskReady}>
            <DeskControls.Provider value={lookControl}>
            {props.readingPanel ?? (
              <div className="library-glass-bar">
                {lookControl}
                <Button size="sm" variant="secondary" onClick={leaveDesk}>
                  <ArrowLeft size={14} aria-hidden="true" /> Stand up
                </Button>
              </div>
            )}
          </DeskControls.Provider>
          </DeskReadyContext.Provider>
        </div>
      )}

      {looking && (readingBookId || seatedWithoutBook) && !presence.pdfReading &&
        <div className="library-plaque seat-return">
          <span className="seat-look-tip" role="status">Drag to look around</span>
          <button
            type="button"
            className="library-pill-btn"
            aria-pressed={cameraPerspective === "third-person"}
            aria-keyshortcuts="v"
            aria-label={cameraPerspective === "third-person" ? "Switch to first-person view" : "Switch to third-person view"}
            onClick={toggleCameraPerspective}
          >
            {cameraPerspective === "third-person" ? <UserRound size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            <span>{cameraPerspective === "third-person" ? "3rd person" : "1st person"}</span>
          </button>
          <button type="button" aria-label={returnLabel} onClick={() => setLooking(false)} className="library-pill-btn">
            <ArrowLeft size={15} aria-hidden="true" />{returnLabel}
            <kbd aria-hidden="true" className="library-desktop-only text-[10px]">Esc</kbd>
          </button>
          <button className="library-pill-btn" onClick={readingBookId?leaveDesk:handleStandUpFromSeat}>Stand up</button>
        </div>}
      {audio.near && audio.dial && !activeSheet && !readingBookId && (
        <RadioDial
          audio={audio}
          onOpenMusic={() => {
            audio.setDial(false);
            setActiveSheet("music");
          }}
        />
      )}
      {seatedWithoutBook && !looking && !isGuest && (
        <div
          className="library-seated-prompt"
          role="region"
          aria-label="Seated without a book"
          data-testid="library-seated-prompt"
        >
          <div className="library-seated-prompt-card">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <BookOpen size={17} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="font-serif text-base font-semibold text-ink">
                  {totalBooksCount === 0
                    ? "No books yet"
                    : "Select a book to start reading"}
                </h2>
                {sharedShelf && <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {totalBooksCount === 0
                    ? canAddBooks ? "Add the first book from your seat or share your study status." : "You can still share what you’re working on."
                    : "Or share what you’re working on without a book."}
                </p>}
              </div>
            </div>
            {sharedShelf && <form className="mt-3" onSubmit={e=>{e.preventDefault();setStudy(draftStudy.trim());setLooking(true);}}>
              <label className="text-xs font-medium">Study status · visible to members
                <input type="text" maxLength={80} value={draftStudy} onChange={e=>setDraftStudy(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-line bg-black/20 p-2.5 text-sm"
                  placeholder="Coding, watching an ML lecture…"/>
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <Button type="submit" size="sm" variant="primary" disabled={!draftStudy.trim()}>{study?"Update status":"Share status"}</Button>
                {study && <button type="button" className="library-pill-btn" onClick={()=>{setStudy("");setDraftStudy("");}}>Clear</button>}
                {lookControl}
              </div>
            </form>}
            <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
              <Button size="sm" variant="secondary" onClick={handleStandUpFromSeat}>
                Stand up <kbd className="library-desktop-only ml-1 rounded border border-line/80 bg-canvas/70 px-1 text-[10px] font-sans text-muted">{actionKey}</kbd>
              </Button>
              {allBooks?.length ? (
                <SelectAtDesk books={allBooks} userId={currentUserId} onPick={openBookFromRoom} />
              ) : canAddBooks && (
                <Button size="sm" variant="primary" onClick={openAdd}>
                  <Plus size={14} aria-hidden="true" /> Add first book
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Structured HUD overlay grid */}
      <div className="library-hud-layer">
        {props.roomToolbar ? createPortal(roomTools, props.roomToolbar) : roomTools}
      {/* Middle HUD slot: Active-filter chip + Fallback / Error Banner */}
      <div className="library-hud-middle gap-2">
        {hasFilters && (
          <div
            role="status"
            aria-label="Active catalog filters"
            className="library-plaque inline-flex max-w-full items-center gap-2 rounded-full px-3 py-1.5 text-xs text-ink"
          >
            <span className="truncate font-medium">
              {(() => {
                const parts = describeActiveShelfFilters(
                  { query, statusFilter, readerFilter, noChaptersOnly }, membersById,
                );
                const activeCol = collections.find((c) => c.id === collectionFilter);
                if (activeCol) parts.push(`Collection: ${activeCol.name}`);
                if (tagFilter !== "all") parts.push(`#${tagFilter}`);
                const matchLabel = filteredBooks ? `${filteredBooks.length} ${filteredBooks.length === 1 ? "match" : "matches"}` : "";
                return parts.length > 0 ? `${parts.join(" · ")}${matchLabel ? ` (${matchLabel})` : ""}` : matchLabel || "Filtered";
              })()}
            </span>
            <button
              type="button"
              onClick={onClearAllFilters}
              aria-label="Clear active filters"
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/12 px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            >
              <X size={12} aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        )}
        {roomFailed && (
          <div role="alert" className="library-plaque library-status-banner space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-serif text-sm font-semibold text-ink">
                  Interactive 3D room unavailable
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  {manifestError ?? sceneError}
                  {sceneError && graphicsTier !== "low" && " Retrying uses low graphics for this visit."}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" onClick={handleRetryLibrary}>
                <RefreshCw size={13} aria-hidden="true" /> Retry library
              </Button>
              <Button
                size="sm"
                variant="ghost"
                ref={browseCatalogRef}
                onClick={() => { findOrigin.current = "fallback"; setActiveSheet("find"); }}
              >
                <Search size={13} aria-hidden="true" /> Browse catalog
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom HUD row: left controls, center hover caption, right empty prompt / room chat */}
      <div className="library-hud-bottom" style={{ marginRight: sheetWidthPx ? sheetWidthPx + 12 : 0 }}>
      {/* Resume, section navigation and walking controls */}
      <div className="library-hud-bottom-left">
        {sceneReady && !roomFailed && !restoring && browsing && walking && mySlot != null &&
          localSeat === undefined && !activeSheet && !whiteboardOpen && !audio.dial &&
          !readingBookId && <RoomJoystick onMove={steer} />}
        {!isGuest && music.currentTrack && activeSheet !== "music" && !readingBookId && (
          <MusicMiniPlayer music={music} onExpand={() => setActiveSheet("music")} />
        )}
        {!isGuest && continueReading && !heldBook && !activeSheet && (
          <ContinueReadingCard
            className={walking ? "library-desktop-only" : undefined}
            book={continueReading.book}
            meta={continueReading.meta}
            onOpen={() => {
              openBookFromRoom(continueReading.book.id, null, {
                bookId: continueReading.book.id,
                chapterId: continueReading.reader.current_chapter_id ?? null,
              });
            }}
          />
        )}

        {/* Section overflow navigation when a space exceeds 1,780 books */}
        {layout && layout.sectionsCount > 1 && sectionRange && (
          <div className="library-plaque flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs">
            <button
              type="button"
              disabled={section === 0}
              onClick={() => setSection((s) => Math.max(0, s - 1))}
              aria-label="Previous stack section"
              className="rounded p-1 text-muted hover:text-ink disabled:opacity-40"
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <span className="font-medium tabular-nums">
              Section {section + 1}/{layout.sectionsCount} · Books {sectionRange.startIndex + 1}–{sectionRange.endIndex} of {layout.totalBooks}
            </span>
            <button
              type="button"
              disabled={section >= layout.sectionsCount - 1}
              onClick={() => setSection((s) => Math.min(layout.sectionsCount - 1, s + 1))}
              aria-label="Next stack section"
              className="rounded p-1 text-muted hover:text-ink disabled:opacity-40"
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {sceneReady && !roomFailed && (
          <div className="library-bottom-left-row">
            <div className={`library-plaque library-walk-controls ${!walking || activeSheet ? "library-desktop-only" : ""}`} aria-label="Room controls">
              {!walking && (
                <button type="button" className="library-bar-btn" onClick={() => canvasRef.current?.walkAround(true)}>
                  <Footprints size={15} aria-hidden="true" />
                  <span>Walk</span>
                </button>
              )}
              {walking && !activeSheet && (
                <div className="library-walk-help">
                  <button
                    type="button"
                    className="library-bar-btn library-perspective-btn"
                    aria-pressed={cameraPerspective === "third-person"}
                    aria-keyshortcuts="v"
                    aria-label={cameraPerspective === "third-person" ? "Third-person view active, switch to first person" : "First-person view active, switch to third person"}
                    title="Switch between third-person and first-person view (V)"
                    onClick={toggleCameraPerspective}
                  >
                    {cameraPerspective === "third-person" ? <UserRound size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                    <span>{cameraPerspective === "third-person" ? "3rd" : "1st"}</span>
                    <kbd aria-hidden="true" className="library-bar-kbd library-desktop-only">V</kbd>
                  </button>
                  <span className="library-bar-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="library-bar-btn"
                    aria-label={upstairs ? "Walk downstairs" : "Walk upstairs"}
                    title={upstairs ? "Walk downstairs" : "Walk upstairs"}
                    onClick={() => canvasRef.current?.goToStairs()}
                  >
                    <ArrowUpDown size={14} aria-hidden="true" />
                    <span className="library-bar-label">{upstairs ? "Downstairs" : "Upstairs"}</span>
                  </button>
                  {sharedShelf && rights?.radio !== false && !upstairs && localSeat == null && (
                    <button
                      type="button"
                      className="library-bar-btn"
                      aria-label="Find globe radio"
                      title="Find globe radio"
                      onClick={() => canvasRef.current?.goRadio()}
                    >
                      <Radio size={14} aria-hidden="true" />
                      <span className="library-bar-label">Radio</span>
                    </button>
                  )}
                  {sharedShelf && rights?.board !== false && <button
                    type="button"
                    className="library-bar-btn"
                    aria-label="Open whiteboard"
                    title="Open whiteboard"
                    onClick={() => canvasRef.current?.goWhiteboard()}
                  >
                    <PenTool size={14} aria-hidden="true" />
                    <span className="library-bar-label">Board</span>
                  </button>}
                </div>
              )}
              {!isGuest && <button
                type="button"
                className="library-bar-btn"
                aria-label="Open library guide"
                title="Library guide & controls"
                onClick={() => { startPosition.current = null; setMoved(false); setGuide(true); }}
              >
                <CircleHelp size={15} aria-hidden="true" />
                <span className={walking && !activeSheet ? "library-guide-label" : undefined}>Guide</span>
              </button>}
              {import.meta.env.DEV && !isGuest && (
                <button type="button" className="library-bar-btn" aria-pressed={debugVisible}
                  onClick={() => setDebugVisible(value => !value)}>
                  <span>Debug</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom-center slot: contextual interaction prompts and hover captions never collide with left bar */}
      <div className="library-hud-bottom-center">
        {hoveredBook && (!activeSheet || activeSheet === "bay") ? (
          <div className="library-plaque library-hover-caption" role="status" aria-live="polite">
            <p dir="auto" className="truncate font-serif text-sm font-semibold text-ink">
              {hoveredBook.title}
            </p>
            {(hoveredBook.author || (guest && hoveredBook.tags?.[0])) && (
              <p dir="auto" className="truncate text-xs text-muted">
                {[hoveredBook.author, guest ? hoveredBook.tags?.[0] : undefined].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
        ) : hoverHint && !activeSheet ? (
          <div className="library-plaque library-hover-caption" role="status" aria-live="polite">
            <p dir="auto" className="truncate font-serif text-sm font-semibold text-ink">
              {hoverHint.label}
            </p>
            {hoverHint.sublabel && (
              <p dir="auto" className="truncate text-xs text-muted">
                {hoverHint.sublabel}
              </p>
            )}
            {hoverHint.sublabel === "Search catalog" && <NextClubSession />}
          </div>
        ) : null}

        {walking && !audio.dial && (heldBook || action) && !activeSheet && !readingBookId && localSeat === undefined && (
          <section className="library-plaque library-carry-hud" aria-label={heldBook ? "Held book" : "Nearby action"}>
            {heldBook ? <BookOpen size={18} className="shrink-0 text-accent" /> :
              action === "Open shelf" ? <Library size={16} className="shrink-0 text-accent" /> : null}
            <div className="min-w-0 flex-1">
              {heldBook && <p className="truncate text-sm font-semibold text-ink" dir="auto">{cardsById.get(heldBook.id)?.title}</p>}
              <p className="truncate text-xs text-muted" aria-live="polite">
                {action === "Tune radio" ? "Globe radio" : action === "Use whiteboard" ? "Reading room whiteboard" : action === "Sit on sofa" ? "Sofa available" : action === "Sit" ? "Chair available" : action === "Open shelf" ? "Shelves nearby" :
                  action === "Finish climb" ? "W to continue · S to reverse" :
                  action ? "Face the stairs and walk forward" : nearbyReader ? `${nearbyReader.name} is nearby` : "Choose a chair marker"}
              </p>
            </div>
            {heldBook && nearbyReader && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={handoff.busy}
                aria-label={`Hand ${cardsById.get(heldBook.id)?.title ?? "book"} to ${nearbyReader.name}`}
                onClick={() => void handoff.offerBook(nearbyReader.userId)}
              >
                Hand to {nearbyReader.name.split(/\s+/)[0]}
              </Button>
            )}
            {heldBook && <button type="button" className="library-bar-btn" aria-label="Put book back" onClick={() => { handoff.cancelIfHolding(heldBook.id); setHeldBook(undefined); }}>
              <X size={15} aria-hidden="true" />
            </button>}
            {action && <Button type="button" size="sm" variant="primary" className="shrink-0 whitespace-nowrap" onClick={() => canvasRef.current?.interact()}>
              {action} <kbd className="library-bar-kbd library-desktop-only">{actionKey}</kbd>
            </Button>}
          </section>
        )}
      </div>

      {/* Stack nearby actions above chat, clear of the shelf inspector. */}
      <div className="library-hud-bottom-right">
        {allBooks && allBooks.length === 0 && !activeSheet ? (
          <aside className="library-plaque library-empty-banner space-y-2.5" aria-label="Empty library">
            <p className="font-serif text-base font-medium text-ink">
              The shelves are waiting
            </p>
            <p className="text-xs leading-relaxed text-muted">
              No books yet in {space.name}. {canAddBooks ? "Add your first volume to place it on North Stacks · Bay 1." : "Books added by members will appear on the shelves."}
            </p>
            {canAddBooks && (
              <Button size="sm" variant="primary" onClick={openAdd}>
                <Plus size={14} aria-hidden="true" /> Add first book
              </Button>
            )}
          </aside>
        ) : null}
        {space.id !== PUBLIC_SPACE && sceneReady && !roomFailed && !isGuest && rights?.chat !== false && (
          <RoomChat key={space.id} presence={presence} members={membersById} currentUserId={currentUserId}
            hidden={Boolean(readingBookId) || player.reading || sheetHeightPx > 0 || whiteboardOpen} />
        )}
      </div>
      </div>

      <BookHandoffOverlay
        incoming={handoff.incomingOffers}
        outgoing={handoff.pendingOutgoing}
        cardsById={cardsById}
        membersById={membersById}
        busy={handoff.busy}
        onAccept={(offer) => void handoff.acceptOffer(offer)}
        onDecline={(offer) => void handoff.declineOffer(offer)}
        onCancelOutgoing={() => void handoff.cancelOutgoing()}
      />

      {/* Contextual Side / Bottom Sheet */}
      {activeSheet === "music" && (
        <MusicPanel music={music} onClose={closeActiveSheet} panelRef={sheetRef} />
      )}
      {activeSheet && activeSheet !== "music" && (
        <aside
          ref={sheetRef}
          id="library-accessible-catalog"
          aria-label={
            activeSheet === "bay"
              ? activeBayEntry?.bay.label ?? "Shelf bay"
              : activeSheet === "find"
                ? "Find and filter books"
                : activeSheet === "people"
                  ? "People in this library"
                  : "Library tools"
          }
          data-sheet={activeSheet}
          data-library-bay={activeSheet === "bay" ? "" : undefined}
          className="library-plaque library-sheet"
        >
          <div className="library-sheet-header">
            <div className="min-w-0">
              <h2 className="truncate font-serif text-base font-semibold text-ink">
                {activeSheet === "bay" && (
                  (guest && activeBayEntry ? guest.bayTitles.get(activeBayEntry.bay.id) : undefined) ??
                  (activeBayEntry && signage.names.get(activeBayEntry.bay.id)) ??
                  activeBayEntry?.bay.label ??
                  "Shelf bay"
                )}
                {activeSheet === "find" && "Find a book"}
                {activeSheet === "people" && "In the library"}
                {activeSheet === "more" && "Library tools"}
              </h2>
              {activeSheet === "bay" && activeBayEntry && (
                <p className="text-xs text-muted tabular-nums">
                  {guest
                    ? `${activeBayEntry.bay.label} · ${activeBayEntry.bookIds.length} ${activeBayEntry.bookIds.length === 1 ? "book" : "books"}`
                    : `${activeBayEntry.bookIds.length} ${activeBayEntry.bookIds.length === 1 ? "book" : "books"} · capacity ${activeBayEntry.capacity}`}
                </p>
              )}
              {activeSheet === "people" && (
                <p className="text-xs text-muted tabular-nums">
                  {presence.onlineCount} online · {totalMembersCount}/{maxMembers} members
                </p>
              )}
            </div>
            {activeSheet === "bay" ? (
              <div className="flex shrink-0">
                <button type="button" className="library-icon" aria-label="Prev bay" title="Previous bay" onClick={() => handleStepBay(-1)}><ChevronLeft size={17} /></button>
                <button type="button" className="library-icon" aria-label="Next bay" title="Next bay" onClick={() => handleStepBay(1)}><ChevronRight size={17} /></button>
                <button type="button" className="library-icon" aria-label="Minimize shelf" title="Minimize shelf" onClick={closeActiveSheet}><Minus size={17} /></button>
              </div>
            ) : (
              <button
                type="button"
                onClick={closeActiveSheet}
                aria-label="Close panel"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-canvas hover:text-ink"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>

          {activeSheet === "bay" && (
            <div className="library-row-picker" role="group" aria-label="Shelf row">
              <span className="text-xs font-medium text-muted">
                {guest && row && guest.rowSubjects.get(row.id) ? guest.rowSubjects.get(row.id) : "Row"}
              </span>
              {rows.map((item, index) => {
                const count = rowBooks[index]?.length ?? 0;
                const rowSubject = guest?.rowSubjects.get(item.id) ?? signage.names.get(item.id);
                const label = rowSubject
                  ? `${rowSubject}, ${count} ${count === 1 ? "book" : "books"}`
                  : `Row ${index + 1}, ${count} ${count === 1 ? "book" : "books"}`;
                return (
                  <button key={item.id} type="button" className="library-icon" data-row={index + 1}
                    aria-label={label} title={label} aria-pressed={item === row}
                    onClick={() => {
                      if (focusedBayId && item !== row) handleFocusBay(focusedBayId, item.id);
                    }}>
                    {index + 1}
                    {count > 0 && <span aria-hidden="true" />}
                  </button>
                );
              })}
              {canAddBooks && <button className="library-icon ml-auto" type="button" aria-label="Add volume"
                title={`Add a book to row ${rowIndex + 1}`} onClick={openAdd}><Plus size={17} /></button>}
            </div>
          )}
          <div
            className={activeSheet === "people" ? "library-sheet-body" : "library-sheet-body space-y-3"}
            key={activeSheet === "bay" ? row?.id : activeSheet}
          >
            {activeSheet === "bay" && (
              <>
                {sharedShelf && activeBayEntry && row && (
                  <>
                    {(props.shelfEditor || signage.names.has(row.id)) && (
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm text-muted" dir="auto">
                          {signage.names.get(row.id) ?? activeBayEntry.bay.label}
                        </span>
                        {props.shelfEditor && (sharedLabels.failed
                          ? <Button size="sm" variant="ghost" onClick={sharedLabels.reload}>Retry labels</Button>
                          : <Button size="sm" variant="ghost" className="ml-auto shrink-0" disabled={!sharedLabels.ready}
                              onClick={() => setEditingLabel(true)}>
                              <Pencil size={13} aria-hidden="true" /> Label shelf
                            </Button>)}
                      </div>
                    )}
                    <ShelfJump jumps={signage.jumps} focus={handleFocusBay} />
                  </>
                )}
                {visibleBooks.length === 0 ? (
                  <div className="py-6 text-center space-y-3">
                    <p className="font-serif text-base text-ink">Row {rowIndex + 1} is empty</p>
                    {canAddBooks && <Button size="sm" variant="primary" onClick={openAdd}>
                      <Plus size={14} aria-hidden="true" /> Add a book here
                    </Button>}
                  </div>
                ) : (
                  <ul className="library-volumes" aria-label={`Books in ${activeBayEntry?.bay.label ?? "bay"}, row ${rowIndex + 1}`}>
                    {visibleBooks.map((book) => {
                      const dimmed = matchingBookIds !== null && !matchingBookIds.has(book.id);
                      const mine = book.readers.find((r) => r.user_id === currentUserId);
                      const myStatus = mine ? resolveReadingStatus(mine) : null;
                      return (
                        <li key={book.id} className="flex items-center gap-1">
                          <button
                            type="button"
                            onMouseEnter={() => setHoveredBookId(book.id)}
                            onMouseLeave={() => setHoveredBookId((cur) => (cur === book.id ? null : cur))}
                            data-bay-book={book.id}
                            aria-current={book.id === focusedBookId || undefined}
                            onFocus={() => setFocusedBookId(book.id)}
                            title={`Pick up ${book.title}`}
                            onClick={(event) => openBookFromRoom(book.id, event.currentTarget.querySelector("img")?.getBoundingClientRect())}
                            className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-accent ${
                              dimmed ? "opacity-45" : ""
                            }`}
                          >
                            <BookCover
                              id={book.id}
                              title={book.title}
                              cover={book.cover}
                              size="sm"
                              decorative
                              className="h-12 w-8 shrink-0 rounded-[2px]"
                            />
                            <span className="min-w-0 flex-1">
                              <span dir="auto" className="block truncate font-serif text-sm font-medium text-ink">
                                {book.title}
                              </span>
                              <span className="flex items-center gap-1.5 text-xs text-muted">
                                {book.author && (
                                  <span dir="auto" className="truncate">{book.author}</span>
                                )}
                              </span>
                              {myStatus && (
                                <span className="mt-0.5 inline-block text-[11px] font-medium text-accent">
                                  {READING_STATUS_META[myStatus].label}
                                </span>
                              )}
                            </span>
                            <span className="library-pickup">{isGuest ? "Read" : "Pick up"}</span>
                          </button>
                          {props.shelfEditor && <button type="button" aria-label={`Move ${book.title}`}
                            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-3 text-xs font-medium text-muted hover:bg-canvas hover:text-ink"
                            onClick={() => setMovingId(book.id)}><ArrowLeftRight size={14}/>Move</button>}
                          {canDeleteBooks && (
                            <BookDeleteMenu
                              bookTitle={book.title}
                              onMoveToTrash={() =>
                                setTrashTarget({ id: book.id, title: book.title, author: book.author, version: book.version })
                              }
                              onDeletePermanently={() =>
                                setPurgeTarget({ id: book.id, title: book.title, author: book.author, version: book.version })
                              }
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}

            {/* FIND & FILTER SHEET */}
            {activeSheet === "find" && (
              <>
                <NextClubSession onOpen={() => { closeActiveSheet(); onOpenStudy(); }} />
                <label className="flex h-10 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 text-muted">
                  <Search size={15} className="shrink-0" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    autoFocus={findOrigin.current !== null}
                    type="search"
                    aria-label={isGuest ? "Search by title or author" : "Search shelf"}
                    placeholder={isGuest ? "Search by title or author…" : "Search title, author, tag, or series…"}
                    value={query}
                    onChange={(e) => onQueryChange(e.target.value)}
                    className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  />
                </label>

                {guest ? (
                  <div className="space-y-2">
                    <SelectMenu
                      aria-label="Filter by subject"
                      value={guest.selectedSubject}
                      onChange={guest.onSelectSubject}
                      options={[
                        { value: "", label: `All subjects (${totalBooksCount})` },
                        ...guest.subjectAnchors.map((item) => ({
                          value: item.subject,
                          label: `${item.label} (${item.count})`,
                        })),
                      ]}
                    />
                    <p className="rounded-lg border border-line/70 bg-canvas/60 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
                      Read-only guest mode · Browse &amp; read free.{" "}
                      <a href={location.pathname} className="font-medium text-accent underline underline-offset-2">
                        Sign in
                      </a>{" "}
                      to upload your own books &amp; PDFs, save progress or notes, edit shelves, or study with friends.
                    </p>
                  </div>
                ) : (
                  <>
                <ShelfJump jumps={signage.jumps} focus={handleFocusBay} />
                <div role="group" aria-label="My reading progress" className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { value: "all", label: "All", count: myProgressCounts.all },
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
                          onReaderFilterChange("all");
                          onStatusFilterChange(item.value);
                        }}
                        className={
                          active
                            ? "inline-flex min-h-8 items-center gap-1 rounded-full bg-accent px-3 text-xs font-medium text-surface"
                            : "inline-flex min-h-8 items-center gap-1 rounded-full border border-line bg-canvas px-3 text-xs font-medium text-muted hover:text-ink"
                        }
                      >
                        <span>{item.label}</span>
                        <span className="text-[11px] opacity-80 tabular-nums">{item.count}</span>
                      </button>
                    );
                  })}
                </div>

                <p className="text-xs text-muted">Sorting changes this list only. Books stay in their shelf positions.</p>
                <div className="grid grid-cols-2 gap-2">
                  <SelectMenu
                    aria-label="Filter by reading status"
                    value={statusFilter}
                    onChange={(v) => onStatusFilterChange(v as ReadingStatusFilter)}
                    options={READING_STATUS_FILTER_OPTIONS}
                  />
                  <SelectMenu
                    aria-label="Sort books"
                    value={sort}
                    onChange={(v) => onSortChange(v as ShelfSort)}
                    options={SHELF_SORT_OPTIONS}
                  />
                  <SelectMenu
                    aria-label="Filter by reader"
                    value={readerFilter}
                    onChange={(v) => onReaderFilterChange(v as ReaderFilter)}
                    options={[
                      { value: "all", label: "All readers" },
                      { value: "active", label: "With active readers" },
                    ]}
                    groups={
                      members.length > 0
                        ? [
                            {
                              label: "Space members",
                              options: members.map((m) => ({
                                value: m.profile.id,
                                label:
                                  m.profile.id === currentUserId
                                    ? `${m.profile.display_name} (you)`
                                    : m.profile.display_name,
                              })),
                            },
                          ]
                        : undefined
                    }
                  />
                  <button
                    type="button"
                    aria-pressed={noChaptersOnly}
                    onClick={onToggleNoChapters}
                    className={
                      noChaptersOnly
                        ? "h-10 rounded-lg border border-accent bg-accent/12 px-2.5 text-xs font-medium text-accent"
                        : "h-10 rounded-lg border border-line bg-canvas px-2.5 text-xs font-medium text-muted hover:text-ink"
                    }
                  >
                    No chapters
                  </button>
                  {collections.length > 0 && (
                    <SelectMenu
                      aria-label="Filter by collection"
                      value={collectionFilter}
                      onChange={onCollectionFilterChange}
                      options={[
                        { value: "all", label: "All collections" },
                        ...collections.map((c) => ({ value: c.id, label: `${c.name} (${c.book_count})` })),
                      ]}
                    />
                  )}
                  {availableTags.length > 0 && (
                    <SelectMenu
                      aria-label="Filter by tag"
                      value={tagFilter}
                      onChange={onTagFilterChange}
                      options={[
                        { value: "all", label: "All tags" },
                        ...availableTags.map((t) => ({ value: t, label: `#${t}` })),
                      ]}
                    />
                  )}
                </div>
                  </>
                )}

                <div className="flex items-center justify-between gap-2 text-xs text-muted">
                  <p role="status" aria-label="Book result count" aria-live="polite" className="tabular-nums">
                    {resultSummary || `${totalBooksCount} books`}
                  </p>
                  <div className="flex items-center gap-2">
                    {hasFilters && (
                      <button
                        type="button"
                        onClick={onClearAllFilters}
                        className="font-medium text-accent underline underline-offset-4"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                </div>

                {!filteredBooks ? (
                  <LoadingState compact label="Loading catalog…" />
                ) : filteredBooks.length === 0 ? (
                  <EmptyState className="p-4" title={totalBooksCount === 0 ? "No books yet" : "No matches"}
                    action={hasFilters ? (
                      <Button size="sm" variant="secondary" onClick={onClearAllFilters}>
                        Clear filters
                      </Button>
                    ) : (
                      canAddBooks && (
                        <Button size="sm" variant="primary" onClick={openAdd}>
                          <Plus size={14} aria-hidden="true" /> Add book
                        </Button>
                      )
                    )} />
                ) : (
                  <ul className="space-y-1.5" aria-label="Matching books">
                    {filteredBooks.map((book) => {
                      const placement = layout?.byBookId.get(book.id);
                      const category = placement && (signage.names.get(placement.address.rowId) ?? signage.names.get(placement.address.bayId));
                      const bayLabel = placement
                        ? manifest?.bays.find((b) => b.id === placement.address.bayId)?.label
                        : null;
                      return (
                        <li
                          key={book.id}
                          className="flex items-center gap-2.5 rounded-xl border border-line/80 bg-canvas/65 p-2"
                        >
                          <BookCover
                            id={book.id}
                            title={book.title}
                            cover={book.cover}
                            size="sm"
                            decorative
                            className="h-11 w-7 shrink-0 rounded-[2px]"
                          />
                          <div className="min-w-0 flex-1">
                            <p dir="auto" className="truncate font-serif text-sm font-medium text-ink">
                              {book.title}
                            </p>
                            <p dir="auto" className="truncate text-[11px] text-muted">
                              {book.author || bayLabel || "Shelved"}{category && ` · ${category}`}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {placement && !roomFailed && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleLocateBook(book.id)}
                                aria-label={`Locate ${book.title} on shelf`}
                                className="px-2 text-xs"
                              >
                                <MapPin size={13} aria-hidden="true" />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={(event) => openBookFromRoom(book.id, event.currentTarget.querySelector("img")?.getBoundingClientRect())}
                              className="px-2.5 text-xs"
                            >
                              {isGuest ? "Read" : "Open"}
                            </Button>
                            {canDeleteBooks && (
                              <BookDeleteMenu
                                bookTitle={book.title}
                                onMoveToTrash={() =>
                                  setTrashTarget({ id: book.id, title: book.title, author: book.author, version: book.version })
                                }
                                onDeletePermanently={() =>
                                  setPurgeTarget({ id: book.id, title: book.title, author: book.author, version: book.version })
                                }
                              />
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}

            {/* PEOPLE & PRESENCE SHEET */}
            {activeSheet === "people" && (
              <>
                <div className="people-room-state">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{presence.myState === "reading" ? "Reading" : walking ? "Exploring" : "Browsing"}</p>
                    <p className="truncate text-xs text-muted">{space.name}</p>
                  </div>
                  {presence.manualReading ? (
                    <Button size="sm" variant="secondary" onClick={presence.stopManualReading}>End reading</Button>
                  ) : (
                    <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap"
                      aria-keyshortcuts="ArrowUp ArrowLeft ArrowDown ArrowRight"
                      onClick={() => { canvasRef.current?.walkAround(true); setActiveSheet(null); }}
                      disabled={!sceneReady || presence.pdfReading}>
                      <Footprints size={14}/> Walk in room
                    </Button>
                  )}
                </div>

                <RoomSoundPanel audio={audio} onOpenMusic={() => setActiveSheet("music")} />
                {isSpaceFull && (
                  <div className="rounded-xl border border-warning-border bg-warning-soft p-2.5 text-xs text-ink">
                    This space has all {maxMembers} members. A spot opens when someone leaves.
                  </div>
                )}

                {presence.status === "unavailable" && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-canvas/70 p-2.5 text-xs text-muted">
                    <span>Live presence temporarily unavailable.</span>
                    <Button size="sm" variant="ghost" onClick={presence.retry}>
                      Retry
                    </Button>
                  </div>
                )}

                <div className="space-y-1.5">
                  <h3 className="text-[11px] font-semibold tracking-wider text-muted uppercase">
                    In the room now ({onlineMembers.length})
                  </h3>
                  {onlineMembers.length === 0 ? (
                    <p className="text-xs text-muted">No one else is visibly in the room right now.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {onlineMembers.map((member) => {
                        const pEntry = presenceByUserId.get(member.profile.id);
                        const isSelf = member.profile.id === currentUserId;
                        const isSelected = selectedReaderId === member.profile.id;
                        const isReading = pEntry?.state === "reading";
                        const title = pEntry?.pose?.book_id && cardsById.get(pEntry.pose.book_id)?.title;
                        return (
                          <li
                            key={member.profile.id}
                            className={`flex items-center gap-2.5 rounded-xl border p-2 ${
                              isSelected ? "border-accent bg-accent/10" : "border-line/80 bg-canvas/65"
                            }`}
                          >
                            <Avatar
                              name={member.profile.display_name}
                              avatarUrl={member.profile.avatar_url}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <p dir="auto" className="text-sm font-medium leading-snug text-ink">
                                {member.profile.display_name}
                                {isSelf && <span className="ml-1 text-xs font-normal text-muted">(you)</span>}
                              </p>
                              <p className="text-[11px] font-medium text-accent">
                                {pEntry?.pose?.camera && <Video aria-label="Camera on" className="mr-1 inline" size={12}/>}
                                {pEntry?.pose?.voice && (pEntry.pose.mic ? <Mic className="mr-1 inline" size={12}/> : <MicOff className="mr-1 inline" size={12}/>)}
                                <span className="break-words">{title ? (isReading ? "Reading · " : "Carrying · ") + title : pEntry?.pose?.study || (isReading ? "Reading · seated" : pEntry?.pose?.seat != null ? "Browsing · seated" : pEntry?.pose ? `Browsing · ${pEntry.pose.zone}` : "Browsing · at the stacks")}</span>
                              </p>
                            </div>
                            <div className="people-member-actions">
                              {!isSelf && heldBook && !readingBookId && presence.status === "live" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isSelected ? "primary" : "secondary"}
                                  disabled={handoff.busy || handoff.pendingOutgoing?.to === member.profile.id}
                                  aria-label={`Hand ${cardsById.get(heldBook.id)?.title ?? "book"} to ${member.profile.display_name}`}
                                  onClick={() => void handoff.offerBook(member.profile.id)}
                                  className="mr-1 px-2 text-[11px]"
                                >
                                  {handoff.pendingOutgoing?.to === member.profile.id ? "Pending…" : "Hand book"}
                                </Button>
                              )}
                              {!isSelf && (
                                <button
                                  type="button"
                                  className="library-icon"
                                  aria-pressed={audio.muted.has(member.profile.id)}
                                  onClick={() => audio.toggleUser(member.profile.id)}
                                  aria-label={(audio.muted.has(member.profile.id) ? "Unmute " : "Mute ") + member.profile.display_name}
                                  title={(audio.muted.has(member.profile.id) ? "Unmute " : "Mute ") + member.profile.display_name}
                                >
                                  {audio.muted.has(member.profile.id) ? <VolumeX size={15} /> : <Volume2 size={15} />}
                                </button>
                              )}
                              {!isSelf && pEntry?.slot !== null && pEntry?.slot !== undefined && !roomFailed && (
                                <button
                                  type="button"
                                  className="library-icon"
                                  onClick={() => handleLocateReader(member.profile.id)}
                                  aria-label={`Locate ${member.profile.display_name}`}
                                  title={`Locate ${member.profile.display_name}`}
                                >
                                  <MapPin size={15} aria-hidden="true" />
                                </button>
                              )}
                              {member.profile.portfolio_public && member.profile.handle && (
                                <button
                                  type="button"
                                  className="library-icon"
                                  onClick={() => onOpenPortfolio(member.profile.handle!)}
                                  aria-label={`View ${member.profile.display_name}’s profile`}
                                  title={`View ${member.profile.display_name}’s profile`}
                                >
                                  <UserRound size={15} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {offlineMembers.length > 0 && (
                  <div className="space-y-1.5">
                    <h3 className="text-[11px] font-semibold tracking-wider text-muted uppercase">
                      Away ({offlineMembers.length})
                    </h3>
                    <ul className="space-y-1">
                      {offlineMembers.map((member) => (
                        <li
                          key={member.profile.id}
                          className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-muted"
                        >
                          <Avatar
                            name={member.profile.display_name}
                            avatarUrl={member.profile.avatar_url}
                            size="xs"
                          />
                          <span dir="auto" className="min-w-0 flex-1 truncate text-xs font-medium text-ink/80">
                            {member.profile.display_name}
                          </span>

                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenMembers();
                    }}
                  >
                    <Users size={13} aria-hidden="true" /> {isOwner?"Manage members":"Members & reports"}
                  </Button>
                  {canSeeInvites && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setActiveSheet(null);
                        onOpenInvites();
                      }}
                    >
                      <Mail size={13} aria-hidden="true" /> Invites
                    </Button>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-muted">Position, activity and chat are shared with members. PDFs and notes are private.</p>
              </>
            )}

            {/* Library tools */}
            {activeSheet === "more" && (
              <div className="library-tools-list">
                {mood.controls}
                <h3>Study</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => setActiveSheet("music")}
                >
                  <Music2 size={15} className="text-accent" aria-hidden="true" />
                  <span className="truncate">
                    {music.currentTrack
                      ? `Personal music · ${music.currentTrack.title}`
                      : "Personal music"}
                  </span>
                </Button>
                {sharedShelf && <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    if(rights?.board!==false)setWhiteboardOpen(true);
                  }}
                >
                  <PenTool size={15} className="text-accent" aria-hidden="true" />
                  <span>{rights?.board===false?"Whiteboard disabled by owner":"Whiteboard (Excalidraw)"}</span>
                </Button>}
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenStudy();
                  }}
                >
                  <Timer size={15} className="text-accent" aria-hidden="true" />
                  <span>
                    <StudyMenuLabel />
                  </span>
                </Button>
                {sharedShelf && <>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenActivity();
                  }}
                >
                  <Bell size={15} className="text-muted" aria-hidden="true" />
                  <span>Activity feed</span>
                  {hasActivityUnread && <span className="ml-auto h-2 w-2 rounded-full bg-accent" />}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenCollections();
                  }}
                >
                  <FolderOpen size={15} className="text-muted" aria-hidden="true" />
                  <span>Collections</span>
                </Button>
                <h3>Manage library</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenMembers();
                  }}
                >
                  <Users size={15} className="text-muted" aria-hidden="true" />
                  <span>Members ({totalMembersCount}/{maxMembers})</span>
                </Button>
                </>}
                {canSeeInvites && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenInvites();
                    }}
                  >
                    <Mail size={15} className="text-muted" aria-hidden="true" />
                    <span>Invites</span>
                  </Button>
                )}
                {canTransferCatalog && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenTransfer();
                    }}
                  >
                    <ArrowLeftRight size={15} className="text-muted" aria-hidden="true" />
                    <span>
                      {canAddBooks && canExportCatalog
                        ? "Import / export"
                        : canExportCatalog
                          ? "Export catalog"
                          : "Import books"}
                    </span>
                  </Button>
                )}
                {canAddBooks && onOpenBulkPdfImport && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenBulkPdfImport();
                    }}
                  >
                    <Plus size={15} className="text-muted" aria-hidden="true" />
                    <span>Bulk import PDFs</span>
                  </Button>
                )}
                {canDeleteBooks && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={
                      trashCount > 0
                        ? `Trash, ${trashCount} ${trashCount === 1 ? "deleted book" : "deleted books"}`
                        : undefined
                    }
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={() => {
                      setActiveSheet(null);
                      onOpenTrash();
                    }}
                  >
                    <Trash2 size={15} className="text-muted" aria-hidden="true" />
                    <span>Trash</span>
                    {trashCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="ml-auto rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-surface tabular-nums"
                      >
                        {trashCount}
                      </span>
                    )}
                  </Button>
                )}
                <h3>Controls &amp; help</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={cameraPerspective === "third-person"}
                  aria-keyshortcuts="v"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={toggleCameraPerspective}
                >
                  {cameraPerspective === "third-person"
                    ? <UserRound size={15} className="text-accent" aria-hidden="true" />
                    : <Eye size={15} className="text-muted" aria-hidden="true" />}
                  <span>Camera view</span>
                  <span className="ml-auto text-xs text-muted">
                    {cameraPerspective === "third-person" ? "3rd person" : "1st person"}
                  </span>
                </Button>
                <div className="px-2 py-1">
                  <GraphicsSelector value={graphicsTier} onChange={tier => {
                    setSafeMode(false);
                    graphics.choose(tier);
                  }} />
                </div>
                <div className="flex items-center gap-2 px-3 py-1 text-sm">
                  <Keyboard size={16}/> Interact key
                  <SelectMenu className="ml-auto" size="sm" align="right" aria-label="Interact key" value={actionKey}
                    options={["E","F","R"].map(key => ({label:key, value:key}))}
                    onChange={value => {
                      const key = value as ActionKey;
                      setActionKey(key);
                      try { localStorage.setItem("shelf.interact", key); } catch { /* session only */ }
                    }} />
                </div>
                <Button size="sm" variant="ghost" onClick={() => { setActiveSheet(null); startPosition.current = null; setMoved(false); setGuide(true); }}>
                  <CircleHelp size={16} /> Library guide
                </Button>
                {!reducedMotion && (
                  <Button size="sm" variant="ghost" aria-pressed={footsteps} onClick={() => {
                    setFootsteps(!footsteps);
                    try { localStorage.setItem("shelf.steps", footsteps ? "off" : "on"); } catch { /* session only */ }
                  }}>
                    <Footprints size={16} /> Footsteps <span className="ml-auto text-xs text-muted">{footsteps ? "On" : "Off"}</span>
                  </Button>
                )}
                {!reducedMotion && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={sound}
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={onToggleSound}
                  >
                    {sound ? <Volume2 size={15} className="text-muted" aria-hidden="true" /> : <VolumeX size={15} className="text-muted" aria-hidden="true" />}
                    <span>Book sounds</span><span className="ml-auto text-xs text-muted">{sound ? "On" : "Off"}</span>
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    onOpenShortcuts();
                  }}
                >
                  <Keyboard size={15} className="text-muted" aria-hidden="true" />
                  <span>Keyboard shortcuts</span>
                </Button>
                <h3>Feedback &amp; info</h3>
                {currentUserId !== "library-guest" && <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => {
                    setActiveSheet(null);
                    if (onOpenFeedback) onOpenFeedback();
                    else setFeedbackOpen(true);
                  }}
                >
                  <MessageSquarePlus size={15} className="text-accent" aria-hidden="true" />
                  <span>Send feedback</span>
                </Button>}
                <a href="/licenses.txt" target="_blank" rel="noreferrer"
                  className="block rounded px-2.5 py-2 text-xs text-muted hover:text-ink focus-visible:underline">
                  Source code and licenses
                </a>
                {isOwner && (
                  <details>
                    <summary>Space settings</summary>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-10 w-full justify-start gap-2.5 text-sm"
                      onClick={() => {
                        setActiveSheet(null);
                        onOpenRename();
                      }}
                    >
                      <Pencil size={15} className="text-muted" aria-hidden="true" />
                      <span>Rename space</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-10 w-full justify-start gap-2.5 text-sm text-danger-text hover:bg-danger-soft"
                      onClick={() => {
                        setActiveSheet(null);
                        onOpenDeleteSpace();
                      }}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                      <span>Delete space</span>
                    </Button>
                  </details>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Mobile thumb-accessible bottom dock */}
      {!activeSheet && (
        <nav aria-label="Library actions" className="library-plaque library-mobile-dock">
          {guest ? (
            <>
              <button
                type="button"
                onClick={() => setActiveSheet("find")}
                className="library-mobile-dock-btn"
              >
                <Search size={17} aria-hidden="true" />
                <span>Find</span>
              </button>
              <button
                type="button"
                onClick={() => walking ? shelfLauncherRef.current?.click() : canvasRef.current?.walkAround(true)}
                className="library-mobile-dock-btn"
              >
                {walking ? <Library size={17} aria-hidden="true" /> : <Footprints size={17} aria-hidden="true" />}
                <span>{walking ? "Shelves" : "Walk"}</span>
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.goToStairs()}
                className="library-mobile-dock-btn"
              >
                <ArrowUpDown size={17} aria-hidden="true" />
                <span>{upstairs ? "Downstairs" : "Upstairs"}</span>
              </button>
              <button
                type="button"
                onClick={guest.onCopyLink}
                className="library-mobile-dock-btn"
              >
                <BookOpen size={17} aria-hidden="true" />
                <span>{guest.linkCopied ? "Copied" : "Share"}</span>
              </button>
            </>
          ) : (
            <>
          <button
            type="button"
            ref={mobileFindRef}
            onClick={() => { findOrigin.current = "mobile"; setActiveSheet("find"); }}
            className="library-mobile-dock-btn"
          >
            <Search size={17} aria-hidden="true" />
            <span>Find</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSheet("music")}
            aria-label={music.isPlaying && music.currentTrack ? `Personal music, playing ${music.currentTrack.title}` : "Personal music"}
            className={`library-mobile-dock-btn ${music.isPlaying ? "text-accent" : ""}`}
          >
            <Music2 size={17} aria-hidden="true" />
            <span>Music</span>
          </button>
          <button
            type="button"
            onClick={() => walking ? shelfLauncherRef.current?.click() : canvasRef.current?.walkAround(true)}
            className="library-mobile-dock-btn"
          >
            {walking ? <Library size={17} aria-hidden="true" /> : <Footprints size={17} aria-hidden="true" />}
            <span>{walking ? "Shelf" : "Walk"}</span>
          </button>
          {space.id === PUBLIC_SPACE ? (
            <button type="button" onClick={() => onOpenStudy()} className="library-mobile-dock-btn">
              <Timer size={17} aria-hidden="true" />
              <span>Study</span>
            </button>
          ) : canAddBooks ? (
            <button
              type="button"
              onClick={openAdd}
              className="library-mobile-dock-btn text-accent"
            >
              <Plus size={17} aria-hidden="true" />
              <span>Add</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveSheet("people")}
              className="library-mobile-dock-btn"
            >
              <Users size={17} aria-hidden="true" />
              <span>People</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveSheet("more")}
            className="library-mobile-dock-btn"
          >
            <MoreHorizontal size={17} aria-hidden="true" />
            <span>More</span>
          </button>
            </>
          )}
        </nav>
      )}
      </div>
      {canDeleteBooks && (
        <>
          <MoveBookToTrashDialog
            open={Boolean(trashTarget)}
            spaceId={space.id}
            book={trashTarget}
            onClose={() => setTrashTarget(null)}
            onTrashed={(bookId) => {
              setTrashTarget(null);
              clearLocalBookRefs(bookId);
              showToast("Moved book to trash");
              onBookTrashed?.(bookId);
            }}
          />
          <PurgeBookDialog
            open={Boolean(purgeTarget)}
            spaceId={space.id}
            book={purgeTarget}
            onClose={() => setPurgeTarget(null)}
            onPurged={(result, bookId) => {
              setPurgeTarget(null);
              clearLocalBookRefs(bookId);
              showToast(`Permanently deleted "${result.title}"`);
              onBookPurged?.(result, bookId);
            }}
          />
        </>
      )}
      {editingLabel && sharedShelf && activeBayEntry && row && props.shelfEditor && (
        <ShelfLabelDialog key={space.id} spaceId={space.id} revision={props.shelfEditor.revision}
          bay={activeBayEntry.bay} rowId={row.id} rowNumber={rowIndex + 1}
          labels={sharedLabels.labels} collections={collections} saved={sharedLabels.saved}
          refresh={() => { props.shelfEditor?.refresh(); sharedLabels.reload(); }}
          close={() => setEditingLabel(false)} />
      )}
      {movingBook && layout && manifest && props.shelfEditor && (
        <MoveBookDialog spaceId={space.id} layout={layout} manifest={manifest} book={movingBook}
          revision={props.shelfEditor.revision} refresh={props.shelfEditor.refresh}
          close={() => setMovingId(null)}
          moved={(bay, destination, label) => {
            setMovingId(null);
            handleFocusBay(bay, destination);
            setFocusedBookId(movingBook.bookId);
            showToast(`Moved to ${label}`, { tone: "info" });
          }} />
      )}
      {whiteboardOpen && createPortal(
        <Suspense
          fallback={
            <div className="whiteboard-overlay" role="dialog" aria-modal="true" aria-label="Loading whiteboard">
              <div className="whiteboard-frame">
                <div className="whiteboard-loading">Loading Excalidraw whiteboard…</div>
              </div>
            </div>
          }
        >
          <LazyWhiteboardModal
            spaceId={space.id}
            spaceName={space.name}
            currentUserId={currentUserId}
            initialCanDeleteAny={canDeleteWhiteboardAny}
            onClose={() => setWhiteboardOpen(false)}
            onBoardUpdate={(canvas, bg) => canvasRef.current?.updateWhiteboardCanvas(canvas, bg)}
            onSnapshot={(snapshot) => {
              boardRevisionRef.current = snapshot.revision;
            }}
          />
        </Suspense>, document.body
      )}
      {feedbackOpen && (
        <Suspense fallback={null}>
          <LazyFeedbackDialog
            open={feedbackOpen}
            onClose={() => setFeedbackOpen(false)}
            cameraMode={cameraPerspective}
            graphics={graphicsTier}
            currentView="/library"
          />
        </Suspense>
      )}
    </section>
  );
}
