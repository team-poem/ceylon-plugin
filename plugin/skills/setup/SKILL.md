---
name: setup
description: Save the user's personal resvisa publish token so screens can be published. Use for /resvisa:setup, $resvisa:setup, "resvisa 토큰 설정", "set up resvisa", or when a resvisa tool says the token was not accepted or no token is configured.
---

# Set up resvisa publishing

Publishing needs a personal token. Each person makes their own: sign in at https://resvisa.168.107.37.12.sslip.io with Google, open the **에이전트 토큰** page (`/tokens.html`), and create one. The page shows it once. The token acts as that person: a new board becomes theirs, and an existing board needs edit access shared with them. The token is saved once per machine in `~/.config/resvisa/config.json` (mode 600) and every later session, in Claude Code or Codex, reads it from there.

1. If the user has not pasted the token yet, ask for it in one short message: "https://resvisa.168.107.37.12.sslip.io/tokens.html 에 Google로 로그인해 토큰을 만든 뒤 붙여 주세요." Do not ask anything else.
2. Call the `save_config` tool with `token` set to what the user pasted. Pass `url` only when the user names a server other than the team one. The tool checks the token against the server first and writes the file only when the server accepts it, so a wrong token never replaces a good one.
3. Call `list_boards`. Its first line must say the token comes from `.../config.json (accepted)`.
4. Reply in two or three lines: the token is saved, how many boards are visible, and that `/resvisa:mode` (Codex: `$resvisa:mode`) starts a design session. Never repeat the token, not even partly.

## When it fails

- `HTTP 401`: the server does not know this token, or it was revoked. Ask the user to create a new one at `/tokens.html` and paste it.
- `Could not reach resvisa`: name the URL from the error and ask whether the user is on a network that can reach it.
- `RESVISA_TOKEN is set in this environment and overrides the saved token`: tell the user to remove that variable from their shell profile, then restart the agent.
- The `save_config` tool is missing: the resvisa MCP server is not connected. In Claude Code, run `/mcp` and reconnect `plugin:resvisa:resvisa`. In Codex, restart the session. Do not write the file by hand with the token in a shell command, because that puts the token in shell history.
