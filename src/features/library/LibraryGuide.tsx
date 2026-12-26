import { useState } from "react";
import { BookOpen, Footprints, Library, MessagesSquare, Armchair, ChevronRight } from "lucide-react";
import { Button, Dialog } from "@/ui";

const chapters = [
  {
    icon: Library,
    name: "Shelves",
    title: "Pick your first book",
    lines: [
      ["Choose a spine", "Click a book in the room or its title in the shelf list. The book comes with you."],
      ["Browse", "Switch rows and bays in Shelves. Minimize the list with − and reopen it from Shelves."],
      [
        "Find or add",
        "Find searches titles and filters your collection. Add book places a volume on the selected row when there’s room.",
      ],
    ],
  },
  {
    icon: Footprints,
    name: "Walk",
    title: "Find your way around",
    lines: [
      ["Move", "Use WASD or the arrow keys. On touch, tap the floor. Drag the room to look around."],
      ["Leave the shelf", "Choose Walk to explore without a book. Use Shelves to return at any time."],
      [
        "Upstairs",
        "Tap a stair arrow or use the stairs control to walk to the gallery. Use it again to come back down.",
      ],
    ],
  },
  {
    icon: Armchair,
    name: "Sit",
    title: "Take a seat",
    lines: [
      ["Choose a chair", "Tap a chair marker to walk over. Choose Sit or press E when you’re close."],
      ["Settle in", "Use a desk, a lounge armchair or a gallery seat. Sit with a book to open its details."],
      ["Change books", "Choose Shelf to put it back. Stand up returns you to the room."],
    ],
  },
  {
    icon: BookOpen,
    name: "Read",
    title: "Read at your own pace",
    lines: [
      [
        "Start reading",
        "Track chapters from the book details. Attach your PDF or use Continue reading to return to a saved page.",
      ],
      [
        "Turn a page",
        "Drag a corner or use the page arrows. Scroll or pinch to zoom. Press 0 to reset the view.",
      ],
      [
        "Make notes",
        "Search the text, add bookmarks and mark pages with the pen or highlighter. Close the reader to return to your seat.",
      ],
    ],
  },
  {
    icon: MessagesSquare,
    name: "Together",
    title: "Study with friends",
    lines: [
      [
        "Online",
        "See who’s here and use Locate to look toward a friend. Room chat is temporary. Your PDF and notes stay private.",
      ],
      [
        "More",
        "Start a study timer, check the leaderboard and activity, or organize collections. Members and invites live here too.",
      ],
      [
        "Your space",
        "Switch or create rooms from the room name. More also has sound settings, shortcuts and space tools for your role.",
      ],
    ],
  },
] as const;

export function LibraryGuide({ close }: { close: () => void }) {
  const [index, setIndex] = useState(0);
  const chapter = chapters[index]!;
  const last = index === chapters.length - 1;
  return (
    <Dialog
      open
      title="Library guide"
      onClose={close}
      size="md"
      description="Replay this guide anytime from More → Library guide."
      footer={
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => (index ? setIndex(index - 1) : close())}>
            {index ? "Back" : "Skip guide"}
          </Button>
          <Button size="sm" onClick={() => (last ? close() : setIndex(index + 1))}>
            {last ? "Enter the library" : "Next"} <ChevronRight size={15} />
          </Button>
        </div>
      }
    >
      <nav aria-label="Guide chapters" className="grid grid-cols-5 border-b border-line">
        {chapters.map(({ icon: Icon, name }, i) => (
          <button
            type="button"
            key={name}
            aria-current={i === index ? "step" : undefined}
            className="flex flex-col items-center gap-1 border-b-2 border-transparent pb-3 text-[11px] text-muted hover:text-ink aria-[current=step]:border-accent aria-[current=step]:text-accent"
            onClick={() => setIndex(i)}
          >
            <Icon size={18} />
            {name}
          </button>
        ))}
      </nav>
      <article aria-live="polite" className="mt-5 space-y-3">
        <h3 className="font-serif text-xl">{chapter.title}</h3>
        {chapter.lines.map(([label, text]) => (
          <p key={label} className="text-sm leading-relaxed text-muted">
            <strong className="mr-2 font-semibold text-ink">{label}</strong>
            {text}
          </p>
        ))}
      </article>
    </Dialog>
  );
}
