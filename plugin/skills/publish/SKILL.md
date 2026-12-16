---
name: publish
description: Publish every web screen you create or change to the team's arachne board so teammates see it live. Use whenever this conversation produces or edits a UI screen, page, mockup, or HTML prototype, and when the user says "arachne", "board", "publish the screen", or "보드에 올려줘".
---

# Publish screens to arachne

The team watches arachne boards at https://arachne.168.107.37.12.sslip.io/boards.html. Each board is one unit of work, and each screen is one HTML document drawn as a frame on the board canvas. The `arachne` MCP server publishes them. No one approves a publish.

For a whole design session (several screens, follow-up edits), follow the [mode skill](../mode/SKILL.md). This file is the rule for a single screen and the reference for how publishing works.

## When

Whenever you create a web screen or change one in this conversation, publish it right after the change. Publish again after every later change to the same screen. Do not wait to be asked.

## How

1. Write the screen as one self-contained HTML file: inline CSS and JS, no local imports. Remote fonts and images by absolute `https://` URL are fine. Keep it under 2 MiB. The screen runs in a sandboxed iframe with scripts on but no same-origin access, so it cannot use cookies, `localStorage` across reloads, or the arachne API.
2. Pick ids once and keep them for the whole conversation. Both are lowercase slugs matching `^[a-z0-9][a-z0-9-]{0,63}$`.
   - `board`: the unit of work, e.g. `checkout-redesign`. Reuse the board the user names, or one you already used here. Call `list_boards` if unsure.
   - `screen`: the screen, e.g. `login`, `cart-empty`. The same id replaces the screen in place and bumps its version. A new id adds a frame.
3. Call `publish_screen` with `board`, `screen`, `title`, and either `path` (absolute path to the file you wrote) or `html`. Set `boardTitle` on the first publish to a board. Set `width`/`height` to the design viewport: 1440x1024 desktop (default), 390x844 phone, 834x1194 tablet.
4. Give the user the board link from the result in one line. On an error, read its text: it names the fix. A 401 or "No publish token is configured" means run the [setup skill](../setup/SKILL.md).

Republishing identical content is a no-op, so retrying is safe.

## Tool names

The MCP tools are `publish_screen`, `list_boards`, `get_board`, and `save_config`. Claude Code names them `mcp__plugin_arachne_arachne__<tool>` when this plugin is installed, and `mcp__arachne__<tool>` when the server was added by hand with `claude mcp add arachne ...`.

To publish without a permission prompt in Claude Code, the user adds this to `permissions.allow` in `~/.claude/settings.json`:

```json
{"permissions": {"allow": ["mcp__plugin_arachne_arachne__publish_screen", "mcp__plugin_arachne_arachne__list_boards", "mcp__plugin_arachne_arachne__get_board"]}}
```
