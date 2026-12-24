import "./setup-jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../src/api/generated/schema";
import { ManualBookDialog } from "../src/features/bookForm";

type BookDraft = components["schemas"]["BookDraft"];

afterEach(() => {
  cleanup();
});

describe("ManualBookDialog", () => {
  it("supports adding, renaming, reordering, and deleting chapters and emits a typed BookDraft", async () => {
    const onSubmit = vi.fn<(draft: BookDraft) => Promise<void>>().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(<ManualBookDialog open onClose={onClose} onSubmit={onSubmit} />);

    // Pre-populated with 2 editable chapter rows and default edition label.
    expect(screen.getByLabelText(/edition label/i)).toHaveValue("Default Edition");
    expect(screen.getByLabelText("Chapter 1 title")).toBeInTheDocument();
    expect(screen.getByLabelText("Chapter 2 title")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^title/i), {
      target: { value: "  The Dispossessed  " },
    });
    fireEvent.change(screen.getByLabelText(/^author/i), {
      target: { value: "  Ursula K. Le Guin  " },
    });
    fireEvent.change(screen.getByLabelText(/pages/i), {
      target: { value: "387" },
    });
    fireEvent.change(screen.getByLabelText(/description/i), {
      target: { value: "An ambiguous utopia." },
    });

    fireEvent.change(screen.getByLabelText("Chapter 1 title"), {
      target: { value: "Chapter One" },
    });
    fireEvent.change(screen.getByLabelText("Chapter 2 title"), {
      target: { value: "Chapter Two" },
    });

    // Add a third chapter, then rename it, reorder chapter 3 up, and remove the original chapter 2.
    fireEvent.click(screen.getByRole("button", { name: /add chapter/i }));
    fireEvent.change(screen.getByLabelText("Chapter 3 title"), {
      target: { value: "Chapter Three" },
    });

    // Move Chapter 3 up -> order becomes [One, Three, Two]
    fireEvent.click(screen.getByRole("button", { name: "Move chapter 3 up" }));
    expect(screen.getByLabelText("Chapter 2 title")).toHaveValue("Chapter Three");
    expect(screen.getByLabelText("Chapter 3 title")).toHaveValue("Chapter Two");

    // Move Chapter 1 down -> order becomes [Three, One, Two]
    fireEvent.click(screen.getByRole("button", { name: "Move chapter 1 down" }));
    expect(screen.getByLabelText("Chapter 1 title")).toHaveValue("Chapter Three");
    expect(screen.getByLabelText("Chapter 2 title")).toHaveValue("Chapter One");

    // Remove Chapter 3 ("Chapter Two")
    fireEvent.click(screen.getByRole("button", { name: "Remove chapter 3" }));
    expect(screen.queryByLabelText("Chapter 3 title")).not.toBeInTheDocument();

    // Add one blank row to verify blank rows are skipped on save.
    fireEvent.click(screen.getByRole("button", { name: /add chapter/i }));

    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    expect(onSubmit).toHaveBeenCalledWith({
      title: "The Dispossessed",
      author: "Ursula K. Le Guin",
      description: "An ambiguous utopia.",
      ol_work_id: null,
      cover_id: null,
      edition: {
        label: "Default Edition",
        isbn13: null,
        ol_edition_id: null,
        pages: 387,
        toc_source: "manual",
        chapters: [{ title: "Chapter Three" }, { title: "Chapter One" }],
      },
    });
  });

  it("validates required title and author fields", async () => {
    const onSubmit = vi.fn();
    render(<ManualBookDialog open onClose={() => {}} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/title is required/i);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/author is required/i);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("accepts an optional ISBN-10 or ISBN-13 and rejects invalid ISBN values", async () => {
    const onSubmit = vi.fn<(draft: BookDraft) => Promise<void>>().mockResolvedValue(undefined);
    render(<ManualBookDialog open onClose={() => {}} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/^title/i), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText(/^author/i), { target: { value: "Frank Herbert" } });
    fireEvent.change(screen.getByLabelText(/isbn-10 or isbn-13/i), { target: { value: "12345" } });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/valid isbn-10 or isbn-13/i);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/isbn-10 or isbn-13/i), {
      target: { value: "0-306-40615-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^add book$/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].edition.isbn13).toBe("9780306406157");
  });
});
