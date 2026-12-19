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

## Pull logic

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
