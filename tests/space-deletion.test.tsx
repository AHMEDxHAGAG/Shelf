import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { AuthProvider } from "../src/auth";
import { DeleteSpaceDialog } from "../src/features/spaces";

type Space = components["schemas"]["Space"];
type Schemas = components["schemas"];

const ownerProfile = { id: "owner", display_name: "Ada", avatar_url: null };

function ownerMembership(profile: Schemas["Profile"]): Schemas["Member"] {
  return {
    profile,
    is_owner: true,
    flags: {
      can_add_books: true,
      can_edit_books: true,
      can_delete_books: true,
      can_invite: true,
      can_track_progress: true,
    },
    version: "1",
    joined_at: "2026-12-01T00:00:00Z",
  };
}

const space: Space = {
  id: "s1",
  name: "Reading group",
  revision: "3",
  my_membership: ownerMembership(ownerProfile),
};

const validToken = `hdr.${btoa(JSON.stringify({ sub: "test-reader", exp: Math.floor(Date.now() / 1000) + 600 })).replace(/=+$/, "")}.sig`;

function errorResponse(code: string, message: string, status: number, details?: unknown) {
  return Response.json(
    { error: { code, message, request_id: "req-1", ...(details ? { details } : {}) } },
    { status },
  );
}

describe("DeleteSpaceDialog", () => {
  beforeEach(() => {
    confirmSession("test-reader", setAccessToken(validToken, "test-reader"));
  });

  afterEach(() => {
    cleanup();
    clearAccessToken();
    vi.unstubAllGlobals();
  });

  it("stays disabled until the exact space name is typed, shows solo-owner guidance, and DELETEs with ?revision= on 204", async () => {
    const deletes: { url: string; method: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const url = new URL(req.url);
      if (req.method === "DELETE") {
        deletes.push({ url: req.url, method: req.method });
        expect(url.pathname).toBe("/api/v1/spaces/s1");
        expect(url.searchParams.get("revision")).toBe("3");
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${req.method} ${url.pathname}`);
    }));

    const onDeleted = vi.fn();
    render(
      <DeleteSpaceDialog space={space} memberCount={1} onClose={vi.fn()} onDeleted={onDeleted} />,
    );

    // Solo-owner guidance: the last owner cannot leave, so deletion is the way out.
    const guidance = screen.getByRole("region", { name: "Solo owner guidance" });
    expect(guidance).toHaveTextContent(/only member/i);
    expect(guidance).toHaveTextContent(/last owner you can't leave/i);
    expect(guidance).toHaveTextContent(/deleting the space is how a solo owner removes it/i);

    const input = screen.getByLabelText(/to confirm/i);
    const deleteButton = screen.getByRole("button", { name: "Delete space" });
    expect(deleteButton).toBeDisabled();

    fireEvent.change(input, { target: { value: "Reading" } });
    expect(deleteButton).toBeDisabled();
    fireEvent.change(input, { target: { value: "reading group" } });
    expect(deleteButton).toBeDisabled();
    fireEvent.change(input, { target: { value: "Reading group " } });
    expect(deleteButton).toBeDisabled();

    fireEvent.change(input, { target: { value: "Reading group" } });
    expect(deleteButton).toBeEnabled();
    fireEvent.click(deleteButton);

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.method).toBe("DELETE");
  });

  it("warns about all members for a shared space and cancels without calling DELETE", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onClose = vi.fn();
    const onDeleted = vi.fn();

    render(
      <DeleteSpaceDialog space={space} memberCount={4} onClose={onClose} onDeleted={onDeleted} />,
    );

    expect(screen.getByText(/permanently deletes/)).toHaveTextContent(/for all 4 members/);
    expect(screen.queryByRole("region", { name: "Solo owner guidance" })).toBeNull();

    fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: "Reading group" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks form submission with a mismatched confirmation and makes no request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onDeleted = vi.fn();

    render(
      <DeleteSpaceDialog space={space} memberCount={2} onClose={vi.fn()} onDeleted={onDeleted} />,
    );

    const input = screen.getByLabelText(/to confirm/i);
    fireEvent.change(input, { target: { value: "Other name" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByRole("alert")).toHaveTextContent(/exactly to confirm/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("handles stale_version by refetching the space, clearing the confirmation, and retrying with the new revision", async () => {
    const revisions: (string | null)[] = [];
    let deleteAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const url = new URL(req.url);
      if (req.method === "DELETE" && url.pathname === "/api/v1/spaces/s1") {
        revisions.push(url.searchParams.get("revision"));
        deleteAttempts += 1;
        if (deleteAttempts === 1) {
          return errorResponse("stale_version", "Stale", 409, { current_version: "7" });
        }
        return new Response(null, { status: 204 });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/spaces/s1") {
        return Response.json({ ...space, revision: "7" });
      }
      throw new Error(`Unexpected ${req.method} ${url.pathname}`);
    }));

    const onDeleted = vi.fn();
    const onSpaceUpdated = vi.fn();
    render(
      <DeleteSpaceDialog
        space={space}
        memberCount={2}
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onSpaceUpdated={onSpaceUpdated}
      />,
    );

    const input = screen.getByLabelText(/to confirm/i);
    fireEvent.change(input, { target: { value: "Reading group" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/changed since you opened this dialog/i);
    await waitFor(() => expect(onSpaceUpdated).toHaveBeenCalledWith(expect.objectContaining({ revision: "7" })));
    // Confirmation must be retyped against the refreshed state before retrying.
    expect(input).toHaveValue("");
    expect(screen.getByRole("button", { name: "Delete space" })).toBeDisabled();
    expect(onDeleted).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "Reading group" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(revisions).toEqual(["3", "7"]);
  });

  it("shows server errors, keeps the typed confirmation, and allows retry", async () => {
    let deleteAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      if (req.method === "DELETE") {
        deleteAttempts += 1;
        if (deleteAttempts === 1) return errorResponse("internal_error", "Delete failed on server", 500);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${req.method}`);
    }));

    const onDeleted = vi.fn();
    render(
      <DeleteSpaceDialog space={space} memberCount={2} onClose={vi.fn()} onDeleted={onDeleted} />,
    );

    const input = screen.getByLabelText(/to confirm/i);
    fireEvent.change(input, { target: { value: "Reading group" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Delete failed on server");
    expect(onDeleted).not.toHaveBeenCalled();
    expect(input).toHaveValue("Reading group");

    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deleteAttempts).toBe(2);
  });
});

describe("Delete space in Manage (App integration)", () => {
  const token = `header.${btoa(JSON.stringify({ sub: ownerProfile.id, exp: Date.now() / 1000 + 600 })).replace(/=+$/, "")}.signature`;

  beforeEach(() => { localStorage.setItem("shelf.graphics.owner", "low"); });
  afterEach(() => {
    cleanup();
    clearAccessToken();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  });

  function makeSpace(id: string, name: string, isOwner = true): Space {
    return {
      id,
      name,
      revision: "1",
      my_membership: isOwner
        ? ownerMembership(ownerProfile)
        : {
            ...ownerMembership(ownerProfile),
            is_owner: false,
            flags: {
              can_add_books: false,
              can_edit_books: false,
              can_delete_books: false,
              can_invite: false,
              can_track_progress: true,
            },
          },
    };
  }

  function stubAppFetch(initial: Space[]) {
    const spacesRef = { current: [...initial] };
    const deletes: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const pathname = input instanceof Request ? new URL(input.url).pathname : String(input);
      if (pathname === "/api/auth/get-session") {
        return Response.json({ session: { userId: ownerProfile.id }, user: ownerProfile });
      }
      if (pathname === "/api/auth/token") return Response.json({ token });
      if (pathname === "/library/manifest.json") return new Response(null, { status: 404 });
      if (/^\/api\/v1\/spaces\/[^/]+\/presence(\/[^/]+)?$/.test(pathname)) {
        const m = input instanceof Request ? input.method : "GET";
        if (m === "DELETE") return new Response(null, { status: 204 });
        return Response.json({ server_time: "2026-12-26T00:00:00Z", lease_ttl_seconds: 45, members: [] });
      }
      if (!(input instanceof Request)) throw new Error(`Unexpected fetch ${pathname}`);
      const method = input.method;
      const url = new URL(input.url);
      const spaceMatch = /^\/api\/v1\/spaces\/([^/]+)$/.exec(pathname);
      if (method === "POST" && pathname === "/api/v1/me/sync") return Response.json(ownerProfile);
      if (method === "GET" && pathname === "/api/v1/spaces") return Response.json(spacesRef.current);
      if (method === "DELETE" && spaceMatch) {
        deletes.push(input.url);
        spacesRef.current = spacesRef.current.filter((item) => item.id !== spaceMatch[1]);
        return new Response(null, { status: 204 });
      }
      if (method === "GET" && spaceMatch) {
        const found = spacesRef.current.find((item) => item.id === spaceMatch[1]);
        if (found) return Response.json(found);
        return errorResponse("unavailable", "Unavailable", 404);
      }
      if (method === "GET" && /^\/api\/v1\/spaces\/([^/]+)\/members$/.test(pathname)) {
        const id = /^\/api\/v1\/spaces\/([^/]+)\/members$/.exec(pathname)![1];
        const found = spacesRef.current.find((item) => item.id === id);
        return Response.json(found ? [found.my_membership] : []);
      }
      if (method === "GET" && /^\/api\/v1\/spaces\/([^/]+)\/shelf$/.test(pathname)) {
        return Response.json({ revision: "1", books: [] }, { headers: { ETag: 'W/"1"' } });
      }
      void url;
      throw new Error(`Unexpected fetch ${method} ${pathname}`);
    });
    return { deletes, spacesRef };
  }

  async function openDeleteDialog() {
    fireEvent.click(await screen.findByRole("button", { name: "More library tools" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));
    return screen.findByRole("dialog", { name: "Delete space" });
  }

  it("owner deletes the active space and lands on the next remaining space", async () => {
    const first = makeSpace("s1", "First Space");
    const second = makeSpace("s2", "Second Space");
    const { deletes } = stubAppFetch([first, second]);
    window.history.replaceState(null, "", "/spaces/s1");

    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "First Space" });

    const dialog = await openDeleteDialog();
    // Solo-owner guidance is presented before confirming (single-member directory).
    expect(dialog).toHaveTextContent(/only member/i);

    fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: "First Space" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));

    await screen.findByRole("heading", { name: "Second Space" });
    await waitFor(() => expect(window.location.pathname).toBe("/spaces/s2"));
    expect(screen.getByRole("combobox", { name: /your spaces/i })).toHaveTextContent("Second Space");
    expect(deletes).toHaveLength(1);
    const deletedUrl = new URL(deletes[0]!);
    expect(deletedUrl.pathname).toBe("/api/v1/spaces/s1");
    expect(deletedUrl.searchParams.get("revision")).toBe("1");
  });

  it("owner deleting their only space lands on the welcome view", async () => {
    const only = makeSpace("s1", "Only Space");
    const { deletes } = stubAppFetch([only]);
    window.history.replaceState(null, "", "/spaces/s1");

    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "Only Space" });

    await openDeleteDialog();
    fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: "Only Space" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete space" }));

    expect(await screen.findByRole("heading", { name: /welcome to shelf/i })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(deletes).toHaveLength(1);
  });

  it("non-owner members do not see Delete space (or Rename) in Manage", async () => {
    const shared = makeSpace("s1", "Shared Space", false);
    stubAppFetch([shared]);
    window.history.replaceState(null, "", "/spaces/s1");

    render(<AuthProvider><App /></AuthProvider>);
    await screen.findByRole("heading", { name: "Shared Space" });

    fireEvent.click(await screen.findByRole("button", { name: "More library tools" }));
    expect(screen.getByRole("button", { name: /^Members/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete space" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename space" })).toBeNull();
  });
});
