import { useEffect, useRef, useState } from "react";
import {
  Armchair,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Footprints,
  Library,
  MessagesSquare,
  Headphones,
  Radio,
  NotebookPen,
  ArrowUpDown,
  Minus,
  Plus,
} from "lucide-react";
import type { ActionKey } from "./actionKey";

type GuideProps = {
  shared: boolean;
  walking: boolean;
  carrying: boolean;
  seated: boolean;
  moved: boolean;
  actionKey: ActionKey;
  hasBooks: boolean;
  upstairs: boolean;
  reading: boolean;
  hidden: boolean;
  close: () => void;
  walk: () => void;
  people: () => void;
  goRadio: () => void;
  stairs: () => void;
};

export function LibraryGuide(props: GuideProps) {
  const { walking, carrying, seated, moved, actionKey, hasBooks, close, reading, hidden, upstairs } = props;
  const steps = [
    {
      name: "Shelves",
      icon: Library,
      title: hasBooks ? "Pick a book or explore" : "Make the room yours",
      hint: hasBooks
        ? "Tap a spine or the book marker to carry a title. Use the row numbers to browse. From the aisle, the first tap opens the shelf."
        : "Use Add book to choose a row and a format. Wide fits landscape covers. You can study here with an empty shelf, too.",
      label: !walking && !seated ? "Walk without a book" : "",
      action: props.walk,
    },
    {
      name: "Walk",
      icon: Footprints,
      title: "Look around the room",
      hint: "Use WASD, the arrows, the touch joystick or tap the floor. Drag or swipe with two fingers on a trackpad to look around. Press V to switch views. Use the mouse wheel or pinch to zoom in third person.",
      label: !walking && !seated ? "Start walking" : "",
      action: props.walk,
    },
    {
      name: "Sit",
      icon: Armchair,
      title: "Take a seat",
      hint: `Tap a chair marker or sofa cushion to sit. Up close, press ${actionKey}. ${carrying ? "Your book opens at the chair." : "Choose Select a book to browse without leaving your seat."}`,
    },
    {
      name: "Read",
      icon: BookOpen,
      title: "Settle in with a book",
      hint: "Choose Look around to hide the panel. Drag to turn, then choose Show book info or press Esc. In a PDF, drag a corner to turn, pinch to zoom, or use the pen." + (props.shared ? " Your mic stays connected while reading." : ""),
    },
    {
      name: "Study",
      icon: NotebookPen,
      title: "Study anything",
      hint: props.shared
        ? "Put your book back with × and sit empty-handed. Type a status like “Coding” and share it. People shows it until you clear it or stand up. Open More for the study timer."
        : "Open Study to set a personal timer. Use Find to choose a book and read it at your seat.",
    },
    {
      name: "Stairs",
      icon: ArrowUpDown,
      title: "Explore both floors",
      hint: "Face either staircase and hold W or ↑. Release to pause, back up with S, or use the stair button. Upstairs, follow the gallery tables to the wall shelves.",
      label: seated ? "" : upstairs ? "Walk downstairs" : "Walk upstairs",
      action: props.stairs,
    },
  ];
  if (props.shared) steps.push(
    {
      name: "Voice",
      icon: Headphones,
      title: "Talk to nearby friends",
      hint: "You join automatically with your mic muted. Use the mic to talk or the camera to show live video on your avatar. Both stay on while reading or switching tabs. Voices fade with distance. Open People to mute others or leave voice.",
      label: reading ? "" : "Open People",
      action: props.people,
    },
    {
      name: "Radio",
      icon: Radio,
      title: "Find the globe radio",
      hint: "Downstairs, approach the wooden radio beside the globe. Stations fade with distance. Share a file to loop it across the whole space, or use a direct link for private listening.",
      label: !upstairs && !seated ? "Walk to radio" : "",
      action: props.goRadio,
    },
    {
      name: "Together",
      icon: MessagesSquare,
      title: "Meet up and keep studying",
      hint: "People shows friends’ books and study statuses. Use Locate to find someone or Chat to send a room message. Find searches the catalog. More has collections, invites, shortcuts and sound settings.",
    },
  );
  const [index, setIndex] = useState(seated ? (reading ? 3 : 4) : walking ? 1 : 0);
  const [small, setSmall] = useState(false);
  const step = steps[index]!;
  const previous = useRef({ walking, carrying, seated, moved, reading });
  useEffect(() => {
    const last = previous.current;
    if (seated && (!last.seated || (reading && !last.reading))) setIndex(reading || carrying ? 3 : 4);
    else if (last.seated && !seated) setIndex(5);
    else if (index === 1 && moved && !last.moved) setIndex(2);
    else if (index < 3 && ((walking && !last.walking) || (carrying && !last.carrying))) setIndex(1);
    previous.current = { walking, carrying, seated, moved, reading };
  }, [walking, carrying, seated, moved, reading, index]);
  useEffect(() => {
    if (hidden) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.target instanceof HTMLInputElement)
        return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [close, hidden]);
  if (hidden) return null;
  return (
    <section
      className="library-guide library-plaque"
      aria-label="Library guide"
      data-step={step.name}
      data-small={small}
    >
      <div className="flex items-center justify-between">
        <button
          className="flex min-h-8 items-center gap-2 text-xs font-semibold text-accent"
          onClick={() => setSmall(!small)}
          aria-expanded={!small}
        >
          <step.icon size={15} />
          {small ? step.title : "Room tour"} · {index + 1}/{steps.length}
          {small ? <Plus size={13} /> : <Minus size={13} />}
        </button>
        <button className="min-h-8 text-xs text-muted hover:text-ink" onClick={close}>
          Skip guide
        </button>
      </div>
      {!small && (
        <>
          <nav className="flex gap-0.5" aria-label="Guide chapters">
            {steps.map(({ name, icon: Icon }, i) => (
              <button
                key={name}
                aria-label={name}
                title={name}
                aria-current={index === i ? "step" : undefined}
                className="grid min-h-7 flex-1 place-items-center rounded-md text-muted hover:bg-white/5 aria-[current=step]:bg-accent/15 aria-[current=step]:text-accent"
                onClick={() => setIndex(i)}
              >
                <Icon size={14} />
              </button>
            ))}
          </nav>
          <div aria-live="polite">
            <h2 className="mt-2 font-serif text-lg font-semibold leading-tight">{step.title}</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink">{step.hint}</p>
          </div>
          <div className="mt-2 flex items-center gap-1">
            {step.label ? (
              <button
                className="mr-auto min-h-8 rounded-lg bg-accent/15 px-2 text-xs font-medium text-accent"
                onClick={step.action}
              >
                {step.label}
              </button>
            ) : (
              <span className="mr-auto text-[11px] text-muted">Replay in More → Library guide</span>
            )}
            {index > 0 && (
              <button aria-label="Back" className="library-icon" onClick={() => setIndex(index - 1)}>
                <ChevronLeft size={14} />
              </button>
            )}
            <button
              className="flex min-h-8 items-center gap-1 text-xs font-semibold text-accent"
              onClick={() => (index === steps.length - 1 ? close() : setIndex(index + 1))}
            >
              {index === steps.length - 1 ? "Enter the library" : "Next"}
              <ChevronRight size={13} />
            </button>
          </div>
        </>
      )}
    </section>
  );
}
