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

![A group of readers at lamp-lit desks beneath the stained-glass window in Shelf](docs/screenshots/reading-group.jpg)

## Your first visit

1. [Open Shelf](https://readonshelf.vercel.app/) and choose **Enter with Google**. Choose **Private** for your invitation-only spaces or **Public** to find a group by language, subject or available seats.
2. **Pick a book.** Browse the shelves or search by title or author. If you have permission, add a book and attach a PDF you can share.
3. **Take a seat.** Choose a chair marker to walk to it. You can also sit down without a book and set a study status.

Move with **WASD**, the **arrow keys**, or the on-screen joystick on touchscreens. Drag or swipe with two fingers on a trackpad to look around. Press **V** to switch views. In third person, use the mouse wheel or pinch to zoom. Open **More → Library guide** to replay the walkthrough.

At your desk, choose **Look around** to hide the controls. Drag to turn toward the other readers, then press **Escape** to bring the controls back.

<p align="center">
  <img src="docs/screenshots/look-around.jpg" width="49%" alt="Look around mode facing a table of readers and the stained-glass window">
  <img src="docs/screenshots/desk.jpg" width="49%" alt="A reading partner across the desk beside a green lamp and the library shelves">
</p>

## Start a space

Choose **New space** and pick who can join. Private is the default. Start with empty shelves or choose from 254 open editions by subject. You can add more later under **Manage members**.

Public spaces have a shareable preview. Visitors can browse open books in 3D without signing in. **Anyone who joins can read all shared PDFs**, including earlier uploads. Keep a space private if those files are just for friends.

Up to 500 people can belong to a space. The live room fits 36 at once. If it fills up, you keep your membership and Shelf checks for an opening.

## Inside the reader

Turn the pages of a 3D book or switch to a flat view for a closer look. Shelf remembers your page so you can stop mid-chapter and come back later.

![A page about the Moon curls up to reveal Saturn in the 3D reader](docs/screenshots/3d-page-turn.jpg)

<details>
<summary>See the open book before the page turns</summary>

![A two-page spread showing the Big Dipper and the phases of the Moon](docs/screenshots/open-book.jpg)

</details>

- **Mark a passage.** Highlight a line, sketch in the margin, or press **8** and click the page to type a label.
- **Give an idea more room.** Open **Private notes** beside the book. Drag the divider or expand the canvas to fill the reader.
- **Keep your place.** Bookmark a page or track chapters for the edition you’re reading.

## Reading with friends

![The view from the top of the stairs over the group reading at the tables below](docs/screenshots/balcony.jpg)

Everyone in a space can open its shared PDFs, including members who join later. People can see your page number. Your bookmarks, annotations and private notes stay yours.

Use chat or the shared whiteboard to compare ideas. Your microphone and camera start off. Turn on the camera beside the mic to show live video in your avatar’s face circle. Turn it off to restore your profile picture. Both controls work independently and stay on while you read or switch tabs. Choose **People → Leave voice** to opt out for the room on this browser.

<sub>Captured in Shelf with demo profiles and a sample astronomy book.</sub>

[Privacy](https://readonshelf.vercel.app/privacy.html) · [Terms](https://readonshelf.vercel.app/terms.html) · [What’s new](CHANGELOG.md)

## For developers

| I want to… | Start here |
| --- | --- |
| Run my own Shelf | [Self-hosting and local setup](docs/SELF-HOSTING.md) · [Google Drive](docs/GOOGLE-DRIVE.md) |
| Understand the system | [Architecture](docs/ARCHITECTURE.md) · [3D library](docs/LIVE-LIBRARY.md) · [PDF reader](docs/PDF-READER.md) · [API](docs/openapi.yaml) |
| Help improve Shelf | [Contributing](CONTRIBUTING.md) · [Reader checks](docs/READER-CHECKS.md) · [Brand](docs/BRAND.md) |
| Maintain a deployment | [Release guide](docs/RELEASING.md) · [Report a security issue](SECURITY.md) |

[GPLv3](LICENSE) · [Credits](THIRD_PARTY_NOTICES.md) · [Dependency licenses](DEPENDENCIES.md)
