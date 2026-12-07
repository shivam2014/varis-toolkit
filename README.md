# VARIS Toolkit

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="VARIS Toolkit: Rocket Scooter risk levels flow into the TradingView indicator in one tap, across every pane.">
</p>

> **Personal tooling.** Built for one account on rocket.place, used under that account's own subscription. Not for redistribution, and not affiliated with Rocket Scooter or TradingView.

Pulls Rocket Scooter's futures risk levels and writes them into the **VARIS Bands** TradingView indicator (Pine Script v6). One tap on the phone, every pane updated, layout saved. No clipboard, no Pine editor, no laptop.

## What it does

- **Fetches** `ddbands` (RI, DD), `dyn-hp` (17:30 estimate) and `hpa` (09:30 options book) for the current session.
- **Picks the contract month** the chart is actually trading — `Z26`, not the expired `X26` the platform lists first.
- **Writes** the 12-field block into the indicator's *Data override* in every pane, then saves the layout.

## The constraint that shapes everything

Pine Script cannot make HTTP requests, and TradingView has no public API for setting indicator inputs. The only surfaces that exist:

| Surface | Can it receive data? |
|---|---|
| Pine source (`RI_DATA`) | yes — but needs an editor paste |
| Indicator input | yes — via the chart API, **mobile web build only** |
| Desktop logged-in web | no — `TradingViewApi` is not exposed there |
| Android app | no — native views, nothing to inject |

So the pipeline runs where the API exists: the mobile web chart. Everything else is a fallback.

## Daily use

**Phone (normal path)** — Quetta with Violentmonkey:

1. Open the TradingView chart (layout **T**)
2. Tap the red **VARIS** pill → **Apply**
3. Read `26 symbols · 2026-11-13 · p1: 2121 · p2: 2121 · saved`

Every ~4 days the panel says `login expired — open rocket.place once`. Open it, tap **⧉ VARIS**, and Apply works again.

**Desktop — double-click the launcher** (macOS `start.command`, Windows `start.bat`, Linux `start.sh`):

1. It installs dependencies on first run, pulls the levels, and copies the block.
2. It opens TradingView.
3. Paste: indicator gear → **Inputs** → *Data override* → paste → tick *Use data override* → OK.

First run asks you to log in once — the launcher opens the browser for it and carries on afterwards. No terminal, no server.

**Desktop — command line**, if you prefer:

```bash
node scripts/ri.mjs          # pull + patch the Pine file + copy the block
node scripts/ri.mjs --contracts   # show which month each root resolved to
```

## The contract month is the whole game

<p align="center">
  <img src="./assets/readme/contract-month.svg" width="100%" alt="Gold's November contract X26 and December contract Z26: only Z26 produces the levels the live chart trades.">
</p>

The platform's payload lists `X26, Z26, F27, …` and takes the first key. For gold and silver that first key is a contract already in delivery. The puller chooses by expiry instead, and the chart re-checks by picking the quoted close nearest its own price — a dated symbol (`MGCZ2026`) matches its month exactly.

## How the pieces fit

```text
rocket.place  ──►  block  ──►  TradingView
   /ddbands          ROOT=ri/ddU/ddL/…/Z26:3881.7|…
   /dyn-hp           one entry per root
   /hpa              + month map in field 12
```

- `scripts/ri.mjs` — desktop puller. Contract calendar, HP/MHP scaling, patches the Pine file, clipboard.
- `scripts/live.mjs` — live resilience + ARB + liquidity pockets without a CQG connection. Feed it your ES/NQ quotes.
- `start.command` / `start.bat` / `start.sh` — double-click launchers for Mac, Windows and Linux.
- `userscript/varis-one-tap.user.js` — one script, two origins. On rocket.place it stores the login token; on TradingView it fetches, writes every pane, saves.
- `pine/varis_bands.pine` — the indicator: session VWAP, RI ladder in RI units, DD, Dyn HP/MHP, 09:30 HP/MHP, HG.
- `docs/API.md` — endpoint notes, including the `/hpa` expiry trap that silently returns `Not Supported`.

## Setup, once

```bash
git clone <this repo> ~/varis-toolkit && cd ~/varis-toolkit
npm install
node scripts/ri.mjs --login     # visible browser, log in to rocket.place once
```

1. Install `userscript/varis-one-tap.user.js` in Violentmonkey (Quetta on Android, any Chromium on desktop).
2. Paste `pine/varis_bands.pine` into the TradingView Pine editor and save.
3. On each pane that should receive data, add **Varis Bands + RS levels**, then tap **Apply** once.

## Gotchas worth knowing

| Symptom | Cause |
|---|---|
| `login expired` | RS token lives ~4 days; open rocket.place once |
| `p2: none` | that pane has no VARIS study |
| No levels on QQQ/SPY | ETFs draw nothing — the ladder is futures-only |
| No Dyn HP/MHP on gold | GLD was missing from that day's `dyn-hp` publication |
| HP/MHP absent | *Minimal mode* used to gate them; current script shows them |

## Security

No credentials in this repository.

- The Rocket Scooter session lives in `profile/`, a local Chromium profile — git-ignored, never committed.
- The userscript keeps the RS token in Violentmonkey's storage on the device and sends it only to `rocketscooter.com`.
- `ri-data.txt`, `ri-history/` and `dist/` are ignored: derived data, not source.

## Status

Verified end to end on a live account: pull → block with `Z26` → both panes → `saved`, with HP `28270.5` on NQ. The desktop apply is manual by design; the desktop build has no chart API.

## License

MIT — see [LICENSE](./LICENSE).
