@echo off
setlocal
title AAST Course Management - push
cd /d "%~dp0"
rem Sends the committed work to GitHub. Vercel then puts it on the live site (and runs any database changes).

echo.
echo Changes waiting to be pushed:
git log --oneline origin/main..HEAD
echo.
git status --short | findstr /r "." >nul && (
  echo Note: some changes are not committed yet. Only committed work is pushed.
  echo.
)
set /p answer=Push these to the live site? Type Y and press Enter:
if /I not "%answer%"=="Y" (
  echo Cancelled. Nothing was pushed.
  pause
  exit /b 1
)

echo.
echo Pushing...
git push origin main
if errorlevel 1 (
  echo.
  echo The push failed. Check your internet or VPN and run this again. Nothing was lost.
  pause
  exit /b 1
)
echo.
echo Done. Vercel puts it on the live site in about 2 minutes.
pause
exit /b 0
