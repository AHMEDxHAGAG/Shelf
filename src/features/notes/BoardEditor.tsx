import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import "@excalidraw/excalidraw/index.css";
import "./notes.css";
import { Highlighter, PenLine, Scan } from "lucide-react";
import { ApiError, isCurrentSubject } from "@/api/client";
import { downloads, updateOfflineBoard } from "../pdfs/offline";
import { draftSlot, lostAccess } from "../pdfs/readerDrafts";
import {
  BoardConflict,
  captureScene,
  mergeBoard,
  fetchBoard,
  rebase,
  saveBoard,
  snapshot,
  type BoardDraft,
  type Item,
} from "./boardSync";
import type { PrivateNotesProps } from "./PrivateNotesBoard";

window.EXCALIDRAW_ASSET_PATH ??= "/excalidraw/";
type Status =
  | "Opening…"
  | "Saved"
  | "Saving…"
  | "On this device"
  | "Save failed"
  | "Access lost"
  | "Cannot open notes"
  | "Edit conflict"
  | "Drawing too large";
type BoardProps = Pick<PrivateNotesProps, "spaceId" | "subject" | "bookId">;
type Editor = {
  change: (scene: readonly Item[]) => void;
  retry: () => void;
  resolve: (choice: "mine" | "theirs") => void;
};

export default function BoardEditor({ spaceId, subject, bookId }: BoardProps) {
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const editor = useRef<Editor | null>(null);
  const [status, setStatus] = useState<Status>("Opening…");
  const [initial, setInitial] = useState<readonly Item[]>();
  const [empty, setEmpty] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const scope = { userId: subject, spaceId, bookId, editionId: "", pdfId: "" };
    const slot = draftSlot(scope, "board");
    const release = slot.mount();
    const controller = new AbortController();
    let board: BoardDraft | undefined;
    let conflict: BoardConflict | undefined;
    let saving = false;
    let disposed = false;
    let timer: number | undefined;
    let localTimer: number | undefined;
    let scene: readonly Item[] | undefined;
    let dirty = false;

    const report = (s: Status) => {
      if (!disposed) setStatus(s);
    };
    const show = (next: BoardDraft) => {
      board = next;
      scene = structuredClone(next.scene);
      setEmpty(!scene.length);
      if (!api.current) setInitial(scene);
      else
        api.current.updateScene({
          elements: scene as unknown as readonly ExcalidrawElement[],
          captureUpdate: CaptureUpdateAction.NEVER,
        });
    };
    const forget = () => {
      board = undefined;
      scene = undefined;
      void slot.write();
      report("Access lost");
    };

    // Changes can arrive while the previous batch is in flight. Capture a
    // stable copy at the debounce boundary, never per pointer sample.
    const capture = () => {
      window.clearTimeout(localTimer);
      localTimer = undefined;
      if (!board || !scene || conflict) return;
      const live = captureScene(board.scene, scene);
      if (live === board.scene) return;
      if (!disposed) setEmpty(live.length === 0);
      board = { ...board, scene: live };
      dirty = true;
      report("Saving…");
      void slot.write(board);
      if (!disposed) timer ??= window.setTimeout(flush, 1200);
    };

    async function flush() {
      capture();
      window.clearTimeout(timer);
      timer = undefined;
      if (!board || !dirty || conflict || saving) return;
      if (!navigator.onLine || !isCurrentSubject(subject, spaceId)) {
        report(await slot.durable() ? "On this device" : "Save failed");
        return;
      }
      const sent = board;
      saving = true;
      try {
        const saved = await saveBoard(scope, sent);
        capture();
        if (!isCurrentSubject(subject, spaceId) || !board) return;
        void updateOfflineBoard(scope, saved).catch(() => {});
        if (board === sent) {
          board = saved;
          dirty = false;
          if (!disposed && saved.scene !== sent.scene) show(saved);
          await slot.write();
          if (!dirty) report("Saved");
        } else {
          // Only rebase edits made after this save started.
          const newer = rebase({ ...snapshot(sent.revision, sent.scene), scene: board.scene }, saved);
          board = newer;
          if (!disposed && saved.scene !== sent.scene) show(newer);
          void slot.write(newer);
        }
      } catch (error) {
        if (lostAccess(error)) forget();
        else if (error instanceof BoardConflict && board) {
          capture();
          // Reconcile the most recent scene, including edits made while saving.
          const latest = mergeBoard(board, error.remote);
          if (latest instanceof BoardConflict) {
            conflict = latest;
            report("Edit conflict");
          } else {
            board = latest;
            if (!disposed) show(latest);
            void slot.write(latest);
            timer ??= window.setTimeout(flush, 1200);
          }
        } else if (error instanceof ApiError && [413, 422].includes(error.status))
          report("Drawing too large");
        else {
          report((await slot.durable()) ? "On this device" : "Save failed");
          if (!disposed && navigator.onLine) timer ??= window.setTimeout(flush, 60_000);
        }
        return;
      } finally {
        saving = false;
      }
      if (dirty) await flush();
    }

    async function open() {
      const draft = await slot.read();
      if (disposed) return;
      try {
        if (!navigator.onLine) {
          const saved = (await downloads()).find(book => book.userId === subject &&
            book.spaceId === spaceId && book.bookId === bookId);
          if (disposed) return;
          const local = draft ?? saved?.board;
          if (!local || !saved) return report("Cannot open notes");
          show(local);
          dirty = !!draft;
          report("On this device");
          return;
        }
        if (!isCurrentSubject(subject, spaceId)) return;
        if (draft) {
          show(draft);
          dirty = true;
          await flush();
          return;
        }
        const remote = await fetchBoard(scope, controller.signal);
        if (disposed || !isCurrentSubject(subject, spaceId)) return;
        void updateOfflineBoard(scope, remote).catch(() => {});
        show(remote);
        report("Saved");
      } catch (error) {
        if (lostAccess(error)) forget();
        else report("Cannot open notes");
      }
    }
    editor.current = {
      change(elements) {
        if (!board || disposed || conflict) return;
        scene = elements;
        localTimer ??= window.setTimeout(capture, 400);
      },
      retry() {
        void flush();
      },
      resolve(choice) {
        if (!conflict) return;
        const next = conflict[choice];
        conflict = undefined;
        show(next);
        dirty = true;
        void slot.write(next);
        void flush();
      },
    };
    const sync = () => {
      void flush();
    };
    window.addEventListener("online", sync);
    window.addEventListener("shelf-reader-reconnected", sync);
    window.addEventListener("pagehide", sync);
    void open();
    return () => {
      disposed = true;
      controller.abort();
      window.removeEventListener("online", sync);
      window.removeEventListener("shelf-reader-reconnected", sync);
      window.removeEventListener("pagehide", sync);
      window.clearTimeout(localTimer);
      window.clearTimeout(timer);
      editor.current = null;
      void flush().finally(release);
    };
  }, [spaceId, subject, bookId, attempt]);

  const canvasHost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = canvasHost.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    let previous = host.clientWidth;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      const width = host.clientWidth;
      if (width === previous) return;
      const shrinking = width < previous;
      previous = width;
      window.clearTimeout(timer);
      if (!shrinking) return;
      // A label selected on the far side of the expanded canvas can end up
      // outside the restored pane. Leave the zoom and visible selections alone.
      timer = window.setTimeout(() => {
        const app = api.current;
        if (!app) return;
        const state = app.getAppState();
        const selected = app.getSceneElements().filter(el => state.selectedElementIds[el.id]);
        if (selected.some(el => (el.x + el.width + state.scrollX) * state.zoom.value > width)) {
          app.scrollToContent(selected, { animate: false });
        }
      }, 160);
    });
    observer.observe(host);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [initial, status === "Access lost"]);

  const pen = (marker: boolean) => {
    const app = api.current;
    if (!app) return;
    app.updateScene({
      appState: {
        currentItemStrokeColor: marker ? "#f2b705" : "#26364a",
        currentItemStrokeWidth: marker ? 8 : 1,
        currentItemOpacity: marker ? 35 : 100,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    app.setActiveTool({ type: "freedraw", locked: true });
  };
  const button =
    "flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium hover:bg-black/5";
  if (!initial || status === "Access lost")
    return (
      <div className="m-auto text-center text-sm">
        <p role="status">{status}</p>
        {status === "Cannot open notes" && (
          <button type="button" className={button} onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        )}
      </div>
    );
  return (
    <>
      <div
        ref={canvasHost}
        className="private-canvas relative min-h-0 flex-1 overflow-hidden"
        onDropCapture={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.stopPropagation();
          event.preventDefault();
          setUnsupported(true);
        }}
        onPasteCapture={(event) => {
          if (!event.clipboardData.files.length) return;
          event.stopPropagation();
          event.preventDefault();
          setUnsupported(true);
        }}
      >
        <Excalidraw
          excalidrawAPI={(instance) => {
            api.current = instance;
          }}
          initialData={{
            elements: initial as unknown as readonly ExcalidrawElement[],
            appState: { viewBackgroundColor: "#fffdf8" },
            scrollToContent: true,
          }}
          onChange={(elements) => editor.current?.change(elements as unknown as readonly Item[])}
          handleKeyboardGlobally={false}
          validateEmbeddable={false}
          aiEnabled={false}
          UIOptions={{
            tools: { image: false },
            canvasActions: {
              loadScene: false,
              clearCanvas: false,
              changeViewBackgroundColor: false,
              saveToActiveFile: false,
              toggleTheme: false,
              export: { saveFileToDisk: true },
            },
          }}
          viewModeEnabled={status === "Edit conflict"}
        />
        {empty && (
          <p className="pointer-events-none absolute inset-x-8 top-[45%] text-center text-sm text-[#776959]">
            Draw anywhere or press T to add text.
            <br />
            Pinch to zoom. Drag with two fingers to move.
          </p>
        )}
      </div>
      {unsupported && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-t border-black/10 px-3 text-xs"
        >
          Notes support text and drawings. File attachments can’t be saved.
          <button type="button" className={button} onClick={() => setUnsupported(false)}>
            Dismiss
          </button>
        </div>
      )}
      {status === "Edit conflict" ? (
        <div role="alert" className="border-t border-black/10 p-3 text-sm">
          A drawing changed on another device. Choose which edit to keep.
          <div className="flex gap-1">
            <button type="button" className={button} onClick={() => editor.current?.resolve("mine")}>
              Keep mine
            </button>
            <button type="button" className={button} onClick={() => editor.current?.resolve("theirs")}>
              Use synced edit
            </button>
          </div>
        </div>
      ) : (
        <footer className="flex flex-wrap items-center gap-1 border-t border-black/10 px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-xs">
          <button type="button" className={button} onClick={() => pen(false)}>
            <PenLine size={15} />
            Pen
          </button>
          <button type="button" className={button} onClick={() => pen(true)}>
            <Highlighter size={15} />
            Highlight
          </button>
          <button
            type="button"
            className={button}
            onClick={() => api.current?.scrollToContent(undefined, { fitToContent: true, animate: false })}
          >
            <Scan size={15} />
            Fit
          </button>
          <span role="status" className="ml-auto text-[#695c50]">
            {status === "Drawing too large" ? "Undo the oversized drawing to save." : status}
          </span>
          {(status === "Save failed" || status === "On this device") && (
            <button type="button" className={button} onClick={() => editor.current?.retry()}>
              Retry
            </button>
          )}
        </footer>
      )}
    </>
  );
}
