# Library interaction review

The main task is getting from a shelf to a reading spot without losing the book. Secondary panels should leave the room visible and have a clear way back.

| Area | Finding | Change and verification |
| --- | --- | --- |
| Shelf | A rotated display copy shifted its neighbors and changed the last book’s hit area. | Keep the book centered in its original slot. Draw the artwork on the exposed side. The interaction test checks its position, facing and cover offset. |
| Walking | The Walk label gave no indication of the camera controls. Looking down showed an empty floor. | Show input hints while walking and keep the avatar’s lower body visible when looking down. Walk sounds follow traveled distance. Mute them separately under More. |
| Finding a seat | Users had to guess where they could sit. The HUD passed clicks through to the world. | Show up to two nearby chair markers and two shelf markers. A chair marker walks to the chosen seat and sits on arrival. Give the Sit button its own pointer target. Verify a pointer press and release over the button and a separate E key path. |
| Gallery | Both stairs were scenery. A reader carrying a book could only use the desks. | Connect both landings, keep movement on the current floor and allow lap reading in the lounge and gallery. Route tests visit the eight gallery chairs and return downstairs. |
| Reading | The generic book and simulated reader table broke continuity with the seat. | Hand the local canvas to Folio after positioning the camera. Test page turns, close, and verify the same canvas returns to the room. |
| People | The status paragraph squeezed the walking button. Locate also appeared on the current user. | Separate the privacy note from room status, remove self-location, and size the panel to its contents. Keep offline members grouped under Away. |
| Library tools | Study activities, administrative actions and preferences had similar visual weight. | Group commands by task. Put owner changes under Space settings, keep the original permission checks and leave the guide visible. |
| First visit | No explanation of navigation or how to replay help. | The five-part guide follows actual gameplay and highlights the pickup and chair markers. Back, Next, Skip and Escape remain available. Store dismissal per account on the device. Reopen from More or the question mark by Walk. |

## Release checks

- On a phone, check that the held-book controls clear the bottom navigation. Tap a chair marker, check automatic seating, and return to Shelves.
- In a desktop room, open People and More in the dark interface. Verify keyboard focus, short-window scrolling, long names, access to owner actions and the return to the room.
- With a second signed-in account, occupy a gallery chair. Check that the marker is removed on the other client and that only the generic reading pose is shared. Private pages and ink must stay local to the reader’s view.
