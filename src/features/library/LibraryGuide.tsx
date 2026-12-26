import { useEffect, useRef, useState } from "react";
import { Armchair, BookOpen, ChevronLeft, ChevronRight, Footprints, Library, MessagesSquare } from "lucide-react";
import type { ActionKey } from "./actionKey";

type GuideProps = {
  walking: boolean;
  carrying: boolean;
  seated: boolean;
  moved: boolean;
  actionKey: ActionKey;
  hasBooks: boolean;
  close: () => void;
};

// This is a HUD objective, so pointer input and movement stay with the game.
export function LibraryGuide({ walking, carrying, seated, moved, actionKey, hasBooks, close }: GuideProps) {
  const chapters = [
    {
      name: "Shelves", icon: Library, title: hasBooks ? "Pick a book from the shelf" : "Start your shelf",
      hint: hasBooks ? "Choose a spine or the glowing book marker. Use Shelves to browse rows, or Find to search." :
        "Use Add book to place a title on this row. You can also choose Walk to explore first.",
    },
    {
      name: "Walk", icon: Footprints, title: carrying ? "Carry your book to a desk" : "Explore the room",
      hint: "Move with WASD or the arrows, or tap the floor. Drag to look around. Shelf markers reopen the stacks.",
    },
    {
      name: "Sit", icon: Armchair, title: "Choose a free chair",
      hint: `Tap a chair marker to walk over and sit. Up close, click Sit or press ${actionKey}. Walk into a staircase with W, or use the stair arrow.`,
    },
    {
      name: "Read", icon: BookOpen, title: "Read at your seat",
      hint: "Open your PDF and drag a corner to turn the page. Pinch to zoom, bookmark or draw. Your pages and ink stay private. Stand up to leave.",
    },
    {
      name: "Together", icon: MessagesSquare, title: "Study with friends",
      hint: "Use Chat to talk and People to locate a friend. More has the timer, leaderboard, collections, invites, shortcuts and sound controls.",
    },
  ];
  const [index, setIndex] = useState(seated ? 3 : walking ? 1 : 0);
  const chapter = chapters[index]!;
  const previous = useRef({ walking, carrying, seated, moved });
  useEffect(() => {
    const last = previous.current;
    if (seated && !last.seated) setIndex(3);
    else if (last.seated && !seated) setIndex(4);
    else if (moved && !last.moved) setIndex(2);
    else if ((walking && !last.walking) || (carrying && !last.carrying)) setIndex(1);
    previous.current = { walking, carrying, seated, moved };
  }, [walking, carrying, seated, moved]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [close]);

  return (
    <section className="library-guide library-plaque" aria-label="Library guide" data-step={chapter.name}>
      <div className="flex items-center gap-2">
        <nav className="flex items-center" aria-label="Guide chapters">
          {chapters.map(({ icon: Icon, name }, i) => (
            <button key={name} aria-label={name} title={name} aria-current={index === i ? "step" : undefined}
              className="grid size-7 place-items-center rounded-md text-muted hover:text-ink aria-[current=step]:bg-accent/15 aria-[current=step]:text-accent"
              onClick={() => setIndex(i)}><Icon size={15}/></button>
          ))}
        </nav>
        <button className="ml-auto min-h-8 text-xs text-muted hover:text-ink" onClick={close}>Skip guide</button>
      </div>
      <div aria-live="polite">
        <h2 className="mt-1 font-serif text-lg font-semibold leading-tight">{chapter.title}</h2>
        <p className="mt-1 text-xs leading-relaxed text-ink">{chapter.hint}</p>
      </div>
      <div className="mt-2 flex items-center gap-1">
        <span className="mr-auto text-[11px] text-muted">Replay from More → Library guide</span>
        {index > 0 && <button aria-label="Back" className="library-icon" onClick={() => setIndex(index - 1)}><ChevronLeft size={14}/></button>}
        <button className="flex min-h-8 items-center gap-1 text-xs font-semibold text-accent"
          onClick={() => index === 4 ? close() : setIndex(index + 1)}>
          {index === 4 ? "Enter the library" : "Next"} <ChevronRight size={13}/>
        </button>
      </div>
    </section>
  );
}
