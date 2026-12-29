import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  BarChart3,
  HardDrive,
  Library,
  LogOut,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { components } from "@/api/generated/schema";
import { ShelfBrand } from "@/features/spaces/ShelfBookplate";
import { Avatar, Button, cx } from "@/ui";
import { AdminAuditTab } from "./AdminAuditTab";
import { AdminOpsTab } from "./AdminOpsTab";
import { AdminOverviewTab } from "./AdminOverviewTab";
import { AdminSpacesTab } from "./AdminSpacesTab";
import { AdminUsersTab } from "./AdminUsersTab";

type Profile = components["schemas"]["Profile"];
export type AdminTabKey = "overview" | "users" | "spaces" | "ops" | "audit";

const TABS: readonly { key: AdminTabKey; label: string; icon: ReactNode }[] = [
  { key: "overview", label: "Overview", icon: <BarChart3 size={15} aria-hidden="true" /> },
  { key: "users", label: "Users", icon: <Users size={15} aria-hidden="true" /> },
  { key: "spaces", label: "Spaces", icon: <Library size={15} aria-hidden="true" /> },
  { key: "ops", label: "Books & Ops", icon: <HardDrive size={15} aria-hidden="true" /> },
  { key: "audit", label: "Audit Log", icon: <ScrollText size={15} aria-hidden="true" /> },
];

export function parseAdminTab(raw?: string | null): AdminTabKey {
  if (raw === "users" || raw === "spaces" || raw === "ops" || raw === "audit") {
    return raw;
  }
  return "overview";
}

export interface AdminShellProps {
  profile: Profile;
  initialTab?: string | null;
  onTabChange?: (tab: AdminTabKey) => void;
  onBack: () => void;
  onSignOut: () => void | Promise<void>;
}

export function AdminShell({
  profile,
  initialTab,
  onTabChange,
  onBack,
  onSignOut,
}: AdminShellProps) {
  const [activeTab, setActiveTab] = useState<AdminTabKey>(() => parseAdminTab(initialTab));
  const [bannerOverride, setBannerOverride] = useState<string | null>(null);
  const effectiveBanner = bannerOverride !== null ? bannerOverride : (profile.maintenance_banner ?? "");

  function selectTab(next: AdminTabKey) {
    setActiveTab(next);
    onTabChange?.(next);
  }

  // Strictly block non-admin accounts before firing any /api/v1/admin/* request.
  if (profile.is_platform_admin !== true) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 py-16 text-center text-ink">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-line bg-surface p-8 shadow-[var(--shelf-shadow-md)] sm:p-10">
          <p className="text-xs font-semibold tracking-[0.2em] text-danger-text uppercase">403 Forbidden</p>
          <h1 className="font-serif text-3xl font-normal tracking-tight text-ink">
            Platform admin access required
          </h1>
          <p className="text-sm leading-relaxed text-muted">
            This console is restricted to authorized Shelf platform administrators.
          </p>
          <Button variant="primary" onClick={onBack}>
            Back to Shelf
          </Button>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      {effectiveBanner ? (
        <div
          role="status"
          className="border-b border-[var(--shelf-warning-border)] bg-[var(--shelf-warning-soft)] px-4 py-2 text-center text-xs font-medium text-[var(--shelf-warning-text)]"
        >
          {effectiveBanner}
        </div>
      ) : null}

      <header className="shelf-topbar sticky top-0 z-[var(--z-header)]">
        <div className="mx-auto flex min-h-16 w-full max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <ShelfBrand className="max-sm:[&>span]:hidden" onClick={onBack} />
            <span className="h-5 w-px bg-[#fff1dd38]" aria-hidden="true" />
            <div className="flex min-w-0 items-center gap-2">
              <ShieldCheck size={16} className="shrink-0 text-gold-text" aria-hidden="true" />
              <span className="truncate text-sm font-semibold tracking-tight text-[#f7ecde]">
                Platform Admin
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" onClick={onBack} className="text-[#f7ecde] hover:bg-[#fff5e616] hover:text-white">
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="hidden sm:inline">Back to Shelf</span>
            </Button>
            <div className="hidden items-center gap-2 border-l border-[#fff1dd30] pl-3 sm:flex">
              <Avatar name={profile.display_name} avatarUrl={profile.avatar_url} size="sm" />
              <span className="max-w-32 truncate text-xs text-[#f7ecde]" dir="auto">
                {profile.display_name}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void onSignOut()}
              aria-label="Sign out"
              title="Sign out"
              className="shelf-signout"
            >
              <LogOut size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <nav
          aria-label="Admin sections"
          role="tablist"
          className="mx-auto flex w-full max-w-[1600px] gap-1 overflow-x-auto px-4 pb-0 sm:px-8"
        >
          {TABS.map((tab) => {
            const selected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => selectTab(tab.key)}
                className={cx(
                  "inline-flex min-h-10 shrink-0 items-center gap-2 border-b-2 px-3.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#edc49d]",
                  selected
                    ? "border-accent text-white"
                    : "border-transparent text-[#d2c2b4] hover:border-[#fff1dd35] hover:text-white",
                )}
              >
                {tab.icon}
                {tab.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-8 sm:py-8">
        {activeTab === "overview" ? <AdminOverviewTab /> : null}
        {activeTab === "users" ? <AdminUsersTab currentUserId={profile.id} /> : null}
        {activeTab === "spaces" ? <AdminSpacesTab /> : null}
        {activeTab === "ops" ? <AdminOpsTab onSettingsSaved={(banner) => setBannerOverride(banner)} /> : null}
        {activeTab === "audit" ? <AdminAuditTab /> : null}
      </main>
    </div>
  );
}
