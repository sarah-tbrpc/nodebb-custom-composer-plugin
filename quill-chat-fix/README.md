# nodebb-plugin-quill-chat-fix

Companion plugin for forums running `nodebb-plugin-composer-quill` as the
composer on NodeBB 4. It fixes how Quill behaves inside chat:

- **Editing a chat message** no longer saves it as blank. NodeBB 4 sends the
  edit as plain text, Quill expects its own JSON format and stored an empty
  message. The plugin converts in both directions around Quill's hooks, so the
  edit box shows plain text and saves correctly.
- **Clicking a name in the @mention popup** inserts it. Previously only the
  keyboard (Enter/Tab) worked, and the popup appeared twice.
- **The @mention popup closes** when you abandon a tag (delete it, move the
  cursor away or click elsewhere) instead of staying on screen.
- **The popup opens upwards** from the chat box, so the list is not cut off by
  the bottom of the page.
- **Ctrl+Enter** (Cmd+Enter on Mac) sends the message. Plain Enter still adds a
  new line. The send button's tooltip shows the shortcut.

- **@mentions** only offer the members of the room you are in (the same
  people as the room's user list), in private and public rooms alike. A bare
  `@` lists them all.
- **Being added to a private room** lists it in your chats straight away,
  marked unread, and sends you a notification saying who added you. NodeBB
  normally hides the room until its next message and sends nothing.
- **Being @mentioned in a private room** sends a mention notification (the
  mentions plugin only does this for public rooms). It is skipped if you are
  looking at the room or have muted it, and it replaces the generic "new
  message" notification for that message rather than adding a second one.

Editing a message keeps its text, mentions and emoji but drops rich formatting
(bold, links with custom text) from that message.

## Install

Copy this folder to `node_modules/nodebb-plugin-quill-chat-fix` in the NodeBB
directory, run `./nodebb activate nodebb-plugin-quill-chat-fix`, then rebuild
and restart NodeBB.
