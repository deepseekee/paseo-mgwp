@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title MGWP
set "MGWP_ROOT=%~dp0mgwp"
if exist "%~dp0setup-ui.mjs" set "MGWP_ROOT=%~dp0."
for %%F in (package.json paseo-plugin.json index.server.ts setup-ui.mjs setup-deps.mjs setup-wizard.mjs setup-chrome.mjs chrome-control.mjs access.mjs mcp-setup.mjs update.mjs server\provider.mjs server\config.mjs server\launcher.mjs server\mcp-config.mjs) do if not exist "%MGWP_ROOT%\%%F" goto incomplete
call :findNode
if errorlevel 1 goto nodeSetup

:start
set "PASEO_HOST="
call :locate
node.exe "%MGWP_ROOT%\setup-deps.mjs" install
if "%errorlevel%"=="2" goto manage
if "%errorlevel%"=="3" exit /b 0
if errorlevel 1 goto bad
call :locate

:install
cls
node.exe "%MGWP_ROOT%\setup-ui.mjs" install
if "%errorlevel%"=="2" goto existing
if errorlevel 1 goto bad
choice /C YMN /N /M "    > "
if "%errorlevel%"=="2" goto manage
if not "%errorlevel%"=="1" exit /b 0
cls
node.exe "%MGWP_ROOT%\setup-ui.mjs" register
if "%errorlevel%"=="2" goto existing
if not errorlevel 1 goto registered
choice /C RN /N /M "    > "
if "%errorlevel%"=="1" goto install
exit /b 1

:existing
choice /C MN /N /M "    > "
if "%errorlevel%"=="1" goto manage
exit /b 0

:registered
cls
node.exe "%MGWP_ROOT%\setup-wizard.mjs"
goto finish

:manage
cls
node.exe "%MGWP_ROOT%\setup-ui.mjs" manage
if errorlevel 1 goto bad
choice /C 1234B0 /N /M "    > "
if "%errorlevel%"=="1" goto update
if "%errorlevel%"=="2" goto chrome
if "%errorlevel%"=="3" goto access
if "%errorlevel%"=="4" goto mcp
if "%errorlevel%"=="5" goto start
exit /b 0

:update
node.exe "%MGWP_ROOT%\setup-ui.mjs" update
if errorlevel 1 goto bad
choice /C YN /N /M "    > "
if not "%errorlevel%"=="1" goto manage
tasklist /FI "IMAGENAME eq Paseo.exe" /NH | findstr /I /L "Paseo.exe" >nul
if not errorlevel 1 (
  echo    작업 표시줄의 트레이에서 Paseo를 종료한 뒤 다시 시도하세요.
  goto bad
)
node.exe "%MGWP_ROOT%\update.mjs"
goto finish

:chrome
node.exe "%MGWP_ROOT%\chrome-control.mjs" show
goto finish
:access
node.exe "%MGWP_ROOT%\access.mjs"
goto finish
:mcp
node.exe "%MGWP_ROOT%\mcp-setup.mjs"
goto finish

:finish
if errorlevel 1 goto bad
echo.
echo    아무 키나 누르면 창이 닫힙니다.
pause >nul
exit /b 0
:incomplete
echo    설치 파일이 부족합니다. ZIP 전체를 새 폴더에 풀고 MGWP-Install.cmd를 실행하세요.
:bad
pause
exit /b 1

:locate
set "CLI=%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd"
if not exist "%CLI%" set "CLI=%ProgramFiles%\Paseo\resources\bin\paseo.cmd"
if not exist "%CLI%" for %%F in (paseo.cmd) do set "CLI=%%~$PATH:F"
if defined MGWP_PASEO_CLI set "CLI=%MGWP_PASEO_CLI%"
if not exist "%CLI%" set "CLI="
exit /b 0

:nodeSetup
echo.
echo    MGWP를 실행하려면 Node.js 24 이상이 필요합니다.
set "MGWP_WINGET="
for %%W in (winget.exe) do set "MGWP_WINGET=%%~$PATH:W"
if not defined MGWP_WINGET goto manual
echo    WinGet으로 Node.js LTS를 설치하면 기존 버전이 바뀔 수 있습니다.
echo    [Y] 설치    [N] 취소
choice /C YN /N /M "    > "
if not "%errorlevel%"=="1" exit /b 0
"%MGWP_WINGET%" install --id OpenJS.NodeJS.LTS --exact --source winget
if errorlevel 1 goto manual
call :findNode
if not errorlevel 1 goto start
:manual
echo    https://nodejs.org/ 에서 Node.js 24 이상을 설치한 뒤 MGWP-Install.cmd를 다시 여세요.
goto bad

:findNode
node.exe -e "process.exit(parseInt(process.versions.node,10)>=24?0:1)" >nul 2>&1
if not errorlevel 1 exit /b 0
for %%D in ("%ProgramFiles%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do (
  if exist "%%~D\node.exe" (
    "%%~D\node.exe" -e "process.exit(parseInt(process.versions.node,10)>=24?0:1)" >nul 2>&1
    if not errorlevel 1 (
      set "PATH=%%~D;%PATH%"
      exit /b 0
    )
  )
)
exit /b 1
