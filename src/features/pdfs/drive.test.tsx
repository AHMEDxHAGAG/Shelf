import { webcrypto, createHash } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EditionPDF } from "./api";

const { post, download } = vi.hoisted(() => ({ post: vi.fn(), download: vi.fn() }));
vi.mock("@/api/client", () => ({ api: { POST: post }, onSessionInvalidated: vi.fn() }));
vi.mock("./exportPdf", () => ({ downloadPrivatePdfBytes: download }));

const bytes = new Uint8Array(new TextEncoder().encode("%PDF-1.7"));
const pdf: EditionPDF = {
  id: "pdf",
  edition_id: "edition",
  original_filename: "test.pdf",
  uploaded_by: "member",
  page_count: 1,
  printed_page_offset: 0,
  created_at: "2026-01-01T00:00:00Z",
  max_chunk_bytes: 1024,
  byte_size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

beforeEach(() => {
  vi.stubEnv("VITE_DRIVE_CLIENT_ID", "123-test.apps.googleusercontent.com");
  vi.stubEnv("VITE_DRIVE_PICKER_KEY", "picker");
  vi.stubGlobal("crypto", webcrypto);
});

afterEach(() => {
  cleanup();
  document.head.querySelector('meta[name="referrer"]')?.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("accepts only the signed-in member's matching PDF bytes", async () => {
  const { verifiedBytes } = await import("./DriveOpen");
  expect(await verifiedBytes(new Response(bytes), pdf)).toEqual(bytes);
  for (const content of ["short", "%PDF-1.8", "%PDF-1.7 extra"]) {
    await expect(verifiedBytes(new Response(content), pdf)).rejects.toThrow("changed");
  }
});

it("requests access for the member and fetches directly from Google", async () => {
  const { DriveOpen } = await import("./DriveOpen");
  const ready = vi.fn();
  const fetch = vi.fn().mockResolvedValue(new Response(bytes));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("google", {
    accounts: {
      oauth2: {
        initTokenClient: ({ callback }: { callback: (result: object) => void }) => ({
          requestAccessToken: () => callback({ access_token: "reader", expires_in: 3600 }),
        }),
      },
    },
  });
  post.mockResolvedValue({ data: { file_id: "file" } });
  render(<DriveOpen spaceId="space" pdf={pdf} subject="member" ready={ready} />);
  const script = document.querySelector('script[src="https://accounts.google.com/gsi/client"]')!;
  fireEvent.load(script);
  fireEvent.click(await screen.findByRole("button", { name: /continue with google/i }));
  await waitFor(() => expect(ready).toHaveBeenCalledWith(bytes));
  expect(post).toHaveBeenCalledWith(
    "/spaces/{spaceId}/drive/read",
    expect.objectContaining({
      body: { pdf_id: "pdf", access_token: "reader" },
    }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://www.googleapis.com/drive/v3/files/file?alt=media",
    expect.objectContaining({ headers: { Authorization: "Bearer reader" }, credentials: "omit" }),
  );
});

it("rejects a Google callback for a different authorization request", async () => {
  const { connectDrive } = await import("./drive");
  const popup = {
    location: { href: location.origin + "/drive-return.html?code=x&state=wrong", replace: vi.fn() },
    close: vi.fn(),
    closed: false,
  };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  await expect(connectDrive("space", new AbortController().signal)).rejects.toThrow("cancelled");
  expect(post).not.toHaveBeenCalled();
  expect(popup.close).toHaveBeenCalled();
});

it("copies one PDF and waits for verification before reporting success", async () => {
  const { migrateBook } = await import("./drive");
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  post
    .mockResolvedValueOnce({ data: { upload: { url: "https://www.googleapis.com/upload/example" } } })
    .mockResolvedValueOnce({ data: { connected: true, remaining: 0 } });
  download.mockResolvedValue(bytes);
  const status = await migrateBook(
    "space",
    { next: pdf, book_id: "book", connected: true, remaining: 1 },
    new AbortController().signal,
  );
  expect(fetch).toHaveBeenCalledWith(
    "https://www.googleapis.com/upload/example",
    expect.objectContaining({
      method: "PUT",
      credentials: "omit",
      body: bytes.buffer,
    }),
  );
  expect(post.mock.calls.map((call) => call[0])).toEqual([
    "/spaces/{spaceId}/drive/copy",
    "/spaces/{spaceId}/drive/verify",
  ]);
  expect(status.remaining).toBe(0);
});

it.each(["picked", "cancel", "startup error"])("restores privacy after Picker %s", async (action) => {
  const meta = document.createElement("meta");
  meta.name = "referrer";
  meta.content = "no-referrer";
  document.head.append(meta);
  const frame = document.createElement("iframe");
  const policyAtLaunch = vi.fn();
  const { DriveOpen } = await import("./DriveOpen");
  const ready = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(bytes));
  const setFileIds = vi.fn();
  const dispose = vi.fn(() => frame.remove());
  let select: () => void;
  class Picker {
    callback!: (value: object) => void;
    setDeveloperKey() {
      return this;
    }
    setAppId() {
      return this;
    }
    setOAuthToken() {
      return this;
    }
    setOrigin() {
      return this;
    }
    setTitle() {
      return this;
    }
    addView() {
      return this;
    }
    setCallback(cb: (value: object) => void) {
      this.callback = cb;
      return this;
    }
    build() {
      select = () => this.callback({ action: "picked", docs: [{ id: "file" }] });
      return this;
    }
    dispose = dispose;
    setVisible() {
      policyAtLaunch(meta.content);
      if (action === "startup error") throw new Error("Picker failed");
      if (action === "cancel") return this.callback({ action });
      queueMicrotask(() => {
        frame.src = "https://docs.google.com/picker?test";
        document.body.append(frame);
      });
    }
  }
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("gapi", { load: (_: string, options: { callback: () => void }) => options.callback() });
  vi.stubGlobal("google", {
    accounts: {
      oauth2: {
        initTokenClient: ({ callback }: { callback: (result: object) => void }) => ({
          requestAccessToken: () => callback({ access_token: "other-reader", expires_in: 3600 }),
        }),
      },
    },
    picker: {
      PickerBuilder: Picker,
      DocsView: class {
        setFileIds = setFileIds;
      },
      Action: { PICKED: "picked" },
    },
  });
  post.mockResolvedValue({ data: { file_id: "file" } });
  render(<DriveOpen spaceId="space" pdf={pdf} subject="another-member" ready={ready} />);
  fireEvent.load(document.querySelector('script[src="https://accounts.google.com/gsi/client"]')!);
  fireEvent.click(await screen.findByRole("button", { name: /continue with google/i }));
  await waitFor(() =>
    expect(document.querySelector('script[src="https://apis.google.com/js/api.js"]')).toBeTruthy(),
  );
  fireEvent.load(document.querySelector('script[src="https://apis.google.com/js/api.js"]')!);
  await waitFor(() => expect(policyAtLaunch).toHaveBeenCalledWith("strict-origin"));
  if (action === "picked") {
    await waitFor(() => expect(frame.isConnected).toBe(true));
    expect(meta.content).toBe("no-referrer");
    select!();
    await waitFor(() => expect(ready).toHaveBeenCalledWith(bytes));
    expect(fetch).toHaveBeenCalledTimes(2);
  } else {
    await screen.findByRole("alert");
    expect(ready).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  }
  expect(meta.content).toBe("no-referrer");
  expect(setFileIds).toHaveBeenCalledWith("file");
  expect(dispose).toHaveBeenCalledOnce();
});
