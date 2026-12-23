import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { SignInScreen, useAuth } from "@/auth";
import { SelectedBook } from "@/features/bookDetail/SelectedBook";
import { AddBookDialog } from "@/features/bookForm";
import { InvitesPanel, JoinSpacePage, clearInviteToken } from "@/features/invites";
import { MembersPanel } from "@/features/members";
import { BookSearchPanel, CoverPicker } from "@/features/search";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import { ShelfListView } from "@/features/shelf/ShelfListView";
import { SPACE_NAME_MAX_LENGTH, SpaceSwitcher } from "@/features/spaces";
import { TrashPanel } from "@/features/trash";
import { createBookSounds, prefersReducedMotion, type BookSounds } from "@/lib/audio";
import { useShelfPolling, type ShelfCache } from "@/queries/useShelfPolling";
import { useSpaceMembers } from "@/queries/useSpaceMembers";
import { useShelfRoute } from "@/router/useShelfRoute";
import { Button, Dialog, EmptyState, ErrorBanner, LoadingState } from "@/ui";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Invite = components["schemas"]["Invite"];
type Card = components["schemas"]["Card"];
type ShelfView = "3d" | "list";
type Panel = "members" | "invites" | "trash" | "rename";
type Navigation = ReturnType<typeof useShelfRoute>["navigate"];

const workspaceLayout = "mx-auto max-w-6xl px-4 py-8 sm:px-6";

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

function supports3D() {
  return globalThis.CSS?.supports?.("transform-style", "preserve-3d") &&
    CSS.supports("selector(:has(*))");
}

export default function App() {
  const { status, profile, sessionGeneration, signOut } = useAuth();
  const { route, navigate } = useShelfRoute();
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

  if (route.join) return <JoinSpacePage onJoined={joined} onCancel={() => navigate(undefined, undefined, true)} />;
  if (status === "loading") return <main><LoadingState label="Checking your session..." /></main>;
  if (!profile || status !== "authenticated") return <SignInScreen />;
  return <AuthenticatedShelf key={sessionGeneration} profile={profile} onSignOut={() => {
    setJoinedSpace(undefined);
    clearInviteToken();
    return signOut();
  }} joinedSpace={joinedSpace?.generation === sessionGeneration ? joinedSpace.space : undefined}
  route={route} navigate={navigate} />;
}

function AuthenticatedShelf({ profile, onSignOut, joinedSpace, route, navigate }: {
  profile: Profile;
  onSignOut: () => Promise<void>;
  joinedSpace?: Space;
  route: ReturnType<typeof useShelfRoute>["route"];
  navigate: Navigation;
}) {
  const [spaces, setSpaces] = useState<Space[] | undefined>(() => joinedSpace ? [joinedSpace] : undefined);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<ShelfView>(() => readPreference("shelf.view") === "list" ? "list" : "3d");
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
  const has3D = Boolean(supports3D());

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
        onSignOut={onSignOut}
        showWelcome={spaces?.length === 0 && !error}
      />
      {space ? (
        <SpaceWorkspace
          key={space.id}
          space={space}
          profile={profile}
          cache={cache}
          selectedBookId={route.bookId}
          onSelectBook={(id) => navigate(space.id, id ?? undefined, id === null)}
          has3D={has3D}
          show3D={has3D && view === "3d"}
          onViewChange={(next) => {
            setView(next);
            writePreference("shelf.view", next);
          }}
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
  has3D: boolean;
  show3D: boolean;
  onViewChange: (next: ShelfView) => void;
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
  space, profile, cache, selectedBookId, onSelectBook, has3D, show3D, onViewChange,
  sound, reducedMotion, onToggleSound, onBookOpenSound, onBookCloseSound,
  onSpaceSaved, onLeft, onUnavailable,
}: SpaceWorkspaceProps) {
  const { snapshot, error, unavailable, invalidate } = useShelfPolling(space.id, cache);
  const directory = useSpaceMembers(space.id, space.my_membership);
  const membersById = useMemo(() => Object.fromEntries(
    directory.members.map((member) => [member.profile.id, member]),
  ), [directory.members]);
  const membership = membersById[profile.id] ?? space.my_membership;
  const flags = membership.flags;
  const [addOpen, setAddOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [restoreCandidate, setRestoreCandidate] = useState<Card>();
  const heading = useRef<HTMLHeadingElement>(null);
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

  function closePanel() {
    setPanel(undefined);
    setRestoreCandidate(undefined);
  }

  function selectBook(id: string) {
    shelfTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onSelectBook(id);
  }

  function closeBook(deleted = false) {
    if (show3D) onBookCloseSound();
    onSelectBook(null);
    // The native dialog restores focus after closing. Deep links and deleted books have no opener.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const trigger = shelfTrigger.current;
      if (!deleted && trigger?.isConnected) trigger.focus({ preventScroll: true });
      else heading.current?.focus({ preventScroll: true });
    });
  }

  function afterBookMutation(bookId?: string) {
    setAddOpen(false);
    closePanel();
    invalidate();
    if (bookId) selectBook(bookId);
  }

  const shelfProps = snapshot && {
    books: snapshot.books,
    membersById,
    onSelectBook: selectBook,
    selectedBookId,
  };

  if (lostAccess) return <main className={workspaceLayout}><ErrorBanner message="This space is unavailable." /></main>;

  return (
    <main className={workspaceLayout}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 ref={heading} tabIndex={-1} dir="auto" className="font-serif text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
          {space.name}
        </h1>
        <div role="group" aria-label="Shelf controls" className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Shelf view" className="flex gap-1.5">
            <Button size="sm" variant={show3D ? "primary" : "secondary"}
              aria-pressed={show3D} disabled={!has3D} onClick={() => onViewChange("3d")}>
              3D Shelf
            </Button>
            <Button size="sm" variant={show3D ? "secondary" : "primary"}
              aria-pressed={!show3D} onClick={() => onViewChange("list")}>
              List View
            </Button>
          </div>
          {show3D && <Button size="sm" aria-pressed={sound} disabled={reducedMotion} onClick={onToggleSound}>Sound</Button>}
          {membership.is_owner &&
            <Button size="sm" onClick={() => setPanel("rename")} aria-haspopup="dialog">Rename space</Button>}
          <Button size="sm" onClick={() => setPanel("members")} aria-haspopup="dialog">Members</Button>
          {canSeeInvites && <Button size="sm" onClick={() => setPanel("invites")} aria-haspopup="dialog">Invites</Button>}
          {flags.can_delete_books && <Button size="sm" onClick={() => setPanel("trash")} aria-haspopup="dialog">Trash</Button>}
          {flags.can_add_books && (
            <Button size="sm" onClick={() => setAddOpen(true)} aria-haspopup="dialog">
              <Plus className="h-4 w-4" aria-hidden="true" /> Add Book
            </Button>
          )}
        </div>
      </div>
      {error && <ErrorBanner className="mb-5" message={error} onRetry={invalidate} />}
      {shelfProps ? (
        shelfProps.books.length === 0 ? <EmptyState title="This shelf is empty" /> : show3D ? (
          <Shelf3D {...shelfProps} onBookSound={onBookOpenSound} />
        ) : (
          <ShelfListView {...shelfProps} currentUserId={profile.id} />
        )
      ) : !error ? <LoadingState label="Loading the shelf..." /> : null}
      {addOpen && flags.can_add_books && (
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
            setRestoreCandidate(candidate);
            setPanel("trash");
          } : undefined}
          renderSearchStep={({ onSelectPrefill, onSwitchToManual }) => (
            <BookSearchPanel spaceId={space.id} onSelectPrefill={onSelectPrefill} onManualEntry={onSwitchToManual} />
          )}
          renderCoverPicker={({ cover, title, providerCover, onChange, onBusyChange, disabled }) => (
            <CoverPicker spaceId={space.id} title={title} value={cover} providerCover={providerCover}
              onChange={onChange} onBusyChange={onBusyChange} disabled={disabled} />
          )}
        />
      )}
      {selectedBookId && (
        <SelectedBook
          key={selectedBookId}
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
      )}
      {panel === "rename" && membership.is_owner && (
        <RenameSpaceDialog space={space} latestRevision={snapshot?.revision ?? space.revision} onClose={closePanel} onSaved={(saved) => {
          onSpaceSaved(saved);
          invalidate();
        }} />
      )}
      {panel === "members" && (
        <Dialog open onClose={closePanel} title="Space members" size="lg">
          {directory.error && <ErrorBanner message={directory.error} onRetry={() => void directory.refresh()} />}
          <MembersPanel spaceId={space.id} members={directory.members} currentUserId={profile.id}
            canManage={membership.is_owner} onLeftSpace={onLeft} onRefresh={directory.refresh}
            onMemberUpdated={(member) => { directory.update(member); invalidate(); }}
            onMemberRemoved={(id) => { directory.remove(id); invalidate(); }} />
        </Dialog>
      )}
      {panel === "invites" && canSeeInvites && (
        <Dialog open onClose={closePanel} title="Space invites" size="lg">
          <SpaceInvites spaceId={space.id} canInvite={flags.can_invite} onChanged={invalidate} />
        </Dialog>
      )}
      {panel === "trash" && flags.can_delete_books && (
        <Dialog open onClose={closePanel} title="Deleted books" size="lg">
          <TrashPanel spaceId={space.id} canDeleteBooks candidate={restoreCandidate}
            onRestored={(book) => afterBookMutation(book.id)} onSelectExisting={afterBookMutation} />
        </Dialog>
      )}
    </main>
  );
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
          // Keep the dialog open so the typed name can be copied or retried.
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
