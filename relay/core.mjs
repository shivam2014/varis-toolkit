// Dependency-free Vela live-quote relay core.
// Runs unchanged in Node 18+ and Cloudflare Workers (Web Fetch API).
//
// Security: RELAY_KEY, VELA_SESSION_COOKIE and VELA_DATA_TOKEN are read from
// env only. They are never logged or embedded in error messages; RELAY_KEY is
// returned only to a verified owner browser from POST /pair.

export const VERSION = 1;

export const DEFAULT_DATA_BASE = 'https://eu-west-3.01.data.prod.api.luxalgo.com';
export const DEFAULT_SYMBOLS = 'ES,NQ,MES,MNQ';
export const DEFAULT_ALLOW_ORIGIN = '*';
export const DEFAULT_ROCKET_API_BASE = 'https://api.rocketscooter.com/platform/api/v1';

const TOKEN_URL = 'https://vela.luxalgo.com/api/account/token';
const VELA_ORIGIN = 'https://vela.luxalgo.com';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DATA_TIMEOUT_MS = 7000;
const TOKEN_TIMEOUT_MS = 8000;
const ROCKET_TIMEOUT_MS = 8000;
const TOKEN_REFRESH_SKEW_MS = 60_000;
const TOKEN_FALLBACK_TTL_MS = 8 * 60_000;
const RETRY_DELAY_MS = 200;
const MAX_SYMBOLS = 12;

export const SYMBOL_MAP = Object.freeze({
  ES: 'ES1!',
  NQ: 'NQ1!',
  MES: 'MES1!',
  MNQ: 'MNQ1!',
});

// Module-level caches survive across requests within one Node process or
// Worker isolate. Keyed by the session cookie string; the value is never
// exposed. Bounded to avoid unbounded growth if the cookie is rotated.
const tokenCache = new Map();
const tokenInflight = new Map();
const MAX_TOKEN_CACHE = 8;

class RelayError extends Error {
  constructor(message, status = 502, code = 'relay') {
    super(message);
    this.name = 'RelayError';
    this.status = status;
    this.code = code;
  }
}

function corsHeaders(env) {
  const origin = String(env.RELAY_ALLOW_ORIGIN || DEFAULT_ALLOW_ORIGIN).trim() || DEFAULT_ALLOW_ORIGIN;
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
  };
  if (origin !== '*') headers.Vary = 'Origin';
  return headers;
}

function jsonResponse(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function safeEqual(a, b) {
  const sa = String(a);
  const sb = String(b);
  let diff = sa.length ^ sb.length;
  const n = Math.max(sa.length, sb.length);
  for (let i = 0; i < n; i += 1) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function bearerToken(request) {
  const raw = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(raw.trim());
  if (!m) return '';
  const token = m[1].trim();
  return /[\r\n]/.test(token) ? '' : token;
}

function safeMessage(err) {
  if (err instanceof RelayError) return err.message;
  return 'Vela request failed';
}

function parseExpiry(value, fallbackNow) {
  let ms = NaN;
  if (typeof value === 'number' && Number.isFinite(value)) {
    ms = value < 1e12 ? value * 1000 : value;
  } else if (typeof value === 'string' && value.trim()) {
    const s = value.trim();
    if (/^\d+(\.\d+)?$/.test(s)) {
      const n = Number(s);
      ms = n < 1e12 ? n * 1000 : n;
    } else {
      ms = Date.parse(s);
    }
  }
  if (!Number.isFinite(ms) || ms <= 0) ms = fallbackNow + TOKEN_FALLBACK_TTL_MS;
  return ms;
}

function parseOptionalExpiry(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  const ms = parseExpiry(value, 0);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function normalizeSymbol(raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return null;
  if (SYMBOL_MAP[s]) return { key: s, symbol: SYMBOL_MAP[s] };
  const m = /^([A-Z0-9]{1,10})1!$/.exec(s);
  if (m) return { key: m[1], symbol: s };
  return null;
}

function parseSymbols(rawList) {
  const entries = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (entries.length >= MAX_SYMBOLS) break;
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const norm = normalizeSymbol(text);
    const key = norm ? norm.key : text.toUpperCase().slice(0, 24);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!norm) entries.push({ key, symbol: text.toUpperCase().slice(0, 24), error: 'Unsupported symbol', status: 400 });
    else entries.push({ key, symbol: norm.symbol });
  }
  return entries;
}

function toEpochMs(value) {
  if (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value.trim())) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n < 1e12 ? n * 1000 : n;
}

function normalizeLastBar(json) {
  const bars = json && Array.isArray(json.bars) ? json.bars : null;
  if (!bars) throw new RelayError('Vela returned an unexpected quote response', 502, 'upstream');
  let best = null;
  for (const bar of bars) {
    if (!bar || typeof bar !== 'object') continue;
    const t = toEpochMs(bar.t);
    const o = Number(bar.o);
    const h = Number(bar.h);
    const l = Number(bar.l);
    const c = Number(bar.c);
    const vRaw = Number(bar.v ?? 0);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
    const candidate = { t, o, h, l, c, v: Number.isFinite(vRaw) ? vRaw : 0 };
    if (!best || candidate.t > best.t) best = candidate;
  }
  if (!best) throw new RelayError('Vela returned no usable bars', 502, 'upstream');
  return best;
}

async function fetchJson(url, options, timeoutMs, ctx, label) {
  const ctl = new AbortController();
  const timer = setTimeout(() => {
    try { ctl.abort(); } catch { /* ignore */ }
  }, timeoutMs);
  try {
    const res = await ctx.fetchImpl(url, { ...options, signal: ctl.signal });
    const status = Number(res && res.status) || 0;
    const ok = !!(res && res.ok);
    let json = null;
    if (res && typeof res.text === 'function') {
      const text = await res.text();
      if (text) {
        try { json = JSON.parse(text); } catch { json = null; }
      }
    } else if (res && typeof res.json === 'function') {
      try { json = await res.json(); } catch { json = null; }
    }
    return { status, ok, json };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    if (aborted) {
      const err = new RelayError(`${label} timed out`, 502, 'timeout');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    const err = new RelayError(`${label} failed`, 502, 'network');
    err.code = 'ENETWORK';
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshSessionToken(ctx) {
  const res = await fetchJson(TOKEN_URL, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Cookie: ctx.sessionCookie,
      Origin: VELA_ORIGIN,
      Referer: `${VELA_ORIGIN}/`,
      'User-Agent': BROWSER_UA,
    },
  }, TOKEN_TIMEOUT_MS, ctx, 'Vela token refresh');

  if (res.status === 401 || res.status === 403) {
    throw new RelayError('Vela session rejected; re-seed VELA_SESSION_COOKIE with the login helper', 503, 'config');
  }
  if (!res.ok) {
    throw new RelayError(`Vela token refresh returned HTTP ${res.status}`, 503, 'config');
  }
  const token = res.json && res.json.data && res.json.data.token;
  if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) {
    throw new RelayError('Vela token refresh returned no token', 503, 'config');
  }
  const expiresAt = parseExpiry(res.json.data.expiresAt, ctx.now());
  return { token, expiresAt };
}

async function getToken(ctx, force) {
  const nowMs = ctx.now();
  if (ctx.sessionCookie) {
    const key = ctx.sessionCookie;
    const cached = tokenCache.get(key);
    if (!force && cached && nowMs < cached.expiresAt - TOKEN_REFRESH_SKEW_MS) {
      return cached.token;
    }
    if (!force) {
      const pending = tokenInflight.get(key);
      if (pending) return (await pending).token;
    }
    if (force) {
      tokenCache.delete(key);
      tokenInflight.delete(key);
    }
    let pending;
    pending = refreshSessionToken(ctx);
    tokenInflight.set(key, pending);
    try {
      const entry = await pending;
      tokenCache.delete(key);
      tokenCache.set(key, entry);
      while (tokenCache.size > MAX_TOKEN_CACHE) {
        tokenCache.delete(tokenCache.keys().next().value);
      }
      return entry.token;
    } finally {
      if (tokenInflight.get(key) === pending) tokenInflight.delete(key);
    }
  }

  if (!ctx.dataToken) {
    throw new RelayError('Relay credentials are not configured', 503, 'config');
  }
  if (ctx.dataTokenExpires && nowMs >= ctx.dataTokenExpires) {
    throw new RelayError('Vela development token has expired; seed VELA_SESSION_COOKIE instead', 503, 'config');
  }
  return ctx.dataToken;
}

async function fetchDataWithRetry(url, token, ctx) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': BROWSER_UA,
    'x-auth-luxalgo': token,
  };
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetchJson(url, { method: 'GET', headers }, DATA_TIMEOUT_MS, ctx, 'Vela data request');
      if (res.status >= 500 && attempt === 0) {
        await ctx.sleep(RETRY_DELAY_MS);
        continue;
      }
      return res;
    } catch (e) {
      lastError = e;
      if (attempt === 0) {
        await ctx.sleep(RETRY_DELAY_MS);
        continue;
      }
      throw e;
    }
  }
  throw lastError || new RelayError('Vela data request failed', 502, 'network');
}

async function fetchQuote(symbol, ctx) {
  const url = `${ctx.dataBase}/v1/cme/${encodeURIComponent(symbol)}/candles?tfMin=1&partial=1&limit=3&session=extended`;
  let token = await getToken(ctx, false);
  let res = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    res = await fetchDataWithRetry(url, token, ctx);
    if ((res.status === 401 || res.status === 403) && attempt === 0) {
      token = await getToken(ctx, true);
      continue;
    }
    break;
  }
  if (!res || !res.ok) {
    if (res && (res.status === 401 || res.status === 403)) {
      throw new RelayError('Vela data API rejected the token', 502, 'upstream');
    }
    throw new RelayError(`Vela data API returned HTTP ${res ? res.status : 0}`, 502, 'upstream');
  }
  const lastBar = normalizeLastBar(res.json);
  const nowMs = ctx.now();
  return {
    symbol,
    price: lastBar.c,
    lastBar,
    ageMs: Math.max(0, nowMs - lastBar.t),
    session: 'extended',
  };
}

function parseOwnerEmails(raw) {
  return String(raw || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

function etDateYmd(nowMs) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(nowMs));
    const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    let text = binary;
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      text = new TextDecoder().decode(bytes);
    }
    const payload = JSON.parse(text);
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

async function verifyRocketLogin(token, ctx) {
  const payload = decodeJwtPayload(token);
  if (!payload) {
    throw new RelayError('Rocket login is not authorized for this relay', 401, 'auth');
  }
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const exp = Number(payload.exp);
  const nowSec = Math.floor(ctx.now() / 1000);
  if (!email || !Number.isFinite(exp) || exp <= nowSec || !ctx.ownerEmails.includes(email.toLowerCase())) {
    throw new RelayError('Rocket login is not authorized for this relay', 401, 'auth');
  }
  const date = etDateYmd(ctx.now());
  const url = `${ctx.rocketApiBase}/ddbands/${date}?tickerList=NQ`;
  let res;
  try {
    res = await fetchJson(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': BROWSER_UA,
        Authorization: `Bearer ${token}`,
      },
    }, ROCKET_TIMEOUT_MS, ctx, 'Rocket login verification');
  } catch {
    throw new RelayError('Rocket login could not be verified', 502, 'verification');
  }
  if (res.status === 401 || res.status === 403) {
    throw new RelayError('Rocket login is not authorized for this relay', 401, 'auth');
  }
  if (res.status !== 200) {
    throw new RelayError('Rocket login could not be verified', 502, 'verification');
  }
  return email;
}

async function pairResponse(request, ctx, cors) {
  if (!ctx.relayKey || !ctx.ownerEmails.length) {
    return jsonResponse({ ok: false, error: 'Relay pairing is not configured' }, 503, cors);
  }
  let body = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid request body' }, 400, cors);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'Invalid request body' }, 400, cors);
  }
  const raw = typeof body.token === 'string'
    ? body.token
    : typeof body.rocketToken === 'string'
      ? body.rocketToken
      : '';
  if (!raw.trim()) {
    return jsonResponse({ ok: false, error: 'Rocket login is not authorized for this relay' }, 401, cors);
  }
  try {
    const owner = await verifyRocketLogin(raw, ctx);
    return jsonResponse({ ok: true, relayKey: ctx.relayKey, owner }, 200, cors);
  } catch (err) {
    if (err instanceof RelayError) {
      return jsonResponse({ ok: false, error: err.message }, err.status, cors);
    }
    return jsonResponse({ ok: false, error: 'Rocket login could not be verified' }, 502, cors);
  }
}

export function createRelay(env = {}, deps = {}) {
  const config = env || {};
  const fetchImpl = deps.fetch || ((...args) => globalThis.fetch(...args));
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const ctx = {
    fetchImpl,
    now,
    sleep,
    relayKey: String(config.RELAY_KEY || ''),
    sessionCookie: String(config.VELA_SESSION_COOKIE || '').trim(),
    dataToken: String(config.VELA_DATA_TOKEN || '').trim(),
    dataTokenExpires: parseOptionalExpiry(config.VELA_DATA_TOKEN_EXPIRES),
    dataBase: String(config.VELA_DATA_BASE || DEFAULT_DATA_BASE).trim().replace(/\/+$/, '') || DEFAULT_DATA_BASE,
    ownerEmails: parseOwnerEmails(config.OWNER_EMAIL),
    rocketApiBase: String(config.ROCKET_API_BASE || DEFAULT_ROCKET_API_BASE).trim().replace(/\/+$/, '') || DEFAULT_ROCKET_API_BASE,
  };

  async function stateResponse(url, cors) {
    const symbolsParam = url.searchParams.get('symbols');
    const rawList = symbolsParam != null && symbolsParam.trim() !== ''
      ? symbolsParam.split(',')
      : String(config.VELA_SYMBOLS || DEFAULT_SYMBOLS).split(',');
    const entries = parseSymbols(rawList);
    if (!entries.length) {
      return jsonResponse({ ok: false, asOf: new Date(ctx.now()).toISOString(), source: 'vela', symbols: {}, error: 'No valid symbols requested' }, 400, cors);
    }

    const results = await Promise.all(entries.map(async (entry) => {
      if (entry.error) {
        return { entry, value: { symbol: entry.symbol, error: entry.error }, status: entry.status };
      }
      try {
        const quote = await fetchQuote(entry.symbol, ctx);
        return { entry, value: quote, status: 200 };
      } catch (err) {
        return {
          entry,
          value: { symbol: entry.symbol, error: safeMessage(err) },
          status: err instanceof RelayError ? err.status : 502,
        };
      }
    }));

    const symbols = {};
    for (const r of results) symbols[r.entry.key] = r.value;
    const failed = results.filter((r) => r.value.error);
    const allFailed = failed.length === results.length;
    const asOf = new Date(ctx.now()).toISOString();

    if (allFailed) {
      const allInvalid = results.every((r) => r.status === 400);
      const allConfig = results.every((r) => r.status === 503);
      const status = allInvalid ? 400 : allConfig ? 503 : 502;
      const error = allInvalid
        ? 'No valid symbols requested'
        : allConfig
          ? 'Vela relay credentials are unavailable'
          : 'All requested symbols failed';
      return jsonResponse({ ok: false, asOf, source: 'vela', symbols, error }, status, cors);
    }

    return jsonResponse({ ok: true, asOf, source: 'vela', symbols }, 200, cors);
  }

  async function fetch(request) {
    const cors = corsHeaders(config);
    const method = String(request && request.method ? request.method : 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    let url;
    try {
      url = new URL(request.url);
    } catch {
      return jsonResponse({ ok: false, error: 'Bad request' }, 400, cors);
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (method === 'GET' && pathname === '/health') {
      return jsonResponse({ ok: true, version: VERSION }, 200, cors);
    }

    if (pathname === '/pair') {
      if (method !== 'POST') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { ...cors, Allow: 'POST, OPTIONS' });
      }
      return pairResponse(request, ctx, cors);
    }

    if (pathname === '/state') {
      if (method !== 'GET') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { ...cors, Allow: 'GET, OPTIONS' });
      }
      if (!ctx.relayKey) {
        return jsonResponse({ ok: false, error: 'Relay is not configured' }, 503, cors);
      }
      const provided = bearerToken(request);
      if (!provided || !safeEqual(provided, ctx.relayKey)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, { ...cors, 'WWW-Authenticate': 'Bearer' });
      }
      return stateResponse(url, cors);
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
  }

  return { fetch };
}

export function handleRequest(request, env = {}, deps = {}) {
  return createRelay(env, deps).fetch(request);
}
