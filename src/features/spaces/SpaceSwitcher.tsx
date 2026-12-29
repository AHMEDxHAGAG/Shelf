import { PUBLIC_SPACE_HREF } from "@/router/publicSpace";
import {CurateLibrary} from "../publicLibrary/CurateLibrary";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { SpaceCatalog, JoinLink } from "./SpaceCatalog";
import { DriveSetup } from "./DriveSetup";
import { driveEnabled } from "../pdfs/drive";
import { HardDrive, Check, ChevronDown, LogOut, Plus, ShieldCheck } from "lucide-react";
import type { components } from "@/api/generated/schema";
import { LoginShelfWall } from "@/auth/LoginShelfWall";
import { Avatar, Button, cx } from "@/ui";
import { CreateSpaceDialog } from "./CreateSpaceDialog";
import { ShelfBrand } from "./ShelfBookplate";

type Space = components["schemas"]["Space"];
type Profile = components["schemas"]["Profile"];

export interface SpaceSwitcherProps {
  toolbarRef?: (node: HTMLDivElement | null) => void;
  spaces: Space[];
  currentSpaceId: string | null;
  onSelectSpace: (spaceId: string) => void;
  onCreateSpace?: (name: string) => Promise<Space | void> | void;
  onSpaceCreated?: (space: Space) => void;
  profile: Profile | null;
  onOpenProfile?: () => void;
  onOpenAdmin?: () => void;
  profileActive?: boolean;
  onSignOut: () => void | Promise<void>;
  isSigningOut?: boolean;
  showWelcome?: boolean;
  catalog?: boolean;
  openMenuSignal?: number;
  className?: string;
}

export function SpaceSwitcher({
  toolbarRef,
  spaces,
  currentSpaceId,
  onSelectSpace,
  onCreateSpace,
  onSpaceCreated,
  profile,
  onOpenProfile,
  onOpenAdmin,
  profileActive = false,
  onSignOut,
  isSigningOut = false,
  catalog = false,
  showWelcome = false,
  openMenuSignal = 0,
  className,
}: SpaceSwitcherProps) {
  const [explore, setExplore] = useState(
    () => new URLSearchParams(location.search).get("view") === "public",
  );
  showWelcome = showWelcome && !explore;
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [driveSpace, setDriveSpace] = useState<Space | null>(null);
  const driveOptionRef = useRef<HTMLButtonElement>(null);
  function created(space: Space) {
    onSpaceCreated?.(space);
    if (driveEnabled && !space.community?.public) setDriveSpace(space);
  }
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const createTrigger = useRef<HTMLButtonElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const createOptionRef = useRef<HTMLButtonElement | null>(null);

  const formId = useId();
  const listboxId = useId();

  useEffect(() => {
    if (!currentSpaceId || !profile || profileActive) return;
    try {
      localStorage.setItem("shelf.recent." + profile.id, currentSpaceId);
    } catch {
      /* Storage disabled */
    }
  }, [currentSpaceId, profile, profileActive]);
  const currentSpace =
    spaces.find((space) => space.id === currentSpaceId) ?? spaces[0] ?? null;

  const canConnect = driveEnabled && currentSpace?.my_membership.is_owner;
  const [prevResetState, setPrevResetState] = useState({
    showWelcome,
    profileActive,
  });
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
    createTrigger.current =
      event?.currentTarget && event.currentTarget !== createOptionRef.current
        ? event.currentTarget
        : menuTriggerRef.current;
    setIsCreateOpen(true);
  }

  function closeCreation() {
    setIsCreateOpen(false);
    requestAnimationFrame(() => createTrigger.current?.focus());
  }

  function handleOptionKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    const canCreate = !showWelcome;
    const total = spaces.length + (canCreate ? 1 : 0) + (canConnect ? 1 : 0);
    if (total === 0) return;

    const focusAt = (target: number) => {
      event.preventDefault();
      setActiveIndex(target);
      if (target < spaces.length) {
        optionRefs.current[target]?.focus();
      } else if (target > spaces.length) {
        driveOptionRef.current?.focus();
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
      {driveSpace && (
        <DriveSetup
          spaceId={driveSpace.id}
          name={driveSpace.name}
          close={() => setDriveSpace(null)}
        />
      )}
      <header
        className={cx(
          "shelf-topbar sticky top-0 z-[var(--z-header)] shrink-0",
          className,
        )}
      >
        <div className="shelf-masthead">
          <ShelfBrand className="max-sm:[&>span]:hidden" />
          {catalog ? null : spaces.length > 0 ? (
            <div className="shelf-space-tools">
              <div ref={menuContainerRef} className="relative min-w-0">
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
                  className="shelf-room-trigger"
                  title={currentSpace?.name}
                >
                  <span className="truncate" dir="auto">
                    {currentSpace?.name ?? "Spaces"}
                  </span>
                  <ChevronDown size={15} aria-hidden="true" />
                </button>

                {menuOpen ? (
                  <div className="shelf-menu fixed inset-x-3 top-12 z-[var(--z-dropdown)] mt-2 sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-64 origin-top-left text-ink overflow-hidden rounded-xl border border-line bg-surface shadow-[var(--shelf-shadow-popover)] ring-1 ring-ink/5">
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
                              onKeyDown={(event) =>
                                handleOptionKeyDown(event, index)
                              }
                              className={cx(
                                "flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors reduce-motion focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                                selected
                                  ? "bg-accent/10 font-medium text-accent"
                                  : "text-ink hover:bg-canvas",
                              )}
                            >
                              <span
                                className="min-w-0 flex-1 truncate"
                                dir="auto"
                              >
                                {space.name}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {space.my_membership.is_owner ? (
                                  <span className="rounded-full bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-muted">
                                    Owner
                                  </span>
                                ) : null}
                                {selected ? (
                                  <Check
                                    className="h-3.5 w-3.5 text-accent"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>

                    {!showWelcome && profile?.id !== "library-guest" ? (
                      <div className="border-t border-line/70 bg-canvas/50 p-1.5">
                        <button
                          ref={createOptionRef}
                          type="button"
                          onClick={() => openCreation()}
                          onKeyDown={(event) =>
                            handleOptionKeyDown(event, spaces.length)
                          }
                          className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-accent transition-colors hover:bg-accent/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Create new space</span>
                        </button>
                        {canConnect && (
                          <button
                            type="button"
                            ref={driveOptionRef}
                            onKeyDown={(event) =>
                              handleOptionKeyDown(event, spaces.length + 1)
                            }
                            onClick={() => {
                              setMenuOpen(false);
                              setDriveSpace(currentSpace);
                            }}
                            className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-xs font-medium hover:bg-accent/10"
                          >
                            <HardDrive size={14} aria-hidden="true" /> Google
                            Drive storage
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            !showWelcome && (
              <Button size="sm" onClick={openCreation}>
                <Plus size={16} /> New space
              </Button>
            )
          )}

          <div ref={toolbarRef} className="shelf-toolbar" />
          <div className="shelf-account">
            {profile?.is_platform_admin === true && onOpenAdmin && (
              <a
                href="/admin"
                onClick={(event) => {
                  if (
                    event.button === 0 &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    onOpenAdmin();
                  }
                }}
                aria-label="Platform admin console"
                title="Platform admin"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-[0.45rem] px-2.5 text-[0.8125rem] font-medium text-gold-text transition-colors hover:bg-[#fff5e616] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edc49d]"
              >
                <ShieldCheck size={15} aria-hidden="true" />
                <span className="hidden lg:inline">Admin</span>
              </a>
            )}
            {currentSpaceId==="midnight-shelf" && profile?.id !== "library-guest" && <CurateLibrary/>}
            {profile &&
              (onOpenProfile ? (
                <button
                  type="button"
                  className="shelf-profile"
                  onClick={onOpenProfile}
                  aria-current={profileActive ? "page" : undefined}
                  aria-label={`Reading portfolio for ${profile.display_name}`}
                >
                  <Avatar
                    name={profile.display_name}
                    avatarUrl={profile.avatar_url}
                    size="sm"
                  />
                  <span
                    className="hidden max-w-36 truncate md:block"
                    dir="auto"
                  >
                    {profile.display_name}
                  </span>
                </button>
              ) : (
                <Avatar
                  name={profile.display_name}
                  avatarUrl={profile.avatar_url}
                  size="sm"
                />
              ))}
            <button
              type="button"
              className="shelf-signout"
              title="Sign out"
              aria-label={profile?.id === "library-guest" ? "Leave public library" : isSigningOut ? "Signing out…" : "Sign out"}
              onClick={() => void onSignOut()}
              disabled={isSigningOut}
            >
              <LogOut size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {catalog && !showWelcome && (
        <SpaceCatalog
          onJoined={onSpaceCreated}
          user={profile?.id}
          spaces={spaces}
          onSelect={onSelectSpace}
          onCreate={openCreation}
        />
      )}
      {!showWelcome && isCreateOpen ? (
        <div id={formId}>
          <CreateSpaceDialog
            open={isCreateOpen}
            variant="modal"
            onClose={closeCreation}
            onCreate={onCreateSpace}
            onCreated={created}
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
                Give your first space a name to start collecting books and
                reading together.
              </p>
              {catalog && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <JoinLink />
                  <a className="inline-flex min-h-10 items-center text-sm underline underline-offset-4" href={PUBLIC_SPACE_HREF}>
                    Visit the public library
                  </a>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      history.replaceState(
                        history.state,
                        "",
                        location.pathname + "?view=public",
                      );
                      setExplore(true);
                    }}
                  >
                    Explore public spaces
                  </Button>
                </div>
              )}
              {isCreateOpen ? (
                <div id={formId} className="mt-7">
                  <CreateSpaceDialog
                    open={isCreateOpen}
                    variant="inline"
                    onClose={closeCreation}
                    onCreate={onCreateSpace}
                    onCreated={created}
                  />
                </div>
              ) : null}
              <Button
                variant="primary"
                onClick={openCreation}
                aria-expanded={isCreateOpen}
                aria-hidden={isCreateOpen || undefined}
                className={cx(
                  "mt-7 rounded-lg px-5",
                  isCreateOpen && "sr-only",
                )}
                tabIndex={isCreateOpen ? -1 : undefined}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Create space
              </Button>
            </div>
            <div
              aria-hidden="true"
              className="w-full max-w-md justify-self-center overflow-hidden rounded-2xl border border-line shadow-[var(--shelf-shadow-dialog)] min-[961px]:h-[660px] md:justify-self-end"
            >
              <LoginShelfWall />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
