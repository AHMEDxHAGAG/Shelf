import { useState } from "react";
import { LogOut, Plus } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, EmptyState, cx } from "@/ui";
import { CreateSpaceDialog } from "./CreateSpaceDialog";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];

export interface SpaceSwitcherProps {
  spaces: Space[];
  currentSpaceId: string | null;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace?: (name: string) => Promise<Space | void> | void;
  onSpaceCreated?: (space: Space) => void;
  profile: Profile | null;
  onSignOut: () => void | Promise<void>;
  isSigningOut?: boolean;
  showWelcome?: boolean;
  className?: string;
}

export function SpaceSwitcher({
  spaces,
  currentSpaceId,
  onSelectSpace,
  onCreateSpace,
  onSpaceCreated,
  profile,
  onSignOut,
  isSigningOut = false,
  showWelcome = false,
  className,
}: SpaceSwitcherProps) {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const currentSpace = spaces.find((space) => space.id === currentSpaceId) ?? null;

  return (
    <>
      <header
        className={cx(
          "border-b border-line bg-surface/90 backdrop-blur-sm",
          className,
        )}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="font-serif text-2xl font-semibold tracking-tight text-ink">
              Shelf
            </span>
            <span className="h-5 w-px bg-line" aria-hidden="true" />
            <span className="truncate text-sm font-medium text-ink" dir="auto">
              {currentSpace ? currentSpace.name : "No space selected"}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setIsCreateOpen(true)}
              className="shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>New Space</span>
            </Button>

            {profile ? (
              <div className="flex items-center gap-2">
                <Avatar
                  name={profile.display_name}
                  avatarUrl={profile.avatar_url}
                  size="sm"
                />
                <span className="hidden max-w-36 truncate text-sm text-muted sm:inline">
                  {profile.display_name}
                </span>
              </div>
            ) : null}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => void onSignOut()}
              disabled={isSigningOut}
              className="shrink-0 text-muted hover:text-ink"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>{isSigningOut ? "Signing out..." : "Sign out"}</span>
            </Button>
          </div>
        </div>

        {spaces.length > 0 ? (
          <nav
            aria-label="Your spaces"
            className="mx-auto flex max-w-6xl gap-2 overflow-x-auto px-4 pb-3 sm:px-6"
          >
            {spaces.map((space) => {
              const isActive = space.id === currentSpaceId;
              return (
                <button
                  key={space.id}
                  type="button"
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => onSelectSpace(space.id)}
                  className={cx(
                    "min-h-11 shrink-0 cursor-pointer rounded-full border px-4 py-1.5 text-sm font-medium transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9",
                    isActive
                      ? "border-accent bg-accent text-surface dark:text-[#231b16]"
                      : "border-line bg-canvas/60 text-ink hover:border-ink/40 hover:bg-canvas",
                  )}
                >
                  <span dir="auto">{space.name}</span>
                </button>
              );
            })}
          </nav>
        ) : null}

        <CreateSpaceDialog
          open={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          onCreate={onCreateSpace}
          onCreated={(space) => {
            onSpaceCreated?.(space);
          }}
        />
      </header>
      {showWelcome && (
        <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
          <h1 className="mb-5 font-serif text-3xl font-semibold text-ink">Welcome to Shelf</h1>
          <EmptyState
            title="Create your first space"
            description="Give your bookshelf a name to start adding books."
            action={<Button variant="primary" onClick={() => setIsCreateOpen(true)}>Create Space</Button>}
          />
        </main>
      )}
    </>
  );
}
