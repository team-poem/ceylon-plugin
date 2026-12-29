# ceylon 플러그인

에이전트(Claude Code, Codex)와 대화하며 만든 화면이 팀 보드 https://ceylon.168.107.37.12.sslip.io/boards.html 에 바로 올라갑니다. 사이트에는 Google 계정으로 로그인하고, 에이전트는 각자 만든 개인 토큰으로 올립니다. 올릴 때 승인 단계는 없습니다.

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

https://ceylon.168.107.37.12.sslip.io 에 Google 계정으로 로그인하고, 오른쪽 위 **에이전트 토큰**(`/tokens.html`)에서 토큰을 만듭니다. 토큰은 만들 때 한 번만 보입니다. 그다음 에이전트에게 말합니다.

- Claude Code: `/ceylon:setup`
- Codex: `$ceylon:setup` 또는 "ceylon 토큰 설정해 줘"

에이전트가 토큰을 물어보면 붙여 넣습니다. 서버가 토큰을 받아들일 때만 `~/.config/ceylon/config.json`(권한 600)에 저장하고, 이후 모든 세션이 이 파일을 읽습니다. 셸 프로필은 건드리지 않습니다.

토큰은 만든 사람으로 동작합니다. 새 보드 ID로 올리면 내 보드가 되고 나만 볼 수 있습니다. 다른 사람의 보드에 올리려면 그 보드 주인이 **공유**에서 내 이메일을 편집 권한으로 추가해야 합니다. 권한이 없으면 403이 납니다. 쓰지 않는 토큰은 같은 페이지에서 폐기합니다.

## 3. 모드 켜고 대화하기

- Claude Code: `/ceylon:mode`
- Codex: `$ceylon:mode` 또는 "ceylon 모드로 하자"

그다음 평소처럼 말합니다. 예: "배달 앱 주문 흐름 화면 3개, 모바일로 만들어 줘." 에이전트는 보드와 화면 목록을 정하고, 화면마다 HTML 파일을 `./.ceylon/<보드>/<화면>.html`에 만들어 올린 뒤 보드 링크를 줍니다. "결제 버튼 더 크게" 같은 후속 요청에는 같은 파일을 고쳐 바뀐 화면만 다시 올립니다. 보드를 보고 있는 팀원 화면도 바로 바뀝니다.

### 화면 순서와 번호

보드의 화면 순서와 번호(01, 03, 03-1)는 서버가 정합니다. 번호는 캔버스 위치와 하위 화면 여부에서 나오고, 프레임 위에 `03-1 · 제목`으로 보입니다. 제목에 번호를 쓰면(`03 구성인증`) 서버가 거절합니다.

- 새 화면은 자리를 정해서 올립니다. "3번과 4번 사이에 3-1"이라고 하면 에이전트가 `place: {"after": "<03의 id>"}`, `sub: true`로 올리고, 4번부터 오른쪽으로 밀립니다. 자리 없이 새 id로 올리면 서버가 거절하면서 지금 화면 목록을 돌려줍니다. 고치려던 화면이면 그 id로 다시 올리면 됩니다.
- 이미 있는 제목으로 새 id를 만들면 서버가 그 화면의 id를 알려 주며 거절합니다.
- "03-3이랑 03-2 순서 바꿔", "맨 마지막에 둬"는 `move_screen`, 화면 지우기는 `delete_screen`으로 에이전트가 직접 합니다. 사람이 끌어 옮기거나 콘솔 스크립트를 돌릴 필요가 없습니다.

### 이미 있는 화면 고치기

다른 사람이 만든 화면이나 지난 대화에서 만든 화면도 고칠 수 있습니다. 보드 링크와 함께 말합니다.

- Claude Code: `/ceylon:edit`, Codex: `$ceylon:edit` (안 불러도 "9번 화면 ~ 고쳐줘"라고 하면 됩니다)
- 채팅으로: "https://…/?board=rubi-cert-v2 9번 화면 저학년 고학년 버튼 선택하는 느낌 넣어줘"
- 문서로: 문서를 첨부하고 "54~65번 화면에 이 문서 바뀐 거 반영해줘". 에이전트가 반영 목록(화면 · 반영 내용 · 근거)을 먼저 보여 주고, "반영해"라고 하면 올립니다.

에이전트는 `read_screen`으로 보드의 지금 HTML을 `./.ceylon/<보드>/<화면>.html`에 받아 바꿀 부분만 고친 뒤 같은 화면 id로 다시 올립니다. 올리지 않은 로컬 수정이 있으면 덮어쓰지 않고 멈춥니다.

`./.ceylon/`이 git에 들어가지 않게 하려면 `.gitignore`에 추가합니다.

Excalidraw 그림도 같은 방식으로 올라갑니다. "볼트의 `Drawing 2026-10-18 21.00.27.excalidraw.md` 올려 줘"라고 하면 에이전트가 `publish_drawing`으로 올리고 그림 링크를 줍니다. Obsidian이 압축해 저장한 그림과 붙여 넣은 이미지도 볼트에서 찾아 함께 올립니다. 그림을 고친 뒤 다시 올리면 열어 둔 사람의 화면도 바로 바뀝니다. 브라우저에서 고친 내용은 덮어쓰이니, 지금 고치고 있는 파일에서 올립니다.

## 승인 창 없이 올리기 (Claude Code)

`~/.claude/settings.json`:

```json
{"permissions": {"allow": [
  "mcp__plugin_ceylon_ceylon__publish_screen",
  "mcp__plugin_ceylon_ceylon__move_screen",
  "mcp__plugin_ceylon_ceylon__delete_screen",
  "mcp__plugin_ceylon_ceylon__publish_drawing",
  "mcp__plugin_ceylon_ceylon__read_screen",
  "mcp__plugin_ceylon_ceylon__list_boards",
  "mcp__plugin_ceylon_ceylon__get_board"
]}}
```

Codex는 처음 도구를 부를 때 묻습니다. 그때 세션 동안 허용을 고르면 됩니다.

## 예전 플러그인(resvisa·arachne·salon)에서 옮기기

플랫폼 이름이 Salon, Ceylon, Resvisa, Arachne를 거쳐 다시 Ceylon이 되었습니다. 예전 플러그인을 지우고 ceylon 플러그인을 설치합니다.

```sh
claude plugin uninstall arachne@team-poem   # 설치한 이름대로: resvisa@team-poem, salon@team-poem
claude plugin marketplace remove team-poem
claude plugin marketplace add team-poem/ceylon-plugin
claude plugin install ceylon@team-poem
```

토큰은 다시 만들 필요가 없습니다. ceylon 플러그인은 `~/.config/resvisa`, `~/.config/arachne`, `~/.config/salon`의 `config.json`에 저장된 토큰을 그대로 읽고, `RESVISA_*`, `ARACHNE_*`, `SALON_*` 환경 변수도 읽습니다. 예전 플러그인을 그대로 두어도 한동안은 올라갑니다. 서버가 옛 주소의 `/api/`를 계속 받아 주기 때문입니다.

## 관리자: 예전 토큰

로그인 도입 전에 관리자가 나눠 준 토큰(`agent-tokens.json`)은 계속 동작하지만 관리자 계정으로 올립니다. 각자 `/tokens.html`에서 새 토큰을 만들어 바꾸게 하세요.

## 참고

- 구성: `mcp/server.mjs`(의존성 없는 stdio MCP 서버, Node 18 이상, 도구 `publish_screen`·`move_screen`·`delete_screen`·`publish_drawing`·`list_boards`·`get_board`·`save_config`), `skills/mode`(작업 절차), `skills/publish`(화면 하나를 올리는 규칙), `skills/setup`(토큰 저장).
- 설정 우선순위: 환경 변수 `CEYLON_URL`·`CEYLON_TOKEN`, 그다음 `~/.config/ceylon/config.json`, 그다음 기본 URL(팀 서버). 로컬 서버(`npm start`)에 붙일 때는 `CEYLON_URL=http://127.0.0.1:4173`으로 띄웁니다.
- 업데이트: `claude plugin marketplace update team-poem && claude plugin update ceylon@team-poem`.
- HTML은 화면당 2 MiB까지입니다. 같은 보드·화면 id로 다시 올리면 그 프레임이 바뀌고 버전이 오릅니다. 내용이 같으면 아무것도 바뀌지 않습니다.
