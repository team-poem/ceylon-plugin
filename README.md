# ceylon 플러그인

에이전트(Claude Code, Codex)와 대화하며 만든 화면이 팀 보드 https://ceylon.168.107.37.12.sslip.io/boards.html 에 바로 올라갑니다. 보드는 누구나 볼 수 있고, 올리려면 개인 토큰이 필요합니다. 올릴 때 승인 단계는 없습니다.

## 1. 설치

Claude Code:

```sh
claude plugin marketplace add team-poem/ceylon-plugin
claude plugin install ceylon@team-poem
```

Claude Code 대화창 안에서는 `/plugin marketplace add team-poem/ceylon-plugin`, `/plugin install ceylon@team-poem`으로 같은 일을 합니다. 설치 후 Claude Code를 다시 시작합니다.

Codex:

```sh
codex plugin marketplace add team-poem/ceylon-plugin
codex plugin add ceylon@team-poem
```

같은 저장소 하나로 두 도구 모두 설치됩니다. Codex는 `plugin/.codex-plugin/plugin.json`을, Claude Code는 `plugin/.claude-plugin/plugin.json`을 읽습니다.

## 2. 토큰 설정 (한 번만)

관리자에게 개인 토큰을 받은 뒤 에이전트에게 말합니다.

- Claude Code: `/ceylon:setup`
- Codex: `$ceylon:setup` 또는 "ceylon 토큰 설정해 줘"

에이전트가 토큰을 물어보면 붙여 넣습니다. 서버가 토큰을 받아들일 때만 `~/.config/ceylon/config.json`(권한 600)에 저장하고, 이후 모든 세션이 이 파일을 읽습니다. 셸 프로필은 건드리지 않습니다.

## 3. 모드 켜고 대화하기

- Claude Code: `/ceylon:mode`
- Codex: `$ceylon:mode` 또는 "ceylon 모드로 하자"

그다음 평소처럼 말합니다. 예: "배달 앱 주문 흐름 화면 3개, 모바일로 만들어 줘." 에이전트는 보드와 화면 목록을 정하고, 화면마다 HTML 파일을 `./.ceylon/<보드>/<화면>.html`에 만들어 올린 뒤 보드 링크를 줍니다. "결제 버튼 더 크게" 같은 후속 요청에는 같은 파일을 고쳐 바뀐 화면만 다시 올립니다. 보드를 보고 있는 팀원 화면도 바로 바뀝니다.

`./.ceylon/`이 git에 들어가지 않게 하려면 `.gitignore`에 추가합니다.

## 승인 창 없이 올리기 (Claude Code)

`~/.claude/settings.json`:

```json
{"permissions": {"allow": [
  "mcp__plugin_ceylon_ceylon__publish_screen",
  "mcp__plugin_ceylon_ceylon__list_boards",
  "mcp__plugin_ceylon_ceylon__get_board"
]}}
```

Codex는 처음 도구를 부를 때 묻습니다. 그때 세션 동안 허용을 고르면 됩니다.

## 관리자: 토큰 발급

사람마다 토큰을 하나 만들고, 서버에는 해시만 둡니다.

```sh
TOKEN=$(openssl rand -hex 32)
printf %s "$TOKEN" | shasum -a 256   # 이 해시를 서버 agent-tokens.json에 추가
```

```json
{"tokens": [{"name": "kangmin", "sha256": "<위 해시>"}]}
```

`name`은 화면 작성자로 보입니다. 서버를 다시 띄우면 반영됩니다. 토큰 원문은 본인에게만 전달합니다.

## 참고

- 구성: `mcp/server.mjs`(의존성 없는 stdio MCP 서버, Node 18 이상, 도구 `publish_screen`·`list_boards`·`get_board`·`save_config`), `skills/mode`(작업 절차), `skills/publish`(화면 하나를 올리는 규칙), `skills/setup`(토큰 저장).
- 설정 우선순위: 환경 변수 `CEYLON_URL`·`CEYLON_TOKEN`, 그다음 `~/.config/ceylon/config.json`, 그다음 기본 URL(팀 서버). 로컬 서버(`npm start`)에 붙일 때는 `CEYLON_URL=http://127.0.0.1:4173`으로 띄웁니다.
- 업데이트: `claude plugin marketplace update team-poem && claude plugin update ceylon@team-poem`.
- HTML은 화면당 2 MiB까지입니다. 같은 보드·화면 id로 다시 올리면 그 프레임이 바뀌고 버전이 오릅니다. 내용이 같으면 아무것도 바뀌지 않습니다.
