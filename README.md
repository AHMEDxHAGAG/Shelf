<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/shelf-mark.svg">
    <img src="public/shelf-mark-dark.svg" alt="" width="76">
  </picture>
</p>
<h1 align="center">Shelf</h1>
<p align="center"><strong>Pull a book. Grab a chair.</strong><br>
Share a 3D library with friends, read PDFs together, or settle in for a quiet study session.</p>
<p align="center">
  <a href="https://readonshelf.vercel.app/"><strong>Open Shelf</strong></a> ·
  <a href="#your-first-visit">Your first visit</a> ·
  <a href="#inside-the-reader">Inside the reader</a> ·
  <a href="#for-developers">For developers</a>
</p>

![A view across the library, with reading desks, shelves and a stained-glass window](docs/screenshots/room.jpg)

## Your first visit

1. [Open Shelf](https://readonshelf.vercel.app/) and choose **Enter with Google**. Create a space or follow an invitation from a friend.
2. **Pick a book.** Browse the shelves or search by title or author. If you have permission, add a book and attach a PDF you can share.
3. **Take a seat.** Choose a chair marker to walk to it. You can also sit down without a book and set a study status.

Move with **WASD** or the **arrow keys**, drag to look around, and use the action button when you get close to something. Open **More → Library guide** to replay the walkthrough.

![A close look at books on the wooden shelves in Shelf](docs/screenshots/library.jpg)

## Inside the reader

Turn the pages of a 3D book or switch to a flat view for a closer look. Shelf remembers your page so you can stop mid-chapter and come back later.

![The PDF reader showing a sample field guide, the page controls and drawing tools](docs/screenshots/reader.jpg)

- **Mark a passage.** Highlight a line, sketch in the margin, or press **8** and click the page to type a label.
- **Give an idea more room.** Open **Private notes** beside the book. Drag the divider or expand the canvas to fill the reader.
- **Keep your place.** Bookmark a page or track chapters for the edition you’re reading.

## Reading with friends

Everyone in a space can open its shared PDFs, including members who join later. People can see your page number. Your bookmarks, annotations and private notes stay yours.

Use chat or the shared whiteboard to compare ideas. You join voice muted. Once you turn on your microphone, it stays on while you read or switch tabs. Choose **People → Leave voice** to opt out for the room on this browser.

<details>
<summary>See the welcome screen on desktop and mobile</summary>

<p align="center">
  <img src="docs/screenshots/welcome.jpg" width="73%" alt="Shelf sign-in on desktop">
  <img src="docs/screenshots/mobile.jpg" width="20%" alt="Shelf sign-in on a phone">
</p>
</details>

[Privacy](https://readonshelf.vercel.app/privacy.html) · [Terms](https://readonshelf.vercel.app/terms.html) · [What’s new](CHANGELOG.md)

## For developers

| I want to… | Start here |
| --- | --- |
| Run my own Shelf | [Self-hosting and local setup](docs/SELF-HOSTING.md) · [Google Drive](docs/GOOGLE-DRIVE.md) |
| Understand the system | [Architecture](docs/ARCHITECTURE.md) · [3D library](docs/LIVE-LIBRARY.md) · [PDF reader](docs/PDF-READER.md) · [API](docs/openapi.yaml) |
| Help improve Shelf | [Contributing](CONTRIBUTING.md) · [Reader checks](docs/READER-CHECKS.md) · [Brand](docs/BRAND.md) |
| Maintain a deployment | [Release guide](docs/RELEASING.md) · [Report a security issue](SECURITY.md) |

[GPLv3](LICENSE) · [Credits](THIRD_PARTY_NOTICES.md) · [Dependency licenses](DEPENDENCIES.md)
