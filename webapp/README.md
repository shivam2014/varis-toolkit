# VARIS Pull web app

A static browser app that pulls the VARIS block directly from Rocket Scooter
using the charting-platform login, so the iPad (or any browser) needs no
userscript manager and no other device.

## Use

1. Open the hosted page in Safari and add it to the Home Screen.
2. Log in with the Rocket Scooter email and password. The app exchanges it at
   `rocket.place/auth/charting-platform` for a charting token (about 6 days).
3. Tap **Pull levels**. HP/MHP and liquidity zones publish from 09:30 ET on
   weekdays; the app waits through 09:32:30 ET if tapped at the bell.
4. Tap **Copy block**, then paste it into the TradingView indicator:
   Settings → Inputs → Data override → OK.

The password is sent only to `rocket.place`; it is stored on the device only
if "Remember on this iPad" is ticked. The token and optional saved login live
in Safari localStorage on the origin that serves the app.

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
