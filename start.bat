@echo off
rem Windows: double-click this file
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required - install it from https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules call npm install
node scripts\desktop.mjs
pause
