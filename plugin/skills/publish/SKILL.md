---
name: publish
description: Publish every web screen and Excalidraw drawing you create or change to the team's ceylon board so teammates see it live. Use whenever this conversation produces or edits a UI screen, page, mockup, HTML prototype, or .excalidraw / .excalidraw.md drawing, and when the user says "ceylon", "board", "publish the screen", "보드에 올려줘", or "그림 올려줘".
---

# Publish screens to ceylon

The team watches ceylon boards at https://ceylon.168.107.37.12.sslip.io/boards.html. Each board is one unit of work, and each screen is one HTML document drawn as a frame on the board canvas. The `ceylon` MCP server publishes them. No one approves a publish.

For a whole design session (several screens, follow-up edits), follow the [mode skill](../mode/SKILL.md). This file is the rule for a single screen and the reference for how publishing works.

## When

Whenever you create a web screen or change one in this conversation, publish it right after the change. Publish again after every later change to the same screen. Do not wait to be asked.

## How

1. Write the screen as one self-contained HTML file: inline CSS and JS, no local imports. Remote fonts and images by absolute `https://` URL are fine. Keep it under 2 MiB. The screen runs in a sandboxed iframe with scripts on but no same-origin access, so it cannot use cookies, `localStorage` across reloads, or the ceylon API.
2. Pick ids once and keep them for the whole conversation. Both are lowercase slugs matching `^[a-z0-9][a-z0-9-]{0,63}$`.
   - `board`: the unit of work, e.g. `checkout-redesign`. Reuse the board the user names, or one you already used here. Call `list_boards` if unsure.
   - `screen`: the screen, e.g. `login`, `cart-empty`. The same id replaces the screen in place and bumps its version. A new id adds a frame.
   - Before a new id on a board that has screens, call `get_board`. If the user asked to change a screen that is there ("기존 화면에 수정"), its id is in that list: reuse it.
3. Call `publish_screen` with `board`, `screen`, `title`, and either `path` (absolute path to the file you wrote) or `html`. A new id also needs `place`: where the user said it goes ("3번 다음" is `{"after": <id of 03>}`), otherwise `{"at": "end"}`. Set `sub: true` when the user calls it a sub-screen like 3-1. The title carries no number; the board shows `03-1 · title` from the place. Set `boardTitle` on the first publish to a board. Set `width`/`height` to the design viewport: 1440x1024 desktop (default), 390x844 phone, 834x1194 tablet.
4. Give the user the board link from the result in one line. On an error, read its text: it names the fix. A 401 or "No publish token is configured" means run the [setup skill](../setup/SKILL.md).

Republishing identical content is a no-op, so retrying is safe.

## Excalidraw drawings

A drawing is its own item on ceylon, listed under 내 보드 with an Excalidraw badge, not a frame on a board. Publish a drawing file whenever you create or change one, the same way as a screen.

1. Pick a `drawing` id once and keep it, a slug like the others, e.g. `petra-brainstorm`.
2. Call `publish_drawing` with `drawing` and `path`, the absolute path of a `.excalidraw`, `.excalidraw.json`, or Obsidian `.excalidraw.md` file. `title` is optional and defaults to the file name. Obsidian's compressed drawings and pasted images (`[[Pasted Image ….png]]`) are read from the drawing's vault, so pass only the drawing file.
3. Give the user the drawing link from the result. Anyone with the drawing open sees the new version without reloading. The result names images it could not find and elements ceylon cannot show, such as embeds; tell the user about them.

A publish replaces the drawing with the file's contents, including edits someone made in the browser since. Publish from the file the user is editing, not from an old copy.

## Tool names

The MCP tools are `publish_screen`, `move_screen`, `delete_screen`, `publish_drawing`, `read_screen`, `list_boards`, `get_board`, and `save_config`. To change a screen that is already on a board, follow the [edit skill](../edit/SKILL.md): `read_screen` pulls its live HTML into a local file first. Reorders ("순서 바꿔", "맨 마지막에") are `move_screen`; never ask a person to drag a frame. Claude Code names them `mcp__plugin_ceylon_ceylon__<tool>` when this plugin is installed, and `mcp__ceylon__<tool>` when the server was added by hand with `claude mcp add ceylon ...`.

To publish without a permission prompt in Claude Code, the user adds this to `permissions.allow` in `~/.claude/settings.json`:

```json
{"permissions": {"allow": ["mcp__plugin_ceylon_ceylon__publish_screen", "mcp__plugin_ceylon_ceylon__move_screen", "mcp__plugin_ceylon_ceylon__delete_screen", "mcp__plugin_ceylon_ceylon__publish_drawing", "mcp__plugin_ceylon_ceylon__read_screen", "mcp__plugin_ceylon_ceylon__list_boards", "mcp__plugin_ceylon_ceylon__get_board"]}}
```
