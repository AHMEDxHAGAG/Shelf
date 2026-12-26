import { DeskReadyContext } from "./deskTransition";
import { hasKeyboardOverlay, isEditableTarget } from "@/features/shortcuts/useGlobalShortcuts";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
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
  Compass,
  FolderOpen,
  Home,
  Keyboard,
  Library,
  List,
  Mail,
  MessageCircle,
  Send,
  MapPin,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Timer,
  Trash2,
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
  type ReaderFilter,
  type ShelfSort,
} from "@/features/shelf/shelfQuery";
import type { BookLaunchOrigin } from "@/features/shelf/types";
import { ContinueReadingCard } from "@/features/shelf/ContinueReadingCard";
import { formatClock } from "@/features/study/format";
import { Avatar, BookCover, Button, SegmentedControl, SelectMenu } from "@/ui";
import { buildLibraryCatalogLayout } from "./layout";
import type { LiveLibraryCanvasHandle } from "./LiveLibraryCanvas";
import type { SceneHoverHint } from "./sceneController";
import {
  ROOM_POSTER_URL,
  loadRoomManifest,
  type InteractiveVolume,
  type RoomManifest,
} from "./manifest";
import type { RoomPresenceValue } from "./useRoomPresence";
import "./library.css";

const LazyLiveLibraryCanvas = lazy(() => import("./LiveLibraryCanvas"));

type Card = components["schemas"]["Card"];
type Member = components["schemas"]["Member"];
type Space = components["schemas"]["Space"];
type Collection = components["schemas"]["Collection"];

export type LibrarySheet = null | "bay" | "find" | "people" | "more";

export interface LiveLibraryViewProps {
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
  indexView: boolean;
  onViewChange: (next: "shelf" | "index", options?: { persist?: boolean }) => void;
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
  canSeeInvites: boolean;
  canTransferCatalog: boolean;
  canExportCatalog: boolean;
  canDeleteBooks: boolean;
  isOwner: boolean;
  trashCount: number;
  hasActivityUnread: boolean;
  studyElapsedSeconds: number;
  studyRunning: boolean;
  hasActiveStudySession: boolean;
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
  onOpenRename: () => void;
  onOpenDeleteSpace: () => void;
  onOpenShortcuts: () => void;
  onOpenSpaceSwitcher: () => void;
  onOpenPortfolio: (handle: string) => void;
  findOpenSignal: number;
  lastClosedBookId: string | null;
  onRestoreHandled: () => void;
  returnToShelfBookId?: string | null;
  onReturnToShelfHandled?: () => void;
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
    indexView,
    onViewChange,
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
    trashCount,
    hasActivityUnread,
    studyElapsedSeconds,
    studyRunning,
    hasActiveStudySession,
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
    onOpenRename,
    onOpenDeleteSpace,
    onOpenShortcuts,
    onOpenSpaceSwitcher,
    onOpenPortfolio,
    findOpenSignal,
    lastClosedBookId,
    onRestoreHandled,
  } = props;

  const { readingBookId, onReadHere, onStandUp, panelResetTick, onRoomUnavailableChange } = props;
  const [chatOpen, setChatOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState(false);
  const mySlot = membersById[currentUserId]?.room_slot ?? space.my_membership?.room_slot ?? null;
  const player = useMemo(() => ({
    id: currentUserId,
    slot: mySlot,
    reading: Boolean(readingBookId) || presence.myState === "reading",
    firstPerson: Boolean(readingBookId),
    pdfReading: presence.pdfReading,
    serverTime: presence.serverTime,
  }), [currentUserId, mySlot, presence.myState, presence.pdfReading, presence.serverTime, readingBookId]);

  const leaveDesk = useCallback(() => {
    presence.stopManualReading();
    setActivePreset("home");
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
        setActivePreset("home");
        setFocusedBayId(null);
        setFocusedBookId(null);
      }
      return;
    }
    setActiveSheet(null);
    setChatOpen(false);
    setHoveredBookId(null);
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
    setActiveSheet(null);
    setSelectedReaderId(null);
    setChatOpen(false);
    setHoveredBookId(null);
    setFocusedBayId(null);
    setFocusedBookId(null);
    setActivePreset("home");
    canvasRef.current?.goToPreset("home");
  }, [panelResetTick]);

  const canvasRef = useRef<LiveLibraryCanvasHandle>(null);
  const sheetRef = useRef<HTMLElement>(null);

  const [manifest, setManifest] = useState<RoomManifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const [section, setSection] = useState(0);
  const [activePreset, setActivePreset] = useState<string>("home");
  const [focusedBayId, setFocusedBayId] = useState<string | null>(null);
  const [selectedRowId, setSelectedRowId] = useState<string>();
  const [focusedBookId, setFocusedBookId] = useState<string | null>(null);
  const [hoveredBookId, setHoveredBookId] = useState<string | null>(null);
  const [hoverHint, setHoverHint] = useState<SceneHoverHint | null>(null);
  const [activeSheet, setActiveSheet] = useState<LibrarySheet>(null);
  const [selectedReaderId, setSelectedReaderId] = useState<string | null>(null);
  const [localSeat, setLocalSeat] = useState<number | undefined>(undefined);
  const [deskReady, setDeskReady] = useState(false);
  useEffect(() => {
    if (!presence.pdfReading) {
      setDeskReady(false);
      return;
    }
    // A lost WebGL context must never prevent access to the PDF.
    const fallback = window.setTimeout(() => setDeskReady(true), 3000);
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
  }, [space.id]);

  // Escape closes topmost in-room sheet first (and exits bay focus cleanly)
  useEffect(() => {
    if (!browsing || !activeSheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.repeat && !hasKeyboardOverlay(false)) {
        e.preventDefault();
        e.stopPropagation();
        if (activeSheet === "bay") {
          setFocusedBayId(null);
          setFocusedBookId(null);
          setHoveredBookId(null);
          setActivePreset("home");
          canvasRef.current?.goToPreset("home");
        }
        setActiveSheet(null);
        setSelectedReaderId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSheet, browsing]);

  const layout = useMemo(() => {
    if (!manifest) return null;
    return buildLibraryCatalogLayout(allBooks ?? [], manifest);
  }, [allBooks, manifest]);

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
    const placement = layout.byBookId.get(lastClosedBookId);
    if (placement) {
      setSection(placement.address.section);
      setSelectedRowId(placement.address.rowId);
      setFocusedBayId(placement.address.bayId);
      setFocusedBookId(placement.bookId);
      canvasRef.current?.focusBook(placement);
    } else if (layout.firstOccupiedBayId) {
      setFocusedBookId(null);
      setFocusedBayId(layout.firstOccupiedBayId);
    }
  }, [lastClosedBookId, layout, allBooks, browsing, onRestoreHandled]);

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

  const activeBayBooks = useMemo(() => {
    if (!activeBayEntry) return [];
    return activeBayEntry.bookIds
      .map((id) => cardsById.get(id))
      .filter((c): c is Card => Boolean(c));
  }, [activeBayEntry, cardsById]);

  const hoveredBook = hoveredBookId ? cardsById.get(hoveredBookId) ?? null : null;

  const totalMembersCount = Math.max(members.length, space.member_count ?? members.length);
  const maxMembers = space.max_members ?? 20;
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

  const openBookFromRoom = useCallback(
    (
      bookId: string,
      rect?: { left: number; top: number; width: number; height: number } | null,
      resumeTarget: { bookId: string; chapterId: string | null } | null = null,
    ) => {
      const card = cardsById.get(bookId);
      if (!card) return;
      onBookOpenSound();
      setFocusedBookId(bookId);
      const roomAvailable = sceneReady && !sceneError && !manifestError;
      if (roomAvailable) {
        setActiveSheet(null);
        setChatOpen(false);
        setHoveredBookId(null);
      }
      if (onReadHere && roomAvailable) {
        onReadHere(bookId);
        return;
      }
      const placement = layout?.byBookId.get(bookId);
      const launchRect = !roomAvailable ? (rect ?? canvasRef.current?.getBookScreenRect(bookId) ?? null) : null;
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
    [cardsById, layout, manifestError, onBookOpenSound, onReadHere, onSelectBook, reducedMotion, sceneReady, sceneError],
  );

  const handleGoHome = useCallback(() => {
    setFocusedBayId(null);
    setFocusedBookId(null);
    setHoveredBookId(null);
    setSelectedRowId(undefined);
    setActivePreset("home");
    setActiveSheet((cur) => (cur === "bay" ? null : cur));
    setSelectedReaderId(null);
    canvasRef.current?.goToPreset("home");
  }, []);

  const closeActiveSheet = useCallback(() => {
    if (activeSheet === "bay") {
      handleGoHome();
      return;
    }
    setActiveSheet(null);
    setSelectedReaderId(null);
  }, [activeSheet, handleGoHome]);

  const handleSelectPreset = useCallback((presetId: string) => {
    setFocusedBayId(null);
    setActivePreset(presetId);
    canvasRef.current?.goToPreset(presetId);
  }, []);

  const handleFocusBay = useCallback((bayId: string, openSheet = true, rowId?: string) => {
    setFocusedBayId(bayId);
    setFocusedBookId(null);
    const bay = manifest?.bays.find((b) => b.id === bayId);
    const topRowId = bay
      ? [...bay.rows].sort((a, b) => b.start[1] - a.start[1])[0]?.id
      : undefined;
    const targetRowId = rowId ?? topRowId;
    setSelectedRowId(targetRowId);
    setActivePreset(`bay:${bayId}`);
    if (openSheet) setActiveSheet("bay");
    canvasRef.current?.focusBay(bayId, targetRowId);
  }, [manifest]);

  // Choose the opening view once per canvas. Polls must preserve the user's camera.
  const openedCanvas = useRef<string | null>(null);
  useEffect(() => {
    const key = `${space.id}:${retryKey}`;
    if (!sceneReady || !allBooks || !primaryOccupiedBay || openedCanvas.current === key) return;
    openedCanvas.current = key;
    if (!browsing || readingBookId || lastClosedBookId || focusedBayId || activeSheet || activePreset !== "home") return;
    const bayId = primaryOccupiedBay.bay.id;
    setFocusedBayId(bayId);
    setSelectedRowId(rows[0]?.id);
    setActivePreset(`bay:${bayId}`);
    canvasRef.current?.focusBay(bayId, rows[0]?.id, true);
  }, [sceneReady, allBooks, primaryOccupiedBay, space.id, retryKey, browsing, readingBookId,
    lastClosedBookId, focusedBayId, activeSheet, activePreset, rows]);

  const stepSelection = useCallback((dx: number, dy: number) => {
    const target = rows[rowIndex + dy];
    if (!target || !layout || !focusedBayId) return;
    const books = (activeBayEntry?.bookIds ?? [])
      .map(id => layout.byBookId.get(id))
      .filter(p => p?.address.rowId === target.id);
    const current = books.findIndex(p => p?.bookId === focusedBookId);
    const index = dy
      ? Math.min(books.length - 1, selectedBook?.address.slotIndex ?? 0)
      : current < 0 ? (dx < 0 ? books.length - 1 : 0)
      : Math.min(books.length - 1, Math.max(0, current + dx));
    const book = books[index];
    setSelectedRowId(target.id);
    setFocusedBookId(book?.bookId ?? null);
    canvasRef.current?.focusBay(focusedBayId, target.id);
    if (book) {
      const button = sheetRef.current?.querySelector<HTMLButtonElement>(`[data-bay-book="${book.bookId}"]`);
      button?.focus({ preventScroll: true });
      button?.scrollIntoView?.({ block: "nearest" });
    }
  }, [rows, rowIndex, layout, focusedBayId, activeBayEntry, focusedBookId, selectedBook]);

  useEffect(() => {
    if (!browsing || !focusedBayId || readingBookId || chatOpen || (activeSheet && activeSheet !== "bay")) return;
    function navigate(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
          isEditableTarget(event.target) || hasKeyboardOverlay(false)) return;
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
  }, [activeSheet, browsing, chatOpen, focusedBayId, focusedBookId, openBookFromRoom, readingBookId, stepSelection]);

  const handleStandUpFromSeat = useCallback(() => {
    canvasRef.current?.standUp?.();
    setLocalSeat(undefined);
    presence.stopManualReading();
  }, [presence]);

  useEffect(() => {
    const bookId = props.returnToShelfBookId;
    if (!bookId || readingBookId || !layout) return;
    const placement = layout.byBookId.get(bookId);
    const targetBayId = placement?.address.bayId ?? layout.firstOccupiedBayId ?? manifest?.bays[0]?.id;
    const targetRowId = placement?.address.rowId;
    if (targetBayId) {
      if (placement) setSection(placement.address.section);
      handleFocusBay(targetBayId, true, targetRowId);
      if (placement) setFocusedBookId(placement.bookId);
    }
    props.onReturnToShelfHandled?.();
  }, [handleFocusBay, layout, manifest?.bays, props.onReturnToShelfHandled, props.returnToShelfBookId, readingBookId]);

  const handleSelectBookFromSeat = useCallback(() => {
    canvasRef.current?.standUp?.();
    setLocalSeat(undefined);
    const firstBayId = layout?.firstOccupiedBayId ?? manifest?.bays[0]?.id;
    if ((allBooks?.length ?? 0) === 0 && canAddBooks) {
      const bay = manifest?.bays.find((b) => b.id === firstBayId) ?? manifest?.bays[0];
      onOpenAdd(bay ? { id: bay.id, label: bay.label } : undefined);
      return;
    }
    if (firstBayId) {
      handleFocusBay(firstBayId, true);
    } else {
      setActiveSheet("find");
    }
  }, [allBooks?.length, canAddBooks, handleFocusBay, layout?.firstOccupiedBayId, manifest?.bays, onOpenAdd]);

  const seatedWithoutBook =
    localSeat !== undefined &&
    !readingBookId &&
    !focusedBayId &&
    !activeSheet &&
    !chatOpen;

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
      if (bayOccupancy.length === 0) return;
      const curIdx = bayOccupancy.findIndex((b) => b.bay.id === (focusedBayId ?? primaryOccupiedBay?.bay.id));
      const nextIdx = ((curIdx < 0 ? 0 : curIdx) + delta + bayOccupancy.length) % bayOccupancy.length;
      const target = bayOccupancy[nextIdx];
      if (target) handleFocusBay(target.bay.id, true);
    },
    [bayOccupancy, focusedBayId, handleFocusBay, primaryOccupiedBay],
  );

  const handleLocateBook = useCallback(
    (bookId: string) => {
      const placement = layout?.byBookId.get(bookId);
      if (!placement) return;
      setSection(placement.address.section);
      setSelectedRowId(placement.address.rowId);
      setFocusedBayId(placement.address.bayId);
      setFocusedBookId(bookId);
      setActivePreset(`bay:${placement.address.bayId}`);
      setActiveSheet("bay");
      canvasRef.current?.focusBook(placement);
    },
    [layout],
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
    const focused = canvasRef.current?.focusReader(userId);
    if (focused) {
      setFocusedBayId(null);
      setActivePreset(`reader:${userId}`);
    }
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
    setSceneError(null);
    setManifestError(null);
    setSceneReady(false);
    setRetryKey((k) => k + 1);
  }, []);

  const roomFailed = Boolean(manifestError || sceneError);
  useEffect(() => {
    onRoomUnavailableChange?.(roomFailed);
  }, [onRoomUnavailableChange, roomFailed]);
  const sectionRange = layout?.sectionRange(section);
  const totalBooksCount = allBooks?.length ?? 0;

  return (
    <section
      className="library-workspace-shell"
      aria-label={`${space.name} 3D library`}
      data-reading={Boolean(readingBookId)}
      data-scene-ready={sceneReady ? "true" : "false"}
    >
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
        data-hidden={sceneReady && !roomFailed ? "true" : "false"}
      />

      {/* Lazy-loaded Three.js WebGL room canvas */}
      {!roomFailed && manifest && layout && !indexView && (
        <Suspense fallback={null}>
          <LazyLiveLibraryCanvas
            key={`${space.id}:${retryKey}`}
            ref={canvasRef}
            manifest={manifest}
            layout={layout}
            section={section}
            matchingBookIds={matchingBookIds}
            scopeKey={`${currentUserId}:${space.id}`}
            player={player}
            onPose={(pose) => {
              setLocalSeat(pose.seat);
              presence.updatePose?.(pose);
            }}
            onStand={() => {
              setLocalSeat(undefined);
              presence.stopManualReading();
            }}
            roster={presence.roster}
            membersById={membersById}
            hoveredBookId={hoveredBookId}
            focusedBookId={focusedBookId}
            paused={(!browsing && !readingBookId) || (presence.pdfReading && deskReady)}
            onDeskReady={() => setDeskReady(true)}
            reducedMotion={reducedMotion}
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
                setActivePreset("home");
                setFocusedBookId(null);
              }
              if (bayId) {
                setActivePreset(`bay:${bayId}`);
                setActiveSheet("bay");
              }
            }}
            onHoverBook={setHoveredBookId}
            onHoverHint={setHoverHint}
            onSelectBook={(bookId, rect) => openBookFromRoom(bookId, rect)}
            onSelectReader={(userId) => handleLocateReader(userId)}
            onInteractiveAction={handleInteractiveAction}
            onReady={() => setSceneReady(true)}
            onError={(msg) => setSceneError(msg)}
            onContextLost={(permanent) => {
              if (permanent) {
                setSceneError("WebGL graphics context was lost. You can retry or switch to Index.");
              }
            }}
          />
        </Suspense>
      )}

      {readingBookId && (
        <div
          className="library-desk-overlay"
          role="region"
          aria-label="Reading at the library desk"
          data-testid="library-desk-overlay"
          data-pdf-reading={presence.pdfReading ? "true" : "false"}
        >
          <DeskReadyContext.Provider value={deskReady || reducedMotion}>
            {props.readingPanel ?? (
              <div className="library-glass-bar">
                <Button size="sm" variant="secondary" onClick={leaveDesk}>
                  <ArrowLeft size={14} aria-hidden="true" /> Stand up
                </Button>
              </div>
            )}
          </DeskReadyContext.Provider>
        </div>
      )}

      {seatedWithoutBook && (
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
                    ? "Your library awaits its first volume"
                    : "Select a book to start reading"}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-muted">
                  {totalBooksCount === 0
                    ? "Add a book to place it on North Stacks · Bay 1 and open it at your desk."
                    : "Step over to North Stacks · Bay 1 to pick a volume from the shelves."}
                </p>
              </div>
            </div>
            <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={handleStandUpFromSeat}>
                Stand up <kbd className="ml-1 rounded border border-line/80 bg-canvas/70 px-1 text-[10px] font-sans text-muted">E</kbd>
              </Button>
              {(totalBooksCount > 0 || canAddBooks) && (
                <Button size="sm" variant="primary" onClick={handleSelectBookFromSeat}>
                  {totalBooksCount === 0 ? (
                    <>
                      <Plus size={14} aria-hidden="true" /> Add first book
                    </>
                  ) : (
                    <>
                      <BookOpen size={14} aria-hidden="true" /> Select a book
                    </>
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Structured HUD overlay grid */}
      <div className="library-hud-layer">
      {/* Top HUD Bar */}
      <div className="library-hud-top">
        <div className="library-plaque library-title-card">
          <h1 ref={headingRef} tabIndex={-1} dir="auto" className="sr-only">
            {space.name}
          </h1>
          <div className="library-title-row">
            {focusedBayEntry ? (
              <button
                type="button"
                onClick={() => handleFocusBay(focusedBayEntry.bay.id, true, row?.id)}
                className="library-location-btn text-left font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                aria-label={`Focus ${focusedBayEntry.bay.label}`}
              >
                <MapPin size={13} className="shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">{focusedBayEntry.bay.label}</span>
              </button>
            ) : (
              <span className="text-xs font-medium text-ink">Library overview</span>
            )}
            <span className="shrink-0 text-xs font-medium text-muted tabular-nums">
              {focusedBayEntry
                ? `${focusedBayEntry.bookIds.length} ${focusedBayEntry.bookIds.length === 1 ? "book" : "books"}`
                : allBooks
                  ? `${totalBooksCount} ${totalBooksCount === 1 ? "book" : "books"}`
                  : "Loading…"}
            </span>
          </div>
        </div>

        <div className="library-actions-cluster">
          {/* Online presence & capacity counter */}
          <button
            type="button"
            onClick={() => setActiveSheet((cur) => (cur === "people" ? null : "people"))}
            aria-pressed={activeSheet === "people"}
            className="library-plaque library-pill-btn focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={`People in library: ${presence.onlineCount} online, ${totalMembersCount} of ${maxMembers} members`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${
                presence.status === "live"
                  ? "bg-accent"
                  : presence.status === "connecting"
                    ? "bg-[var(--shelf-warning)]"
                    : "bg-muted/60"
              }`}
            />
            <span className="tabular-nums">
              {presence.status === "unavailable"
                ? `${totalMembersCount}/${maxMembers} members`
                : `${presence.onlineCount} online · ${totalMembersCount}/${maxMembers} members`}
            </span>
          </button>

          {/* Compact running Study Timer pill (visible on desktop & mobile whenever a session is active) */}
          {hasActiveStudySession && (
            <button
              type="button"
              onClick={onOpenStudy}
              aria-label={`Study timer, ${formatClock(studyElapsedSeconds)}`}
              title="Open Study timer"
              className="library-plaque library-pill-btn border-accent/40 text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {studyRunning ? (
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent animate-pulse" />
              ) : (
                <Timer size={14} aria-hidden="true" />
              )}
              <span className="font-mono text-xs font-semibold tabular-nums">
                {formatClock(studyElapsedSeconds)}
              </span>
            </button>
          )}

          {/* Library / Index switch (directly accessible on both desktop and mobile) */}
          <SegmentedControl
            ariaLabel="Collection view"
            surface="floating"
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

          {/* Find a book */}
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
            className="library-plaque library-pill-btn library-desktop-only focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Search size={14} aria-hidden="true" />
            <span>{hasFilters && filteredBooks ? `Find (${filteredBooks.length})` : "Find"}</span>
          </button>

          {/* Permission-aware Add book */}
          {canAddBooks && (
            <Button
              size="sm"
              variant="primary"
              aria-label="Add Book"
              onClick={openAdd}
              className="library-desktop-only min-h-[2.35rem] rounded-lg px-3 text-xs font-semibold shadow-md"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Add book</span>
            </Button>
          )}

          {/* Secondary tools under clearly labelled More menu */}
          <button
            type="button"
            aria-label="More library tools"
            aria-pressed={activeSheet === "more"}
            onClick={() => setActiveSheet((cur) => (cur === "more" ? null : "more"))}
            className="library-plaque library-pill-btn library-desktop-only relative focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <MoreHorizontal size={15} aria-hidden="true" />
            <span>More</span>
            {(hasActivityUnread || studyRunning) && (
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-accent"
              />
            )}
          </button>
        </div>
      </div>

      {/* Middle HUD slot: Active-filter chip + Fallback / Error Banner */}
      <div className="library-hud-middle gap-2">
        {hasFilters && (
          <div
            role="status"
            aria-label="Active catalog filters"
            className="library-plaque inline-flex max-w-full flex-wrap items-center gap-2 rounded-full px-3 py-1.5 text-xs text-ink"
          >
            <span className="truncate font-medium">
              {(() => {
                const parts: string[] = [];
                const activeCol = collections.find((c) => c.id === collectionFilter);
                if (activeCol) parts.push(`Collection: ${activeCol.name}`);
                if (tagFilter !== "all") parts.push(`#${tagFilter}`);
                if (statusFilter !== "all") {
                  parts.push(
                    statusFilter === "untracked"
                      ? "Not tracking"
                      : READING_STATUS_META[statusFilter].label,
                  );
                }
                if (readerFilter === "active") parts.push("Active readers");
                else if (readerFilter !== "all") parts.push(membersById[readerFilter]?.profile.display_name ?? "Member");
                if (noChaptersOnly) parts.push("No chapters");
                if (query.trim()) parts.push(`“${query.trim()}”`);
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
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" onClick={handleRetryLibrary}>
                <RefreshCw size={13} aria-hidden="true" /> Retry library
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onViewChange("index", { persist: false })}>
                <List size={13} aria-hidden="true" /> Open Index
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setActiveSheet("find")}
              >
                <Search size={13} aria-hidden="true" /> Browse catalog
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom HUD row: left controls, center hover caption, right empty prompt / room chat */}
      <div className="library-hud-bottom">
      {/* Bottom-left quiet corner: Resume + Authored Viewpoints + Section Pager */}
      <div className="library-hud-bottom-left">
        {continueReading && !focusedBayId && (
          <ContinueReadingCard
            floating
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

        {/* Authored camera viewpoints */}
        <div
          role="group"
          aria-label="Library viewpoints"
          className="library-plaque library-viewpoints-bar library-desktop-only"
        >
          {(manifest?.cameras.presets ?? [
            { id: "home", label: "Home" },
            { id: "stacks", label: "Stacks" },
            { id: "gallery", label: "Gallery" },
            { id: "desks", label: "Desks" },
            { id: "lounge", label: "Lounge" },
          ]).map((preset) => (
            <button
              key={preset.id}
              type="button"
              aria-pressed={activePreset === preset.id}
              onClick={() =>
                preset.id === "home" ? handleGoHome() : handleSelectPreset(preset.id)
              }
              className="library-viewpoint-btn focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            >
              {preset.id === "home" && <Home size={12} aria-hidden="true" />}
              <span>{preset.label}</span>
            </button>
          ))}
          {import.meta.env.DEV && (
            <button
              type="button"
              aria-pressed={debugVisible}
              onClick={() => setDebugVisible((v) => !v)}
              className="library-viewpoint-btn text-[11px]"
              title="Toggle 3D anchor & bay debug overlay (dev only)"
            >
              <Compass size={12} aria-hidden="true" />
              <span>Debug</span>
            </button>
          )}
        </div>
      </div>

      {/* Hovered spine caption in close bay view OR overview interactive landmark caption */}
      {hoveredBook && (!activeSheet || activeSheet === "bay") ? (
        <div className="library-plaque library-hover-caption" role="status" aria-live="polite">
          <p dir="auto" className="truncate font-serif text-sm font-semibold text-ink">
            {hoveredBook.title}
          </p>
          {hoveredBook.author && (
            <p dir="auto" className="truncate text-xs text-muted">
              {hoveredBook.author}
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
        </div>
      ) : null}

      {/* Bottom-right corner: Empty prompt OR Room chat (never overlapping) */}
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
        ) : sceneReady && !player.reading && !activeSheet ? (
          <div className="library-chat library-plaque">
            {!chatOpen ? (
              <button type="button" onClick={() => setChatOpen(true)} aria-label="Chat in this library" title="Visible to active space members for 10 seconds">
                <MessageCircle size={16} /> Chat
              </button>
            ) : (
              <form onSubmit={async event => {
                event.preventDefault();
                if (!draft.trim() || sending) return;
                setSending(true);
                const sent = await presence.sendMessage?.(draft);
                setSending(false);
                setChatError(!sent);
                if (sent) { setDraft(""); setChatOpen(false); }
              }}>
                <input autoFocus dir="auto" maxLength={160} value={draft} disabled={sending}
                  placeholder="Message the room" aria-label="Message the room"
                  onKeyDown={event => { if (event.key === "Escape") setChatOpen(false); }}
                  onChange={event => { setChatError(false); setDraft(event.target.value); }} />
                <button type="submit" aria-label="Send" disabled={!draft.trim() || sending}><Send size={16} /></button>
                <button type="button" aria-label="Close chat" onClick={() => setChatOpen(false)}><X size={16} /></button>
                {chatError && <span role="alert">Couldn’t send. Try again in a few seconds.</span>}
              </form>
            )}
          </div>
        ) : null}
      </div>
      </div>

      {/* Contextual Side / Bottom Sheet */}
      {activeSheet && (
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
          className="library-plaque library-sheet"
        >
          <div className="library-sheet-header">
            <div className="min-w-0">
              <h2 className="truncate font-serif text-base font-semibold text-ink">
                {activeSheet === "bay" && (activeBayEntry?.bay.label ?? "Shelf bay")}
                {activeSheet === "find" && "Find a book"}
                {activeSheet === "people" && "In the library"}
                {activeSheet === "more" && "Library tools"}
              </h2>
              {activeSheet === "bay" && activeBayEntry && (
                <p className="text-xs text-muted tabular-nums">
                  {activeBayEntry.bookIds.length} {activeBayEntry.bookIds.length === 1 ? "book" : "books"} · capacity {activeBayEntry.capacity}
                </p>
              )}
              {activeSheet === "people" && (
                <p className="text-xs text-muted tabular-nums">
                  {presence.onlineCount} online · {totalMembersCount}/{maxMembers} members
                </p>
              )}
            </div>
            {activeSheet === "bay" ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={handleGoHome}
                aria-label="Back to room"
                className="shrink-0"
              >
                <ArrowLeft size={13} aria-hidden="true" /> Room
              </Button>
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

          <div className="library-sheet-body space-y-3">
            {/* BAY INSPECTOR SHEET */}
            {activeSheet === "bay" && (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="secondary" aria-label="Prev bay" onClick={() => handleStepBay(-1)}>
                    <ChevronLeft size={14} aria-hidden="true" /> <span className="hidden sm:inline">Prev bay</span>
                  </Button>
                  <Button size="sm" variant="secondary" aria-label="Next bay" onClick={() => handleStepBay(1)}>
                    <span className="hidden sm:inline">Next bay</span> <ChevronRight size={14} aria-hidden="true" />
                  </Button>
                  {canAddBooks && activeBayBooks.length > 0 && (
                    <Button size="sm" variant="secondary" onClick={openAdd} className="ml-auto">
                      <Plus size={13} aria-hidden="true" /> Add volume
                    </Button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 rounded-xl border border-line/70 bg-canvas/45 px-2 py-1.5">
                  <Button size="sm" variant="ghost" disabled={rowIndex <= 0} onClick={() => stepSelection(0, -1)}>↑ Up</Button>
                  <span aria-live="polite" className="text-xs font-medium text-muted tabular-nums">Row {rowIndex + 1} of {rows.length}</span>
                  <Button size="sm" variant="ghost" disabled={rowIndex >= rows.length - 1} onClick={() => stepSelection(0, 1)}>↓ Down</Button>
                </div>
                {activeBayBooks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line bg-canvas/55 p-4 text-center space-y-2.5">
                    <p className="font-serif text-sm text-ink">This bay is open for new volumes</p>
                    {canAddBooks && (
                      <Button size="sm" variant="primary" onClick={openAdd}>
                        <Plus size={14} aria-hidden="true" /> Add volume
                      </Button>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-1.5" aria-label={`Books in ${activeBayEntry?.bay.label ?? "bay"}`}>
                    {activeBayBooks.map((book) => {
                      const dimmed = matchingBookIds !== null && !matchingBookIds.has(book.id);
                      const mine = book.readers.find((r) => r.user_id === currentUserId);
                      const myStatus = mine ? resolveReadingStatus(mine) : null;
                      const bookPlacement = layout?.byBookId.get(book.id);
                      const bookRowIndex = bookPlacement ? rows.findIndex((r) => r.id === bookPlacement.address.rowId) : -1;
                      const focusBookRow = () => {
                        const nextRowId = bookPlacement?.address.rowId;
                        if (nextRowId && nextRowId !== selectedRowId) {
                          setSelectedRowId(nextRowId);
                          if (focusedBayId) canvasRef.current?.focusBay(focusedBayId, nextRowId);
                        }
                      };
                      return (
                        <li key={book.id}>
                          <button
                            type="button"
                            onMouseEnter={() => {
                              setHoveredBookId(book.id);
                              focusBookRow();
                            }}
                            onMouseLeave={() => setHoveredBookId((cur) => (cur === book.id ? null : cur))}
                            data-bay-book={book.id}
                            aria-current={book.id === focusedBookId || undefined}
                            onFocus={() => {
                              setFocusedBookId(book.id);
                              focusBookRow();
                            }}
                            onClick={() => openBookFromRoom(book.id)}
                            className={`flex w-full items-center gap-3 rounded-xl border border-line/80 bg-canvas/65 p-2 text-left transition-colors hover:border-accent/60 hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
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
                                {bookRowIndex >= 0 && (
                                  <span className="shrink-0 rounded bg-surface/80 px-1.5 py-0.5 text-[10px] font-medium text-muted tabular-nums">
                                    Row {bookRowIndex + 1}
                                  </span>
                                )}
                              </span>
                              {myStatus && (
                                <span className="mt-0.5 inline-block text-[11px] font-medium text-accent">
                                  {READING_STATUS_META[myStatus].label}
                                </span>
                              )}
                            </span>
                            <BookOpen size={15} className="shrink-0 text-muted" aria-hidden="true" />
                          </button>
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
                <label className="shelf-search flex h-10 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 text-muted">
                  <Search size={15} className="shrink-0" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    aria-label="Search shelf"
                    placeholder="Search title, author, tag, or series…"
                    value={query}
                    onChange={(e) => onQueryChange(e.target.value)}
                    className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-muted/80 focus:outline-none"
                  />
                </label>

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

                <div className="flex items-center justify-between gap-2 text-xs text-muted">
                  <p role="status" aria-live="polite" className="tabular-nums">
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
                    <button
                      type="button"
                      onClick={() => onViewChange("index")}
                      className="font-medium text-ink underline underline-offset-4"
                    >
                      Full Index
                    </button>
                  </div>
                </div>

                {!filteredBooks ? (
                  <p className="py-6 text-center text-xs text-muted">Loading catalog…</p>
                ) : filteredBooks.length === 0 ? (
                  <div className="rounded-xl border border-line bg-canvas/60 p-4 text-center space-y-2">
                    <p className="font-serif text-sm text-ink">
                      {totalBooksCount === 0 ? "No books yet" : "No matches"}
                    </p>
                    {hasFilters ? (
                      <Button size="sm" variant="secondary" onClick={onClearAllFilters}>
                        Clear filters
                      </Button>
                    ) : (
                      canAddBooks && (
                        <Button size="sm" variant="primary" onClick={openAdd}>
                          <Plus size={14} aria-hidden="true" /> Add book
                        </Button>
                      )
                    )}
                  </div>
                ) : (
                  <ul className="space-y-1.5" aria-label="Matching books">
                    {filteredBooks.map((book) => {
                      const placement = layout?.byBookId.get(book.id);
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
                              {book.author || bayLabel || "Shelved"}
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
                              onClick={() => openBookFromRoom(book.id)}
                              className="px-2.5 text-xs"
                            >
                              Open
                            </Button>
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
                <div className="rounded-xl border border-line bg-canvas/75 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-ink">
                        Your status: {presence.myState === "reading" ? "Reading" : "Browsing"}
                      </p>
                      <p className="text-[11px] text-muted">
                        {presence.pdfReading
                          ? "Seated while your private PDF reader is open."
                          : presence.manualReading
                            ? "Seated for a manual reading session."
                            : "Walk with WASD, arrows or a floor click. Press E near a chair."}
                      </p>
                    </div>
                    {presence.manualReading ? (
                      <Button size="sm" variant="secondary" onClick={presence.stopManualReading}>
                        End reading
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={presence.startManualReading}
                        disabled={presence.pdfReading}
                      >
                        Read here
                      </Button>
                    )}
                  </div>
                  <p className="text-[11px] leading-snug text-muted">
                    Visible only to active members of {space.name}. Shares room position, activity and messages you send. Your PDF, page and notes stay private.
                  </p>
                </div>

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
                              <p dir="auto" className="truncate text-sm font-medium text-ink">
                                {member.profile.display_name}
                                {isSelf && <span className="ml-1 text-xs font-normal text-muted">(you)</span>}
                              </p>
                              <p className="text-[11px] font-medium text-accent">
                                {isReading ? "Reading · seated" : pEntry?.pose?.seat != null ? "Browsing · seated" : pEntry?.pose ? `Browsing · ${pEntry.pose.zone}` : "Browsing · at the stacks"}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {pEntry?.slot !== null && pEntry?.slot !== undefined && !roomFailed && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => handleLocateReader(member.profile.id)}
                                  className="px-2 text-xs"
                                >
                                  Locate
                                </Button>
                              )}
                              {member.profile.portfolio_public && member.profile.handle && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => onOpenPortfolio(member.profile.handle!)}
                                  className="px-2 text-xs"
                                >
                                  Profile
                                </Button>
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
                          <span className="text-[11px]">Offline</span>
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
                    <Users size={13} aria-hidden="true" /> Manage members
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
              </>
            )}

            {/* MORE TOOLS SHEET (preserves every existing Shelf feature!) */}
            {activeSheet === "more" && (
              <div className="space-y-1.5">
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
                    {hasActiveStudySession
                      ? `Study timer · ${formatClock(studyElapsedSeconds)}`
                      : "Study timer & leaderboard"}
                  </span>
                </Button>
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
                <div className="my-2 border-t border-line" />
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-h-10 w-full justify-start gap-2.5 text-sm"
                  onClick={() => onViewChange("index")}
                >
                  <List size={15} className="text-muted" aria-hidden="true" />
                  <span>Switch to Index view</span>
                </Button>
                {!reducedMotion && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={sound}
                    className="min-h-10 w-full justify-start gap-2.5 text-sm"
                    onClick={onToggleSound}
                  >
                    {sound ? <Volume2 size={15} className="text-muted" aria-hidden="true" /> : <VolumeX size={15} className="text-muted" aria-hidden="true" />}
                    <span>Book sounds: {sound ? "On" : "Off"}</span>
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
                {isOwner && (
                  <>
                    <div className="my-2 border-t border-line" />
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
                  </>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Mobile thumb-accessible bottom dock */}
      {!activeSheet && (
        <nav aria-label="Library actions" className="library-plaque library-mobile-dock">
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
            onClick={handleGoHome}
            className="library-mobile-dock-btn"
          >
            <Home size={17} aria-hidden="true" />
            <span>Overview</span>
          </button>
          {canAddBooks ? (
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
        </nav>
      )}
      </div>
    </section>
  );
}
