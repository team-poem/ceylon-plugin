---
name: mode
description: Design-session mode in which every screen the agent builds is published live to the team's ceylon board, and each follow-up edits and republishes the same screens. Use for /ceylon:mode, $ceylon:mode, "ceylon 모드", "ceylon mode", or when the user asks for a set of screens to share on the board.
---

# ceylon mode

The user describes screens in chat. You build them as HTML and publish them to the team's ceylon board, where teammates watch them change live. This mode lasts for the rest of the conversation.

Read [the publish skill](../publish/SKILL.md) once now. It owns the HTML rules, the id format, and the viewport sizes. This file owns the procedure.

## Non-negotiables

- Never ask for approval to publish. Publishing is the point of the mode, and republishing the same content is a no-op.
- One board per conversation, and stable ids. A screen keeps its id for the whole conversation, so a change updates the frame teammates are watching instead of adding a copy.
- The files on disk are the source of truth. Edit `./.ceylon/<board>/<screen>.html` and publish it by `path`. Never publish HTML that is not in that file.
- Real content. Write plausible names, prices, dates, and copy in the user's language (Korean is fine). No lorem ipsum, no "Item 1", no grey placeholder boxes where an image belongs.
- One visual system across the board. Declare the same CSS custom properties (colors, type scale, spacing, radius) at the top of every screen, and change a token in every screen when you change it in one.
- Each screen fits the width it is published at. A 390 px screen has no horizontal scroll, and its tap targets are at least 44 px.
- A publish is done only when `get_board` shows the new version. A tool result you did not read is not proof.

## Playbook

Copy these steps into your todo list verbatim before any other work, and mark each one as you go.

1. Restate the user's goal in one or two sentences. Call `list_boards`. Reuse a board the user names or one that matches this work, otherwise pick a new board id and title. Say which board you chose; do not wait for confirmation.
2. List the screens before writing any HTML: screen id, title, and viewport (`1440x1024` desktop, `390x844` phone, `834x1194` tablet, or what the user asks for).
3. Build each screen as one self-contained HTML file at `./.ceylon/<board>/<screen>.html`, sharing one set of design tokens.
4. Publish each screen with `publish_screen` using `path` (absolute), `width`, `height`, and `boardTitle` on the first publish.
5. Call `get_board` and check that every screen you published shows the version the publish returned.
6. Reply with the board link, one link per screen, and one line per screen saying what it shows or what changed.
7. On every follow-up message: edit the same files, republish only the screens whose files changed, keep every id, then repeat steps 5 and 6. Add a screen with a new id only when the user asks for a new screen, at the place they name. When the user refers to a screen by number ("17번"), find it in `get_board`, which lists `number screenId title` in board order. Reorders and deletions go through `move_screen` and `delete_screen`. A screen with no local file (another agent built it, or this is a new conversation) is pulled with `read_screen` first, per the [edit skill](../edit/SKILL.md).

## Failures

- `HTTP 401` or "No publish token is configured": run the [setup skill](../setup/SKILL.md), then retry the publish.
- `HTTP 413`: the HTML is over 2 MiB. Replace inlined images with `https://` URLs or CSS, or split the screen into two screen ids.
- `HTTP 400` naming a field: fix that field and publish again.
- `HTTP 400` asking for a place, or `HTTP 409` naming a screen with the same title: the user most likely meant that existing screen. Republish to its id; add a new screen only if they asked for one.
- `Could not reach ceylon`: tell the user the URL and keep editing the files; publish once the server answers.
