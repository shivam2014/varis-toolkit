@echo off
rem Windows: double-click this file. Pulls the levels, copies the block, opens TradingView.
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required - install it from https://nodejs.org, then double-click again.
  pause
  exit /b 1
)

if not exist node_modules call npm ci

node scripts\ri.mjs
if errorlevel 2 (
  echo.
  echo Not logged in. A browser will open - log in to Rocket Scooter, then close it.
  node scripts\ri.mjs --login
  node scripts\ri.mjs
)

if errorlevel 1 (
  echo.
  echo Pull failed. Re-run with --debug for detail.
) else (
  echo.
  echo Applying the block to the chart...
  node scripts\apply.mjs
)

pause
