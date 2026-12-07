# Rocket Scooter API — field notes

Verified against a live Pro Plus session on **2026-10-30** (session data 2026-10-29).
Everything below was called for real; anything unverified is marked **UNVERIFIED**.

---

## 1. Hosts

| Host | Purpose | Auth |
|---|---|---|
| `rocket.place` | web app shell, login, datafeed proxy | session cookie + JWT |
| `rocketscooter.com/platform/api/v1` | platform data (RI, DD, dyn HP, events, resilience) | `Authorization: Bearer <jwt>` |
| `www.rocketscooter.com/rsindicator-api` | Chrome-extension API (returns **draw commands**, not raw data) | `Authorization: Bearer <jwt>` |
| `wss://rocketscooter.com/resilience` | live resilience stream used by the platform | token in handshake |
| `wss://www.rocketscooter.com/rsindicator` | extension stream (**UNVERIFIED**) | token |

### Auth token

- Lives in `localStorage.token` on `rocket.place` (raw JWT).
- `localStorage.tokens` holds `{userId, userEmail, accessToken, accessTokenExpiry, emailVerified}`.
- JWT claims: `id, email, role, exp, iat`. **Lifetime ≈ 3.5 days** (minted on page load,
  e.g. `iat 2026-10-29T04:02:55Z` → `exp 2026-11-01T12:00:00Z`).
- Re-opening `rocket.place` mints a fresh one from the session cookie, so a persistent
  browser profile keeps working without re-login.
- No refresh token. 403 `{"error":"Forbidden"}` without the header.

### CORS

`Access-Control-Allow-Origin: *` on `rocketscooter.com`. Bearer-token calls work from any
origin, including a content script or a local page. No cookies needed for the API itself.

---

## 2. Platform API

Base: `https://rocketscooter.com/platform/api/v1`

### 2.1 `GET /ddbands/{YYYY-MM-DD}?tickerList=NQ,ES,GC`

The RI/DD source. **`tickerList` is mandatory** — without it you get `400 {"error":"..."}`.

- `date` = the *previous* completed session (17:30 ET publication). Today's date returns
  `200 []` until the prior session settles.
- Returns the **whole catalogue** (27 records) regardless of the list; only the requested
  symbols carry an `ri` map.
- Internal ticker codes: `NQ CL GC RB HO NG SI ES YK VX HG 6EM YM RTY PL 17 21 UB LN C AD NE BTC IBV`
  - `17` = ZB (30Y), `21` = ZN (10Y), `C` = ZC (corn), `AD` = 6A, `NE` = 6N, `6EM` = 6E
  - `YK`, `LN`, `IBV` unresolved (IBV = Bovespa, no data)
  - Micros `MES / MNQ / M2K` come back as extra records with their own `ri`

```json
{
  "_id": "64df725a9a64e015a485dff5",
  "symbol": "NQ", "exchangeSymbol": "NQ", "cqgSymbol": "F.US.ENQ",
  "product": "E-MINI NASDAQ 100 FUTURES",
  "tickSize": 0.25, "riskParam": 8, "profitPerTick": 5,
  "maintenance": { "Z26": 42452, "H27": 42452, "M27": 42452 },
  "maintenanceLastUpdated": "2026-10-28 17:15 EDT",
  "closePrice": { "Z26": 29756.25, "H27": 30092, "M27": 30610 },
  "closePriceAt": "2026-10-28 16:00 EDT",
  "date": "2026-10-28", "time": "17:30 EDT", "source": "scrape",
  "ri": { "Z26": 291.8575, "H27": 291.8575, "M27": 291.8575 }
}
```

**Displayed RI = floor(ri / tickSize) × tickSize** — 291.8575 → 291.75, 0.50875 → 0.5, 0.310475 → 0.28125.

### 2.2 `GET /dyn-hp/{YYYY-MM-DD}`

Per-**ETF** hedge pressure, weekly + monthly, one record per mode. This is the source for the
`Dyn-HP` / `Dyn-MHP` columns and for the Chrome extension.

```json
{ "symbol": "QQQ", "mode": "weekly",  "hp": 712,   "close": 707.18, "quoteTS": "Thu 05:21:01 PM", "date": "2026-10-29" }
{ "symbol": "QQQ", "mode": "monthly", "hp": 700,   "close": 707.18, "quoteTS": "Thu 05:21:01 PM", "date": "2026-10-29" }
{ "symbol": "SPY", "mode": "weekly",  "hp": 766.5, "close": 765.12, "quoteTS": "Thu 05:21:03 PM" }
{ "symbol": "SPY", "mode": "monthly", "hp": 757.5, "close": 765.12 }
```

29 records / 15 symbols, incl. `QQQ SPY DIA IWM GLD SLV USO UNG FXY WEAT SOYB ...`.

Scaling to the index (this is what the platform does, verbatim from the extension source):

```
ratio = indexPrevClose / etfClose
HP    = floor( weeklyHp  * ratio, tickSize )
MHP   = floor( monthlyHp * ratio, tickSize )
```

Verified: QQQ 712 × (29218.25/707.18 = 41.3164) = 29,417.3 → table shows **29,417.25**.
QQQ 700 × 41.3164 = 28,921.5 → table shows **28,921.50**.

### 2.3 `POST /hpa`

Options-book hedge pressure ("walls"). **The 09:30 calculation** — different numbers from
`dyn-hp` by design (dyn-hp is the 17:30 estimate projected to the next open).

```json
{ "symbol": "spy", "filter": "auto", "mode": "weekly",
  "monthlyExp": "2026-11-20", "date": "2026-11-13" }
```

#### The expiry trap (verified 2026-11-13)

`monthlyExp` must be the **nearest monthly expiry**, meaning this month's third Friday
while it is still ahead, otherwise next month's. Ask for any later month and the server
answers with a perfectly ordinary 200 and no data:

```json
{"lines":[],"error":"Not Supported","fromMC":true}
```

That reads like an outage or a lost entitlement. It is neither — it is the wrong month.
Measured matrix for `qqq` on 2026-11-13 (RTH):

| monthlyExp | result |
|---|---|
| 2026-11-20 (this month) | `man_HP 685`, `man_MHP 685` |
| 2026-12-18 (next month) | `Not Supported` |

Both `weekly` and `monthly` modes return the same numbers, and `date` does not matter
(2026-11-12 and 2026-11-13 both answer). Only the expiry does.

`ri.mjs` used to always compute *next* month, which is why `hpa` silently produced
nothing outside the last week of a month. Fixed: nearest third Friday, this month first.

#### Response during RTH (2026-11-13 11:52 ET)

```json
{ "No": 2, "Symbol": "QQQ", "PrevDayClose": 688.17, "MCAP": 200, "Shares": 0,
  "LastOpen": 688.43, "MidGap": 688.3, "Price": 673.94, "openedHigher": true,
  "polygonUpdate": 125190, "Weight": 16.666666666666668,
  "man_MHP": 685, "man_MHP_walls": [ { "call": 0, "put": 430, "strike": "430.00" }, … ],
  "man_HP": 685,  "man_HP_walls":  [ … ] }
```

Values returned for every mapped ETF (ETF units, before the futures scaling):

| ETF | HP | MHP | PrevDayClose |
|---|---|---|---|
| QQQ | 685 | 685 | 688.17 |
| SPY | 759.5 | 758.5 | 757.12 |
| GLD | 358 | 357.5 | 354.89 |
| SLV | 44.75 | 45.5 | 45.12 |
| USO | 147 | 147.5 | 146.07 |
| UNG | 10.25 | 10 | 10.46 |
| IWM | 279 | 279.5 | 278.44 |
| DIA | 521.5 | 524 | 522.47 |

HP and MHP can coincide (QQQ 685/685) — that is the book, not a bug.

```
futuresHP  = floor( etfHP  × (futuresClose / PrevDayClose), tickSize )
futuresMHP = floor( etfMHP × (futuresClose / PrevDayClose), tickSize )
```

Verified in the block: NQ 28270.5 / 28270.5, GC 3915.7 / 3910.2, SI 49.545 / 50.375.

#### Other fields

- `MidGap = (PrevDayClose + LastOpen) / 2` — this is **HG** (half gap), verified 770.55 on 2026-10-29.
- `man_HP_available` / `man_MHP_available` say whether the 09:30 capture landed.
- `mcHPerror` / `mcMHPerror` carry the option-chain fetch status; success text is `"Success …"`.
- **ETFs/stocks only.** `nq`, `mnq`, `gc` → `400 {"error":"ticker not found"}`;
  `es` resolves to **Eversource Energy** (a $66 stock), never the futures.
- Platform behaviour: requests between **08:00 and 09:30 ET are skipped** (their own code),
  so before the open the screen still shows the previous session's numbers.

#### Outside RTH (unverified)

The 09:30 capture is stored per session, so the endpoint should keep answering after the
close with that morning's numbers — but nobody has measured it yet. When you next run this
after 17:00 ET, record whether `man_HP` is still present and whether `man_HP_TS` stays at
that morning's time. If it does, the phone can be refreshed any time in the evening; if not,
the pull has to happen between 09:35 and 16:00 ET.

### 2.4 `GET /db/sp`, `GET /db/nq`

Index constituents with market caps only — used for the DD ratio / resilience.
`/db/sp` 503 rows, `/db/nq` 101 rows.

```json
{ "Symbol": "MMM", "MCAP": 89116833657.6 }
```

### 2.5 `GET /db/eventsLog/{date}`

2,605 rows for 2026-10-29 (~538 KB). Per-stock level-crossing events.

```json
{ "ticker":"PLTR", "event":"Crossed Down", "level":["HG"],
  "price":"196.45", "open":198.26, "hp":195, "mhp":190, "hg":197.535,
  "date":"2026-10-29", "dateTime":1793280691414 }
```

### 2.6 `GET /saved-resilience/{date}`

**End-of-day archive, not a live feed.** Measured 2026-11-19 at 11:45 ET: this
endpoint held only 6 rows (14:30–14:35 UTC) while the live socket already had
138 rows to 16:47 UTC. The previous session had 409 rows after the close. Use
the socket in §2.10 for intraday values. `time` is UTC ISO; `val` holds the
resilience counters.

```json
{ "time":"2026-10-29T13:30:00.000Z",
  "val": { "nqpp":70, "rupp":69.56, "sppp":70, "nrhg":0, "nrmhp":0, "nhp":0, "nthp":0,
           "ntmhp":0, "srhg":0, "srmhp":0, "shp":0, "sthp":0, "stmhp":0,
           "nimcap":0, "nmcap":0, "simcap":0, "smcap":0, "sdd":0 } }
```

(prefix `n*` = Nasdaq, `s*` = S&P; `pp` = percent positive, `mcap` = cap-weighted,
`rhg/rrmhp/...` = resilience vs HG / MHP.)

### 2.7 `GET /tview/allsymbols`

2,693 ticker strings, used by the platform chart datafeed.

### 2.8 `GET /tview/settings?email=...`, `/tview/indicators?email=...`

Both return `[]` for this account. **UNVERIFIED** whether they ever carry data.

### 2.9 `GET /saved-table/`

404. **UNVERIFIED** — probably `/saved-table/{date}` or user-scoped.

### 2.10 `wss://rocketscooter.com/resilience` — live resilience

This is the platform's live feed; no CQG connection is involved. Verified
2026-11-19 during RTH.

Handshake (first message after open):

```text
hello:<jwt>
```

The app sends `hi:<jwt>` after it has already received an array (reconnect path);
`hello` works on a fresh connection. Bad token → `{"auth-failed":...}` or the
string `"auth-failed"`. The server sends `"ping"` every ~5 s.

Message order:

1. `{"alerts":{"SPY":"red:D","QQQ":"yellow:U",…},"announcement":{}}`
2. An **array** of the session's rows, same shape as §2.6 (`{val,time}`), from
   09:30 ET to the current minute. 138 rows at 11:47 ET on 2026-11-19.
3. A **live object every ~2 s** with the fields flattened, plus extras:

```json
{ "sthp":82.83, "stmhp":96.47, "nthp":96.71, "ntmhp":100,
  "srhg":-37.47, "nrhg":-20.06, "ruhg":-37.27,
  "srmhp":-55.31, "nrmhp":-63.35, "shp":-62.46, "nhp":-60.32, "sdd":0.57,
  "sppp":99.76, "nqpp":100, "rupp":94.72,
  "smcap":70176920365468, "simcap":70350718563288,
  "nmcap":4234766…, "nimcap":4234…,
  "alerts":{…}, "state":"OPEN", "announcement":{} }
```

Mapping to the dashboard's three resilience numbers:

| Display | SP | NQ | RU |
|---|---|---|---|
| Res vs HG | `srhg` | `nrhg` | `ruhg` |
| Res vs MHP | `srmhp` | `nrmhp` | — (RU has no MHP line) |
| Res vs HP | `shp` | `nhp` | — |
| DD | `sdd` | — | — |

`eventsLog` messages also arrive on this socket; ignore them or use them as a
level-crossing feed.

### 2.11 ARB ("speed") — needs a futures price

The `SP500 Arb` / `NQ100 Arb` chart studies plot one line titled **Speed**.
The platform's own calculation (verbatim from the bundle):

```text
SP speed = (simcap - smcap) / (smcap / ES_price)
NQ speed = (nimcap - nmcap) / (nmcap / NQ_price)
```

`mcap` / `imcap` come from the live resilience row. The app takes `ES_price`
and `NQ_price` from its CQG alerts (`F.US.EP…`, `F.US.ENQ…`), which is why ARB
is blank without CQG. Any live futures quote works; the formula is unchanged.
This is a point value, not a percentage — a stale futures price produces a
wrong value, so feed it live.

### 2.12 Liquidity pockets — walls + price

The scanner's `I Pocket` / `L Pocket` columns are client-side calculations over
`man_HP_walls` from `/hpa` and the current price. The platform algorithm,
copied from the bundle:

```text
dense = man_HP_walls where call > 0 or put > 0, sorted by strike
if price < first.strike or price > last.strike -> no pocket
prev = first
for each wall w in dense:
  if w.strike >= price:
    if w.call > 0 and prev.call > 0 -> no pocket
    if w.put  > 0 and prev.put  > 0 -> no pocket
    if w.call > 0 and prev.put  > 0 -> liquidity pocket  (prev.strike, w.strike)
    if w.put  > 0 and prev.call > 0 -> illiquidity pocket (prev.strike, w.strike)
  prev = w
```

`WallTgtU = abs(100 * (pocketHi - price) / price)`,
`WallTgtD = abs(100 * (price - pocketLo) / pocketLo)` (the `abs %` mode).
Pockets are ETF-native (SPY/QQQ/IWM); for a futures root, scale the strikes by
`futuresPrice / etfPrice` and compare against the futures price. The pocket
type is invariant under that scaling.

`scripts/live.mjs` implements §2.10–2.12 without CQG. See §7.

---

## 3. Extension API

Base: `https://www.rocketscooter.com/rsindicator-api`

This API returns **TradingView drawing commands**, not data. The extension applies them as
shapes; each entry has `fromPrice`, `toPrice`, `fromTime`, `toTime` already computed.

### 3.1 `GET /ddbands?ticker=NQ`

- **Futures roots only.** `ticker=SPY` → `404 {"error":"no doc for '2026-10-29' and SPY"}`.
- Times are the session window in ms: `fromTime 1793311200000` → `toTime 1793394000000`
  (18:00 ET → 17:00 ET).

```json
{ "symbol":"NQZ26", "cmd":"draw", "shape":"line", "title":"upperBand",
  "params": { "fromPrice":29510.75, "toPrice":29510.75,
              "fromTime":1793311200000, "toTime":1793394000000 },
  "info": "Pulled 2026-10-29 17:15 EDT" }
```

Also returns `lowerBand`. Same numbers as the `ddbands` platform endpoint.

### 3.2 `GET /dynhp?ticker=SPY`

- **ETF only.** `ticker=NQ` → `[]`.

```json
{ "symbol":"SPY", "cmd":"draw", "shape":"line", "title":"dynHP",
  "params": { "fromPrice":766.5, "toPrice":766.5, "fromTime":1793311200000, "toTime":1793394000000 },
  "info":"Pulled Thu 05:21:08 PM" }
```

Also returns `dynMHP`. These are **unscaled ETF values** — the extension multiplies by
`priceFactor` (index close / ETF close) when drawing on a futures chart.

### 3.3 `GET /monthly-map?symbol=SPY&date=YYYY-MM-DD`

Feeds the `monthlyMap` shapes (the Bull/Bear zone boxes on daily+ charts).
**Probes returned `[]` and often exceeded 10 s.** Treat as UNVERIFIED: exists, slow,
no data for SPY/QQQ/NQ on the dates tested.

### 3.4 `wss://www.rocketscooter.com/rsindicator`

Extension-side stream, opened with the bearer token; sends `study:<name>`
payloads for resilience/ARB panes. UNVERIFIED payload shape. The platform's own
live resilience socket is `wss://rocketscooter.com/resilience` (§2.10); use that
one for a plain client.

---

## 4. Symbol mapping

The extension's own map (ETF that produces the index/commodity levels):

```js
{ ES:"SPY", MES:"SPY", NQ:"QQQ", MNQ:"QQQ", RTY:"IWM", M2K:"IWM",
  VX:"UVXY", GC:"GLD", SI:"SLV", CL:"USO" }
```

No mapping for `YM`, `NG`, `HG`, `BTC`, `6E`, `6A`, `6N` in the extension — they fall back
to their own ticker and return no HP.

RI/DD rows exist for all of them; only HP/MHP needs the ETF.

---

## 5. Publishing schedule (ET)

| Time | Event |
|---|---|
| 16:00 | futures close used as `closePrice` / `PrevDayClose` |
| 17:15 | margin snapshot (`maintenanceLastUpdated`) |
| 17:21 | ETF closes quoted for `dyn-hp` |
| 17:30 | `ddbands` + `dyn-hp` published for the next session |
| 08:00–09:30 | platform **stops** calling `hpa` |
| 09:30:16 | options quotes for the `hpa` calculation |
| 09:30:45–09:31:55 | `man_HP` / `man_MHP` written |
| 16:15 | options close |

`dyn-hp` is the 17:30 **estimate** (real-time-OI model projected to the next 09:30).
`hpa` is the 09:30 **actual** (full OI + Greeks). Both are static for the rest of the day.

---

## 6. Gotchas

1. `tickerList` is required on `ddbands`; omitting it is a 400, not a default.
2. Dates are the **prior session**. Today's date returns `[]` until 17:30 ET.
3. Values are rounded **down** to tick size for display; keep the raw number if you need precision.
4. `hpa` needs `monthlyExp` (the **nearest** third Friday: this month while it is ahead, otherwise next month) or it returns "Not Supported".
5. `hpa` must be called with the **ETF** symbol; futures roots 400 or resolve to unrelated equities.
6. `monthly-map` is slow — allow >10 s, and expect `[]` for many symbol/date pairs.
7. Token dies after ~3.5 days; re-open `rocket.place` to mint a new one.
8. The two HP systems disagree on purpose. Extension = `dynhp`; website chart = `hpa`.
9. CQG is **not** required for `ddbands`, `dyn-hp`, `hpa` or the resilience socket. It is only the futures quote/trading pipe for rocket.place's chart. The scanner's `Price` column (and therefore ARB/pockets in the UI) needs a price; any feed can supply it (§2.11–2.12).

---

## 7. Recipes

**RI + DD for one contract**

```
GET /platform/api/v1/ddbands/2026-10-29?tickerList=NQ
→ pick .exchangeSymbol === "NQ", take .ri[m] (front month), .closePrice[m]
→ RI = floor(ri/tick)*tick, DD_U = close + RI, DD_L = close - RI
```

**Dyn HP/MHP for a futures root**

```
root → ETF (map above)
GET /platform/api/v1/dyn-hp/2026-10-29      → weekly hp, monthly hp, close
ratio = futuresClose / etfClose
HP  = floor(weeklyHp  * ratio, tick)
MHP = floor(monthlyHp * ratio, tick)
```

**Everything for one symbol, as drawing commands**

```
GET /rsindicator-api/ddbands?ticker=NQ    → upperBand, lowerBand
GET /rsindicator-api/dynhp?ticker=QQQ     → dynHP, dynMHP (unscaled)
```

**Live resilience + ARB + pockets without CQG**

```
node scripts/live.mjs --es=7350.5 --nq=27407
node scripts/live.mjs --quotes=quotes.json      # { "ES":…, "NQ":…, "SPY":…, "QQQ":… }
```

`scripts/live.mjs` opens `wss://rocketscooter.com/resilience` (§2.10), polls
`/hpa` every minute (§2.12) and computes ARB from the live cap fields plus the
futures quotes (§2.11). The RS token comes from the same profile as `ri.mjs`.
