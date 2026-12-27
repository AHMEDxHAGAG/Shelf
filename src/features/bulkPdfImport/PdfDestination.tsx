import { useEffect, useState } from "react";
import { api } from "@/api/client";
import type { Book, BulkPdfItem } from "./types";

interface Props {
  spaceId: string;
  books: readonly Pick<Book, "id" | "title" | "author">[];
  item: BulkPdfItem;
  disabled: boolean;
  onChange(action: BulkPdfItem["pendingAction"]): void;
}

const field = "block w-full min-h-11 rounded-lg border border-line bg-surface p-2 text-base text-ink";

export function PdfDestination({ spaceId, books, item, disabled, onChange }: Props) {
  const action = item.pendingAction;
  const bookId = action.mode === "create_book" ? "" : action.targetBookId;
  const [book, setBook] = useState<Book>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setBook(undefined);
    setFailed(false);
    if (!bookId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.GET("/spaces/{spaceId}/books/{bookId}", {
      params: { path: { spaceId, bookId } }, signal,
    }).then(({ data }) => {
      if (signal.aborted) return;
      if (data) setBook(data);
      else setFailed(true);
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [spaceId, bookId]);

  const value = action.mode === "add_edition" ? "new" : action.mode === "attach_existing" ? action.targetEditionId : "";
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 text-sm text-ink">
      <label>PDF destination
        <select className={field} value={bookId} onChange={event => {
          const targetBookId = event.target.value;
          onChange(targetBookId
            ? { mode: "attach_existing", targetBookId, targetEditionId: "" }
            : { mode: "create_book" });
        }}>
          <option value="">Create a new book</option>
          {bookId && !books.some(b => b.id === bookId) && <option value={bookId}>{book?.title ?? "Matched book"}</option>}
          {books.map(b => <option key={b.id} value={b.id}>{b.title} — {b.author}</option>)}
        </select>
      </label>
      {bookId && (book?.id === bookId ? (
        <>
          <label>Destination edition
            <select className={field} value={value} onChange={event => {
              const id = event.target.value;
              if (id === "new") return onChange({ mode: "add_edition", targetBookId: bookId });
              const edition = book.editions.find(e => e.id === id);
              onChange({ mode: "attach_existing", targetBookId: bookId, targetEditionId: id,
                bookTitle: book.title, editionLabel: edition?.label });
            }}>
              <option value="">Choose an edition</option>
              {book.editions.map(e => (
                <option key={e.id} value={e.id}>
                  {e.label}{e.isbn13 && " · " + e.isbn13}
                  {((e.isbn13 && e.isbn13 === item.isbn13) || (e.ol_edition_id && e.ol_edition_id === item.olEditionId)) && " · Match"}
                </option>
              ))}
              <option value="new">Add a new edition</option>
            </select>
          </label>
          <p className="text-muted">Import checks for an existing PDF and never replaces it. Linking keeps the original cover and details.</p>
        </>
      ) : <p role="status">{failed ? "Could not load editions. Choose another destination and try again." : "Loading editions…"}</p>)}
    </fieldset>
  );
}
