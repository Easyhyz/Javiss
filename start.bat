@echo off
setlocal
cd /d "%~dp0"

title Javis - Curriculum Knowledge Graph

where node >nul 2>nul
if errorlevel 1 goto NONODE

node start.js %*
set EXITCODE=%errorlevel%

if not "%EXITCODE%"=="0" goto FAILED
goto END

:NONODE
echo.
echo  [ERROR] Node.js not found.
echo.
echo  Please install Node.js v18 or later:
echo    https://nodejs.org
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
