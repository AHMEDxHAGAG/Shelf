import { useState, useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/ui";
import { ReaderDeskContext } from "../library/deskTransition";
import { ReaderAudio } from "../library/ReaderTools";
import { useOpenBooks } from "../spaces/CommunityFields";
import { PrivateNotesBoard } from "../notes/PrivateNotesBoard";
import type {
  PageSyncOptions,
  PageSyncResult,
} from "../pdfs/PrivatePdfReaderModal";
import { PublicBookReader, type ReaderEdition } from "./PublicBookReader";
import { edition as lookup, coverSrc } from "./libraryCatalog";
import "./publicLibrary.css";

type Props = {
  id: string;
  user: string;
  spaceId: string;
  bookId: string;
  initialChapter: number;
  initialPage?: number | null;
  chapterIds: string[];
  onChange?: (a: boolean) => void;
  sync?: (page: number, options?: PageSyncOptions) => Promise<PageSyncResult>;
};
export default function OpenBookPanel({
  id,
  user,
  spaceId,
  bookId,
  initialChapter,
  initialPage,
  chapterIds,
  onChange,
  sync,
}: Props) {
  const desk = useContext(ReaderDeskContext);
  const midnight = id.startsWith("open-");
  const { books, failed: unavailable } = useOpenBooks(!midnight);
  const [source, setSource] = useState<ReaderEdition | null>();
  useEffect(() => {
    if (!midnight) return;
    let current = true;
    setSource(undefined);
    void lookup(id)
      .then((b) => {
        if (!current) return;
        setSource({
          id,
          midnight: b,
          format: b.format,
          title: b.title,
          author: b.author,
          description: b.description ?? "",
          subject: b.subject,
          displaySubject: b.subject,
          art: coverSrc(b),
          publisher: b.publisher ?? "Midnight Shelf",
          license: b.license,
          evidence: b.licenseUrl || b.sourceUrl,
          source: b.sourceUrl,
          chapters: b.chapters.map((c) => c.title),
        });
      })
      .catch(() => {
        if (current) setSource(null);
      });
    return () => {
      current = false;
    };
  }, [id, midnight]);
  const edition = midnight ? source : books.find((b) => b.id === id);
  const failed = midnight
    ? source === null
    : unavailable || (!!books.length && !edition);
  const [opened, setOpen] = useState(false),
    [notes, board] = useState(false),
    [message, tell] = useState("");
  const active = useRef(onChange);
  active.current = onChange;
  useEffect(() => {
    if (desk?.opening && (edition || failed)) {
      if (edition) setOpen(true);
      desk.finishSwitch();
    }
  }, [desk, edition, failed]);
  useEffect(() => {
    if (!opened) return;
    active.current?.(true);
    return () => active.current?.(false);
  }, [opened]);
  if (!edition)
    return (
      <p role="status">
        {failed || books.length
          ? "This open edition could not be loaded."
          : "Loading open edition…"}
      </p>
    );
  async function save(page: number, chapter: number) {
    if (!sync) return;
    tell("Saving…");
    try {
      const opts = {
        targetChapterId: chapterIds[Math.min(chapter, chapterIds.length - 1)],
      };
      let result = await sync(page, opts);
      if (
        result &&
        typeof result === "object" &&
        result.status === "confirm_backward"
      ) {
        if (
          !window.confirm(
            "Move your bookmark back and clear " +
              result.uncheckCount +
              " completed chapters?",
          )
        ) {
          tell("");
          return;
        }
        result = await sync(page, { ...opts, allowBackward: true });
      }
      tell(
        result && typeof result === "object" && result.status === "error"
          ? (result.message ?? "Could not save page.")
          : "Page saved",
      );
    } catch {
      tell("Could not save page.");
    }
  }
  return (
    <section className="grid gap-2 rounded-lg border border-line bg-surface p-4">
      <p className="text-xs text-muted">
        {edition.publisher} · {edition.license}
      </p>
      <Button onClick={() => setOpen(true)}>Read open edition</Button>
      {opened &&
        createPortal(
          <PublicBookReader
            edition={edition}
            initialChapter={initialChapter}
            initialPage={initialPage ?? undefined}
            onClose={() => {
              setOpen(false);
              board(false);
              tell("");
            }}
            tools={(page, chapter) => (
              <>
                <ReaderAudio />
                {sync && (
                  <Button
                    size="sm"
                    disabled={message === "Saving…"}
                    onClick={() => void save(page, chapter)}
                  >
                    Save page
                  </Button>
                )}
                <Button size="sm" onClick={() => board(true)}>
                  Private notes
                </Button>
                {message && (
                  <span className="text-xs" role="status">
                    {message}
                  </span>
                )}
              </>
            )}
            notes={
              notes && (
                <PrivateNotesBoard
                  spaceId={spaceId}
                  subject={user}
                  bookId={bookId}
                  bookTitle={edition.title}
                  onClose={() => board(false)}
                />
              )
            }
          />,
          document.body,
        )}
    </section>
  );
}
