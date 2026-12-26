import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ChevronDown, Library, LogOut, Plus } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { LoginShelfWall } from "@/auth/LoginShelfWall";
import { Avatar, Button, ThemeSwitcher, cx } from "@/ui";
import { CreateSpaceDialog } from "./CreateSpaceDialog";
import { ShelfBrand } from "./ShelfBookplate";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];

export interface SpaceSwitcherProps {
  spaces: Space[];
  currentSpaceId: string | null;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace?: (name: string) => Promise<Space | void> | void;
  onSpaceCreated?: (space: Space) => void;
  profile: Profile | null;
  onOpenProfile?: () => void;
  profileActive?: boolean;
  onSignOut: () => void | Promise<void>;
  isSigningOut?: boolean;
  showWelcome?: boolean;
  openMenuSignal?: number;
  className?: string;
}

export function SpaceSwitcher({
  spaces,
  currentSpaceId,
  onSelectSpace,
  onCreateSpace,
  onSpaceCreated,
  profile,
  onOpenProfile,
  profileActive = false,
  onSignOut,
  isSigningOut = false,
  showWelcome = false,
  openMenuSignal = 0,
  className,
}: SpaceSwitcherProps) {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const createTrigger = useRef<HTMLButtonElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const createOptionRef = useRef<HTMLButtonElement | null>(null);

  const formId = useId();
  const listboxId = useId();

  const currentSpace = spaces.find((space) => space.id === currentSpaceId) ?? spaces[0] ?? null;

  const [prevResetState, setPrevResetState] = useState({ showWelcome, profileActive });
  if (
    prevResetState.showWelcome !== showWelcome ||
    prevResetState.profileActive !== profileActive
  ) {
    setPrevResetState({ showWelcome, profileActive });
    setIsCreateOpen(false);
    setMenuOpen(false);
  }

  useEffect(() => {
    if (openMenuSignal > 0 && spaces.length > 0) {
      setMenuOpen(true);
    }
  }, [openMenuSignal, spaces.length]);

  useEffect(() => {
    if (!menuOpen) return;
    function handlePointerDown(event: globalThis.MouseEvent) {
      if (!menuContainerRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const selectedIdx = Math.max(
      0,
      spaces.findIndex((space) => space.id === currentSpace?.id),
    );
    setActiveIndex(selectedIdx);
    requestAnimationFrame(() => optionRefs.current[selectedIdx]?.focus());
  }, [menuOpen, spaces, currentSpace?.id]);

  function openCreation(event?: MouseEvent<HTMLButtonElement>) {
    setMenuOpen(false);
    createTrigger.current = event?.currentTarget ?? menuTriggerRef.current;
    setIsCreateOpen(true);
  }

  function closeCreation() {
    setIsCreateOpen(false);
    requestAnimationFrame(() => createTrigger.current?.focus());
  }

  function handleOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const canCreate = !showWelcome;
    const total = spaces.length + (canCreate ? 1 : 0);
    if (total === 0) return;

    const focusAt = (target: number) => {
      event.preventDefault();
      setActiveIndex(target);
      if (target < spaces.length) {
        optionRefs.current[target]?.focus();
      } else {
        createOptionRef.current?.focus();
      }
    };

    if (event.key === "ArrowDown") {
      focusAt((index + 1) % total);
    } else if (event.key === "ArrowUp") {
      focusAt((index - 1 + total) % total);
    } else if (event.key === "Home") {
      focusAt(0);
    } else if (event.key === "End") {
      focusAt(total - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setMenuOpen(false);
      menuTriggerRef.current?.focus();
    } else if (event.key === "Tab") {
      event.preventDefault();
      setMenuOpen(false);
      menuTriggerRef.current?.focus();
    }
  }

  function handleSelect(spaceId: string) {
    setMenuOpen(false);
    onSelectSpace(spaceId);
    menuTriggerRef.current?.focus();
  }

  return (
    <>
      <header
        className={cx(
          "shelf-topbar sticky top-0 z-[var(--z-header)] shrink-0 border-b border-line/70 bg-canvas/85 text-ink",
          className,
        )}
      >
        <div className="mx-auto flex h-13 max-w-[1760px] items-center gap-2 px-4 sm:gap-3 sm:px-6 xl:px-8">
          <ShelfBrand className="max-sm:[&>span]:hidden" />

          {spaces.length > 0 ? (
            <>
              <span
                aria-hidden="true"
                className="hidden h-4 w-px shrink-0 bg-line/80 sm:block"
              />
              <div
                ref={menuContainerRef}
                className="relative flex min-w-0 flex-1 items-center sm:flex-initial"
              >
                <button
                  ref={menuTriggerRef}
                  type="button"
                  role="combobox"
                  aria-label="Your spaces"
                  aria-haspopup="listbox"
                  aria-expanded={menuOpen}
                  aria-controls={menuOpen ? listboxId : undefined}
                  onClick={() => setMenuOpen((prev) => !prev)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      setMenuOpen(true);
                    }
                  }}
                  className={cx(
                    "group inline-flex min-h-10 min-w-0 max-w-full items-center gap-1.5 rounded-xl border px-2.5 py-1 text-sm font-medium text-ink transition-all reduce-motion sm:min-h-8.5 sm:max-w-64 sm:gap-2 sm:px-3",
                    menuOpen
                      ? "border-accent/50 bg-surface shadow-[var(--shelf-shadow-sm)]"
                      : "border-line/75 bg-surface/65 shadow-[var(--shelf-shadow-sm)] hover:border-accent/45 hover:bg-surface",
                  )}
                >
                  <Library
                    className="hidden h-3.5 w-3.5 shrink-0 text-accent sm:block"
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                  <span className="truncate" dir="auto">
                    <span className="sm:hidden">Spaces</span>
                    <span className="hidden sm:inline">{currentSpace?.name ?? "Spaces"}</span>
                  </span>
                  <ChevronDown
                    className={cx(
                      "ml-0.5 h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-150 reduce-motion",
                      menuOpen && "rotate-180 text-ink",
                    )}
                    aria-hidden="true"
                  />
                </button>

                {menuOpen ? (
                  <div
                    className="shelf-menu absolute top-full -left-20 z-[var(--z-dropdown)] mt-2 w-64 sm:left-0 origin-top-left overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-popover)] ring-1 ring-ink/5"
                  >
                    <div className="px-3 pt-2.5 pb-1.5">
                      <p className="text-[10px] font-semibold tracking-[0.14em] text-muted uppercase">
                        Reading spaces
                      </p>
                    </div>
                    <ul
                      id={listboxId}
                      role="listbox"
                      aria-label="Your spaces"
                      className="max-h-64 space-y-0.5 overflow-y-auto px-1.5 pb-1.5"
                    >
                      {spaces.map((space, index) => {
                        const selected = space.id === currentSpace?.id;
                        return (
                          <li key={space.id} role="presentation">
                            <button
                              ref={(el) => {
                                optionRefs.current[index] = el;
                              }}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              tabIndex={index === activeIndex ? 0 : -1}
                              onClick={() => handleSelect(space.id)}
                              onKeyDown={(event) => handleOptionKeyDown(event, index)}
                              className={cx(
                                "flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors reduce-motion focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                                selected
                                  ? "bg-accent/10 font-medium text-accent"
                                  : "text-ink hover:bg-canvas",
                              )}
                            >
                              <span className="min-w-0 flex-1 truncate" dir="auto">
                                {space.name}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {space.my_membership.is_owner ? (
                                  <span className="rounded-full bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                    Owner
                                  </span>
                                ) : null}
                                {selected ? (
                                  <Check className="h-3.5 w-3.5 text-accent" strokeWidth={2.2} aria-hidden="true" />
                                ) : null}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>

                    {!showWelcome ? (
                      <div className="border-t border-line/70 bg-canvas/50 p-1.5">
                        <button
                          ref={createOptionRef}
                          type="button"
                          onClick={() => openCreation()}
                          onKeyDown={(event) => handleOptionKeyDown(event, spaces.length)}
                          className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-accent transition-colors hover:bg-accent/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Create new space</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {!showWelcome ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={openCreation}
                aria-expanded={isCreateOpen}
                aria-controls={isCreateOpen ? formId : undefined}
                className="min-h-10 min-w-10 gap-1.5 rounded-xl border border-line/75 bg-surface/60 px-2.5 text-xs font-medium text-ink/85 shadow-[var(--shelf-shadow-sm)] transition-all hover:border-accent/45 hover:bg-surface hover:text-accent sm:min-h-8.5 sm:min-w-0"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">New space</span>
              </Button>
            ) : null}

            <span aria-hidden="true" className="hidden h-4 w-px bg-line/75 sm:block" />

            <div className="flex items-center gap-1 rounded-full border border-line/75 bg-surface/60 p-0.5 shadow-[var(--shelf-shadow-sm)]">
              {profile ? (
                onOpenProfile ? (
                  <button
                    type="button"
                    onClick={onOpenProfile}
                    aria-current={profileActive ? "page" : undefined}
                    aria-label={`Reading portfolio for ${profile.display_name}`}
                    className={cx(
                      "flex min-h-9 min-w-9 items-center justify-center gap-2 rounded-full pl-1 pr-1.5 py-0.5 transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-7.5 sm:min-w-0 md:pr-2.5",
                      profileActive
                        ? "bg-accent/14 text-accent"
                        : "text-ink/90 hover:bg-ink/6 hover:text-ink",
                    )}
                  >
                    <Avatar
                      name={profile.display_name}
                      avatarUrl={profile.avatar_url}
                      size="sm"
                      className="bg-[var(--shelf-avatar-self-bg)] text-[var(--shelf-avatar-self-text)]"
                    />
                    <span aria-hidden="true" className="hidden max-w-28 truncate text-xs font-medium md:inline" dir="auto">
                      {profile.display_name}
                    </span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2 pl-1 pr-2 py-0.5">
                    <Avatar
                      name={profile.display_name}
                      avatarUrl={profile.avatar_url}
                      size="sm"
                      className="bg-[var(--shelf-avatar-self-bg)] text-[var(--shelf-avatar-self-text)]"
                    />
                    <span aria-hidden="true" className="hidden max-w-28 truncate text-xs font-medium text-ink/85 md:inline" dir="auto">
                      {profile.display_name}
                    </span>
                  </div>
                )
              ) : null}
              <ThemeSwitcher />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void onSignOut()}
                disabled={isSigningOut}
                className="min-h-9 min-w-9 gap-1.5 rounded-full px-2 text-xs text-muted hover:bg-danger-soft hover:text-danger-text sm:min-h-7.5 sm:min-w-0 sm:px-2.5"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">{isSigningOut ? "Signing out…" : "Sign out"}</span>
              </Button>
            </div>
          </div>
        </div>
      </header>

      {!showWelcome && isCreateOpen ? (
        <div id={formId}>
          <CreateSpaceDialog
            open={isCreateOpen}
            variant="modal"
            onClose={closeCreation}
            onCreate={onCreateSpace}
            onCreated={onSpaceCreated}
          />
        </div>
      ) : null}

      {showWelcome ? (
        <div role="main" className="bg-canvas">
          <div className="mx-auto grid max-w-[1760px] items-center gap-9 px-5 py-12 sm:px-8 sm:py-16 md:grid-cols-[1fr_0.85fr] md:gap-14 lg:py-20 xl:px-12">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.16em] text-muted uppercase">
                Shared reading spaces
              </p>
              <h1 className="mt-2 font-serif text-5xl leading-[1.02] tracking-[-0.035em] text-accent sm:text-6xl">
                Welcome to Shelf
              </h1>
              <p className="mt-4 max-w-sm text-base leading-relaxed text-muted">
                Give your first space a name to start collecting books and reading together.
              </p>
              {isCreateOpen ? (
                <div id={formId} className="mt-7">
                  <CreateSpaceDialog
                    open={isCreateOpen}
                    variant="inline"
                    onClose={closeCreation}
                    onCreate={onCreateSpace}
                    onCreated={onSpaceCreated}
                  />
                </div>
              ) : null}
              <Button
                variant="primary"
                onClick={openCreation}
                aria-expanded={isCreateOpen}
                aria-hidden={isCreateOpen || undefined}
                className={cx("mt-7 rounded-lg px-5", isCreateOpen && "sr-only")}
                tabIndex={isCreateOpen ? -1 : undefined}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Create space
              </Button>
            </div>
            <div
              aria-hidden="true"
              className="w-full max-w-md justify-self-center overflow-hidden rounded-2xl border border-[#2b170e]/35 shadow-[var(--shelf-shadow-dialog)] sm:h-[400px] md:justify-self-end"
            >
              <LoginShelfWall />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
