#!/bin/bash
# Linux: chmod +x start.sh, then run it. Pulls, copies, opens TradingView.
#!/bin/bash
# Linux: chmod +x start.sh, then run it. Pulls, copies, opens TradingView.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required — install it from https://nodejs.org, then double-click again."
  read -r -p "Press enter to close"; exit 1
fi

[ -d node_modules ] || npm install

node scripts/ri.mjs
code=$?

if [ "$code" -eq 2 ]; then
  echo
  echo "Not logged in. A browser will open — log in to Rocket Scooter, then close it."
  node scripts/ri.mjs --login
  node scripts/ri.mjs
  code=$?
fi

if [ "$code" -eq 0 ]; then
  echo
  echo "Block copied to the clipboard."
  echo "TradingView: indicator gear -> Inputs -> Data override -> paste -> tick 'Use data override' -> OK."
  xdg-open "https://www.tradingview.com/chart/" >/dev/null 2>&1 || true
else
  echo
  echo "Pull failed (exit $code). Re-run with --debug for detail."
fi

read -r -p "Press enter to close"
