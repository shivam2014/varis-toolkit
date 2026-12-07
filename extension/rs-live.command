#!/bin/bash
# RS Live: open the popup as its own Chrome window, no toolbar, no tab hunting.
#
# The extension id is derived from the absolute path it was loaded from:
#   printf '%s' "$DIR" | shasum -a 256 | cut -c1-32 | tr '0-9a-f' 'a-p'
# The default below matches the copy loaded from ~/varis-ri/rs-popup.
# If you reload the extension from another folder, export RS_LIVE_ID=<new id>.
set -euo pipefail

ID="${RS_LIVE_ID:-gellmjjikiolhegiocjkbicfjnplooom}"
APP="${RS_LIVE_CHROME:-Google Chrome}"
URL="chrome-extension://$ID/popup.html"

if [ "${1:-}" = "--tab" ]; then
  open -a "$APP" "$URL"
  exit 0
fi

# --app opens a chromeless window; the singleton forwards the flag to a
# running Chrome instead of starting a second browser with the same profile.
open -na "$APP" --args --app="$URL" --window-size=500,470
