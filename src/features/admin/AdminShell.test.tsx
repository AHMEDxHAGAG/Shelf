import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { components } from "@/api/generated/schema";
import { ToastProvider } from "@/ui";
import { AdminShell } from "./AdminShell";
import { formatAuditAction, formatBytes, summarizeFlags } from "./format";

const getMock = vi.fn();
const postMock = vi.fn();
const putMock = vi.fn();
const patchMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("@/api/client", async () => {
  const actual = await vi.importActual<typeof import("@/api/client")>("@/api/client");
  return {
    ...actual,
    api: {
      GET: (...args: unknown[]) => getMock(...args),
      POST: (...args: unknown[]) => postMock(...args),
      PUT: (...args: unknown[]) => putMock(...args),
      PATCH: (...args: unknown[]) => patchMock(...args),
      DELETE: (...args: unknown[]) => deleteMock(...args),
    },
  };
});

type Profile = components["schemas"]["Profile"];

const adminProfile: Profile = {
  id: "mostafa",
  display_name: "Mostafa Mahmoud",
  avatar_url: null,
  is_platform_admin: true,
};

const readerProfile: Profile = {
  id: "reader",
  display_name: "Regular Reader",
  avatar_url: null,
  is_platform_admin: false,
};

const sampleStats: components["schemas"]["AdminStatsResponse"] = {
  range: "30d",
  generated_at: "2026-12-29T03:00:00Z",
  users: { total: 42, active_1d: 8, active_7d: 19, active_30d: 31, suspended: 1, platform_admins: 2, new_in_range: 12 },
  spaces: { total: 14, archived: 1, active_rooms: 3, online_users: 5 },
  catalog: { live_books: 180, trashed_books: 4, editions: 210, editions_with_toc: 168, toc_coverage_pct: 80 },
  storage: {
    live_pdfs: 60, drive_pdfs: 40, s3_pdfs: 20,
    total_pdf_bytes: 524_288_000, drive_pdf_bytes: 314_572_800, s3_pdf_bytes: 209_715_200,
    cleanup_needed_pdfs: 2, expired_pending_pdfs: 1,
    live_covers: 120, retiring_covers: 3, cover_bytes: 12_582_912,
  },
  study: { completed_sessions: 95, total_seconds: 180_000, hours_in_range: 24.5 },
  series: [
    { date: "2026-12-27", new_users: 1, new_spaces: 0, books_added: 4, study_minutes: 90, active_users: 6 },
    { date: "2026-12-28", new_users: 2, new_spaces: 1, books_added: 7, study_minutes: 150, active_users: 9 },
  ],
};

describe("admin formatting helpers", () => {
  it("formats bytes, flags, and audit labels", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(summarizeFlags(true, {
      can_add_books: true, can_edit_books: true, can_delete_books: true, can_invite: true, can_track_progress: true,
    })).toBe("Owner");
    expect(formatAuditAction("admin.book_purged")).toBe("Force-purged book");
  });
});

describe("AdminShell", () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    putMock.mockReset();
    patchMock.mockReset();
    deleteMock.mockReset();
  });

  afterEach(cleanup);

  it("blocks non-admin accounts with 403 and never fetches admin endpoints", () => {
    const onBack = vi.fn();
    render(
      <ToastProvider>
        <AdminShell profile={readerProfile} onBack={onBack} onSignOut={vi.fn()} />
      </ToastProvider>,
    );
    expect(screen.getByText(/403 Forbidden/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Platform admin access required/i })).toBeInTheDocument();
    expect(getMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to Shelf" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders overview analytics and switches between admin tabs", async () => {
    getMock.mockImplementation(async (path: string) => {
      if (path === "/admin/stats") return { data: sampleStats };
      if (path === "/admin/users") {
        return {
          data: {
            items: [{
              id: "ahmed", display_name: "Ahmed Hagag", email: "ahmed@example.com", handle: "ahmed",
              avatar_url: null, portfolio_public: true, created_at: "2026-10-01T00:00:00Z",
              last_seen_at: "2026-12-29T02:00:00Z", synced_at: "2026-12-29T02:00:00Z",
              suspended_at: null, suspended_reason: null, suspended_by: null, token_revoked_after: null,
              is_platform_admin: true, platform_admin_role: "super_admin",
              space_count: 3, books_added: 24, storage_bytes: 1024 * 1024, online_now: true,
            }],
            next_cursor: null,
          },
        };
      }
      if (path === "/admin/audit-log") {
        return {
          data: {
            items: [{
              id: "1", actor_id: "mostafa", actor_name: "Mostafa Mahmoud", actor_email: "m@example.com",
              action: "admin.settings_updated", target_type: "settings", target_id: "platform",
              reason: "Launch gate", metadata: { signups_enabled: true }, ip_hash: "abcdef123456",
              created_at: "2026-12-29T02:30:00Z",
            }],
            next_cursor: null,
          },
        };
      }
      return { data: null };
    });

    render(
      <ToastProvider>
        <AdminShell profile={adminProfile} onBack={vi.fn()} onSignOut={vi.fn()} />
      </ToastProvider>,
    );

    await waitFor(() => expect(screen.getByText("42")).toBeInTheDocument());
    expect(screen.getByText("8 / 19 / 31")).toBeInTheDocument();
    expect(screen.getByText(/80.0% with ToC/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Users/i }));
    await waitFor(() => expect(screen.getByText("Ahmed Hagag")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("tab", { name: /Audit Log/i }));
    await waitFor(() => expect(screen.getByText("Updated platform settings")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Details/i }));
    expect(screen.getByText(/"signups_enabled": true/)).toBeInTheDocument();
  });
});
