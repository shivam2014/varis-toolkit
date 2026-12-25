# Vela live-quote relay (phase 1)

Private, device-independent quote relay for the hosted/overlay webapp. It fetches
1-minute partial candles from the user's own authorized Vela data API session and
returns normalized ES/NQ quotes. No Vela chart, browser, or MacBook is required at
runtime once the relay has a session cookie seed and is deployed.

The relay requires your own Vela subscription. Use it only for your private
session. Never commit secrets, session cookies, data tokens, or relay keys.

## Endpoints

All responses are JSON, `cache-control: no-store`, with CORS headers.

### `GET /health`

Public, no auth, no secrets.

```json
{ "ok": true, "version": 1 }
```

### `GET /state?symbols=ES,NQ`

Requires `Authorization: Bearer <RELAY_KEY>`. `symbols` is optional; when omitted
the relay uses `VELA_SYMBOLS` (default `ES,NQ,MES,MNQ`). Symbol roots and explicit
contract symbols are accepted: `ES` / `ES1!`, `NQ` / `NQ1!`, `MES` / `MES1!`,
`MNQ` / `MNQ1!`.

```json
{
  "ok": true,
  "asOf": "2026-12-25T14:00:00.000Z",
  "source": "vela",
  "symbols": {
    "ES": {
      "symbol": "ES1!",
      "price": 6000.25,
      "lastBar": { "t": 1766671185000, "o": 5998.25, "h": 6004.25, "l": 5997.25, "c": 6000.25, "v": 25 },
      "ageMs": 15000,
      "session": "extended"
    },
    "NQ": {
      "symbol": "NQ1!",
      "price": 28246.5,
      "lastBar": { "t": 1766671195000, "o": 28244.5, "h": 28250.5, "l": 28243.5, "c": 28246.5, "v": 25 },
      "ageMs": 5000,
      "session": "extended"
    }
  }
}
```

Per-symbol failures are isolated and returned as `{ "symbol": "...", "error": "..." }`
with HTTP 200 and `ok: true` while at least one symbol succeeds. If every symbol
fails, the response is `ok: false` with HTTP 502 (or 503 when credentials are
unavailable, 400 when no valid symbols were requested). Error messages never contain
the relay key, session cookie, data token, or upstream response bodies.

### `POST /pair`

Owner-gated automatic relay setup for the webapp. No bearer key is required;
the caller proves ownership with their own Rocket Scooter login token.

```json
{ "token": "<Rocket charting JWT>" }
```

`rocketToken` is accepted as an alias for `token`. The relay decodes the JWT
payload, requires `email` to match `OWNER_EMAIL` (comma-separated list, case
insensitive), requires a future `exp`, and verifies the token against Rocket
with `GET <ROCKET_API_BASE>/ddbands/<today ET yyyy-mm-dd>?tickerList=NQ` and
`Authorization: Bearer <token>`. HTTP 200 validates even when the date returns
an empty array.

Success:

```json
{ "ok": true, "relayKey": "<RELAY_KEY>", "owner": "owner@example.com" }
```

Errors: `401` when the login is not the owner, expired, malformed, missing, or
Rocket rejects the token; `502` when Rocket is unreachable or returns a non-200
status other than 401/403; `503` when `RELAY_KEY` or `OWNER_EMAIL` is not
configured; `400` for invalid JSON. Error text never includes the Rocket token
or email, and the relay never logs either. The relay key is returned only in a
successful response to the owner's own browser.

### `OPTIONS *`

Returns HTTP 204 with CORS headers:
`Access-Control-Allow-Origin` from `RELAY_ALLOW_ORIGIN` (default `*`),
`Access-Control-Allow-Headers: authorization, content-type`,
`Access-Control-Allow-Methods: GET, POST, OPTIONS`.

## Configuration

| Env | Required | Purpose |
|---|---|---|
| `RELAY_KEY` | yes | Bearer key for `/state` and the key returned by owner-gated `/pair`. Send `Authorization: Bearer <RELAY_KEY>`. |
| `OWNER_EMAIL` | for `/pair` | Comma-separated Rocket account emails allowed to pair. Case-insensitive. |
| `ROCKET_API_BASE` | no | Rocket platform API base used to verify the login. Default `https://api.rocketscooter.com/platform/api/v1`. |
| `VELA_SESSION_COOKIE` | preferred | Full `Cookie` header for `vela.luxalgo.com` from the one-time login seed. The relay exchanges it at `https://vela.luxalgo.com/api/account/token` for short-lived data tokens, with `Origin`/`Referer`/`User-Agent`, and caches the token until 60 seconds before `expiresAt`. A 401/403 from the data API forces one token refresh and one retry. |
| `VELA_DATA_TOKEN` | dev fallback | Static data token for local development when no session cookie is configured. |
| `VELA_DATA_TOKEN_EXPIRES` | no | Optional ISO date or epoch (seconds or ms) for the dev token. Expired tokens are rejected with a friendly error. |
| `VELA_DATA_BASE` | no | Vela data API base. Default `https://eu-west-3.01.data.prod.api.luxalgo.com`. |
| `VELA_SYMBOLS` | no | Default comma-separated symbols when the query omits `symbols`. Default `ES,NQ,MES,MNQ`. |
| `RELAY_ALLOW_ORIGIN` | no | CORS allowed origin. Default `*`; set the hosted webapp origin in production. |
| `PORT` | no | Node adapter port. Default `8787`. |
| `HOST` | no | Node adapter bind address. Default `127.0.0.1`; use `0.0.0.0` only on a trusted LAN. |

The relay requests
`GET <VELA_DATA_BASE>/v1/cme/<SYMBOL>/candles?tfMin=1&partial=1&limit=3&session=extended`
with `x-auth-luxalgo: <token>`, parses `{ bars: [{ t, o, h, l, c, v }] }`, picks the
newest valid bar, and reports its close as `price`. Requests have bounded timeouts
(7s data, 8s token) and at most one transient retry.

## One-time login seed

The Vela web session is a Better Auth HttpOnly cookie session that lasts about
60 days. A raw session token is not accepted by `/api/account/token`; the relay
needs the full cookie header.

1. From the repo root install dependencies (Playwright is already a repo
   dependency): `npm install` and, if needed, `npx playwright install chromium`.
2. Run the helper on a machine with a desktop display:

   ```sh
   node scripts/vela-login.mjs
   ```

   It opens a headed persistent profile (default `relay/profile`, gitignored),
   waits until you finish signing in to your own Vela account, verifies
   `/api/auth/get-session` and `/api/account/token` with the collected cookies,
   and writes `relay/.vela-session.json` with mode `600`. The helper never prints
   the cookie or the token.

   Options: `--out <file>` to change the output path, `--profile <dir>` to
   change the gitignored browser profile, `--timeout <sec>` to change the wait.
   If Playwright is not installed, the helper fails with a clear message. It
   never fakes a session.

3. Copy the `cookie` field from `relay/.vela-session.json` into the relay secret
   `VELA_SESSION_COOKIE`. For Cloudflare:

   ```sh
   jq -r .cookie relay/.vela-session.json | npx wrangler secret put VELA_SESSION_COOKIE
   ```

   For local Node, add a single line to `relay/.dev.vars` (gitignored):

   ```sh
   VELA_SESSION_COOKIE=<the cookie value>
   ```

Never commit `relay/.vela-session.json`, `relay/profile/`, or `relay/.dev.vars`.
Re-run the helper when the session expires or Vela rejects the cookie.

## Local run (Node)

Create `relay/.dev.vars` (gitignored; simple `KEY=VALUE` lines, `#` comments and
optional surrounding quotes are accepted; real environment variables win):

```sh
RELAY_KEY=choose-a-long-random-key
VELA_SESSION_COOKIE=<cookie from the login helper>
# or, for development only:
# VELA_DATA_TOKEN=<temporary data token>
# VELA_DATA_TOKEN_EXPIRES=2026-12-25T15:00:00Z
RELAY_ALLOW_ORIGIN=*
PORT=8787
```

Start the adapter:

```sh
node relay/server.mjs
# Vela relay listening on http://127.0.0.1:8787
```

Verify:

```sh
curl -s http://127.0.0.1:8787/health
# {"ok":true,"version":1}

curl -s -H "Authorization: Bearer $RELAY_KEY" \
  'http://127.0.0.1:8787/state?symbols=ES,NQ'
```

The server logs only the listen address and non-secret configuration warnings.
It never logs request headers, cookies, tokens, or keys.

## Cloudflare Worker deploy

`relay/worker.mjs` exports the Worker `{ fetch(request, env) }` handler and uses
the shared `relay/core.mjs` (no Node imports). `relay/wrangler.toml` is committed
with the non-secret Worker configuration:

- Worker name: `vr`
- Deployed URL: `https://vr.bankpipe.workers.dev`
- `RELAY_ALLOW_ORIGIN = "https://shivam2014.github.io"`
- `VELA_SYMBOLS = "ES,NQ,MES,MNQ"`
- `VELA_DATA_BASE = "https://eu-west-3.01.data.prod.api.luxalgo.com"`
- `OWNER_EMAIL = "shivam94@outlook.com"`

Deploy from the `relay/` directory and set secrets with Wrangler:

```sh
cd relay
npx wrangler deploy
npx wrangler secret put RELAY_KEY
npx wrangler secret put VELA_SESSION_COOKIE
```

The deployed Worker has `RELAY_KEY` and `VELA_SESSION_COOKIE` as Cloudflare
secrets. `VELA_DATA_TOKEN` remains an optional development-only fallback; if a
temporary token was set during verification, remove it with
`npx wrangler secret delete VELA_DATA_TOKEN` once the session cookie is in use.
`VELA_DATA_TOKEN_EXPIRES` is optional and is not set in the committed
`wrangler.toml`. The relay key is stored privately outside the repository; the
webapp obtains it automatically through owner-gated `/pair` instead of asking
the user to paste it.

Set `RELAY_ALLOW_ORIGIN` to the exact hosted webapp origin in production so other
pages cannot call your relay with the key, and use HTTPS. Do not put secrets in
`[vars]` or in the repository. The Worker keeps the short-lived Vela data token
in memory per isolate and refreshes it from `VELA_SESSION_COOKIE` automatically.
Pairing is gated to `OWNER_EMAIL` and verified against Rocket Scooter. Verified
live on 2026-12-25: `/health` returned `{"ok":true,"version":1}`,
unauthenticated `/state` returned 401, and authenticated `/state?symbols=ES,NQ`
returned HTTP 200 with ES 7490.25 and NQ 28246.5 (holiday-closed last bar).

## Webapp integration

The webapp defaults to `https://vr.bankpipe.workers.dev`, prefills that URL, and
pairs automatically: when the Rocket login token is present and no relay key is
stored, it calls `POST <relayUrl>/pair` with `{ "token": <Rocket JWT> }`, saves
the returned `relayKey` and URL in localStorage (`varis.web.velaUrl`,
`varis.web.velaKey`), and starts polling `GET <relayUrl>/state?symbols=ES,NQ`
about every 2 seconds while logged in and the Live card is visible. The key is
never logged or committed. If pairing returns 401/403 the Live card shows
`Vela relay: not authorized for this login`; network failures show offline and
retry. A 401/403 from `/state` triggers one automatic re-pair when the Rocket
token is still valid. The manual **Vela relay** row remains as an optional
fallback with a `type=password` key field. In the Android overlay compact strip
the relay settings row is hidden and the compact Vela ES/NQ line remains.

## Security notes

- Keep `RELAY_KEY`, `VELA_SESSION_COOKIE`, and `VELA_DATA_TOKEN` out of git,
  logs, error text, tests, and public pages. Use fake values in tests.
- The relay compares bearer keys in constant time and never includes secret
  values or upstream response bodies in errors.
- `POST /pair` returns the relay key only to a browser presenting the owner's
  own Rocket login token, verified by email claim and a live Rocket API call.
  Tokens and emails are never logged. Keep `RELAY_ALLOW_ORIGIN` restricted to
  the hosted webapp origin so other pages cannot call `/pair` or `/state`.
- The login seed file is written atomically with mode `600`; the profile is
  private and gitignored. Treat `relay/.vela-session.json` like a password.
- A browser device that uses the webapp can read the relay key from its own
  localStorage; use a dedicated relay key and rotate it if a device is lost.
- Rotate the Vela session by re-running `scripts/vela-login.mjs` and updating
  `VELA_SESSION_COOKIE`. Rotate `RELAY_KEY` in the relay env and webapp settings.
- Quotes are fetched per request (token caching only). Polling is bounded to
  the visible Live card at about every 2 seconds; the relay does not proxy the
  Vela chart or expose any raw Vela responses.

## What the relay does NOT do

- No Vela UI scraping, chart DOM reading, headless chart, or embedding.
- No raw chart proxy, no Vela candles beyond the normalized last quote and
  last 1-minute bar returned by `/state`.
- No broker credentials, accounts, order routing, or trading actions.
- No redistribution of Vela data; it is a private relay for your own authorized
  session and subscription.
- No Android APK changes; the overlay webapp uses the same Live card integration.
- No guarantee that Vela's private data API stays unchanged. If Vela changes
  its token/session endpoints or cookie shape, re-seed the session and update
  the relay. Phase 1 has no fallback to scraping the Vela web app.
