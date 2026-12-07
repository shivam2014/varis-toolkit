#!/bin/bash
# RS Live: open the popup without hunting for the toolbar icon.
#
# Chrome blocks chrome-extension:// pages inside --app windows
# (ERR_BLOCKED_BY_CLIENT), so the default opens a fresh Chrome window with the
# popup as its only tab. For a true popup window, use the extension shortcut:
# Alt+Shift+L while Chrome is running.
#
# The extension id is derived from the absolute path it was loaded from:
#   printf '%s' "$DIR" | shasum -a 256 | cut -c1-32 | tr '0-9a-f' 'a-p'
set -euo pipefail

ID="${RS_LIVE_ID:-gellmjjikiolhegiocjkbicfjnplooom}"
APP="${RS_LIVE_CHROME:-Google Chrome}"
URL="chrome-extension://$ID/popup.html"

if [ "${1:-}" = "--current" ]; then
  open -a "$APP" "$URL"
  exit 0
fi

if [ "${1:-}" = "--app" ]; then
  open -na "$APP" --args --app="$URL" --window-size=500,470
  exit 0
fi

open -na "$APP" --args --new-window "$URL"
