# MGWP 0.1.0 — Make Gemini Work in Paseo

**한국어** · [English](README.en.md)

[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

MGWP는 Windows용 Paseo에서 Gemini 웹과 MCP를 연결해 프로젝트 파일을 읽고 검색·수정하며, 승인된 명령과 하위 에이전트 호출까지 처리하는 플러그인입니다.

[주요 기능](#주요-기능) · [주요 명령어](#주요-명령어) · [처음 설치](#mgwp-처음-설치하기) · [MCP 설정](#gemini-mcp-사용-전-준비) · [첫 대화 확인](#첫-대화로-확인하기) · [문제 해결](#설치가-막혔을-때) · [사용 설명서](GUIDE.md)

## 주요 기능

- **프로젝트 파일 도구(MCP):** 로컬 MCP 서버(기본 포트 `3316`)가 자동 실행되어 `list_project`, `read_file`, `search_project`, `create_file`, `edit_file` 5개 도구를 제공합니다.
- **파일 수정·명령 실행:** 파일 변경(**적용**)과 Windows PowerShell 명령(**실행**, 제한 시간 120초)은 매번 Paseo 승인 카드를 거쳐 안전하게 실행됩니다. 서로 다른 파일 변경은 최대 **10개**(64 KiB 이내)까지 한 번에 일괄 승인할 수 있습니다.
- **하위 에이전트 호출 및 정책 제어:** `!mgwp team` 등으로 다른 Paseo 프로필에 작업을 위임하고 인수인계(`handoff` / `takeover`)할 수 있습니다. 권한 모드(**승인 후 위임**, **자동 위임**, **읽기 전용**)와 Gemini 대화 방식(**대화 이어가기**, **항상 새 대화**, **대화 공유**), 진행 중 추가 지시(Steering), 이미지 첨부를 지원합니다.
- **사용량 조회 및 명령어 자동완성:** Paseo 사용량 메뉴에서 MGWP의 5시간(`5h`)·주간(`wk`) 한도를 고정할 수 있으며(5분 캐시), `/mgwp-usage`로 계정 사용량과 세션 입력 추정치를 함께 확인합니다. 기존 대화에서는 모델 선택에서 MGWP를 먼저 선택한 뒤 `/mgwp`를 입력하면 명령 목록이 표시되며(`/mgwp-sta` + Tab → `/mgwp-status`), Paseo에서 MGWP 클라이언트 플러그인 실행을 허용하면 `/mgwp` 또는 `!mgwp` 입력 시 입력창 아래에 명령 선택 메뉴가 나타납니다(입력만 완성, 전송은 직접 실행).
- **대화형 설치·관리(`MGWP-Install.cmd`):** Node.js 24+, Chrome, Paseo Desktop 0.21.1+, Tailscale/ngrok 설정과 전용 Chrome 로그인, 프로젝트 접근 권한 관리를 단계별로 안내합니다.
- **MCP 자동 복구 및 진단:** 로컬 도구 상태 확인 후 안전한 조건에서 1회 자동 재시도를 지원하며, 로컬 진단 명령으로 Chrome·MCP 상태를 점검할 수 있습니다.

## 주요 명령어

`/mgwp-<명령>`과 `!mgwp <명령>`은 동일하게 동작합니다(예: `/mgwp-status` = `!mgwp status`). 제공자를 전환한 기존 대화에서도 일반 텍스트로 전달된 `/mgwp-*` 명령을 인식합니다.

| 분류 | 명령어 | 설명 |
| --- | --- | --- |
| **상태·진단** | `usage`, `status`, `models`, `mcp`, `doctor [web]` | 구독 한도·세션 입력량, Chrome·탭 상태, 모델 새로고침, MCP 서버 확인, 연결 진단 |
| **팀·위임** | `team <요청>`, `agents`, `followup <ID> <요청>`, `revoke` | 하위 에이전트 위임, 작업 상태 확인, 후속 지시, 자동 위임 허용 해제 |
| **인수인계** | `handoff`, `takeover [지시]` | 다른 작업의 인수인계 자료 확인 및 승인 후 Gemini 전달 |
| **대화·정리** | `last`, `chats`, `find <검색어>`, `pin <번호>`, `clean`, `retry` | 저장된 답변·대화 조회/검색/재연결, 유휴 탭 정리, 실패한 요청 재시도 |

## 빠른 시작 순서

1. [MGWP 처음 설치하기](#mgwp-처음-설치하기)에서 ZIP을 풀고 `MGWP-Install.cmd`로 플러그인 등록과 Gemini 로그인을 마칩니다.
2. [Gemini MCP 사용 전 준비](#gemini-mcp-사용-전-준비)에서 Tailscale Funnel 또는 ngrok으로 공개 HTTPS 주소를 만들고 [Gemini에 MCP 등록하기](#gemini에-mcp-등록하기)를 완료합니다.
3. [첫 대화로 확인하기](#첫-대화로-확인하기)에서 `hello.txt` 읽기 테스트로 연결을 검증합니다.

## MGWP 처음 설치하기

### 준비물

- 인터넷에 연결된 Windows PC, [Gemini 웹](https://gemini.google.com/)에 로그인할 수 있는 Google 계정, `mgwp-0.1.0.zip`
- [Node.js](https://nodejs.org/) 24 이상, [Chrome](https://www.google.com/chrome/), [Paseo Desktop](https://paseo.sh/) 0.21.1 이상은 설치 중에 받을 수 있습니다.

### 1. 압축 풀기

1. 파일 탐색기에서 `mgwp-0.1.0.zip`을 원하는 경로에 두고 **압축 풀기**를 선택하세요.
2. 압축을 푼 `mgwp` 폴더에서 **`MGWP-Install.cmd`**를 두 번 클릭하세요. 설치 후 이 폴더를 옮기거나 삭제하지 마세요. 

### 2. Paseo에 등록하기

설치 창에 나온 항목만 따라 하세요.

| 화면 | 할 일 |
| --- | --- |
| **Node.js 24 이상이 필요합니다** | 자동 설치에 동의하면 **Y**를 누르세요. 기존 Node.js 버전이 바뀔 수 있습니다. |
| **필요한 프로그램 설치** | 목록을 확인하고 **Y** 입력 후 **Enter**를 누르세요. 별도의 Paseo 설치 창이 열리면 설치를 마치세요. |
| **Paseo 플러그인 설치** | 시작 메뉴에서 **Paseo**를 열고 **Settings → Plugins → Enable plugins**를 켜세요. Paseo를 열어 둔 채 설치 창으로 돌아와 폴더 경로를 확인하고 **Y**를 누르세요. |

### 3. Gemini에 로그인하기

1. **Gemini 로그인** 단계에서 새로 열린 전용 Chrome에 Google 계정 하나로 로그인하세요.
2. Gemini 입력창과 모델 메뉴가 보이면 **Chrome은 열어 둔 채 설치 창에서 Enter**를 누르세요.
3. [터널 설치와 연결](#터널-설치와-연결)을 마치고 Gemini에 MGWP를 등록한 뒤 [첫 대화](#첫-대화로-확인하기)로 연결을 확인하세요.

## Gemini MCP 사용 전 준비

MCP 연결에는 Gemini 개발자 모드를 사용할 수 있는 계정과 공개 HTTPS 주소가 필요합니다. [Tailscale Funnel](#tailscale-funnel-설치하기) 또는 [ngrok](#ngrok-설치하기) 중 하나로 주소를 만든 뒤 [Gemini에 등록](#gemini에-mcp-등록하기)하세요.

- **처음 설치하는 경우:** Gemini 로그인 후 설치 창의 **MCP 연결** 화면에서 계속하세요.
- **이미 설치한 경우:** **MGWP-Install.cmd → M → 4**로 MCP 연결 화면을 여세요.

## 터널 설치와 연결

**MCP 연결** 화면에서 아래 두 방법 중 하나를 선택하세요. 프로그램이 없으면 **Y**를 눌러 설치할 수 있으며, WinGet을 사용할 수 없다면 아래 공식 링크에서 직접 설치하세요.

> **주의**
> - **Gemini 등록을 마칠 때까지 설치 창을 열어 두세요.** 기존 서버가 없을 때는 이 창이 임시 MCP 서버를 실행합니다.
> - 기본 포트는 `3316`입니다. 포트를 바꿨다면 아래 명령에도 같은 번호를 사용하세요.
> - **Chrome 제어 포트 `9222`는 절대 외부에 공개하지 마세요.**

### Tailscale Funnel 설치하기

1. **MCP 연결** 화면에서 **1 또는 Enter**를 선택하세요.
   - 수동 설치: [Windows용 Tailscale](https://tailscale.com/download/windows)을 다운로드해 실행하거나 PowerShell에서 아래 명령을 실행하세요.

```powershell
winget install --id Tailscale.Tailscale --exact
```

2. Tailscale에 로그인하고 [Funnel 사용 조건](https://tailscale.com/docs/features/tailscale-funnel)을 확인하세요.
3. 기존 Funnel 설정에 따라 진행하세요.
   - `http://127.0.0.1:3316`을 가리키는 기존 Funnel 설정이 있으면 주소를 확인하고 **Enter**를 누르세요.
   - Funnel 설정이 비어 있으면 인터넷 공개에 동의할 때만 **Y**를 누르고 표시되는 승인 링크를 여세요.
   - 다른 서비스의 공유 설정은 덮어쓰지 마세요.
4. 주소가 나오지 않으면 [Funnel 수동 설정](CLEAN-INSTALL.md#tailscale-funnel-수동-설정)을 확인하세요.

### ngrok 설치하기

1. **MCP 연결** 화면에서 **2**를 선택하세요.
   - 수동 설치: [Windows용 ngrok](https://ngrok.com/download)을 설치하거나 PowerShell에서 아래 명령을 실행한 뒤 새 PowerShell 창을 여세요.

```powershell
winget install --id Ngrok.Ngrok --exact
```

2. 처음 사용하는 경우 [ngrok 계정의 토큰](https://dashboard.ngrok.com/get-started/your-authtoken)을 등록하세요. 아래 `YOUR_AUTHTOKEN`을 본인 토큰으로 바꾸며, 토큰은 외부에 공유하지 마세요.

```powershell
ngrok config add-authtoken YOUR_AUTHTOKEN
```

3. 같은 PowerShell 창에서 [ngrok HTTP 터널](https://ngrok.com/docs/gateway/agent/cli)을 실행한 뒤 창을 열어 두세요.

```powershell
ngrok http http://127.0.0.1:3316 --inspect=false
```

4. 설치 창으로 돌아와 `Forwarding`에 표시된 HTTPS 주소만 붙여 넣으세요. 터널을 끄려면 ngrok 창에서 **Ctrl+C**를 누르세요.

## Gemini에 MCP 등록하기

1. 전용 Chrome에서 같은 Google 계정으로 [Gemini 개발자 모드](https://gemini.google.com/devmode)를 열고 **+ Create new**를 선택하세요.
2. 설치 창의 **전체 HTTPS 주소**를 **MCP Server URL**에 붙여 넣고 **Next**를 누르세요. 도메인 뒤의 `/mcp/…`까지 필요합니다. **비밀 키가 포함되므로 채팅, 스크린샷, 저장소에 공유하지 마세요.**
3. 권한과 데이터 공유 범위를 확인하고 동의하면 **Connect**를 누르세요. 이름을 `MGWP`로 입력하고 **Available actions**에 `read_file` 등이 표시되면 **Connect**로 저장하세요. [Google 공식 안내](https://developers.google.com/connected-apps/mcp/dev-mode/usage)
4. 설치 창에서 **Enter**를 누르고 완료 화면을 확인한 뒤 설치 창을 닫으세요. ngrok을 사용한다면 해당 창은 계속 열어 두세요. [첫 대화로 연결을 확인하세요](#첫-대화로-확인하기).

## 첫 대화로 확인하기

### 1. 읽기 테스트

Paseo에서 비밀 정보가 없는 테스트 폴더를 열고 내용이 짧은 `hello.txt`를 만드세요. MGWP 새 대화에서 다음과 같이 요청하세요.

> MGWP 도구로 hello.txt를 읽고 첫 줄을 알려 줘.

- 폴더 경로와 요청 내용을 확인하고 승인하세요. Gemini의 **Allow**는 해당 호출을 허용하고 **Deny**는 거절합니다.
- 답변을 실제 `hello.txt` 첫 줄과 비교하세요. 설치 창의 등록 완료 표시는 사용자가 Enter를 눌렀다는 뜻입니다.

### 2. 파일 수정과 승인 규칙

- **권한 모드:** 파일을 수정하려면 **승인 후 위임**으로 바꾸세요.
- **실행 승인:** 파일 변경은 **적용**, PowerShell 명령은 **실행**을 눌러야 진행됩니다. 원하지 않으면 **거절**하세요.
- **MCP 일괄 승인:** 120밀리초 안에 연달아 도착한 서로 다른 파일의 변경 요청을 카드당 최대 **10개**까지 묶습니다. JSON으로 인코딩한 묶음이 **64 KiB**를 넘으면 카드를 나눕니다.
- **MCP 호출 한도:** Gemini 웹 요청 한 번에 조회와 변경을 합쳐 최대 **64회**까지 호출할 수 있습니다.
- **승인 제한 시간:** Paseo 승인 카드가 표시되면 최대 **45초** 안에 응답하세요. 서버가 요청을 받은 시점부터 대기와 저장을 포함해 총 **55초**가 지나면 요청이 만료되므로, 대기가 길면 실제 승인 가능 시간이 짧아집니다.

### 3. MCP 자동 복구 동작

Paseo가 플러그인을 불러오면 로컬 MCP 서버가 자동으로 시작됩니다. Gemini가 파일 도구를 사용할 수 없다고 답하면 MGWP는 로컬 서버에 도구 5개가 있는지 확인합니다.

- **호출 기록이 없는 경우:** 도구 5개가 모두 확인되면 새 Gemini 대화에서 MCP로 한 번만 다시 요청합니다.
- **파일 변경을 요청했으나 조회만 성공한 경우:** 조회 횟수와 변경 요청이 도착하지 않았다는 사실을 표시합니다. 파일을 자동으로 수정하거나 요청을 다시 보내지 않습니다.

> **자동 복구 예외:** 승인 창이 열렸거나 변경을 시도했거나 첨부 파일이 있는 경우에는 자동으로 재전송하지 않습니다. 또한 로컬 확인만으로 Gemini에서 터널을 통해 접속할 수 있는지는 알 수 없습니다.

### 4. 응답이 멈췄을 때 로그 확인

응답이 멈추면 PowerShell에서 아래 명령으로 로그를 확인하세요. 같은 요청은 같은 **8자리 식별자**로 표시됩니다.

```powershell
& "$env:LOCALAPPDATA\Programs\Paseo\resources\bin\paseo.cmd" plugin logs paseo-mgwp
```

| 로그 항목 | 의미 |
| --- | --- |
| `reply.details` | 승인 내용 확인 중 |
| `reply.connecting` | Gemini가 연결 중 |
| `mcp.read.received` / `mcp.read.ok` | 서버가 읽기 요청을 받아 처리 완료 |
| `reply.complete` | MGWP가 답변 수집 완료 |

> 파일 변경 요청을 다시 보내기 전에는 먼저 실제 파일 상태를 확인하세요.

## 설치가 막혔을 때

| 증상 | 해결 방법 |
| --- | --- |
| 설치 파일 누락 | ZIP 전체를 빈 폴더에 다시 푸세요. |
| 자동 설치 오류 | [수동 설치 안내](CLEAN-INSTALL.md#1-준비-사항)를 따라 설치한 뒤 `MGWP-Install.cmd`를 다시 여세요. |
| 등록 실패 | Paseo 실행 상태와 **Enable plugins**를 확인하고 설치 창에서 **R**을 누르세요. |
| 등록 후 목록에 없음 | **Settings → Plugins**에서 **MGWP**도 켜고 새 대화를 여세요. |
| 모델 확인 실패 또는 **남은 설정** 표시 | 로그인 후 **Enter**로 재시도하세요. 설치 창을 닫았다면 [전용 Chrome](GUIDE.md#모델-선택)을 `MGWP-Install.cmd` → **M → 2**로 열어 로그인한 뒤 Paseo에서 `!mgwp models`를 보내세요. |
| Gemini 비정상 응답이 반복됨 | 먼저 파일이 변경됐는지 확인하세요. 창 없는 모드에서만 반복된다면 [전용 Chrome 실행 방식](CLEAN-INSTALL.md#전용-chrome-실행-방식)을 바꿔 보세요. |
| MCP 호출 시 HTTP 502 | Paseo의 MGWP 대화에서 `!mgwp mcp`로 로컬 서버를 시작하세요. 터널이 같은 포트를 가리키는지 확인하고 주소나 키가 바뀌었다면 다시 등록하세요. |

> **팁:** 입력창 준비에 최대 60초가 걸릴 수 있습니다. 재전송 전에 `!mgwp status`로 Chrome 상태를, `!mgwp usage`로 입력량 추정치를 확인하세요.

---

[사용 설명서](GUIDE.md) · [설치 도움말](CLEAN-INSTALL.md)

## 라이선스

MGWP는 [MIT 라이선스](LICENSE)로 배포됩니다.

Copyright © 2026 deepseekee
