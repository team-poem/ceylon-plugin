---
name: edit
description: Change screens that are already on a ceylon board, from a chat request or from an attached document. Use for /ceylon:edit, $ceylon:edit, "N번 화면 ~ 고쳐줘", "이 문서 바뀐 거 반영해줘", "새 문서 왔어 반영해", or a board link with requested changes, including when the screens were built by someone else's agent and no local file exists.
---

# Edit screens on a ceylon board

The user names screens on a board and what should change. The input is either chat lines or an attached document such as a revised spec. Both go through the same steps: pull the live screen, change only what was asked, and republish it under the same id.

Read [the publish skill](../publish/SKILL.md) once now for the HTML and id rules.

## Non-negotiables

- Change an existing screen under its own screen id, title, and width. A new screen id only when the user asks for a feature the board does not have, at the place they name.
- Pull before editing. Call `read_screen` for every screen you change, even if a local file exists; it refuses to overwrite local edits that were never published.
- Change only what was asked. Keep the rest of the HTML, structure, and styling as it is.
- Put no sentence, label, or guidance text on a screen that the user or the document did not give. Use the document's wording for its content.
- Do not delete, reorder, or rename screens unless the user asks.
- A publish is done only when `get_board` shows the new version.

## Playbook

Copy these steps into your todo list before any other work.

1. Find the board and screens. Take the board id from the link (`?board=<id>`). Call `get_board`. It lists `number screenId title` in board order, so "9번 화면" is the line that starts with `09`.
2. Work out the changes.
   - Chat request: each line names a screen, a part of it, and how it should change.
   - Document: convert it to text (macOS `textutil -convert txt`, otherwise `pandoc` or `python-docx`). If the user gives the previous version too, diff the two and list what changed, section by section.
3. For a document, show a change list first and stop: one table with `screen (number + title) | change | source (document + section)`. Write "inferred" in the source column for anything the document does not state, and mark items that need a new screen. Do not publish until the user says to apply it. A chat request that names the change needs no list; apply it.
4. For each screen: `read_screen` with an absolute `path` under `./.ceylon/<board>/<screen>.html` in your working directory, edit that file, then `publish_screen` with the same `screen`, `title`, and `width`, the `path`, and a `height` that fits the content.
5. If the user asks for a record of what changed (for example a "MM/DD 문서 반영" table per screen), never put it inside the screen's HTML. Publish it as its own frame beside the screen: screen id `<screen>-dn`, title `문서 반영 · <screen title>`, `width` 720, `place: {"after": "<screen>"}`, `sub: true` (it shows as 54-1 and keeps the main numbers). The frame holds one `change | source` table per date, newest first; for a later date, `read_screen` the frame and add the new table at the top.
6. Call `get_board` and check every screen you published shows the new version.
7. Reply with one table, `screen | change | source`, then the items that were inferred and the items you did not do and why, and the board link.

## Failures

- `HTTP 401` or "No publish token is configured": run the [setup skill](../setup/SKILL.md).
- `HTTP 403`: the user needs edit access. Tell them to ask the board's owner to share the board with them as 편집 (edit).
- `read_screen` refuses because the local file differs: that file has edits that were never published. Ask the user whether to publish them first or drop them (`overwrite: true`).
- The screen the user named is not on the board: show the matching lines from `get_board` and ask which one they mean.
