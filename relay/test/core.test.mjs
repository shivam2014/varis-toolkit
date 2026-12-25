import test from 'node:test';
import assert from 'node:assert/strict';

import { createRelay, VERSION, SYMBOL_MAP, DEFAULT_DATA_BASE } from '../core.mjs';

const TOKEN_URL = 'https://vela.luxalgo.com/api/account/token';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeFetch(handler) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const entry = { url: String(url), method: opts.method || 'GET', headers: opts.headers || {} };
    calls.push(entry);
    return handler(entry, calls.length);
  };
  return { fetch, calls };
}

function request(path = '/state', { key, headers = {}, method = 'GET', url } = {}) {
  const h = new Headers(headers);
  if (key !== undefined && key !== null) h.set('authorization', `Bearer ${key}`);
  return new Request(url || `https://relay.example${path}`, { method, headers: h });
}

function bars(t, close) {
  return {
    bars: [
      { t: t - 60000, o: close - 5, h: close + 2, l: close - 6, c: close - 1, v: 10 },
      { t, o: close - 2, h: close + 4, l: close - 3, c: close, v: 25 },
    ],
    meta: { symbol: 'test' },
  };
}

function fixedNow(ms) {
  const clock = { t: ms };
  return clock;
}

function relayFor(env, fetch, clock) {
  return createRelay(env, {
    fetch,
    now: () => clock.t,
    sleep: async () => {},
  });
}

test('auth rejects missing and wrong keys, and health is public and secret-free', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch, calls } = makeFetch(() => {
    throw new Error('upstream must not be called');
  });
  const env = {
    RELAY_KEY: 'test-relay-key-value',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-health',
    VELA_DATA_TOKEN: 'test-data-token-health',
  };
  const relay = relayFor(env, fetch, now);

  const missing = await relay.fetch(request('/state?symbols=ES'));
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { ok: false, error: 'Unauthorized' });
  assert.equal(missing.headers.get('access-control-allow-origin'), '*');

  const wrong = await relay.fetch(request('/state?symbols=ES', { key: 'wrong-key' }));
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { ok: false, error: 'Unauthorized' });

  const unconfigured = relayFor({ VELA_DATA_TOKEN: 'test-data-token-health' }, fetch, now);
  const noKey = await unconfigured.fetch(request('/state?symbols=ES', { key: 'anything' }));
  assert.equal(noKey.status, 503);
  assert.deepEqual(await noKey.json(), { ok: false, error: 'Relay is not configured' });

  const health = await relay.fetch(request('/health', { key: null }));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, version: VERSION });
  assert.equal(health.headers.get('access-control-allow-origin'), '*');

  const healthText = await relay.fetch(request('/health', { key: null })).then((r) => r.text());
  assert.equal(healthText.includes('test-relay-key-value'), false);
  assert.equal(healthText.includes('test-cookie-health'), false);
  assert.equal(healthText.includes('test-data-token-health'), false);
  assert.equal(calls.length, 0);
});

test('token refresh uses the session cookie with Vela headers and caches until 60s before expiry', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const expiresAt = new Date(now.t + 10 * 60_000).toISOString();
  const { fetch, calls } = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      return jsonResponse({ data: { token: 'tok-cache-1', expiresAt } });
    }
    if (call.url.includes('/v1/cme/ES1!/candles')) return jsonResponse(bars(now.t - 15000, 6000.25));
    if (call.url.includes('/v1/cme/NQ1!/candles')) return jsonResponse(bars(now.t - 5000, 28246.5));
    throw new Error(`unexpected url ${call.url}`);
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-cache',
  }, fetch, now);

  const res1 = await relay.fetch(request('/state?symbols=ES,NQ', { key: 'test-key' }));
  assert.equal(res1.status, 200);
  const body = await res1.json();
  assert.equal(body.ok, true);
  assert.equal(body.source, 'vela');
  assert.equal(body.asOf, new Date(now.t).toISOString());
  assert.deepEqual(body.symbols.ES, {
    symbol: 'ES1!',
    price: 6000.25,
    lastBar: {
      t: now.t - 15000,
      o: 5998.25,
      h: 6004.25,
      l: 5997.25,
      c: 6000.25,
      v: 25,
    },
    ageMs: 15000,
    session: 'extended',
  });
  assert.equal(body.symbols.NQ.symbol, 'NQ1!');
  assert.equal(body.symbols.NQ.price, 28246.5);
  assert.equal(body.symbols.NQ.ageMs, 5000);

  const tokenCalls = calls.filter((c) => c.url === TOKEN_URL);
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].method, 'GET');
  assert.equal(tokenCalls[0].headers.Cookie, 'vela_session=test-cookie-cache');
  assert.equal(tokenCalls[0].headers.Origin, 'https://vela.luxalgo.com');
  assert.equal(tokenCalls[0].headers.Referer, 'https://vela.luxalgo.com/');
  assert.match(tokenCalls[0].headers['User-Agent'], /Mozilla\/5\.0/);
  const dataCalls = calls.filter((c) => c.url.includes('/candles'));
  assert.equal(dataCalls.length, 2);
  for (const c of dataCalls) {
    assert.equal(c.headers['x-auth-luxalgo'], 'tok-cache-1');
    assert.ok(c.url.startsWith(`${DEFAULT_DATA_BASE}/v1/cme/`));
    assert.ok(c.url.includes('tfMin=1&partial=1&limit=3&session=extended'));
  }

  // Second request within the cache window must not refresh again.
  const res2 = await relay.fetch(request('/state?symbols=ES', { key: 'test-key' }));
  assert.equal(res2.status, 200);
  assert.equal(calls.filter((c) => c.url === TOKEN_URL).length, 1);

  // Just inside 60s of expiry the cached token is refreshed.
  now.t = Date.parse(expiresAt) - 59_000;
  const res3 = await relay.fetch(request('/state?symbols=ES', { key: 'test-key' }));
  assert.equal(res3.status, 200);
  assert.equal(calls.filter((c) => c.url === TOKEN_URL).length, 2);
});

test('a 401 from the data API refreshes the token once and retries', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  let tokenCount = 0;
  let dataCount = 0;
  const { fetch, calls } = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      tokenCount += 1;
      return jsonResponse({ data: { token: `tok-retry-${tokenCount}`, expiresAt: now.t + 600_000 } });
    }
    if (call.url.includes('/v1/cme/ES1!/candles')) {
      dataCount += 1;
      if (call.headers['x-auth-luxalgo'] === 'tok-retry-1') {
        return jsonResponse({ error: 'token expired' }, 401);
      }
      if (call.headers['x-auth-luxalgo'] === 'tok-retry-2') {
        return jsonResponse(bars(now.t - 1000, 6000));
      }
    }
    throw new Error('unexpected upstream call');
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-retry',
  }, fetch, now);

  const res = await relay.fetch(request('/state?symbols=ES', { key: 'test-key' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.symbols.ES.price, 6000);
  assert.equal(tokenCount, 2);
  assert.equal(dataCount, 2);
  const dataCalls = calls.filter((c) => c.url.includes('/candles'));
  assert.equal(dataCalls[0].headers['x-auth-luxalgo'], 'tok-retry-1');
  assert.equal(dataCalls[1].headers['x-auth-luxalgo'], 'tok-retry-2');
});

test('quote parsing normalizes unordered bars and second/millisecond timestamps', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const newerSeconds = Math.floor((now.t - 2000) / 1000);
  const { fetch } = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      return jsonResponse({ data: { token: 'tok-parse', expiresAt: now.t + 600_000 } });
    }
    if (call.url.includes('/v1/cme/NQ1!/candles')) {
      return jsonResponse({
        bars: [
          { t: newerSeconds * 1000 - 60000, o: '1', h: '2', l: '0.5', c: '1.5', v: '7' },
          { t: newerSeconds, o: 28240, h: 28250, l: 28230, c: 28246.5, v: 12 },
        ],
      });
    }
    throw new Error('unexpected upstream call');
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-parse',
  }, fetch, now);

  const res = await relay.fetch(request('/state?symbols=NQ', { key: 'test-key' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.symbols.NQ, {
    symbol: 'NQ1!',
    price: 28246.5,
    lastBar: { t: now.t - 2000, o: 28240, h: 28250, l: 28230, c: 28246.5, v: 12 },
    ageMs: 2000,
    session: 'extended',
  });
});

test('per-symbol errors are isolated and all-fail returns a non-ok response', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch } = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      return jsonResponse({ data: { token: 'tok-isolation-fake', expiresAt: now.t + 600_000 } });
    }
    if (call.url.includes('/v1/cme/ES1!/candles')) return jsonResponse(bars(now.t - 1000, 6000));
    if (call.url.includes('/v1/cme/NQ1!/candles')) return jsonResponse({ error: 'upstream down' }, 500);
    if (call.url.includes('/v1/cme/MES1!/candles')) return jsonResponse({ bars: [] });
    throw new Error('unexpected upstream call');
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-isolation',
  }, fetch, now);

  const partial = await relay.fetch(request('/state?symbols=ES,NQ,MES', { key: 'test-key' }));
  assert.equal(partial.status, 200);
  const body = await partial.json();
  assert.equal(body.ok, true);
  assert.equal(body.symbols.ES.price, 6000);
  assert.equal(body.symbols.NQ.symbol, 'NQ1!');
  assert.match(body.symbols.NQ.error, /HTTP 500/);
  assert.equal(body.symbols.MES.symbol, 'MES1!');
  assert.equal(body.symbols.MES.error, 'Vela returned no usable bars');
  const text = JSON.stringify(body);
  assert.equal(text.includes('tok-isolation-fake'), false);
  assert.equal(text.includes('test-cookie-isolation'), false);

  const allFail = await relay.fetch(request('/state?symbols=NQ', { key: 'test-key' }));
  assert.equal(allFail.status, 502);
  const failedBody = await allFail.json();
  assert.equal(failedBody.ok, false);
  assert.equal(failedBody.source, 'vela');
  assert.equal(failedBody.error, 'All requested symbols failed');
  assert.match(failedBody.symbols.NQ.error, /HTTP 500/);
});

test('symbol mapping resolves roots, explicit ES1! style inputs, env defaults, and rejects bad symbols', async () => {
  assert.deepEqual(SYMBOL_MAP, { ES: 'ES1!', NQ: 'NQ1!', MES: 'MES1!', MNQ: 'MNQ1!' });
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch, calls } = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      return jsonResponse({ data: { token: 'tok-map', expiresAt: now.t + 600_000 } });
    }
    if (call.url.includes('/candles')) return jsonResponse(bars(now.t - 1000, 100));
    throw new Error('unexpected upstream call');
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-map',
  }, fetch, now);

  const res = await relay.fetch(request('/state?symbols=es,ES1!,NQ,MES,MNQ,BAD!', { key: 'test-key' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body.symbols).sort(), ['ES', 'MES', 'MNQ', 'NQ', 'BAD!'].sort());
  assert.equal(body.symbols.ES.symbol, 'ES1!');
  assert.equal(body.symbols.NQ.symbol, 'NQ1!');
  assert.equal(body.symbols.MES.symbol, 'MES1!');
  assert.equal(body.symbols.MNQ.symbol, 'MNQ1!');
  assert.equal(body.symbols['BAD!'].error, 'Unsupported symbol');
  const urls = calls.filter((c) => c.url.includes('/candles')).map((c) => c.url);
  assert.equal(urls.length, 4);
  for (const symbol of ['ES1!', 'NQ1!', 'MES1!', 'MNQ1!']) {
    assert.ok(urls.some((u) => u.includes(`/v1/cme/${symbol}/candles`)));
  }

  const envRelay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_SESSION_COOKIE: 'vela_session=test-cookie-map-env',
    VELA_SYMBOLS: 'nq,ES',
  }, fetch, now);
  const envRes = await envRelay.fetch(request('/state', { key: 'test-key' }));
  assert.equal(envRes.status, 200);
  const envBody = await envRes.json();
  assert.deepEqual(Object.keys(envBody.symbols).sort(), ['ES', 'NQ']);
  assert.equal(envBody.symbols.NQ.symbol, 'NQ1!');
  assert.equal(envBody.symbols.ES.symbol, 'ES1!');
});

test('CORS and OPTIONS use RELAY_ALLOW_ORIGIN and allow authorization/content-type', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch, calls } = makeFetch(() => {
    throw new Error('upstream must not be called');
  });

  const relay = relayFor({ RELAY_KEY: 'test-key' }, fetch, now);
  const opts = await relay.fetch(request('/state?symbols=ES', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://app.example',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization',
    },
  }));
  assert.equal(opts.status, 204);
  assert.equal(opts.headers.get('access-control-allow-origin'), '*');
  assert.equal(opts.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.match(opts.headers.get('access-control-allow-headers'), /authorization/);
  assert.match(opts.headers.get('access-control-allow-headers'), /content-type/);

  const custom = relayFor({ RELAY_KEY: 'test-key', RELAY_ALLOW_ORIGIN: 'https://app.example' }, fetch, now);
  const customHealth = await custom.fetch(request('/health', { key: null }));
  assert.equal(customHealth.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.equal(customHealth.headers.get('vary'), 'Origin');
  const customOpts = await custom.fetch(request('/state', { method: 'OPTIONS' }));
  assert.equal(customOpts.status, 204);
  assert.equal(customOpts.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.equal(calls.length, 0);
});

test('errors never include the relay key, session cookie, or data token', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const relayKey = 'relay-key-do-not-leak';
  const cookie = 'vela_session=cookie-do-not-leak';
  const token = 'tok-do-not-leak';

  const leakingFetch = makeFetch((call) => {
    if (call.url === TOKEN_URL) {
      return jsonResponse({ data: { token, expiresAt: now.t + 600_000 } });
    }
    return jsonResponse({
      error: `token=${token} cookie=${cookie} key=${relayKey}`,
    }, 500);
  }).fetch;
  const relay = relayFor({
    RELAY_KEY: relayKey,
    VELA_SESSION_COOKIE: cookie,
  }, leakingFetch, now);
  const res = await relay.fetch(request('/state?symbols=ES', { key: relayKey }));
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.equal(text.includes(token), false);
  assert.equal(text.includes(cookie), false);
  assert.equal(text.includes(relayKey), false);
  assert.match(text, /Vela data API returned HTTP 500/);

  const throwingFetch = makeFetch(() => {
    throw new Error(`network failure token=${token} cookie=${cookie} key=${relayKey}`);
  }).fetch;
  const relay2 = relayFor({
    RELAY_KEY: relayKey,
    VELA_SESSION_COOKIE: cookie,
  }, throwingFetch, now);
  const res2 = await relay2.fetch(request('/state?symbols=ES', { key: relayKey }));
  assert.equal(res2.status, 502);
  const text2 = await res2.text();
  assert.equal(text2.includes(token), false);
  assert.equal(text2.includes(cookie), false);
  assert.equal(text2.includes(relayKey), false);
  assert.match(text2, /Vela data request failed/);

  // Expired/rejected session cookie: friendly message, no values.
  const rejectFetch = makeFetch(() => jsonResponse({ error: cookie }, 401)).fetch;
  const relay3 = relayFor({
    RELAY_KEY: relayKey,
    VELA_SESSION_COOKIE: 'vela_session=cookie-rejected-do-not-leak',
  }, rejectFetch, now);
  const res3 = await relay3.fetch(request('/state?symbols=ES', { key: relayKey }));
  assert.equal(res3.status, 503);
  const text3 = await res3.text();
  assert.equal(text3.includes('cookie-rejected-do-not-leak'), false);
  assert.equal(text3.includes(relayKey), false);
  assert.match(text3, /re-seed VELA_SESSION_COOKIE/);
});

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function makeJwt(payload) {
  return `${base64urlJson({ alg: 'HS256', typ: 'JWT' })}.${base64urlJson(payload)}.test-signature`;
}

function pairRequest(body, rawBody) {
  return new Request('https://relay.example/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer irrelevant' },
    body: rawBody !== undefined ? rawBody : JSON.stringify(body),
  });
}

test('POST /pair returns the relay key only for a verified owner Rocket login', async () => {
  // 02:00 UTC on Dec 25 is still Dec 24 in New York: the Rocket date check must use ET.
  const now = fixedNow(Date.UTC(2026, 11, 25, 2, 0, 0));
  const token = makeJwt({ email: 'owner@example.com', exp: Math.floor(now.t / 1000) + 3600 });
  const { fetch, calls } = makeFetch(() => jsonResponse([]));
  const relay = relayFor({
    RELAY_KEY: 'pair-key-fake',
    OWNER_EMAIL: 'owner@example.com, Second@Example.com',
  }, fetch, now);

  const res = await relay.fetch(pairRequest({ token }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    relayKey: 'pair-key-fake',
    owner: 'owner@example.com',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
  assert.equal(calls[0].url, 'https://api.rocketscooter.com/platform/api/v1/ddbands/2026-12-24?tickerList=NQ');

  const alias = await relay.fetch(pairRequest({ rocketToken: token }));
  assert.equal(alias.status, 200);
  assert.equal((await alias.json()).relayKey, 'pair-key-fake');
  assert.equal(calls.length, 2);

  const upper = makeJwt({ email: 'SECOND@example.com', exp: Math.floor(now.t / 1000) + 3600 });
  const upperRes = await relay.fetch(pairRequest({ token: upper }));
  assert.equal(upperRes.status, 200);
  assert.equal((await upperRes.json()).owner, 'SECOND@example.com');
});

test('POST /pair rejects non-owner, expired, malformed, and missing tokens without leaking them', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch, calls } = makeFetch(() => {
    throw new Error('Rocket must not be called for rejected tokens');
  });
  const relay = relayFor({ RELAY_KEY: 'pair-key-fake', OWNER_EMAIL: 'owner@example.com' }, fetch, now);

  const nonOwner = makeJwt({ email: 'other@example.com', exp: Math.floor(now.t / 1000) + 3600 });
  const expired = makeJwt({ email: 'owner@example.com', exp: Math.floor(now.t / 1000) - 1 });
  for (const token of [nonOwner, expired, 'not-a-jwt', 'a.b', 'a.%%%.c', '']) {
    const res = await relay.fetch(pairRequest({ token }));
    assert.equal(res.status, 401);
    const text = await res.text();
    assert.match(text, /Rocket login is not authorized for this relay/);
    if (token) assert.equal(text.includes(token), false);
  }
  assert.equal(calls.length, 0);

  const missing = await relay.fetch(pairRequest({}));
  assert.equal(missing.status, 401);
  assert.match(await missing.text(), /not authorized/);

  const badJson = await relay.fetch(pairRequest(null, '{bad json'));
  assert.equal(badJson.status, 400);
  assert.deepEqual(await badJson.json(), { ok: false, error: 'Invalid request body' });
  assert.equal(calls.length, 0);
});

test('POST /pair maps Rocket auth, server, and network failures safely', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const token = makeJwt({ email: 'owner@example.com', exp: Math.floor(now.t / 1000) + 3600 });

  const fetch401 = makeFetch(() => jsonResponse({ error: 'bad' }, 401)).fetch;
  const relay401 = relayFor({ RELAY_KEY: 'pair-key-fake', OWNER_EMAIL: 'owner@example.com' }, fetch401, now);
  const res401 = await relay401.fetch(pairRequest({ token }));
  assert.equal(res401.status, 401);
  const text401 = await res401.text();
  assert.match(text401, /Rocket login is not authorized for this relay/);
  assert.equal(text401.includes(token), false);

  const fetch500 = makeFetch(() => jsonResponse({ error: `upstream ${token}` }, 500)).fetch;
  const relay500 = relayFor({ RELAY_KEY: 'pair-key-fake', OWNER_EMAIL: 'owner@example.com' }, fetch500, now);
  const res500 = await relay500.fetch(pairRequest({ token }));
  assert.equal(res500.status, 502);
  const text500 = await res500.text();
  assert.match(text500, /Rocket login could not be verified/);
  assert.equal(text500.includes(token), false);

  const fetchThrow = makeFetch(() => {
    throw new Error(`network failed for ${token}`);
  }).fetch;
  const relayThrow = relayFor({ RELAY_KEY: 'pair-key-fake', OWNER_EMAIL: 'owner@example.com' }, fetchThrow, now);
  const resThrow = await relayThrow.fetch(pairRequest({ token }));
  assert.equal(resThrow.status, 502);
  const textThrow = await resThrow.text();
  assert.match(textThrow, /Rocket login could not be verified/);
  assert.equal(textThrow.includes(token), false);
});

test('POST /pair returns 503 when pairing config is missing and OPTIONS exposes POST CORS', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const token = makeJwt({ email: 'owner@example.com', exp: Math.floor(now.t / 1000) + 3600 });
  const { fetch, calls } = makeFetch(() => {
    throw new Error('upstream must not be called');
  });

  const noOwner = relayFor({ RELAY_KEY: 'pair-key-fake' }, fetch, now);
  assert.equal((await noOwner.fetch(pairRequest({ token }))).status, 503);
  const noKey = relayFor({ OWNER_EMAIL: 'owner@example.com' }, fetch, now);
  assert.equal((await noKey.fetch(pairRequest({ token }))).status, 503);
  assert.equal(calls.length, 0);

  const relay = relayFor({
    RELAY_KEY: 'pair-key-fake',
    OWNER_EMAIL: 'owner@example.com',
    RELAY_ALLOW_ORIGIN: 'https://shivam2014.github.io',
  }, fetch, now);
  const opts = await relay.fetch(new Request('https://relay.example/pair', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://shivam2014.github.io',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  }));
  assert.equal(opts.status, 204);
  assert.equal(opts.headers.get('access-control-allow-origin'), 'https://shivam2014.github.io');
  assert.match(opts.headers.get('access-control-allow-methods'), /POST/);
  assert.match(opts.headers.get('access-control-allow-headers'), /content-type/);

  const getPair = await relay.fetch(request('/pair'));
  assert.equal(getPair.status, 405);
  assert.match(getPair.headers.get('allow'), /POST/);
  assert.equal(calls.length, 0);
});

test('VELA_DATA_TOKEN fallback works for development and respects optional expiry', async () => {
  const now = fixedNow(Date.UTC(2026, 11, 25, 14, 0, 0));
  const { fetch, calls } = makeFetch((call) => {
    if (call.url === TOKEN_URL) throw new Error('token endpoint must not be called in token mode');
    if (call.url.includes('/v1/cme/ES1!/candles')) {
      assert.equal(call.headers['x-auth-luxalgo'], 'tok-fallback-fake');
      return jsonResponse(bars(now.t - 1000, 6000));
    }
    throw new Error('unexpected upstream call');
  });
  const relay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_DATA_TOKEN: 'tok-fallback-fake',
    VELA_DATA_TOKEN_EXPIRES: new Date(now.t + 600_000).toISOString(),
  }, fetch, now);
  const res = await relay.fetch(request('/state?symbols=ES', { key: 'test-key' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.symbols.ES.price, 6000);
  assert.equal(calls.filter((c) => c.url === TOKEN_URL).length, 0);

  const expiredRelay = relayFor({
    RELAY_KEY: 'test-key',
    VELA_DATA_TOKEN: 'tok-fallback-fake',
    VELA_DATA_TOKEN_EXPIRES: new Date(now.t - 1000).toISOString(),
  }, fetch, now);
  const expired = await expiredRelay.fetch(request('/state?symbols=ES', { key: 'test-key' }));
  assert.equal(expired.status, 503);
  const expiredBody = await expired.json();
  assert.equal(expiredBody.ok, false);
  assert.match(expiredBody.symbols.ES.error, /expired/i);
  assert.equal(JSON.stringify(expiredBody).includes('tok-fallback-fake'), false);
});
