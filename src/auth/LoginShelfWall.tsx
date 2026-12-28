import { useSyncExternalStore, type CSSProperties } from "react";

interface SpineSpec {
  title: string;
  author: string;
  cloth: string;
  ink: string;
  foil: string;
  width: number;
  heightPct: number;
  style?: "classic" | "caps" | "italic" | "plain";
  lean?: "left" | "right";
}

const SHELF_ROWS: readonly (readonly SpineSpec[])[] = [
  [
    { title: "The Odyssey", author: "Homer", cloth: "#253b4c", ink: "#ece4cf", foil: "#c9a86c", width: 48, heightPct: 89, style: "caps" },
    { title: "Invisible Cities", author: "Calvino", cloth: "#a99b81", ink: "#241b14", foil: "#5a4633", width: 38, heightPct: 79, style: "italic" },
    { title: "Middlemarch", author: "Eliot", cloth: "#54262e", ink: "#f2d8a6", foil: "#d4af6e", width: 58, heightPct: 93, style: "classic" },
    { title: "Stoner", author: "Williams", cloth: "#c7b895", ink: "#2b2117", foil: "#6a533a", width: 40, heightPct: 81, style: "plain" },
    { title: "Pedro Páramo", author: "Rulfo", cloth: "#723932", ink: "#f7e2be", foil: "#dcb882", width: 36, heightPct: 74, style: "italic" },
    { title: "Kindred", author: "Butler", cloth: "#27282a", ink: "#ece0c0", foil: "#b99c66", width: 44, heightPct: 84, style: "caps" },
    { title: "The Dispossessed", author: "Le Guin", cloth: "#3c4d3b", ink: "#efe2bc", foil: "#bfa978", width: 48, heightPct: 88, style: "classic" },
    { title: "Ficciones", author: "Borges", cloth: "#9c7447", ink: "#1e140e", foil: "#472f19", width: 38, heightPct: 77, style: "italic" },
    { title: "Beloved", author: "Morrison", cloth: "#554453", ink: "#f3dac0", foil: "#ccb092", width: 46, heightPct: 86, style: "classic" },
    { title: "The Tartar Steppe", author: "Buzzati", cloth: "#3d5365", ink: "#f5e8cc", foil: "#c4b698", width: 41, heightPct: 80, style: "plain" },
    { title: "Things Fall Apart", author: "Achebe", cloth: "#6a4234", ink: "#ffe8b8", foil: "#d9ab6f", width: 42, heightPct: 82, style: "caps" },
    { title: "The Trial", author: "Kafka", cloth: "#524536", ink: "#efe0c2", foil: "#c4ae86", width: 38, heightPct: 76, style: "plain" },
    { title: "Dept. of Speculation", author: "Offill", cloth: "#28504e", ink: "#e9dec4", foil: "#b7c4b3", width: 36, heightPct: 74, style: "italic" },
    { title: "Frankenstein", author: "Shelley", cloth: "#804855", ink: "#ffebd0", foil: "#e0b892", width: 47, heightPct: 87, style: "classic" },
    { title: "The Road", author: "McCarthy", cloth: "#27282a", ink: "#efe3c6", foil: "#d0a86d", width: 40, heightPct: 80, style: "caps" },
    { title: "Persuasion", author: "Austen", cloth: "#73765c", ink: "#fff6df", foil: "#e3d6ad", width: 44, heightPct: 84, style: "italic" },
    { title: "Blood Meridian", author: "McCarthy", cloth: "#54262e", ink: "#f2d8a6", foil: "#d4af6e", width: 52, heightPct: 91, style: "classic" },
    { title: "The Stranger", author: "Camus", cloth: "#c7b895", ink: "#2b2117", foil: "#6a533a", width: 36, heightPct: 75, style: "plain" },
    { title: "Dubliners", author: "Joyce", cloth: "#30433b", ink: "#eae0b8", foil: "#c7b174", width: 42, heightPct: 83, style: "classic" },
    { title: "Moby-Dick", author: "Melville", cloth: "#253b4c", ink: "#ece4cf", foil: "#c9a86c", width: 58, heightPct: 94, style: "caps" },
    { title: "The Bell Jar", author: "Plath", cloth: "#937d71", ink: "#1e1610", foil: "#47352b", width: 41, heightPct: 81, style: "italic" },
  ],
  [
    { title: "Another Country", author: "Baldwin", cloth: "#28504e", ink: "#e9dec4", foil: "#b7c4b3", width: 41, heightPct: 79, style: "italic" },
    { title: "One Hundred Years", author: "Márquez", cloth: "#804855", ink: "#ffebd0", foil: "#e0b892", width: 56, heightPct: 92, style: "classic" },
    { title: "Earthsea", author: "Le Guin", cloth: "#30433b", ink: "#eae0b8", foil: "#c7b174", width: 42, heightPct: 83, style: "caps" },
    { title: "Remains of the Day", author: "Ishiguro", cloth: "#ae9975", ink: "#281c12", foil: "#5a432a", width: 44, heightPct: 85, style: "classic" },
    { title: "Solaris", author: "Lem", cloth: "#27282a", ink: "#efe3c6", foil: "#d0a86d", width: 40, heightPct: 79, style: "caps" },
    { title: "To the Lighthouse", author: "Woolf", cloth: "#73765c", ink: "#fff6df", foil: "#e3d6ad", width: 43, heightPct: 82, style: "italic" },
    { title: "Master & Margarita", author: "Bulgakov", cloth: "#54262e", ink: "#f2d8a6", foil: "#d4af6e", width: 54, heightPct: 90, style: "classic" },
    { title: "Speak, Memory", author: "Nabokov", cloth: "#937d71", ink: "#1e1610", foil: "#47352b", width: 46, heightPct: 84, style: "plain" },
    { title: "Pachinko", author: "Lee", cloth: "#596367", ink: "#fff2da", foil: "#c9cfd1", width: 52, heightPct: 89, style: "caps" },
    { title: "Mrs Dalloway", author: "Woolf", cloth: "#c7b895", ink: "#2c2118", foil: "#6e5840", width: 39, heightPct: 77, style: "italic" },
    { title: "Rebecca", author: "du Maurier", cloth: "#3c4d3b", ink: "#f0e3bf", foil: "#bfae7e", width: 48, heightPct: 87, style: "classic" },
    { title: "Snow Leopard", author: "Matthiessen", cloth: "#684d30", ink: "#fff1cb", foil: "#dbb87b", width: 45, heightPct: 82, style: "plain" },
    { title: "Anna Karenina", author: "Tolstoy", cloth: "#723932", ink: "#f7e2be", foil: "#dcb882", width: 60, heightPct: 94, style: "classic" },
    { title: "The Sailor", author: "Mishima", cloth: "#253b4c", ink: "#ece4cf", foil: "#c9a86c", width: 37, heightPct: 75, style: "italic" },
    { title: "Play It As It Lays", author: "Didion", cloth: "#a99b81", ink: "#241b14", foil: "#5a4633", width: 38, heightPct: 77, style: "plain" },
    { title: "Parable of the Sower", author: "Butler", cloth: "#3d5365", ink: "#f5e8cc", foil: "#c4b698", width: 46, heightPct: 86, style: "caps" },
    { title: "The Leopard", author: "Lampedusa", cloth: "#554453", ink: "#f3dac0", foil: "#ccb092", width: 44, heightPct: 84, style: "classic" },
    { title: "Siddhartha", author: "Hesse", cloth: "#9c7447", ink: "#1e140e", foil: "#472f19", width: 37, heightPct: 76, style: "italic" },
    { title: "Drive Your Plow", author: "Tokarczuk", cloth: "#6a4234", ink: "#ffe8b8", foil: "#d9ab6f", width: 45, heightPct: 85, style: "plain" },
    { title: "Lonesome Dove", author: "McMurtry", cloth: "#524536", ink: "#efe0c2", foil: "#c4ae86", width: 58, heightPct: 92, style: "classic" },
    { title: "Austerlitz", author: "Sebald", cloth: "#27282a", ink: "#ece0c0", foil: "#b99c66", width: 46, heightPct: 85, style: "italic" },
  ],
  [
    { title: "Jane Eyre", author: "Brontë", cloth: "#554453", ink: "#f3dac0", foil: "#ccb092", width: 52, heightPct: 90, style: "classic" },
    { title: "Metamorphosis", author: "Kafka", cloth: "#a99b81", ink: "#241b14", foil: "#5c4a38", width: 36, heightPct: 74, style: "plain" },
    { title: "Pale Fire", author: "Nabokov", cloth: "#253b4c", ink: "#ebe3ce", foil: "#a8bed0", width: 44, heightPct: 84, style: "caps" },
    { title: "Crime & Punishment", author: "Dostoevsky", cloth: "#723932", ink: "#f7e2be", foil: "#ddb77e", width: 58, heightPct: 94, style: "classic" },
    { title: "The Secret History", author: "Tartt", cloth: "#27282a", ink: "#eee2c5", foil: "#c8b27c", width: 54, heightPct: 89, style: "italic" },
    { title: "Wide Sargasso Sea", author: "Rhys", cloth: "#28504e", ink: "#e8dcc3", foil: "#b4c3b4", width: 38, heightPct: 77, style: "italic" },
    { title: "Rings of Saturn", author: "Sebald", cloth: "#3c4d3b", ink: "#f0e2be", foil: "#bfa870", width: 42, heightPct: 83, style: "caps" },
    { title: "The Overstory", author: "Powers", cloth: "#6a4234", ink: "#ffe8ba", foil: "#d9ab72", width: 54, heightPct: 91, style: "classic" },
    { title: "The Waves", author: "Woolf", cloth: "#3d5365", ink: "#f3e5c7", foil: "#b7c4cf", width: 41, heightPct: 81, style: "italic" },
    { title: "Passing", author: "Larsen", cloth: "#c7b895", ink: "#2b2117", foil: "#6a543c", width: 36, heightPct: 75, style: "plain" },
    { title: "Karamazov", author: "Dostoevsky", cloth: "#30433b", ink: "#ece0b6", foil: "#c5ac6e", width: 60, heightPct: 94, style: "classic" },
    { title: "Braiding Sweetgrass", author: "Kimmerer", cloth: "#73765c", ink: "#fff6df", foil: "#e2d4aa", width: 47, heightPct: 85, style: "plain" },
    { title: "The Great Gatsby", author: "Fitzgerald", cloth: "#804855", ink: "#ffebd0", foil: "#e0b892", width: 38, heightPct: 78, style: "italic" },
    { title: "Dune", author: "Herbert", cloth: "#9c7447", ink: "#1e140e", foil: "#472f19", width: 56, heightPct: 92, style: "caps" },
    { title: "Wolf Hall", author: "Mantel", cloth: "#54262e", ink: "#f2d8a6", foil: "#d4af6e", width: 52, heightPct: 90, style: "classic" },
    { title: "The Sound & Fury", author: "Faulkner", cloth: "#596367", ink: "#fff2da", foil: "#c9cfd1", width: 45, heightPct: 84, style: "plain" },
    { title: "White Noise", author: "DeLillo", cloth: "#c7b895", ink: "#2c2118", foil: "#6e5840", width: 43, heightPct: 82, style: "caps" },
    { title: "Orlando", author: "Woolf", cloth: "#684d30", ink: "#fff1cb", foil: "#dbb87b", width: 42, heightPct: 80, style: "italic" },
    { title: "Gilead", author: "Robinson", cloth: "#28504e", ink: "#e9dec4", foil: "#b7c4b3", width: 41, heightPct: 79, style: "classic" },
    { title: "East of Eden", author: "Steinbeck", cloth: "#524536", ink: "#efe0c2", foil: "#c4ae86", width: 55, heightPct: 91, style: "classic" },
  ],
];

const compact = typeof window !== "undefined" && window.matchMedia?.("(max-width: 960px)");
function subscribe(update: () => void) {
  if (!compact) return () => {};
  compact.addEventListener("change", update);
  return () => compact.removeEventListener("change", update);
}

export function LoginShelfWall() {
  const oneRow = useSyncExternalStore(subscribe, () => !!compact && compact.matches, () => false);
  return (
    <div className="login-wall" aria-hidden="true">
      <div className="login-bookcase">
        {SHELF_ROWS.slice(0, oneRow ? 1 : 3).map((row, rowIndex) => (
          <div
            key={rowIndex}
            className="login-bay"
            data-mobile-hidden={rowIndex > 0 ? "true" : undefined}
          >
            <div className="login-row">
              {row.map((book) => (
                <div
                  key={book.title}
                  className="login-spine"
                  data-variant={book.style ?? "classic"}
                  style={
                    {
                      "--spine-cloth": book.cloth,
                      "--spine-ink": book.ink,
                      "--spine-foil": book.foil,
                      "--spine-w": `${book.width}px`,
                      "--spine-h": `${book.heightPct}%`,
                    } as CSSProperties
                  }
                >
                  <span className="login-spine-title">{book.title}</span>
                  <span className="login-spine-author">{book.author}</span>
                </div>
              ))}
            </div>
            <div className="login-plank" />
          </div>
        ))}
      </div>
    </div>
  );
}
