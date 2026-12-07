#!/bin/bash
# RS Live: bring up the popup window in one step.
#
# Chrome refuses external navigation to chrome-extension:// pages, so a URL
# launch lands on a blocked page. The only working door is the extension's own
# command, which the script triggers with the Alt+Shift+L shortcut.
#
# Requirements: Chrome installed, the extension loaded, and Accessibility
# permission for whatever runs this script (macOS prompts once).
set -euo pipefail

APP="${RS_LIVE_CHROME:-Google Chrome}"
KEY="${RS_LIVE_KEY:-l}"

if ! pgrep -x "$APP" >/dev/null 2>&1; then
  open -a "$APP"
  sleep 3
fi

osascript \
  -e "tell application \"$APP\" to activate" \
  -e 'delay 0.5' \
  -e "tell application \"System Events\" to keystroke \"$KEY\" using {option down, shift down}"
