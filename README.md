# VARIS Toolkit

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="VARIS Toolkit: Rocket Scooter risk levels on a dark TradingView chart, with the level gutter, grey zones and a live HG, MHP, HP, DD and ARB strip.">
</p>

Rocket Scooter publishes futures risk levels. VARIS Toolkit brings them onto a TradingView-style chart: a puller turns the platform payload into one data block, a Pine indicator plots the levels and liquidity zones, and a browser app and extension watch the live resilience feed.

**Hosted puller:** [shivam2014.github.io/varis-pull](https://shivam2014.github.io/varis-pull/) ([source](https://github.com/shivam2014/varis-pull))

> Built and used on a personal Rocket Scooter subscription. Shared for review and feedback from the Rocket Scooter team. Not affiliated with Rocket Scooter or TradingView.

## Reviewer guide

This repo was built for my own charting workflow. The files below cover the parts that touch Rocket Scooter data:

| Start here | What you will find |
|---|---|
| [Hosted VARIS Pull](https://shivam2014.github.io/varis-pull/) | The puller and live resilience view running in the browser on the same charting login |
| [`scripts/ri.mjs`](./scripts/ri.mjs) | The desktop puller: auth token, `ddbands`, `dyn-hp`, `hpa`, liquidity zones, contract selection and block format |
| [`pine/varis_bands_vela.pine`](./pine/varis_bands_vela.pine) | The Pine v6 indicator used on Vela, including contract-month handling and level plotting |
| [`docs/API.md`](./docs/API.md) | Endpoint notes, payload examples and behaviors I found while testing |
| [`docs/design-notes.md`](./docs/design-notes.md) | Why the pipeline is shaped this way |

Questions I would like your view on are at the end under [Feedback from Rocket Scooter](#feedback-from-rocket-scooter).

## Screenshots

<p align="center">
  <img src="./assets/readme/vela-chart.png" width="420" alt="VARIS on Vela: MNQ1! 15 minute chart with DD bands, HP, Dyn HP and MHP, QQQ open and close, HG, bull and bear zones, and LP and IP brackets.">
</p>

Vela MNQ1! 15 minute chart with the VARIS levels and liquidity zones.

<p align="center">
  <img src="./assets/readme/puller.png" width="420" alt="VARIS Pull web app with the Pull levels button, generated data block and Copy block button.">
</p>

VARIS Pull web app after a session pull. The warning in this capture is from an earlier session where two ETF zones had not yet published; the generated block and Copy block button are below it.

## What lands on the chart

| Level | What it is |
|---|---|
| DD band | previous close ± RI, drawn as a pair |
| Dyn HP / Dyn MHP | the 17:30 estimated-open model, weekly and monthly |
| HP / MHP | the 09:30 values, once the open exists |
| HG | half gap between the previous close and today's open |
| ETF open / close | the index row the futures are scaled from |
| Bull / Bear zones | the liquidity map, drawn as grey bands and named |
| LP / IP | pocket brackets between adjacent zones, with a tag |

Every level keeps its line. Names sit in one column at the right, one per level, pushed apart when two would collide, with no box behind the text.

## Daily use

```bash
node scripts/ri.mjs
```

One command from the repo root. It refreshes the charting token from the macOS Keychain when it has expired, pulls `ddbands`, `dyn-hp` and `hpa`, reads the liquidity map off the socket, patches the Pine files and puts the block on the clipboard. The script writes its working files to `~/varis-ri/` and the Pine copies under `~/Downloads/varis-bands/`; update the path constants at the top of `scripts/ri.mjs` to run it from another machine.

```
charting token refreshed
liqmap 9/9 ETFs
zones 9/9 ETFs
```

Without a valid token the liquidity step falls back to the monthly map and reports `zones 5/9`. That is the signal to open rocket.place once and let the token mint again.

## The live popup

`extension/rs-popup` is a Chromium extension for Chrome, Edge or Brave. It logs in once, holds the socket open and shows what the chart cannot stream: resilience, ARB, DD, and the level trio per index.

- **NQ / SP / RU** tabs, each with HG, MHP, HP, DD and ARB in points.
- A time axis in ET, wheel to zoom, drag to pan, double-click to fit.
- The captured session survives a popup close.

It records only while it is open. The socket sends live points, not history, so a session started at noon has nothing from 09:30.

`extension/rs-live.command` skips the toolbar ritual. Chrome refuses external navigation to extension pages, so the script wakes Chrome and presses the extension shortcut instead: the popup opens as its own window in one step. Copy it to `~/bin/rs-live`, or keep the app in the Dock. macOS asks once for Accessibility permission. Rebind the key at `chrome://extensions/shortcuts`.

## The constraint that shapes everything

Pine Script cannot make HTTP requests, and TradingView has no public API for setting indicator inputs. The only surfaces that exist:

| Surface | Can it receive data? |
|---|---|
| Pine source (`RI_DATA`) | yes — but needs an editor paste |
| Indicator input | yes — via the chart API, **mobile web build only** |
| Desktop logged-in web | no — `TradingViewApi` is not exposed there |
| Android app | no — native views, nothing to inject |

So the write path runs where the API exists: the mobile web chart. Everything else is a paste.

## The contract month is the whole game

<p align="center">
  <img src="./assets/readme/contract-month.svg" width="100%" alt="Gold's November contract X26 is already in delivery and returns no live quotes; the December contract Z26 is the one the chart trades.">
</p>

The platform's payload lists `X26, Z26, F27, …` and takes the first key. For gold and silver that first key is a contract already in delivery. The puller chooses by expiry instead and writes its choice as field 13. The chart follows that field automatically (a dated symbol such as `MGCZ2026` uses its own month, and the manual Contract month override pins a different roll date). Nearest-close is only a fallback for old blocks: a far-month quote can be stale and sit near the front price, for example MES U27 at 7419 while the chosen front contract H27 was 7373, so price alone must not override the chosen month.

## How the pieces fit

<p align="center">
  <img src="./assets/readme/flow.svg" width="100%" alt="rocket.place feeds ri.mjs, which builds one block and writes the chart override; the same socket feeds the RS Live popup.">
</p>

| Path | Job |
|---|---|
| `scripts/ri.mjs` | desktop puller: contract calendar, HP/MHP scaling, Pine patch, clipboard |
| `scripts/liq.mjs` | socket client for the liquidity map |
| `scripts/live.mjs` | live resilience, ARB and pockets without a CQG connection |
| `extension/rs-popup` | the live popup: socket, chart, NQ/SP/RU tabs |
| `userscript/varis-both.user.js` | phone path: one tap on the mobile web chart |
| `pine/varis_bands_vela.pine` | the indicator used on Vela |
| `pine/varis_bands.pine` | the plain build, without the Vela-only pieces |
| `webapp/` | standalone browser app for pulling and the live resilience tab, hosted at [shivam2014.github.io/varis-pull](https://shivam2014.github.io/varis-pull/) |
| `docs/API.md` | endpoint notes, including the `/hpa` expiry trap |
| `docs/design-notes.md` | why the pipeline is shaped this way |

## Setup, once

```bash
git clone <this repo> ~/varis-toolkit && cd ~/varis-toolkit
npm install
node scripts/ri.mjs --login     # visible browser, log in to rocket.place once
```

The desktop puller expects the email in `~/varis-ri/.charting-email`, the password in the macOS Keychain item `rs-charting`, and a browser profile under `~/varis-ri/profile`. The hosted web app needs only the Rocket Scooter email and password in the browser.

1. Load `extension/rs-popup` unpacked in Chrome, then sign in from the popup.
2. Paste `pine/varis_bands_vela.pine` into the TradingView Pine editor and save.
3. On the mobile web chart, add the indicator to each pane and tap **Apply** once. On desktop, paste the block into *Data override* instead.

## Gotchas worth knowing

| Symptom | Cause |
|---|---|
| `zones 5/9` | the charting token expired; open rocket.place once |
| `login expired` | the RS token lives about four days |
| `p2: none` | that pane has no VARIS study |
| No levels on QQQ/SPY | the ladder is futures-only |
| No Dyn HP/MHP on gold | GLD was missing from that day's `dyn-hp` publication |
| Zone edges off screen | the zone is wider than the visible range; the grey band still shows |
| Labels overlap another script | other indicators write in the same right-edge band |

## Security

No credentials in this repository.

- The charting password lives in the macOS Keychain, under the item `rs-charting`. `ri.mjs` mints a token from it and keeps the token in `.charting-token`, which is ignored.
- The browser profile under `scripts/profile-tv/` holds live session cookies and is ignored. It is not part of the repo.
- The userscript keeps the RS token in Violentmonkey's storage on the device and sends it only to `rocketscooter.com`.
- `ri-data.txt`, `ri-history/` and `dist/` are ignored: derived data, not source.

## Feedback from Rocket Scooter

If anyone from Rocket Scooter is reviewing this, I would appreciate feedback on:

- Whether the charting-platform login and token flow I use, a direct POST to `/auth/charting-platform` followed by bearer-token calls on `api.rocketscooter.com`, is acceptable for this kind of tool, or whether there is a supported endpoint or key I should use instead.
- Whether the `ddbands` contract map should be treated as ordered, and whether clients are expected to pick the front month themselves. I pick by expiry with an early roll for index futures and write the chosen month into field 13 of my block.
- Whether there is a preferred way to determine the active continuous contract. Symbol metadata has lagged a roll for me, so the puller follows its own contract calendar and the chart follows the puller.
- Anything in [`docs/API.md`](./docs/API.md) that is wrong, unstable, or that you would prefer I not rely on, and any limits or terms I should respect before sharing this further.

The data in the screenshots and examples comes from my own subscription. Credentials are not in this repo; tokens and saved logins stay in local browser storage or the macOS Keychain.

## Status

Verified end to end on a live account: pull, contract roll (H27), two panes in step, HP/MHP and liquidity zones. The Vela paste is manual by design; the hosted chart has no API.

## License

MIT — see [LICENSE](./LICENSE).
