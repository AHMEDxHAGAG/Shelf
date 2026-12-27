import "./setup-jest-dom";
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, confirmSession, setAccessToken } from "../src/api/client";
import type { components } from "../src/api/generated/schema";
import { BookSearchPanel, CoverPicker } from "../src/features/search";
import { CoverImageError, resizeCover } from "../src/lib/images";

vi.mock("../src/lib/images", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/images")>();
  return {
    ...actual,
    resizeCover: vi.fn(),
  };
});

type Prefill = components["schemas"]["Prefill"];

const spaceId = "11111111-1111-4111-8111-111111111111";

function makeJwt(expOffsetSeconds = 300): string {
  const header = btoa(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).replace(/=+$/, "");
  const payload = btoa(
    JSON.stringify({ sub: "user-1", exp: Math.floor(Date.now() / 1000) + expOffsetSeconds }),
  ).replace(/=+$/, "");
  return `${header}.${payload}.sig`;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorResponse(code: string, message: string, status: number) {
  return jsonResponse({ error: { code, message, request_id: "req-test" } }, status);
}

beforeEach(() => {
  confirmSession("user-1", setAccessToken(makeJwt(), "user-1"));
  vi.mocked(resizeCover).mockReset();
});

afterEach(() => {
  cleanup();
  clearAccessToken();
  vi.restoreAllMocks();
});

describe("BookSearchPanel", () => {
  it("searches, paginates, deduplicates, hydrates prefill, and keeps manual fallback visible", async () => {
    const onSelectPrefill = vi.fn();
    const onManualEntry = vi.fn();

    const prefill: Prefill = {
      provider: "ol",
      provider_id: "OL893415W",
      title: "Dune",
      author: "Frank Herbert",
      ol_work_id: "OL893415W",
      isbn13: "9780441172719",
      cover_ref: "12345",
      pages: 658,
      description: "Desert planet saga.",
      editions: [
        {
          label: "Paperback",
          isbn13: "9780441172719",
          ol_edition_id: "OL123M",
          pages: 658,
          toc_source: "ol",
          chapters: [{ title: "Book One: Dune" }],
        },
      ],
      warnings: ["Using alternate English edition for table of contents."],
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);

      if (url.pathname === `/api/v1/spaces/${spaceId}/search`) {
        if (url.searchParams.get("cursor") === "page-2") {
          return jsonResponse({
            items: [
              // Duplicate of first hit should be ignored.
              {
                provider: "ol",
                provider_id: "OL893415W",
                title: "Dune",
                author: "Frank Herbert",
                ol_work_id: "OL893415W",
                isbn13: "9780441172719",
                cover_ref: "12345",
                pages: 658,
              },
              {
                provider: "google",
                provider_id: "vol-2",
                title: "Dune Messiah",
                author: "Frank Herbert",
                ol_work_id: null,
                isbn13: "9780593098233",
                cover_ref: "vol-2",
                pages: 336,
              },
            ],
            next_cursor: null,
          });
        }

        return jsonResponse({
          items: [
            {
              provider: "ol",
              provider_id: "OL893415W",
              title: "Dune",
              author: "Frank Herbert",
              ol_work_id: "OL893415W",
              isbn13: "9780441172719",
              cover_ref: "12345",
              pages: 658,
            },
          ],
          next_cursor: "page-2",
        });
      }

      if (url.pathname === `/api/v1/spaces/${spaceId}/providers/ol/OL893415W`) {
        return jsonResponse(prefill);
      }

      return new Response("Not found", { status: 404 });
    });

    render(
      <BookSearchPanel
        spaceId={spaceId}
        onSelectPrefill={onSelectPrefill}
        onManualEntry={onManualEntry}
      />,
    );

    expect(screen.getByRole("button", { name: /enter book manually/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/search by title, author, or isbn/i), {
      target: { value: "Dune" },
    });

    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));
    expect(await screen.findByText("Dune")).toBeInTheDocument();
    expect(screen.getByText("Open Library")).toBeInTheDocument();
    expect(screen.getByText("ISBN 9780441172719")).toBeInTheDocument();
    expect(screen.getByText("658 pages")).toBeInTheDocument();
    const coverImgs = document.querySelectorAll('img[src*="covers.openlibrary.org/b/id/12345-M.jpg"]');
    expect(coverImgs.length).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    expect(await screen.findByText("Dune Messiah")).toBeInTheDocument();
    expect(screen.getByText("Google Books")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /dune\s+open library/i }));
    await waitFor(() => expect(onSelectPrefill).toHaveBeenCalledWith(prefill));

    fireEvent.click(screen.getByRole("button", { name: /enter book manually/i }));
    expect(onManualEntry).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("requires a valid query and a Search button click", async () => {
    let searchCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/spaces/${spaceId}/search`) {
        searchCalls += 1;
        return jsonResponse({
          items: [
            {
              provider: "ol",
              provider_id: "OL893415W",
              title: "Dune",
              author: "Frank Herbert",
              ol_work_id: "OL893415W",
              isbn13: "9780441172719",
              cover_ref: "12345",
              pages: 658,
            },
          ],
          next_cursor: null,
        });
      }
      return new Response("Not found", { status: 404 });
    });

    render(
      <BookSearchPanel spaceId={spaceId} onSelectPrefill={() => {}} onManualEntry={() => {}} />,
    );

    const input = screen.getByLabelText(/search by title, author, or isbn/i);
    fireEvent.change(input, { target: { value: "Du" } });
    expect(await screen.findByText(/keep typing — search needs at least 3 characters/i)).toBeInTheDocument();
    expect(screen.queryByText(/search failed/i)).not.toBeInTheDocument();

    const searchButton = screen.getByRole("button", { name: /^search$/i });
    expect(searchButton).toBeDisabled();
    expect(searchCalls).toBe(0);

    vi.useFakeTimers();
    try {
      fireEvent.change(input, { target: { value: "Dune" } });
      await vi.advanceTimersByTimeAsync(500);
      expect(searchCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));
    expect(await screen.findByText("Dune")).toBeInTheDocument();
    expect(searchCalls).toBe(1);
  });

  it("shows empty state and search/prefill errors with retry actions", async () => {
    let searchAttempts = 0;
    let prefillAttempts = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);

      if (url.pathname === `/api/v1/spaces/${spaceId}/search`) {
        searchAttempts += 1;
        if (url.searchParams.get("q") === "missing-book") {
          return jsonResponse({ items: [], next_cursor: null });
        }
        if (searchAttempts === 1) {
          return errorResponse("provider_failure", "Catalog timed out.", 502);
        }
        return jsonResponse({
          items: [
            {
              provider: "ol",
              provider_id: "OL1W",
              title: "Foundation",
              author: "Isaac Asimov",
              ol_work_id: "OL1W",
              isbn13: null,
              cover_ref: null,
              pages: 255,
            },
          ],
          next_cursor: null,
        });
      }

      if (url.pathname === `/api/v1/spaces/${spaceId}/providers/ol/OL1W`) {
        prefillAttempts += 1;
        if (prefillAttempts === 1) {
          return errorResponse("provider_failure", "Details unavailable.", 502);
        }
        return jsonResponse({
          provider: "ol",
          provider_id: "OL1W",
          title: "Foundation",
          author: "Isaac Asimov",
          ol_work_id: "OL1W",
          isbn13: null,
          cover_ref: null,
          pages: 255,
          description: null,
          editions: [],
          warnings: [],
        });
      }

      return new Response("Not found", { status: 404 });
    });

    const onSelectPrefill = vi.fn();
    render(
      <BookSearchPanel
        spaceId={spaceId}
        onSelectPrefill={onSelectPrefill}
        onManualEntry={() => {}}
      />,
    );

    const input = screen.getByLabelText(/search by title, author, or isbn/i);
    fireEvent.change(input, { target: { value: "Foundation" } });
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));

    expect(await screen.findByText(/catalog timed out/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /enter book manually/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("Foundation")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /foundation/i }));
    expect(await screen.findByText(/details unavailable/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(onSelectPrefill).toHaveBeenCalledOnce());

    fireEvent.change(input, { target: { value: "missing-book" } });
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));
    expect(await screen.findByText(/no books found/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /enter book manually/i })).toBeInTheDocument();
  });

  it("preserves the Open Library search hit ISBN when prefill omits isbn13", async () => {
    const onSelectPrefill = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/spaces/${spaceId}/search`) {
        return jsonResponse({
          items: [
            {
              provider: "ol",
              provider_id: "OL893415W",
              title: "Dune",
              author: "Frank Herbert",
              ol_work_id: "OL893415W",
              isbn13: "9780441172719",
              cover_ref: "12345",
              pages: 658,
            },
          ],
          next_cursor: null,
        });
      }
      if (url.pathname === `/api/v1/spaces/${spaceId}/providers/ol/OL893415W`) {
        return jsonResponse({
          provider: "ol",
          provider_id: "OL893415W",
          title: "Dune",
          author: "Frank Herbert",
          ol_work_id: "OL893415W",
          isbn13: null,
          cover_ref: "12345",
          pages: 658,
          description: null,
          editions: [
            {
              label: "Paperback",
              isbn13: null,
              ol_edition_id: "OL123M",
              pages: 658,
              toc_source: "manual",
              chapters: [],
            },
          ],
          warnings: [],
        });
      }
      return new Response("Not found", { status: 404 });
    });

    render(
      <BookSearchPanel
        spaceId={spaceId}
        onSelectPrefill={onSelectPrefill}
        onManualEntry={() => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText(/search by title, author, or isbn/i), {
      target: { value: "Dune" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^search$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /dune\s+open library/i }));

    await waitFor(() =>
      expect(onSelectPrefill).toHaveBeenCalledWith(
        expect.objectContaining({
          ol_work_id: "OL893415W",
          isbn13: "9780441172719",
        }),
      ),
    );
  });

  it("submits search on Enter, allows 3-character titles, counts code points, and clears searchError on edit", async () => {
    const queries: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/spaces/${spaceId}/search`) {
        const q = url.searchParams.get("q") ?? "";
        queries.push(q);
        if (q === "Vox") {
          return errorResponse("provider_failure", "Upstream error.", 502);
        }
        return jsonResponse({
          items: [
            {
              provider: "ol",
              provider_id: "OL2W",
              title: q,
              author: "Rudyard Kipling",
              ol_work_id: "OL2W",
              isbn13: null,
              cover_ref: null,
              pages: 240,
            },
          ],
          next_cursor: null,
        });
      }
      return new Response("Not found", { status: 404 });
    });

    render(
      <BookSearchPanel spaceId={spaceId} onSelectPrefill={() => {}} onManualEntry={() => {}} />,
    );

    const input = screen.getByLabelText(/search by title, author, or isbn/i);
    const searchButton = screen.getByRole("button", { name: /^search$/i });

    // Surrogate-pair emoji + ASCII letter = 3 UTF-16 code units but only 2 Unicode code points.
    fireEvent.change(input, { target: { value: "📚a" } });
    expect(searchButton).toBeDisabled();
    expect(screen.getByText(/keep typing — search needs at least 3 characters/i)).toBeInTheDocument();

    // Submitting a short query via form/Enter shows an error without calling the API.
    const form = input.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    expect(await screen.findByText(/type at least 3 characters to search/i)).toBeInTheDocument();
    expect(queries).toHaveLength(0);

    // Editing the query clears the searchError immediately.
    fireEvent.change(input, { target: { value: "Kim" } });
    expect(screen.queryByText(/type at least 3 characters to search/i)).not.toBeInTheDocument();
    expect(searchButton).toBeEnabled();

    // Form submit (Enter) searches the 3-character title "Kim".
    fireEvent.submit(form!);
    expect(await screen.findByText("Kim")).toBeInTheDocument();
    expect(queries).toEqual(["Kim"]);

    // After a failed search, editing clears the error without flashing "No books found".
    fireEvent.change(input, { target: { value: "Vox" } });
    fireEvent.submit(form!);
    expect(await screen.findByText(/upstream error/i)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "Out" } });
    expect(screen.queryByText(/upstream error/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/no books found/i)).not.toBeInTheDocument();
  });
});

describe("CoverPicker", () => {
  it("automatically stages provider cover, supports retry after failure, and lets user fall back to text cover", async () => {
    let attempts = 0;
    const onChange = vi.fn();
    const onSkip = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/spaces/${spaceId}/covers/copy`) {
        attempts += 1;
        const body = await request.json();
        expect(body).toEqual({ provider: "ol", cover_ref: "998877" });
        if (attempts === 1) {
          return errorResponse("provider_failure", "Open Library cover timed out.", 502);
        }
        return jsonResponse(
          { id: "cov-copied", public_url: "https://blob.example/copied.webp" },
          201,
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const { rerender } = render(
      <StrictMode>
        <CoverPicker
          spaceId={spaceId}
          title="Dune"
          value={null}
          onChange={onChange}
          providerCover={{ provider: "ol", cover_ref: "998877" }}
          onSkip={onSkip}
        />
      </StrictMode>,
    );

    expect(await screen.findByText(/open library cover timed out/i)).toBeInTheDocument();
    expect(screen.getByText(/retry, upload one, or keep the text cover/i)).toBeInTheDocument();
    expect(attempts).toBe(1);
    expect(screen.getAllByRole("button", { name: /retry open library cover/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /retry open library cover/i }));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith({
        id: "cov-copied",
        public_url: "https://blob.example/copied.webp",
      }),
    );

    rerender(
      <StrictMode>
        <CoverPicker
          spaceId={spaceId}
          title="Dune"
          value={{ id: "cov-copied", public_url: "https://blob.example/copied.webp" }}
          onChange={onChange}
          providerCover={{ provider: "ol", cover_ref: "998877" }}
          onSkip={onSkip}
        />
      </StrictMode>,
    );

    // Once staged, primary options are Upload cover and Use text cover (fallback).
    expect(screen.getByRole("button", { name: /upload cover/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /use text cover/i }));
    expect(onChange).toHaveBeenCalledWith(null);

    fireEvent.click(screen.getByRole("button", { name: /continue without cover/i }));
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it("resizes and uploads manual cover bytes, handles error + retry, and supports removing cover", async () => {
    const resizedBlob = new Blob([new Uint8Array(1024)], { type: "image/webp" });
    vi.mocked(resizeCover).mockResolvedValue({
      blob: resizedBlob,
      mime: "image/webp",
      width: 800,
      height: 1200,
      bytes: 1024,
    });

    let uploadAttempts = 0;
    let capturedContentType = "";
    let capturedLength = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const request = input instanceof Request ? input : new Request(String(input));
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/spaces/${spaceId}/covers/upload`) {
        uploadAttempts += 1;
        capturedContentType = request.headers.get("Content-Type") ?? "";
        capturedLength = (await request.arrayBuffer()).byteLength;
        if (uploadAttempts === 1) {
          return errorResponse("temporarily_unavailable", "Upload interrupted.", 503);
        }
        return jsonResponse(
          { id: "cov-up", public_url: "https://blob.example/uploaded.webp" },
          201,
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const onChange = vi.fn();
    const { container, rerender } = render(
      <CoverPicker spaceId={spaceId} title="Dune" value={null} onChange={onChange} />,
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toHaveAttribute("tabindex", "-1");
    expect(fileInput).toHaveAttribute("aria-hidden", "true");
    const file = new File([new Uint8Array(2048)], "my-cover.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText(/upload interrupted/i)).toBeInTheDocument();
    expect(resizeCover).toHaveBeenCalledWith(file);
    expect(capturedContentType).toBe("image/webp");
    expect(capturedLength).toBe(1024);

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith({
        id: "cov-up",
        public_url: "https://blob.example/uploaded.webp",
      }),
    );

    rerender(
      <CoverPicker
        spaceId={spaceId}
        title="Dune"
        value={{ id: "cov-up", public_url: "https://blob.example/uploaded.webp" }}
        onChange={onChange}
      />,
    );

    expect(screen.getByAltText("Cover of Dune")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /use text cover/i }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("shows resize validation errors cleanly without calling upload API", async () => {
    vi.mocked(resizeCover).mockRejectedValue(
      new CoverImageError("too_large", "Image must be 15 MB or smaller before resizing."),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const { container } = render(
      <CoverPicker spaceId={spaceId} title="Dune" value={null} onChange={() => {}} />,
    );
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["x"], "huge.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    expect(await screen.findByText(/15 mb or smaller/i)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
