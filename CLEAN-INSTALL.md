# MGWP 설치 도움말

처음이라면 [설치와 첫 대화](README.md)를 먼저 따라 하세요. 기존 사용자는 [업데이트](README.md#이전-버전에서-업데이트) 또는 [기존 설치 초기화](#기존-설치-초기화)를 참고하세요.

## 1. 준비 사항

`MGWP-Install.cmd`는 PC에 필요한 프로그램이 있는지 확인하고 설치를 제안합니다. 설치 파일을 받으려면 인터넷이 필요합니다. Windows의 권한 요청이나 약관은 직접 검토하세요. **Node.js가 24보다 낮으면 시스템의 Node.js 버전이 바뀔 수 있습니다.** 버전 관리 도구를 쓴다면 24 이상을 먼저 선택하세요.

- WinGet 명령이 없으면 [Windows 앱 설치 관리자](https://apps.microsoft.com/detail/9nblggh4nns1)를 설치 또는 업데이트하고 새 창에서 다시 시도하세요.
- [준비물](README.md#준비물)의 공식 링크에서 직접 설치할 수 있습니다. [자동 설치 범위](GUIDE.md#자동-설치-범위)에서 지원 버전을 확인하세요.

## 로그인 문제 해결

**기존 전용 Chrome을 종료하고 다시 열까요?**라는 문구가 나타나면 전용 창에서 진행 중인 작업을 저장하세요. **Y**를 누르면 해당 Chrome을 정상 종료하고 로그인 단계를 자동으로 다시 시작합니다. **N**을 누르면 종료하지 않고 직접 닫을 때까지 기다립니다. **S**를 누르면 로그인을 보류합니다. 포트와 전용 프로필, Chrome 실행 파일을 확인할 수 없으면 종료를 요청하지 않습니다.

설치 창에서 Gemini 모델과 추론 메뉴를 읽습니다. 모델 탐색에는 터널이 필요 없습니다. 로그인이나 탐색에 실패하면 **Enter**로 이 단계만 다시 시도하세요. 백그라운드 Chrome에서 로그인이 풀렸다면 진행 중인 작업을 마치고 **L**로 전용 창을 다시 열 수 있습니다.

## Tailscale Funnel 수동 설정

**자동 확인이 안 될 때만** PowerShell에서 아래 절차로 확인하세요. Tailscale 설치 경로가 다르면 `$ts`를 조정하세요.

```powershell
$ts = "$env:ProgramFiles\Tailscale\tailscale.exe"
& $ts funnel status
```

루트 경로 `/`가 이미 `http://127.0.0.1:3316`을 가리키면 다음 명령을 건너뛰세요. 다른 서비스가 사용 중이면 덮어쓰지 마세요. 비어 있으면 아래 명령을 실행하고 처음 표시되는 승인 링크를 따르세요.

```powershell
& $ts funnel --bg 3316
```

설치 창으로 돌아와 **Enter**로 Funnel 주소를 자동 확인하세요. 자동 확인이 안 되면 `https://기기이름.네트워크이름.ts.net` 형태의 실제 주소를 입력하세요.

[Funnel CLI 안내](https://tailscale.com/docs/reference/tailscale-cli/funnel)에 따르면 `--bg` 공유는 재부팅 후에도 유지됩니다. 사용을 마치고 공개를 중단하려면 [초기화 안내](#기존-설치-초기화)의 종료 명령을 사용하세요.

[Gemini 등록으로 돌아가기](README.md#gemini에-mcp-등록하기)

## 모델 목록 확인

[모델 선택과 목록 새로고침](GUIDE.md#모델-선택)을 참고하세요.

## 전용 Chrome 실행 방식

MGWP 설치 폴더에서 PowerShell을 열고 `node chrome-control.mjs status`를 실행하세요. `headless`에서 오류가 반복된다면 진행 중인 작업과 승인 요청을 마친 뒤 아래 명령을 실행하세요. 전용 Chrome이 종료되고 다음 자동 실행부터 일반 창이 최소화된 상태로 열립니다.

```powershell
[Environment]::SetEnvironmentVariable('MGWP_CHROME_MODE', 'standby', 'User')
node chrome-control.mjs stop
```

트레이에서 Paseo를 완전히 종료한 뒤 다시 시작하세요. **MGWP-Install.cmd → M → 2**로 전용 Chrome을 열어 로그인 상태를 확인하고 [첫 대화](README.md#첫-대화로-확인하기)로 테스트하세요. 기본값으로 되돌리려면 위 첫 명령의 `'standby'`를 `$null`로 바꾸고 전용 창과 Paseo를 다시 시작하세요.

## 기존 설치 초기화

아래 절차는 로그인과 설정을 초기화할 때만 사용하세요. 기존 설정을 유지하려면 [업데이트 안내](README.md#이전-버전에서-업데이트)를 따르세요.

진행 중인 MGWP 작업을 마치세요. 이 절차는 MGWP의 전용 로그인, 승인, 모델 캐시, 로컬 작업 이력과 MCP 키를 백업하고 새로 시작합니다. **일반 Chrome, 다른 Paseo 에이전트, 프로젝트, Google 계정의 대화 기록은 그대로 둡니다.** Paseo에 저장한 모델 표시 설정도 남을 수 있습니다.

1. [Gemini 연결된 앱](https://gemini.google.com/apps)에서 이전 MGWP 연결을 해제하세요. [Google 계정 연결 관리](https://myaccount.google.com/connections)에서도 해당 앱의 연결을 삭제할 수 있습니다. [Google 안내](https://developers.google.com/connected-apps/mcp/dev-mode/usage)
2. 기존 ngrok 전용 창은 Ctrl+C로 종료하세요. Tailscale을 사용했다면 아래에서 상태를 먼저 확인하세요. MGWP용으로 `--bg 3316`을 사용한 경우에만 두 번째 명령으로 해당 공유를 끕니다. 다른 공유는 그대로 두세요.

```powershell
$ts = "$env:ProgramFiles\Tailscale\tailscale.exe"
& $ts funnel status
```

```powershell
& $ts funnel --bg 3316 off
```

3. MGWP 전용 Chrome 창을 닫으세요. 창 없이 실행 중이면 기존 설치본의 **`chrome-control.mjs`가 있는 폴더**에서 PowerShell을 열고 다음 명령을 실행하세요.

```powershell
node .\chrome-control.mjs stop
```

4. Paseo를 실행한 상태에서 아래 명령으로 기존 플러그인 등록을 해제하세요. 기본 설치 경로 기준입니다. 완료 후 트레이 아이콘에서도 Paseo를 종료하세요.

```powershell
& "$env:LOCALAPPDATA\Programs\Paseo\resources\bin\paseo.cmd" plugin remove paseo-mgwp
```

5. 새 PowerShell에서 아래 코드를 실행하세요. 기본 폴더에 날짜를 붙여 백업합니다. `MGWP_DATA_DIR` 또는 `MGWP_CHROME_PROFILE`을 따로 지정한 경우 [환경별 설정](GUIDE.md#환경별-설정)에서 실제 전용 경로부터 확인하세요.

```powershell
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
foreach ($name in @('paseo-mgwp','mgwp-chrome-profile')) {
    $path = Join-Path $env:LOCALAPPDATA $name
    if (Test-Path -LiteralPath $path -PathType Container) {
        Rename-Item -LiteralPath $path -NewName "$name.bak-$stamp" -ErrorAction Stop
    }
}
```

백업에 로그인 정보와 기존 MCP 키가 들어 있습니다. 외부에 공유하지 마세요. 폴더가 사용 중이면 전용 Chrome과 Paseo가 완전히 종료됐는지 확인한 뒤 계속하세요. 복구하려면 두 프로그램을 종료하고 새 폴더를 별도 이름으로 옮긴 다음 백업 폴더의 원래 이름을 복원하세요.
