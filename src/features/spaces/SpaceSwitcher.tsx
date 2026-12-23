import { useId, useRef, useState, type MouseEvent } from "react";
import { ChevronDown, LogOut, Plus } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { Avatar, Button, cx } from "@/ui";
import { CreateSpaceDialog } from "./CreateSpaceDialog";
import { ShelfBookplate, ShelfBrand } from "./ShelfBookplate";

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

const quietButton = "gap-1.5 rounded-sm px-2 text-muted hover:bg-ink/6 hover:text-ink sm:px-2.5";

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
  const createTrigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const selectedId = spaces.find((space) => space.id === currentSpaceId)?.id ?? "";

  function openCreation(event: MouseEvent<HTMLButtonElement>) {
    createTrigger.current = event.currentTarget;
    setIsCreateOpen(true);
  }

  function closeCreation() {
    setIsCreateOpen(false);
    createTrigger.current?.focus();
  }

  return (
    <>
      <header className={cx("border-b border-line bg-canvas text-ink", className)}>
        <div className="mx-auto flex min-h-[3.25rem] max-w-6xl items-center gap-1 px-4 sm:gap-3 sm:px-6">
          <ShelfBrand />
          {spaces.length > 0 ? (
            <div className="relative ml-1 min-w-0 max-w-60 border-l border-line sm:ml-2 sm:pl-1">
              <select
                aria-label="Your spaces"
                value={selectedId}
                onChange={(event) => onSelectSpace(event.target.value)}
                className="min-h-11 w-full cursor-pointer appearance-none truncate rounded-sm bg-transparent pr-6 pl-2 text-sm text-ink sm:pl-3"
              >
                <option value="" disabled>Select a space</option>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id} dir="auto">{space.name}</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-1 h-3.5 w-3.5 -translate-y-1/2 text-muted" aria-hidden="true" />
            </div>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
            {!showWelcome ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={openCreation}
                aria-expanded={isCreateOpen}
                aria-controls={isCreateOpen ? formId : undefined}
                className={quietButton}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">New space</span>
              </Button>
            ) : null}
            {profile ? (
              <div className="flex items-center gap-2">
                <Avatar
                  name={profile.display_name}
                  avatarUrl={profile.avatar_url}
                  size="sm"
                  className="bg-[#e7e9dd] text-[#23382c] dark:bg-[#e7e9dd] dark:text-[#23382c]"
                />
                <span aria-hidden="true" className="hidden max-w-32 truncate text-sm text-muted md:inline" dir="auto">
                  {profile.display_name}
                </span>
              </div>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void onSignOut()}
              disabled={isSigningOut}
              className={quietButton}
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">{isSigningOut ? "Signing out…" : "Sign out"}</span>
            </Button>
          </div>
        </div>
      </header>
      {showWelcome || isCreateOpen ? (
        <div
          role={showWelcome ? "main" : undefined}
          className={showWelcome ? "bg-canvas" : "border-b border-line bg-surface"}
        >
          <div className={cx(
            "mx-auto max-w-6xl px-4 sm:px-6",
            showWelcome
              ? "grid items-center gap-9 py-12 sm:py-16 md:grid-cols-[1fr_0.85fr] md:gap-14 lg:py-20"
              : "py-5",
          )}>
            <div>
              {showWelcome ? (
                <>
                  <h1 className="font-serif text-5xl leading-[1.02] tracking-[-0.045em] text-accent sm:text-6xl">
                    Welcome to Shelf
                  </h1>
                  <p className="mt-4 max-w-sm text-base leading-relaxed text-muted">
                    Give your first space a name to start collecting books and reading together.
                  </p>
                </>
              ) : null}
              {isCreateOpen ? (
                <div id={formId} className={showWelcome ? "mt-7" : undefined}>
                  <CreateSpaceDialog
                    open={isCreateOpen}
                    onClose={closeCreation}
                    onCreate={onCreateSpace}
                    onCreated={onSpaceCreated}
                  />
                </div>
              ) : null}
              {showWelcome ? (
                <Button
                  variant="primary"
                  onClick={openCreation}
                  aria-expanded={isCreateOpen}
                  aria-hidden={isCreateOpen || undefined}
                  className={cx("mt-7 rounded-sm", isCreateOpen && "sr-only")}
                  tabIndex={isCreateOpen ? -1 : undefined}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create space
                </Button>
              ) : null}
            </div>
            {showWelcome ? <ShelfBookplate className="w-full max-w-md justify-self-center md:justify-self-end" /> : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
