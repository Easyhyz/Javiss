@echo off
setlocal
cd /d "%~dp0"

title Javis - Curriculum Knowledge Graph

rem ---------------------------------------------------------------------------
rem  Prefer the Node shipped inside this repo (node\node.exe).
rem
rem  Why: on a machine without Node.js, or with Node installed but not on PATH,
rem  the old `where node` probe failed and wrongly told the user to install
rem  Node.js. This project has zero dependencies, so any node.exe can run it.
rem  Bundling one makes double-click work on a clean machine.
rem
rem  NOTE: keep this file ASCII-only. cmd.exe reads .bat using the OEM code page
rem  (GBK on Chinese Windows), so UTF-8 Chinese comments corrupt the script.
rem ---------------------------------------------------------------------------
set "NODE_EXE="
if exist "%~dp0node\node.exe" set "NODE_EXE=%~dp0node\node.exe"
if defined NODE_EXE goto RUN

rem  No bundled Node: fall back to the system PATH.
where node >nul 2>nul
if errorlevel 1 goto NONODE
set "NODE_EXE=node"

:RUN
"%NODE_EXE%" start.js %*
set EXITCODE=%errorlevel%

if not "%EXITCODE%"=="0" goto FAILED
goto END

:NONODE
echo.
echo  [ERROR] Node.js not found.
echo.
echo  No bundled runtime at node\node.exe, and no node on the system PATH.
echo.
echo  Do one of the following:
echo    1) Restore the bundled runtime: make sure node\node.exe exists
echo    2) Install Node.js v18 or later: https://nodejs.org
echo.
pause
exit /b 1

:FAILED
echo.
echo  Exited with code %EXITCODE%
echo.
pause

:END
endlocal
