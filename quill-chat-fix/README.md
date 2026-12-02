# nodebb-plugin-quill-chat-fix

Small companion plugin for forums running `nodebb-plugin-composer-quill` on NodeBB 4.

Without it, editing a chat message saves an empty message: NodeBB 4 sends the
edit as plain text, Quill expects its own JSON format, fails to convert it and
stores a blank. This plugin converts in both directions around Quill's hooks so
the edit box shows plain text and saves correctly.

Editing a message this way keeps its text and emoji but drops rich formatting
(bold, links with custom text) from that message.

Install by copying this folder to `node_modules/nodebb-plugin-quill-chat-fix`
in the NodeBB directory, then `./nodebb activate nodebb-plugin-quill-chat-fix`
and restart.
