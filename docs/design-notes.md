# Design notes

Decisions that were expensive to reach, kept so they are not re-litigated.

## Why the data lives in an input, not the Pine source

Pine cannot fetch a URL. The block has to be pushed into the script somehow, and there are exactly two places:

- the source (`RI_DATA = "…"`) — one paste in the Pine editor, all layouts at once
- an input (`Data override`) — per layout, but reachable through the chart API

The input wins for daily use: `IStudyApi.setInputValues()` writes it without touching the editor, and `saveChartOrShowTitleDialog()` persists it. Source edits remain the fallback when no API exists (desktop).

## Why only the mobile web build can apply

`window.TradingViewApi` exists on the anonymous and mobile builds, and is absent on the logged-in desktop build. Verified on two desktop URLs:

```
/chart/?symbol=…      typeof TradingViewApi === 'undefined'
/chart/<layout>/      typeof TradingViewApi === 'undefined'
mobile web            object, chartsCount() = 2
```

So the applier is a phone tool. Desktop is a paste.

## Inputs are positional, labels are stable

`getInputsInfo()` returns ids like `in_5`, `in_6` — positional and fragile. The `name` field carries the Pine input title. Match on the name, never the index:

```js
info.find(i => /^data override$/i.test(i.name)).id
```

## Contract month

The payload has no "active month" flag: `closePrice`, `ri` and `maintenance` are keyed by month, and only `closePrice` varies. The puller picks the front month and the chart follows, in this order:

1. **Puller** — earliest month whose expiry is still in the future, with index futures rolling eight days before expiry (metals/energy: last weekday before delivery; index/FX/rates/ags: third Friday; VX: 30 days before the following third Friday).
2. **Chart priority**
   - manual `Contract month override` input,
   - the month named by a dated symbol (`MGCZ2026`),
   - **field 13**, the month the puller chose, so the chart rolls automatically with each block,
   - `syminfo.current_contract` only when field 13 is missing (Vela symbol metadata has lagged a roll before),
   - quoted close nearest the chart price, only for old blocks without the month map.

The puller's choice travels as **field 13** so the chart obeys it. Price-nearest must not override it: MES quoted H27 7373, M27 7445.25, U27 7419 and Z27 7217 while the chart traded near 7409; the wrong far month U27 was nearest by price and won, while the chosen H27 was 36 points away. Older blocks still fall back to nearest-close because consecutive months can sit one RI apart (NQ Z26 27,124.5 vs H27 27,425), so ordinary drift flips the nearest match at the measured 27,274.8 level.

## HP/MHP scaling

The platform scales the 09:30 ETF book by the **open pair**, the futures 09:30 ET print over the ETF 09:30 open:

```
ratio     = futuresRthOpen / etfOpen
futuresHP  = floor( etfHP  × ratio, tickSize )
futuresMHP = floor( etfMHP × ratio, tickSize )
```

Example from 2026-12-22 NQ: QQQ HP 667.5, MHP 670, QQQ Open 670.19, NQ 09:30 open 27858.5 gives 27746.7 and 27850.6, the values on the Rocket Scooter platform.

Fields 6/7 of the block still carry a close-over-prior-close fallback (`etfHP × chosenClose / PrevDayClose`, 27731.75 and 27835.5 that day). The chart prefers the raw ETF fields 13/14/16 and computes the open ratio itself, so the fallback is not the plotted value once raw fields exist.

The RTH open must come from 1-minute data. Taking `open` from the first chart bar whose timestamp is inside RTH breaks on higher timeframes: on a 4h chart that bar can start at 10:00 ET, so its open was 27740.8 instead of the 09:30 print 27858.5. That produced QQQ Open 27740.8, HP 27629.4 and MHP 27732.6, while the same chart on 1m or 5m matched the platform. ES on 5m matched because 5m bars include the 09:30 bar. Both indicators now request the 09:30 ET 1-minute open and its timestamp, and only accept it once the timestamp belongs to the current session. The requests set `calc_bars_count = 4320` (about three days of 1-minute bars) because only the current session open is used; without that cap, a 4h chart loads the full 1-minute history twice and takes a long time to open.

`PrevDayClose` comes from the same `/hpa` record as the HP value, so the pair is sampled at one minute. `chosenClose` is the contract chosen above, which keeps the DD band on the same contract.

## `/hpa` expiry trap

`monthlyExp` must be the **nearest** monthly expiry. A later month returns `200 {"lines":[],"error":"Not Supported","fromMC":true}` — an ordinary response that reads like an outage. The puller computed next month for a while, which silently produced no HP/MHP outside the last week of each month.

## Pine rendering rules

- RI rungs follow VWAP, so they must be `plot()`. A `line` object is a straight segment and freezes them at one price.
- `plot()` style and width must be compile-time constants; `linestyle` works in Pine v6 (`plot.linestyle_dotted`).
- Session gating needs `style = plot.style_linebr`, otherwise the default style draws a diagonal bridge across the overnight gap.
- Flat levels (DD, Dyn HP/MHP, HP/MHP, HG) are `line` objects: they are genuinely horizontal, and only line objects can be dashed or dotted from an input.
- Minimal mode is a master gate. It used to hide the 09:30 HP/MHP; that gate is now `eRTH = showRTH`.

## Token lifetime

The RS bearer token is a JWT with a ~4.3-day life and no refresh token — the app mints a new one when it loads. The userscript stores it in extension storage and reports `login expired` rather than failing silently.

## Verification, not assumption

Writes are verified by reading the input back and comparing length; a sentinel string was written and read back before trusting the path. `getInputValues()` immediately after `setInputValues()` reflects the new value.
