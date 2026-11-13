#!/bin/bash
# macOS: double-click this file
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required — install it from https://nodejs.org"
  read -r -p "Press enter to close"; exit 1
fi
[ -d node_modules ] || npm install
node scripts/desktop.mjs
