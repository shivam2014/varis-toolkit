# VARIS Pull web app

A static browser app that pulls the VARIS block directly from Rocket Scooter
using the charting-platform login, so the iPad (or any browser) needs no
userscript manager and no other device.

## Use

1. Open the hosted page in Safari and add it to the Home Screen.
2. Log in with the Rocket Scooter email and password. The app exchanges it at
   `rocket.place/auth/charting-platform` for a charting token (about 6 days).
3. The app caches one block per trading session and refreshes at three phases:
   pre-open at 17:35 ET (the 17:30 publication, before Globex opens at 18:00),
   09:30 ET, and 09:35 ET. While the app is open it pulls at those times by
   itself. If it was closed, opening it later catches up to the current phase.
   **Force refresh** always pulls immediately.
4. Tap **Copy block**, then paste it into the TradingView indicator:
   Settings → Inputs → Data override → OK.

The password is sent only to `rocket.place`; it is stored on the device only
if "Remember on this iPad" is ticked. The token, optional saved login and
cached block live in Safari localStorage on the origin that serves the app.
The cached block is not shown without a valid charting token, and Log out
clears the token, saved password and cache.

iOS suspends timers when Safari or the Home Screen app is in the background
or closed, so the three times are exact only while the app is open. Opening
the app after a phase boundary triggers that phase's pull immediately.

## RS Live tab

The same page has a **Live** tab carrying the RS Live popup in-page, with no
extension or separate login:

- Uses the same charting token and opens `wss://api.rocketscooter.com/rsindicator`
  with `subscribe@rsindicator|RESILIENCE:<token>`.
- Shows DD, Res, Arb, MRes, WRes for NQ / SP / RU, plus the session chart.
  Res is the white line, MRes the orange medium-term resistance at MHP, and
  WRes the blue weekly resistance at HP. Drag to pan, wheel or +/- to zoom,
  Fit or double-tap to reset.
- Streams during RTH only. It records only while this page is open; the series
  is saved in `localStorage` (`varis.web.live`) and restored on reload.
- Reconnects automatically while the app is open and visible. An auth failure
  returns to the login screen. Log out clears the saved series as well.

### Vela relay quotes and automatic pairing

- The Live card defaults the relay URL to `https://vr.bankpipe.workers.dev`.
  When the Rocket login token exists and no relay key is stored, the app calls
  `POST /pair` with the Rocket JWT, saves the returned key only in this
  device's localStorage (`varis.web.velaKey`), and polls
  `GET /state?symbols=ES,NQ` about every 2 seconds while logged in and the
  Live card is visible.
- A 401/403 from `/state` triggers one automatic re-pair while the Rocket token
  is still valid. Pairing denial shows `Vela relay: not authorized for this
  login`; network failures show offline and retry without blocking the rest of
  the app.
- The manual **Vela relay** row remains an optional fallback with a password
  key field. Compact mode hides the relay settings row but keeps the compact
  Vela ES/NQ price line.

### Setup-aware HUD and Events toggle

- The full Live card shows a two-index confluence matrix for SP (ES) and NQ
  with Res, MRes, WRes, ARB, live Vela price, and direction arrows; DD ratio is
  shared SP and is shown once above the table. Monthly Maps are not faked:
  the card says `Monthly Maps: check chart`.
- A bias banner combines DD ratio, ES price vs ES MHP, and SP/NQ RS signs
  (`Long bias · n/5 confluence`, `Mixed · wait for level`, `Short only with
  full confluence`, or `No data / pull levels needed`). The one-tap
  `Events 50/50` toggle persists in `varis.web.eventDay` and switches the
  verdict to `Event day · stand aside or tiny size` with `Small / Sit out`.
- Setup cards for ES and NQ use the Pull cache entries (RI, DD bands, MHP/HP,
  raw ETF zones scaled to futures) plus live Vela prices, SP/NQ RS values and
  DD. They classify MHP/HP bounces and breaks, lower/upper DD bands, BZB/BrZT
  liquidity zone setups, and sandwich zones with odds notes, size verdict,
  confluence n/5, entry level/distance, and stop/target guidance. Without a
  Pull cache the cards say `Pull levels needed` while the matrix/banner keep
  working from live RS/DD data.
- In the compact overlay strip the matrix, banner, cards and relay settings
  are hidden; a single setup badge line (for example
  `MHP BOUNCE · LONG · BIG` or `STAND ASIDE`) and the Vela ES/NQ line remain.

## Pull logic

Same as `scripts/ri.mjs` and `scripts/liq.mjs`:

- `api.rocketscooter.com/platform/api/v1`: `ddbands`, `dyn-hp`, `hpa`
- `api.rocketscooter.com/rsindicator-api/monthly-map`: fallback zones
- `wss://api.rocketscooter.com/rsindicator`: live liquidity zones
- contract months chosen by expiry with the eight-day early roll for index
  futures; block format is the same 18-field format as the desktop puller.

## Tests

```sh
node --check webapp/app.js
node --test webapp/tests/pure.test.mjs
```

Serve locally with:

```sh
python3 -m http.server 8787 --directory webapp
```
