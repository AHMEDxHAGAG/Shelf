import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { ApiError, api } from "@/api/client";
import type { components } from "@/api/generated/schema";
import { SignInScreen, useAuth } from "@/auth";
import { SelectedBook } from "@/features/bookDetail/SelectedBook";
import { ManualBookDialog } from "@/features/bookForm";
import { Shelf3D } from "@/features/shelf/Shelf3D";
import { ShelfListView } from "@/features/shelf/ShelfListView";
import { SpaceSwitcher } from "@/features/spaces";
import { useShelfPolling, type ShelfCache } from "@/queries/useShelfPolling";
import { Button, EmptyState, ErrorBanner, LoadingState } from "@/ui";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];
type Member = components["schemas"]["Member"];
type BookDraft = components["schemas"]["BookDraft"];
type ShelfView = "3d" | "list";

const viewPreferenceKey = "shelf.view";
const workspaceLayout = "mx-auto max-w-6xl px-4 py-8 sm:px-6";

function preferredView(): ShelfView {
  try {
    return localStorage.getItem(viewPreferenceKey) === "list" ? "list" : "3d";
  } catch {
    return "3d";
  }
}

function supports3D() {
  return globalThis.CSS?.supports("transform-style", "preserve-3d") &&
    globalThis.CSS.supports("selector(:has(*))");
}

export default function App() {
  const { status, profile, signOut } = useAuth();
  if (status === "loading") return <main><LoadingState label="Checking your session..." /></main>;
  if (!profile || status !== "authenticated") return <SignInScreen />;
  return <AuthenticatedShelf key={profile.id} profile={profile} onSignOut={signOut} />;
}

function AuthenticatedShelf({ profile, onSignOut }: { profile: Profile; onSignOut: () => Promise<void> }) {
  const [spaces, setSpaces] = useState<Space[]>();
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<ShelfView>(preferredView);
  const [cache] = useState<ShelfCache>(() => new Map());

  useEffect(() => {
    const controller = new AbortController();
    void api.GET("/spaces", { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data) throw new Error("Could not load your spaces.");
      // A space may have been created while the list was loading.
      setSpaces((current) => [...data, ...(current ?? []).filter((space) =>
        !data.some((item) => item.id === space.id))]);
      setError(undefined);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof ApiError ? cause.message : "Could not load your spaces.");
      }
    });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => () => cache.clear(), [cache]);

  const space = spaces?.find((item) => item.id === selectedSpaceId) ?? spaces?.[0];

  function spaceCreated(created: Space) {
    setSpaces((current) => [...(current ?? []).filter((item) => item.id !== created.id), created]);
    setSelectedSpaceId(created.id);
    setError(undefined);
  }

  function changeView(next: ShelfView) {
    setView(next);
    try {
      localStorage.setItem(viewPreferenceKey, next);
    } catch {
      // Keep the selection for this session if browser storage is unavailable.
    }
  }

  return (
    <>
      <SpaceSwitcher
        spaces={spaces ?? []}
        currentSpaceId={space?.id ?? null}
        onSelectSpace={setSelectedSpaceId}
        onSpaceCreated={spaceCreated}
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
          view={view}
          onViewChange={changeView}
        />
      ) : error ? (
        <main className={workspaceLayout}>
          <ErrorBanner message={error} onRetry={() => {
            setError(undefined);
            setAttempt((value) => value + 1);
          }} />
        </main>
      ) : !spaces ? (
        <main className={workspaceLayout}><LoadingState label="Loading your spaces..." /></main>
      ) : null}
    </>
  );
}

interface SpaceWorkspaceProps {
  space: Space;
  profile: Profile;
  cache: ShelfCache;
  view: ShelfView;
  onViewChange: (next: ShelfView) => void;
}

function SpaceWorkspace({ space, profile, cache, view, onViewChange }: SpaceWorkspaceProps) {
  const { snapshot, error, invalidate } = useShelfPolling(space.id, cache);
  const [members, setMembers] = useState<Readonly<Record<string, Member>>>(() =>
    Object.fromEntries([[profile.id, space.my_membership]]));
  const [addOpen, setAddOpen] = useState(false);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const addRequest = useRef<AbortController>(null);
  const has3D = supports3D();
  const show3D = has3D && view === "3d";
  const { can_add_books, can_track_progress } = (members[profile.id] ?? space.my_membership).flags;

  useEffect(() => {
    let request: AbortController | undefined;
    function refreshMembers() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void api.GET("/spaces/{spaceId}/members", {
        params: { path: { spaceId: space.id } },
        signal: controller.signal,
      }).then(({ data }) => {
        if (controller.signal.aborted || !data) return;
        setMembers(Object.fromEntries(data.map((member) => [member.profile.id, member])));
      }).catch(() => {
        // Keep the last directory for transient errors. The API enforces membership on every request.
      });
    }
    refreshMembers();
    window.addEventListener("focus", refreshMembers);
    window.addEventListener("online", refreshMembers);
    return () => {
      request?.abort();
      window.removeEventListener("focus", refreshMembers);
      window.removeEventListener("online", refreshMembers);
    };
  }, [space.id]);

  useEffect(() => () => addRequest.current?.abort(), []);

  async function addBook(draft: BookDraft) {
    const controller = new AbortController();
    addRequest.current = controller;
    try {
      await api.POST("/spaces/{spaceId}/books", {
        params: { path: { spaceId: space.id } },
        body: draft,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (controller.signal.aborted) return;
      setAddOpen(false);
      invalidate();
    } finally {
      if (addRequest.current === controller) addRequest.current = null;
    }
  }

  const shelfProps = snapshot && {
    books: snapshot.books,
    membersById: members,
    onSelectBook: setSelectedBookId,
    selectedBookId,
  };

  return (
    <main className={workspaceLayout}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 dir="auto" className="font-serif text-3xl font-semibold tracking-tight text-ink sm:text-4xl">
          {space.name}
        </h1>
        <div role="group" aria-label="Shelf controls" className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Shelf view" className="flex gap-1.5">
            <Button size="sm" variant={show3D ? "primary" : "secondary"}
              aria-pressed={Boolean(show3D)} disabled={!has3D} onClick={() => onViewChange("3d")}>
              3D Shelf
            </Button>
            <Button size="sm" variant={show3D ? "secondary" : "primary"}
              aria-pressed={!show3D} onClick={() => onViewChange("list")}>
              List View
            </Button>
          </div>
          {can_add_books && (
            <Button size="sm" onClick={() => setAddOpen(true)} aria-haspopup="dialog">
              <Plus className="h-4 w-4" aria-hidden="true" /> Add Book
            </Button>
          )}
        </div>
      </div>
      {error && <ErrorBanner className="mb-5" message={error} onRetry={invalidate} />}
      {shelfProps ? (
        shelfProps.books.length === 0 ? (
          <EmptyState title="This shelf is empty" />
        ) : show3D ? (
          <Shelf3D {...shelfProps} />
        ) : (
          <ShelfListView {...shelfProps} />
        )
      ) : !error ? <LoadingState label="Loading the shelf..." /> : null}
      <ManualBookDialog open={addOpen && can_add_books} onClose={() => setAddOpen(false)} onSubmit={addBook} />
      {selectedBookId && (
        <SelectedBook
          key={selectedBookId}
          bookId={selectedBookId}
          spaceId={space.id}
          userId={profile.id}
          membersById={members}
          canTrackProgress={can_track_progress}
          onClose={() => setSelectedBookId(null)}
          onChanged={invalidate}
        />
      )}
    </main>
  );
}
