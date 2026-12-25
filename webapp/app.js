// VARIS Pull: standalone browser app.
// Pulls the Rocket Scooter block directly from the platform APIs using a
// charting-platform login token. No server, no other device.

export const API = 'https://api.rocketscooter.com/platform/api/v1';
export const MAP_API = 'https://api.rocketscooter.com/rsindicator-api/monthly-map';
export const WS_URL = 'wss://api.rocketscooter.com/rsindicator';
export const CHARTING_LOGIN = 'https://rocket.place/auth/charting-platform';
export const CHARTING_KEY = 'tradingview-i90oklsjhb2yxjfv';

export const CODE_MAP = { 17: 'ZB', 21: 'ZN', C: 'ZC', AD: '6A', NE: '6N', '6EM': '6E' };

export const ETF_MAP = {
  NQ: 'QQQ', MNQ: 'QQQ', ES: 'SPY', MES: 'SPY', YM: 'DIA', MYM: 'DIA',
  RTY: 'IWM', M2K: 'IWM', GC: 'GLD', MGC: 'GLD', MQO: 'GLD',
  SI: 'SLV', QI: 'SLV', CL: 'USO', QM: 'USO', NG: 'UNG', VX: 'UVXY',
};

export const TICKERS = [
  'NQ', 'MNQ', 'MES', 'ES', 'YM', 'RTY', 'M2K', 'GC', 'SI', 'CL', 'NG', 'VX',
  'HG', 'RB', 'HO', 'PL', 'ZS', 'UB', 'HE', 'BTC', 'LN', 'YK', 'IBV',
  '6EM', 'C', '17', '21', 'AD', 'NE',
];

export const TICKERS_CORE = [
  'NQ', 'ES', 'YM', 'RTY', 'GC', 'SI', 'CL', 'NG', 'VX', 'HG', 'RB', 'HO',
  'PL', 'UB', 'HE', 'BTC', '6EM', 'C', '17', '21', 'AD', 'NE',
];

export const CUTOFF_MINS = 17 * 60 + 35; // 17:35 ET
export const HP_OPEN_MINS = 9 * 60 + 30;
export const HP_CLOSE_MINS = 17 * 60;
export const HP_BELL_END_SECS = 9 * 3600 + 32 * 60 + 30; // 09:32:30 ET

// ── time helpers (America/New_York) ─────────────────────────────────────────

export function etParts(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const g = (t) => p.find((x) => x.type === t)?.value ?? '';
  const hour = Number(g('hour'));
  const minute = Number(g('minute'));
  return {
    ymd: `${g('year')}-${g('month')}-${g('day')}`,
    mins: hour * 60 + minute,
    secs: hour * 3600 + minute * 60 + Number(g('second') || 0),
    hhmm: `${g('hour')}:${g('minute')}`,
    dow: g('weekday'),
  };
}

// Data for the session starting at 18:00 ET is published at 17:30 ET the
// same calendar day; before 17:35 ET the current session is still yesterday.
export function expectedSessionDate(now = new Date()) {
  const { ymd, mins } = etParts(now);
  const d = new Date(`${ymd}T00:00:00Z`);
  if (mins < CUTOFF_MINS) d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function alternateSessionDate(expected, now = new Date()) {
  const { ymd } = etParts(now);
  const d = new Date(`${expected}T00:00:00Z`);
  if (expected === ymd) d.setUTCDate(d.getUTCDate() - 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function isWeekday(dow) {
  return dow === 'Mon' || dow === 'Tue' || dow === 'Wed' || dow === 'Thu' || dow === 'Fri';
}

export function isOptionsWindow(et) {
  return isWeekday(et.dow) && et.mins >= HP_OPEN_MINS && et.mins <= HP_CLOSE_MINS;
}

export function bellDeadline(now = new Date()) {
  const et = etParts(now);
  if (!isWeekday(et.dow) || et.mins < HP_OPEN_MINS || et.mins > HP_OPEN_MINS + 5) return 0;
  if (et.secs >= HP_BELL_END_SECS) return 0;
  return now.getTime() + (HP_BELL_END_SECS - et.secs) * 1000;
}

export function thirdFridayOf(year, month) {
  const d = new Date(Date.UTC(year, month - 1, 1));
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 14);
  return d;
}

export function nextMonthlyExp(now = new Date()) {
  const { ymd } = etParts(now);
  const [y, m] = ymd.split('-').map(Number);
  const today = new Date(`${ymd}T00:00:00Z`);
  let d = thirdFridayOf(y, m);
  if (d < today) d = m === 12 ? thirdFridayOf(y + 1, 1) : thirdFridayOf(y, m + 1);
  return d.toISOString().slice(0, 10);
}

export function nextSessionDate(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

// Per-trading-day pull phases:
//   globex  pre-open block, from the 17:35 ET publication until 09:29:59 ET
//   open30  09:30:00–09:34:59 ET (waits for the opening print / book)
//   open35  09:35:00–17:34:59 ET (final session block)
export function slotFor(now = new Date()) {
  const et = etParts(now);
  const date = expectedSessionDate(now);
  if (et.mins >= CUTOFF_MINS) return { date, phase: 'globex', rank: 1 };
  if (isWeekday(et.dow)) {
    if (et.mins >= 575) return { date, phase: 'open35', rank: 3 };
    if (et.mins >= 570) return { date, phase: 'open30', rank: 2 };
  }
  return { date, phase: 'globex', rank: 1 };
}

export function slotLabel(phase) {
  if (phase === 'open30') return '09:30 ET';
  if (phase === 'open35') return '09:35 ET';
  return 'pre-open 17:35 ET';
}

export function needsRefresh(cache, due) {
  return !cache
    || cache.date !== due.date
    || !Number.isFinite(Number(cache.phaseRank))
    || Number(cache.phaseRank) < Number(due.rank);
}

// ── Vela relay helpers (pure) ───────────────────────────────────────────────

export function relayBaseUrl(raw) {
  const text = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!text) return '';
  try {
    const u = new URL(text);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return text;
  } catch {
    return '';
  }
}

export function relayAgeText(ageMs) {
  const n = Math.max(0, Number(ageMs) || 0);
  if (n < 1000) return 'now';
  if (n < 60000) return `${Math.round(n / 1000)}s ago`;
  if (n < 3600000) return `${Math.floor(n / 60000)}m ago`;
  if (n < 86400000) return `${Math.floor(n / 3600000)}h ago`;
  return `${Math.floor(n / 86400000)}d ago`;
}

export function relayQuoteText(key, entry) {
  if (!entry) return `${key} —`;
  if (entry.error) return `${key} err`;
  const price = Number(entry.price);
  return `${key} ${Number.isFinite(price) ? price.toFixed(2) : '—'}`;
}

export function isRelayStale(ageMs, thresholdMs = 120000) {
  const age = Number(ageMs);
  return !Number.isFinite(age) || age > thresholdMs;
}

// ── tick arithmetic ──────────────────────────────────────────────────────────

export function decimalsOf(value) {
  const s = String(value);
  const e = s.indexOf('e');
  if (e >= 0) {
    const exp = Number(s.slice(e + 1));
    const mant = s.slice(0, e);
    const frac = mant.includes('.') ? mant.split('.')[1].length : 0;
    return Math.max(0, frac - exp);
  }
  return s.includes('.') ? s.length - s.indexOf('.') - 1 : 0;
}

export function tickDecimals(tick) {
  return decimalsOf(tick);
}

export function roundToTick(value, tick) {
  const t = Number(tick);
  const v = Number(value);
  if (!Number.isFinite(v) || !Number.isFinite(t) || t <= 0) return 0;
  const d = tickDecimals(t);
  const f = Math.floor(v / t + 1e-9);
  return Number((f * t).toFixed(d));
}

export function roundPrice(value, tick) {
  return Number(Number(value).toFixed(tickDecimals(tick)));
}

// ── contract months ─────────────────────────────────────────────────────────

export const MONTH_CODE = { F: 1, G: 2, H: 3, J: 4, K: 5, M: 6, N: 7, Q: 8, U: 9, V: 10, X: 11, Z: 12 };
export const ROLLS_EARLY = new Set(['GC', 'MGC', 'MQO', 'SI', 'QI', 'SIL', 'HG', 'PL', 'CL', 'QM', 'NG', 'RB', 'HO']);
export const ROLL_EARLY = new Set(['NQ', 'MNQ', 'ES', 'MES', 'YM', 'MYM', 'RTY', 'M2K']);
export const ROLL_DAYS = 8;

export function monthParts(key) {
  const m = /^([FGHJKMNQUVXZ])(\d{2})$/.exec(String(key).trim().toUpperCase());
  if (!m) return null;
  return { code: m[1] + m[2], month: MONTH_CODE[m[1]], year: 2000 + Number(m[2]) };
}

export function thirdFriday(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const toFriday = (5 - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month - 1, 1 + toFriday + 14));
}

export function lastWeekdayBefore(year, month) {
  const d = new Date(Date.UTC(year, month - 1, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

export function expiryOf(root, p) {
  if (root === 'VX') {
    const y = p.month === 12 ? p.year + 1 : p.year;
    const m = p.month === 12 ? 1 : p.month + 1;
    const d = thirdFriday(y, m);
    d.setUTCDate(d.getUTCDate() - 30);
    return d;
  }
  return ROLLS_EARLY.has(root) ? lastWeekdayBefore(p.year, p.month) : thirdFriday(p.year, p.month);
}

export function pickFront(root, keys, todayIso) {
  const today = new Date(`${todayIso}T00:00:00Z`);
  const parsed = keys.map(monthParts).filter(Boolean)
    .map((p) => ({ ...p, expiry: expiryOf(root, p) }));
  const live = parsed.filter((p) => p.expiry > today).sort((a, b) => a.expiry - b.expiry);
  if (live.length) {
    let at = 0;
    if (ROLL_EARLY.has(root) && live.length > 1) {
      const days = (live[0].expiry - today) / 86400000;
      if (days <= ROLL_DAYS) at = 1;
    }
    return { chosen: live[at], dropped: parsed.filter((p) => p.expiry <= today) };
  }
  const byDate = [...parsed].sort((a, b) => a.year - b.year || a.month - b.month);
  return { chosen: byDate[byDate.length - 1] ?? null, dropped: [] };
}

// ── payload parsing ─────────────────────────────────────────────────────────

export function rowsFromDdBands(records, todayIso) {
  const rows = [];
  for (const rec of Array.isArray(records) ? records : []) {
    const months = Object.keys(rec?.closePrice || {});
    if (!months.length) continue;
    const code = String(rec.exchangeSymbol || rec.symbol || '').trim();
    const root = CODE_MAP[code] || code;
    if (!root) continue;

    const pick = pickFront(root, months, todayIso);
    const front = pick.chosen?.code ?? months[0];
    const close = Number(rec.closePrice[front]);
    const riMonths = Object.keys(rec.ri || {});
    const rawRi = Number(rec.ri?.[front] ?? (riMonths.length ? rec.ri[riMonths[0]] : NaN));
    const tick = Number(rec.tickSize) > 0 ? Number(rec.tickSize) : 1;
    if (!Number.isFinite(close) || !Number.isFinite(rawRi)) continue;

    const map = months
      .map((k) => ({ p: monthParts(k), px: Number(rec.closePrice[k]) }))
      .filter((x) => x.p && Number.isFinite(x.px) && x.px > 0)
      .map((x) => ({ code: x.p.code, px: roundPrice(x.px, tick) }));

    rows.push({ root, tick, close, rawRi, month: front, months: map, dropped: pick.dropped.map((d) => d.code) });
  }
  return rows;
}

export function dynFrom(records) {
  const by = {};
  for (const rec of Array.isArray(records) ? records : []) {
    const etf = String(rec?.symbol || '').toUpperCase();
    if (!etf) continue;
    const close = Number(rec.close);
    if (rec.mode === 'weekly') {
      const hp = Number(rec.hp);
      if (!Number.isFinite(hp)) continue;
      by[etf] = { ...(by[etf] || {}), hp, close };
    } else if (rec.mode === 'monthly') {
      const mhp = Number(rec.hp);
      if (!Number.isFinite(mhp)) continue;
      by[etf] = { ...(by[etf] || {}), mhp, closeM: close };
    }
  }
  return by;
}

export function buildEntries(rows, dynBy = {}, hpaBy = {}, zoneBy = {}) {
  const out = [];
  const seen = new Set();

  for (const row of Array.isArray(rows) ? rows : []) {
    const root = row?.root;
    if (!root || seen.has(root)) continue;
    if (!Number.isFinite(Number(row.rawRi)) || !Number.isFinite(Number(row.close))) continue;

    const tick = Number(row.tick) > 0 ? Number(row.tick) : 1;
    const close = Number(row.close);
    const ri = roundToTick(row.rawRi, tick);
    const ddU = roundPrice(close + ri, tick);
    const ddL = roundPrice(close - ri, tick);

    let dynHP = 0;
    let dynMHP = 0;
    const dyn = dynBy?.[ETF_MAP[root]];
    if (dyn) {
      const weekClose = Number(dyn.close);
      const monthClose = Number(dyn.closeM) > 0 ? Number(dyn.closeM) : weekClose;
      if (weekClose > 0 && Number.isFinite(Number(dyn.hp))) {
        dynHP = roundToTick(Number(dyn.hp) * (close / weekClose), tick);
      }
      if (monthClose > 0 && Number.isFinite(Number(dyn.mhp))) {
        dynMHP = roundToTick(Number(dyn.mhp) * (close / monthClose), tick);
      }
    }

    let hp = 0;
    let mhp = 0;
    const opt = hpaBy?.[ETF_MAP[root]];
    if (opt && Number(opt.prevClose) > 0) {
      const k = close / Number(opt.prevClose);
      if (Number.isFinite(Number(opt.hp))) hp = roundToTick(Number(opt.hp) * k, tick);
      if (Number.isFinite(Number(opt.mhp))) mhp = roundToTick(Number(opt.mhp) * k, tick);
    }

    const map = (row.months ?? []).map((m) => `${m.code}:${m.px}`).join('|');
    const fields = [ri, ddU, ddL, dynHP, dynMHP, hp, mhp, 0, 0, 0, 0];
    if (map) fields.push(map);
    if (row.month) fields.push(row.month);
    const opt0 = hpaBy?.[ETF_MAP[root]];
    fields.push(opt0 ? opt0.hp : 0, opt0 ? opt0.mhp : 0, opt0 ? opt0.prevClose : 0);
    const zones = zoneBy?.[ETF_MAP[root]];
    if (zones && opt0 && Number(opt0.open) > 0) {
      fields.push(Number(opt0.open), zones);
    }

    seen.add(root);
    out.push({ root, month: row.month, fields, map });
  }

  return out.sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
}

export function buildBlock(rows, dynBy = {}, hpaBy = {}, zoneBy = {}) {
  return buildEntries(rows, dynBy, hpaBy, zoneBy)
    .map((e) => `${e.root}=${e.fields.join('/')}`)
    .join(', ');
}

export function decodeJwtExp(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    const data = JSON.parse(atob(padded));
    return Number(data.exp) * 1000 || 0;
  } catch {
    return 0;
  }
}

// ── auth and network ────────────────────────────────────────────────────────

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
    this.isAuth = true;
  }
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

export async function loginCharting(email, password, fetchImpl = fetch) {
  const res = await timedFetch(CHARTING_LOGIN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, key: CHARTING_KEY }),
  }, 20000, fetchImpl);
  let j = null;
  try { j = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const detail = (j && (j.message || j.error)) || `status ${res.status}`;
    throw new Error(`Login failed: ${detail}`);
  }
  const token = j?.token || j?.access_token || j?.accessToken;
  if (!token) throw new Error('Login returned no token');
  return token;
}

async function timedFetch(url, opts = {}, timeoutMs = 30000, fetchImpl = fetch) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...opts, signal: ctl.signal });
  } catch (e) {
    if (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))) {
      const err = new Error(`request timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.transient = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function isTransient(e) {
  const s = String(e?.code || e?.message || '') + ' ' + String(e?.cause?.code || '');
  return e?.transient
    || /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|UND_ERR|fetch failed|Failed to fetch|Load failed|NetworkError|network error|socket hang up|timed? out/i.test(s);
}

export async function api(pathname, { token, method = 'GET', body, fetchImpl = fetch } = {}) {
  const payload = body ? JSON.stringify(body) : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await timedFetch(API + pathname, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: payload,
      }, 30000, fetchImpl);
      const text = await res.text();
      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`${method} ${pathname} → ${res.status} ${text.slice(0, 200)}`);
      }
      if (!res.ok) {
        const err = new Error(`${method} ${pathname} → ${res.status} ${text.slice(0, 200)}`);
        if (attempt < 2 && res.status >= 500) {
          await sleep(800 * (attempt + 1));
          continue;
        }
        throw err;
      }
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${method} ${pathname} → invalid JSON: ${text.slice(0, 200)}`);
      }
    } catch (e) {
      if (e instanceof AuthError) throw e;
      if (attempt < 2 && isTransient(e)) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw e;
    }
  }
}

export async function fetchDdBands(date, token, { fetchImpl = fetch, onLog = () => {} } = {}) {
  try {
    return await api(`/ddbands/${date}?tickerList=${TICKERS.join(',')}`, { token, fetchImpl });
  } catch (e) {
    if (e instanceof AuthError || !/→ 400\b/.test(e.message)) throw e;
    onLog('ddbands rejected the full ticker list, retrying with the core list');
    return api(`/ddbands/${date}?tickerList=${TICKERS_CORE.join(',')}`, { token, fetchImpl });
  }
}

export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function hpaLevels({ token, etfs, date, monthlyExp, deadline = 0, fetchImpl = fetch, log = () => {} }) {
  const out = {};
  await pool(etfs, 3, async (etf) => {
    try {
      const body = { symbol: etf.toLowerCase(), filter: 'auto', mode: 'weekly', monthlyExp, date };
      const post = () => api('/hpa', { token, method: 'POST', body, fetchImpl });
      let j = await post();
      if (!j || j.error || !(Number(j.man_HP) > 0)) {
        await sleep(1200);
        j = await post();
      }
      while (deadline > 0 && Date.now() < deadline) {
        const hasBook = j && !j.error && Number(j.PrevDayClose) > 0 && (Number(j.man_HP) > 0 || Number(j.man_MHP) > 0);
        const open = Number(j?.LastOpen);
        if (hasBook && open > 0) break;
        if (j && j.error === 'Not Supported') break;
        await sleep(Math.min(3000, Math.max(500, deadline - Date.now())));
        j = await post();
      }
      const hp = Number(j?.man_HP);
      const mhp = Number(j?.man_MHP);
      const prevClose = Number(j?.PrevDayClose);
      const open = Number(j?.LastOpen) || 0;
      if (j && !j.error && prevClose > 0 && (hp > 0 || mhp > 0)) {
        out[etf] = { hp: hp > 0 ? hp : 0, mhp: mhp > 0 ? mhp : 0, prevClose, open: open > 0 ? open : 0 };
      } else {
        log(`hpa ${etf} empty: ${j && j.error ? j.error : `hp=${j?.man_HP} mhp=${j?.man_MHP} prev=${j?.PrevDayClose}`}`);
      }
    } catch (e) {
      if (e instanceof AuthError) throw e;
      log(`hpa ${etf} skipped: ${e.message}`);
    }
  });
  return out;
}

// One socket subscription. Matches the Node client in scripts/liq.mjs.
export function liqMapBrowser(etf, token, waitMs = 8000, WebSocketImpl = globalThis.WebSocket) {
  if (!WebSocketImpl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const shapes = [];
    let requestSent = false;
    let done = false;
    let timer = null;
    let ws = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { ws?.close(); } catch { /* ignore */ }
      if (!ok || !shapes.length) return resolve(null);

      const sessions = new Map();
      for (const s of shapes) {
        const t = Number(s.params.fromTime);
        if (!Number.isFinite(t)) continue;
        if (!sessions.has(t)) sessions.set(t, []);
        sessions.get(t).push(s);
      }
      if (sessions.size === 0) return resolve(null);
      const newest = [...sessions.keys()].sort((a, b) => b - a)[0];
      const rows = sessions.get(newest);
      const line = (title) => {
        const s = rows.find((r) => r.title === title);
        return s ? Number(s.params.fromPrice) : 0;
      };
      const zones = [];
      const zseen = new Set();
      for (const r of rows) {
        if (r.title !== 'Bull Zone' && r.title !== 'Bear Zone') continue;
        const lo = Number(r.params.fromPrice);
        const hi = Number(r.params.toPrice);
        if (!(hi > lo)) continue;
        const key = `${r.title}:${lo}:${hi}`;
        if (zseen.has(key)) continue;
        zseen.add(key);
        zones.push({ kind: r.title === 'Bear Zone' ? 'BEAR' : 'BULL', lo, hi });
      }
      resolve({
        fromTime: newest,
        open: line('Open'),
        prevClose: line('PrevDayClose'),
        hp: line('HP'),
        mhp: line('MHP'),
        zones,
      });
    };
    try {
      ws = new WebSocketImpl(WS_URL);
    } catch {
      resolve(null);
      return;
    }
    timer = setTimeout(() => finish(false), waitMs);
    ws.onopen = () => {
      try { ws.send(`hello@rsindicator:${token}`); } catch { finish(false); }
    };
    ws.onmessage = (ev) => {
      const raw = String(ev.data || '').trim().replace(/^"|"$/g, '');
      if (!raw || raw.includes('ping') || raw === 'REQ_OK' || raw.startsWith('Subscribed to')) {
        if (raw === 'REQ_OK' && !requestSent) {
          requestSent = true;
          try { ws.send(`subscribe@rsindicator|${etf}:${token}`); } catch { finish(false); }
        }
        return;
      }
      if (raw.includes('auth-failed')) return finish(false);
      try {
        const arr = JSON.parse(raw);
        for (const s of Array.isArray(arr) ? arr : [arr]) {
          if (s && s.title && s.params) shapes.push(s);
        }
      } catch { /* ignore partial frames */ }
      if (shapes.some((s) => s.title === 'Bull Zone' || s.title === 'Bear Zone')) {
        setTimeout(() => finish(true), 400);
      }
    };
    ws.onerror = () => finish(false);
    ws.onclose = () => { if (!done) finish(shapes.length > 0); };
  });
}

export async function monthlyZones(etf, sessionDate, fetchImpl = fetch, log = () => {}) {
  try {
    const res = await timedFetch(`${MAP_API}?symbol=${encodeURIComponent(etf)}&date=${sessionDate}`, {}, 20000, fetchImpl);
    if (!res.ok) return '';
    const list = await res.json();
    const groups = new Map();
    for (const it of Array.isArray(list) ? list : []) {
      if (it?.shape !== 'rectangle' || !it?.params) continue;
      const title = String(it.title || '').toUpperCase();
      if (!title.includes('BULL ZONE') && !title.includes('BEAR ZONE')) continue;
      const lo = Number(it.params.fromPrice);
      const hi = Number(it.params.toPrice);
      if (!(hi > lo) || !(lo > 0)) continue;
      const g = groups.get(it.params.fromTime) ?? [];
      g.push({ kind: title.includes('BEAR') ? 'BEAR' : 'BULL', lo, hi });
      groups.set(it.params.fromTime, g);
    }
    if (groups.size === 0) return '';

    const etDay = (ms) => new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(ms));

    let pick = null;
    for (const [start, zones] of groups) {
      if (etDay(Number(start)) === sessionDate) { pick = { start: Number(start), zones }; break; }
    }
    if (!pick) {
      for (const [start, zones] of groups) {
        const s = Number(start);
        if (etDay(s) <= sessionDate && (!pick || s > pick.start)) pick = { start: s, zones };
      }
    }
    if (!pick) return '';
    return pick.zones.map((z) => `${z.kind}:${z.lo}-${z.hi}`).join('|');
  } catch (e) {
    log(`monthly-map ${etf} skipped: ${e.message}`);
    return '';
  }
}

// ── the pull ────────────────────────────────────────────────────────────────

export async function pullLevels({
  token,
  now = new Date(),
  fetchImpl = fetch,
  WebSocketImpl = globalThis.WebSocket,
  onLog = () => {},
} = {}) {
  const log = (m) => onLog(String(m));
  if (!token) throw new AuthError('No charting token');

  const et = etParts(now);
  const expected = expectedSessionDate(now);
  log(`ET ${et.dow} ${et.hhmm} — expected session ${expected}`);

  let date = expected;
  let dd = await fetchDdBands(expected, token, { fetchImpl, onLog: log });
  if (!Array.isArray(dd) || !dd.length) {
    const other = alternateSessionDate(expected, now);
    log(`ddbands ${expected} is empty — trying ${other}`);
    dd = await fetchDdBands(other, token, { fetchImpl, onLog: log });
    if (Array.isArray(dd) && dd.length) date = other;
    else dd = [];
  }
  if (!dd.length) {
    throw new Error(`No ddbands data for ${expected} or ${alternateSessionDate(expected, now)} — nothing published yet.`);
  }
  const stale = date !== expected;
  if (stale) log(`WARNING: stale data (${date}) — expected ${expected}`);

  const base = new Date(`${et.ymd}T00:00:00Z`);
  const dynDates = [...new Set([date, ...Array.from({ length: 4 }, (_, i) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() - i);
    return d.toISOString().slice(0, 10);
  })])].sort();
  const dynLists = await pool(dynDates, 2, async (d) => {
    try {
      const j = await api(`/dyn-hp/${d}`, { token, fetchImpl });
      return Array.isArray(j) ? j : [];
    } catch (e) {
      if (e instanceof AuthError) throw e;
      log(`dyn-hp ${d} skipped: ${e.message}`);
      return [];
    }
  });
  const dynBy = dynFrom(dynLists.flat());
  log(`dyn-hp ${date}: ${Object.keys(dynBy).length} ETFs`);

  const rows = rowsFromDdBands(dd, et.ymd);
  if (!rows.length) throw new Error(`ddbands ${date} returned no usable RI rows.`);

  let hpaBy = {};
  let zoneBy = {};
  let hpaSource = null;
  let optionsSkipped = false;
  const stats = { etfs: 0, hpa: 0, liq: 0, zones: 0 };

  if (isOptionsWindow(et) && date === expected) {
    const etfs = [...new Set(rows.map((r) => ETF_MAP[r.root]).filter(Boolean))];
    stats.etfs = etfs.length;
    const exp = nextMonthlyExp(now);
    const deadline = bellDeadline(now);
    if (deadline > 0) log('waiting for the 09:30 HP/MHP book (through 09:32:30 ET)…');
    hpaBy = await hpaLevels({ token, etfs, date, monthlyExp: exp, deadline, fetchImpl, log });
    const hpaDirect = Object.keys(hpaBy).length;
    log(`hpa ${date}: ${hpaDirect}/${etfs.length} ETFs (exp ${exp})`);
    const sessionDate = nextSessionDate(date);

    const liqBy = {};
    for (const etf of etfs) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let m = null;
        try { m = await liqMapBrowser(etf, token, 8000, WebSocketImpl); } catch { m = null; }
        if (m) { liqBy[etf] = m; break; }
        await sleep(500);
      }
      const got = liqBy[etf];
      log(`socket ${etf}: ${got ? `${got.zones.length} zones, open ${got.open}` : 'no data'}`);
    }
    stats.liq = Object.keys(liqBy).length;
    const lMissing = etfs.filter((e) => !liqBy[e]);
    log(`liqmap ${date}: ${stats.liq}/${etfs.length} ETFs${lMissing.length ? ` (missing ${lMissing.join(', ')})` : ''}`);

    for (const etf of etfs) {
      const m = liqBy[etf];
      if (m && m.zones.length) {
        zoneBy[etf] = m.zones.map((z) => `${z.kind}:${z.lo}-${z.hi}`).join('|');
        if (m.hp > 0 && m.mhp > 0 && m.prevClose > 0) {
          hpaBy[etf] = { hp: m.hp, mhp: m.mhp, prevClose: m.prevClose, open: m.open };
        }
        continue;
      }
      const zones = await monthlyZones(etf, sessionDate, fetchImpl, log);
      const openNow = Number(hpaBy[etf]?.open) || Number(m?.open) || 0;
      if (openNow > 0) {
        if (hpaBy[etf]) hpaBy[etf].open = openNow;
        else if (Number(m?.prevClose) > 0) {
          hpaBy[etf] = { hp: 0, mhp: 0, prevClose: Number(m.prevClose), open: openNow };
        }
      }
      if (zones && openNow > 0) zoneBy[etf] = zones;
    }
    stats.zones = Object.keys(zoneBy).length;
    const zMissing = etfs.filter((e) => !zoneBy[e]);
    log(`zones ${date}: ${stats.zones}/${etfs.length} ETFs${zMissing.length ? ` (missing ${zMissing.join(', ')})` : ''}`);
    stats.hpa = Object.keys(hpaBy).length;
    if (stats.hpa) hpaSource = date;
  } else {
    optionsSkipped = true;
    log('hpa skipped — outside 09:30–17:00 ET on a weekday, or data is not for the open session');
    stats.etfs = new Set(rows.map((r) => ETF_MAP[r.root]).filter(Boolean)).size;
  }

  const entries = buildEntries(rows, dynBy, hpaBy, zoneBy);
  const block = buildBlock(rows, dynBy, hpaBy, zoneBy);
  log(`session ${date} · ${entries.length} symbols · ${block.length} chars`);

  return {
    date,
    expected,
    stale,
    fetchedAt: new Date().toISOString(),
    block,
    entries,
    symbols: entries.length,
    sources: { ddbands: date, dynhp: date, hpa: hpaSource },
    stats,
    optionsSkipped,
  };
}

// ── browser UI ──────────────────────────────────────────────────────────────

function initUi() {
  const $ = (id) => document.getElementById(id);
  const el = {
    status: $('status'),
    loginCard: $('loginCard'),
    appCard: $('appCard'),
    email: $('email'),
    password: $('password'),
    remember: $('remember'),
    loginBtn: $('loginBtn'),
    loginMsg: $('loginMsg'),
    pullBtn: $('pullBtn'),
    logoutBtn: $('logoutBtn'),
    meta: $('meta'),
    cacheNote: $('cacheNote'),
    progress: $('progress'),
    progressText: $('progressText'),
    warn: $('warn'),
    result: $('result'),
    summary: $('summary'),
    block: $('block'),
    copyBtn: $('copyBtn'),
    log: $('log'),
    tabs: $('tabs'),
    liveCard: $('liveCard'),
    liveStatus: $('liveStatus'),
    liveSeg: $('liveSeg'),
    lvHG: $('lvHG'),
    lvMHP: $('lvMHP'),
    lvHP: $('lvHP'),
    lvDD: $('lvDD'),
    lvARB: $('lvARB'),
    liveSub: $('liveSub'),
    liveCanvas: $('liveCanvas'),
    liveFit: $('liveFit'),
    liveMinus: $('liveMinus'),
    livePlus: $('livePlus'),
    liveClock: $('liveClock'),
    tzSelect: $('tzSelect'),
    liveErr: $('liveErr'),
    velaLive: $('velaLive'),
    velaStatus: $('velaStatus'),
    velaES: $('velaES'),
    velaNQ: $('velaNQ'),
    velaAge: $('velaAge'),
    velaRelayRow: $('velaRelayRow'),
    velaUrl: $('velaUrl'),
    velaKey: $('velaKey'),
    velaSave: $('velaSave'),
    velaConnect: $('velaConnect'),
  };
  if (!el.loginCard) return;

  const overlayMode = new URLSearchParams(location.search).has('overlay');
  if (overlayMode) document.documentElement.classList.add('overlay');

  const K = {
    token: 'varis.web.token', email: 'varis.web.email',
    password: 'varis.web.password', cache: 'varis.web.cache',
    live: 'varis.web.live', tab: 'varis.web.tab',
    tz: 'varis.web.tz',
    velaUrl: 'varis.web.velaUrl', velaKey: 'varis.web.velaKey',
  };
  const CACHE_VERSION = 1;
  const get = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
  const del = (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

  let displayZone = 'auto';
  function resolvedZone() {
    if (displayZone && displayZone !== 'auto') return displayZone;
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
  }
  function zoneLabel(ts = Date.now()) {
    const z = resolvedZone();
    if (z === 'America/New_York') return 'ET';
    try {
      const p = new Intl.DateTimeFormat('en-GB', { timeZone: z, timeZoneName: 'short' }).formatToParts(new Date(ts));
      const v = p.find((x) => x.type === 'timeZoneName')?.value;
      if (v) return v;
    } catch { /* ignore */ }
    return z;
  }
  function zonedTime(ts, opts) {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: resolvedZone(), hourCycle: 'h23', ...opts,
    }).format(ts instanceof Date ? ts : new Date(ts));
  }
  function rthOpenText() {
    const et = etParts(new Date());
    const open = liveEtStartMs(et.ymd, 9, 30);
    return zonedTime(open, { hour: '2-digit', minute: '2-digit' }) + ' ' + zoneLabel(open);
  }
  function rthWindowText() {
    const et = etParts(new Date());
    const open = liveEtStartMs(et.ymd, 9, 30);
    const close = liveEtStartMs(et.ymd, 16, 0);
    return zonedTime(open, { hour: '2-digit', minute: '2-digit' }) + '–'
      + zonedTime(close, { hour: '2-digit', minute: '2-digit' }) + ' ' + zoneLabel(open);
  }

  let token = get(K.token);
  let busy = false;
  let autoAttempted = '';

  const fmtExp = (t) => {
    const exp = decodeJwtExp(t);
    if (!exp) return '';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(exp)) + ' ET';
  };

  const fmtEtTime = (iso) => {
    if (!iso) return '';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date(iso));
  };

  const readCache = () => {
    try {
      const c = JSON.parse(get(K.cache) || 'null');
      if (!c || c.version !== CACHE_VERSION || typeof c.block !== 'string' || !c.date) return null;
      return c;
    } catch {
      return null;
    }
  };

  const writeCache = (res, slot) => {
    const c = {
      version: CACHE_VERSION,
      date: res.date,
      expected: res.expected,
      stale: !!res.stale,
      phase: slot.phase,
      phaseRank: slot.rank,
      fetchedAt: res.fetchedAt,
      block: res.block,
      symbols: res.symbols,
      sources: res.sources,
      stats: res.stats,
      optionsSkipped: !!res.optionsSkipped,
    };
    set(K.cache, JSON.stringify(c));
    return c;
  };

  const appendLog = (m) => {
    el.log.textContent += (el.log.textContent ? '\n' : '') + m;
    el.log.scrollTop = el.log.scrollHeight;
  };

  // ── RS Live (resilience) inside the same page ─────────────────────────────
  const LIVE_VERSION = 1;
  const LIVE_SOCKET = 'wss://api.rocketscooter.com/rsindicator';
  const ARB_MULT = { NQ: 22222, SP: 7777, RU: 0 };
  const LIVE_COLORS = { HG: '#7fb2ff', MHP: '#f0a020', HP: '#b8c0cc' };
  let liveSeries = { NQ: [], SP: [], RU: [] };
  let lastArb = { NQ: null, SP: null, RU: null };
  let lastDD = { NQ: null, SP: null, RU: null };
  let liveKeep = 'NQ';
  let liveView = { a: null, b: null };
  let liveDrag = null;
  let liveSaveT = null;
  let liveWs = null;
  let liveRetry = 0;
  let liveTimer = null;
  let liveWanted = false;
  let liveAuthFailed = false;
  let liveConnecting = false;
  let liveStatus = 'idle';
  let activeTab = overlayMode
    ? (location.hash === '#pull' ? 'pull' : 'live')
    : (get(K.tab) === 'live' || location.hash === '#live') ? 'live' : 'pull';

  // ── Vela live quote relay ─────────────────────────────────────────────────
  let velaUrl = get(K.velaUrl);
  let velaKey = get(K.velaKey);
  let velaTimer = null;
  let velaInFlight = false;
  let velaSeq = 0;
  let velaData = null;
  let velaState = 'disconnected';
  let velaErr = '';
  let velaFormError = '';

  function saveLive() {
    if (liveSaveT) { clearTimeout(liveSaveT); liveSaveT = null; }
    try {
      set(K.live, JSON.stringify({ version: LIVE_VERSION, series: liveSeries, arb: lastArb, dd: lastDD }));
    } catch { /* ignore */ }
  }

  function saveLiveSoon() {
    if (liveSaveT) return;
    liveSaveT = setTimeout(() => { liveSaveT = null; saveLive(); }, 10000);
  }

  function normalizeLiveSeries(list) {
    const by = new Map();
    for (const p of Array.isArray(list) ? list : []) {
      const raw = Number(p?.t);
      if (!Number.isFinite(raw)) continue;
      const t = Math.floor(raw / 60000) * 60000;
      by.set(t, { t, HG: Number(p.HG), MHP: Number(p.MHP), HP: Number(p.HP) });
    }
    return [...by.values()].sort((a, b) => a.t - b.t).slice(-600);
  }

  function restoreLive() {
    try {
      const r = JSON.parse(get(K.live) || 'null');
      if (!r || r.version !== LIVE_VERSION || !r.series) return;
      for (const k of ['NQ', 'SP', 'RU']) {
        if (Array.isArray(r.series[k])) {
          liveSeries[k] = normalizeLiveSeries(r.series[k]);
        }
      }
      if (r.arb) lastArb = { ...lastArb, ...r.arb };
      if (r.dd) lastDD = { ...lastDD, ...r.dd };
    } catch { /* ignore */ }
  }

  function setLiveStatus(t) { liveStatus = t; el.liveStatus.textContent = t; }
  function setLiveErr(t) { el.liveErr.textContent = t || ''; }
  function fmtLive(x) { return Number.isFinite(x) ? x.toFixed(2) : '—'; }

  function liveEtTime(t) {
    return zonedTime(t, { hour: '2-digit', minute: '2-digit' });
  }

  function liveEtOffsetMs(d) {
    const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' }).format(d);
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(s);
    if (!m) return -5 * 3600e3;
    const sign = m[1] === '-' ? -1 : 1;
    return sign * (Number(m[2]) * 3600e3 + Number(m[3]) * 60e3);
  }

  function liveEtStartMs(ymd, hh, mm) {
    const [Y, M, D] = ymd.split('-').map(Number);
    const guess = Date.UTC(Y, M - 1, D, hh, mm);
    return guess - liveEtOffsetMs(new Date(guess));
  }

  // The socket keeps sending overnight, so fitting everything squeezes the
  // session into a few pixels. Default to today's 09:30, or the last four
  // hours before it.
  function liveDefaultRange(d0, d1) {
    const last = new Date(d1);
    const ymd = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(last);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(last);
    const mins = (Number(parts.find((x) => x.type === 'hour').value) % 24) * 60
      + Number(parts.find((x) => x.type === 'minute').value);
    const bell = liveEtStartMs(ymd, 9, 30);
    let a = mins >= 570 ? bell : d1 - 4 * 3600e3;
    a = Math.min(a, d1 - 30 * 60000);
    return { a: Math.max(d0, a), b: d1 };
  }

  function liveCurrentRange() {
    const s = liveSeries[liveKeep];
    if (s.length < 2) return null;
    const d0 = s[0].t;
    const d1 = s[s.length - 1].t;
    const def = liveDefaultRange(d0, d1);
    return { a: liveView.a == null ? def.a : liveView.a, b: liveView.b == null ? def.b : liveView.b, d0, d1 };
  }

  function ingestLive(p) {
    const raw = Number(p?.params?.time);
    if (!Number.isFinite(raw)) return;
    const t = Math.floor((raw < 1e11 ? raw * 1000 : raw) / 60000) * 60000;
    const v = p?.params?.value;
    if (!v) return;
    for (const k of ['NQ', 'SP', 'RU']) {
      const row = v[k];
      if (!row) continue;
      const s = liveSeries[k];
      const point = { t, HG: Number(row.HG), MHP: Number(row.MHP), HP: Number(row.HP) };
      const idx = s.findIndex((x) => x.t === t);
      if (idx >= 0) {
        s[idx] = point;
      } else {
        let lo = 0;
        let hi = s.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (s[mid].t < t) lo = mid + 1;
          else hi = mid;
        }
        s.splice(lo, 0, point);
        if (s.length > 600) s.shift();
      }
      const a = Number(row.ARB);
      if (Number.isFinite(a)) lastArb[k] = a;
      const dd = Number(row.DD);
      if (Number.isFinite(dd)) lastDD[k] = dd;
    }
    saveLiveSoon();
  }

  function liveDrawAxis(ctx, W, H, AX, v0, v1) {
    const base = H - AX;
    ctx.strokeStyle = '#1e2633';
    ctx.beginPath();
    ctx.moveTo(0, base + 0.5);
    ctx.lineTo(W, base + 0.5);
    ctx.stroke();
    if (v0 == null || v1 == null) return;
    const spanMs = Math.max(1, v1 - v0);
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480];
    const mins = steps.find((s) => spanMs / 60000 / s <= 7) || 480;
    const stepMs = mins * 60000;
    ctx.fillStyle = '#8f97a6';
    ctx.font = '9px -apple-system, Helvetica, Arial';
    ctx.textAlign = 'center';
    for (let t = Math.ceil(v0 / stepMs) * stepMs; t <= v1; t += stepMs) {
      const px = ((t - v0) / spanMs) * (W - 4) + 2;
      ctx.strokeStyle = '#1c2431';
      ctx.beginPath();
      ctx.moveTo(px, 2);
      ctx.lineTo(px, base);
      ctx.stroke();
      ctx.fillText(liveEtTime(t), px, H - 4);
    }
  }

  function renderLive() {
    const s = liveSeries[liveKeep];
    const last = s[s.length - 1] || {};
    if (liveStatus === 'live') {
      const et = etParts(new Date());
      const rth = isWeekday(et.dow) && et.mins >= HP_OPEN_MINS && et.mins < HP_CLOSE_MINS;
      el.liveStatus.textContent = rth
        ? 'live'
        : !isWeekday(et.dow)
          ? 'market closed'
          : et.mins < HP_OPEN_MINS
            ? 'premarket · RTH at ' + rthOpenText()
            : 'after hours · RTH closed';
    }
    el.lvHG.textContent = 'Res ' + fmtLive(last.HG);
    el.lvMHP.textContent = 'MHP ' + fmtLive(last.MHP);
    el.lvHP.textContent = 'HP ' + fmtLive(last.HP);
    el.lvDD.textContent = 'DD ' + (Number.isFinite(lastDD.SP) ? lastDD.SP.toFixed(2) : '—');
    const mult = ARB_MULT[liveKeep];
    el.lvARB.textContent = mult && Number.isFinite(lastArb[liveKeep])
      ? 'Arb ' + (lastArb[liveKeep] * mult).toFixed(2) + ' pts'
      : 'Arb —';

    if (el.liveCard.classList.contains('hidden')) return;
    const cv = el.liveCanvas;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(200, cv.clientWidth);
    const H = Math.max(100, cv.clientHeight);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#1e2633';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

    const AX = 16;
    const PH = H - AX;
    const mid = PH / 2;
    ctx.strokeStyle = '#59616f';
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.stroke();
    ctx.setLineDash([]);

    if (s.length < 2) {
      const et = etParts(new Date());
      const rth = isWeekday(et.dow) && et.mins >= HP_OPEN_MINS && et.mins < HP_CLOSE_MINS;
      ctx.fillStyle = '#6f8399';
      ctx.font = '11px -apple-system, Helvetica, Arial';
      ctx.textAlign = 'center';
      ctx.fillText(rth ? 'Waiting for the first RTH point' : 'RS Live records during RTH', W / 2, mid - 4);
      ctx.fillText(rthWindowText(), W / 2, mid + 12);
      liveDrawAxis(ctx, W, H, AX, null, null);
      return;
    }
    const d0 = s[0].t, d1 = s[s.length - 1].t;
    const def = liveDefaultRange(d0, d1);
    let v0 = liveView.a == null ? def.a : liveView.a;
    let v1 = liveView.b == null ? def.b : liveView.b;
    if (v1 <= v0) { v0 = d0; v1 = d1; }
    const span = Math.max(60000, v1 - v0);
    if (v1 - v0 > d1 - d0) { v0 = d0; v1 = d1; }
    if (v0 < d0) { v0 = d0; v1 = Math.min(d1, d0 + span); }
    if (v1 > d1) { v1 = d1; v0 = Math.max(d0, d1 - span); }
    if (v1 - v0 < 60000) v1 = v0 + 60000;

    const x = (t) => ((t - v0) / Math.max(1, v1 - v0)) * (W - 4) + 2;
    let maxAbs = 0;
    for (const p of s) {
      if (p.t < v0 || p.t > v1) continue;
      maxAbs = Math.max(maxAbs, Math.abs(p.HG || 0), Math.abs(p.MHP || 0), Math.abs(p.HP || 0));
    }
    const yMax = Math.min(100, Math.max(10, Math.ceil(maxAbs / 10) * 10));
    const y = (v) => Math.max(2, Math.min(PH - 2, mid - (Math.max(-yMax, Math.min(yMax, v)) / yMax) * (PH / 2 - 4)));
    const line = (key) => {
      ctx.strokeStyle = LIVE_COLORS[key];
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let started = false;
      for (const p of s) {
        if (p.t < v0) { started = false; continue; }
        if (p.t > v1) break;
        const px = x(p.t), py = y(p[key]);
        if (started) ctx.lineTo(px, py);
        else { ctx.moveTo(px, py); started = true; }
      }
      ctx.stroke();
    };
    line('HG'); line('MHP'); line('HP');
    for (const key of ['HG', 'MHP', 'HP']) {
      for (let i = s.length - 1; i >= 0; i--) {
        const p = s[i];
        if (p.t < v0) break;
        if (p.t > v1) continue;
        ctx.fillStyle = LIVE_COLORS[key];
        ctx.beginPath();
        ctx.arc(x(p.t), y(p[key]), 2.2, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
    }
    ctx.fillStyle = 'rgba(13,18,25,0.86)';
    ctx.fillRect(4, 4, 122, 16);
    let lx = 8;
    ctx.font = '9px -apple-system, Helvetica, Arial';
    ctx.textAlign = 'left';
    for (const item of [['HG', '#7fb2ff'], ['MHP', '#f0a020'], ['HP', '#b8c0cc']]) {
      ctx.fillStyle = item[1];
      ctx.fillRect(lx, 11, 9, 2);
      ctx.fillStyle = '#a9b8c8';
      ctx.fillText(item[0], lx + 12, 15);
      lx += 40;
    }
    ctx.font = '8px -apple-system, Helvetica, Arial';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#5f7287';
    ctx.fillText('+' + yMax, W - 4, 12);
    ctx.fillText('0', W - 4, mid + 3);
    ctx.fillText('-' + yMax, W - 4, PH - 4);
    liveDrawAxis(ctx, W, H, AX, v0, v1);
  }

  function zoomLive(factor, frac = 0.5) {
    const r = liveCurrentRange();
    if (!r) return;
    const span = Math.max(60000, r.b - r.a);
    const pivot = r.a + span * frac;
    const ns = Math.max(5 * 60000, Math.min(r.d1 - r.d0, span * factor));
    let na = pivot - ns * frac;
    let nb = na + ns;
    if (na < r.d0) { na = r.d0; nb = r.d0 + ns; }
    if (nb > r.d1) { nb = r.d1; na = r.d1 - ns; }
    liveView = { a: na, b: nb };
    renderLive();
  }

  async function ensureLiveToken() {
    if (token && decodeJwtExp(token) > Date.now() + 60000) return token;
    const email = get(K.email);
    const password = get(K.password);
    if (email && password) {
      try {
        const nt = await loginCharting(email, password);
        token = nt;
        set(K.token, nt);
        el.meta.textContent = `Charting token valid until ${fmtExp(nt)}`;
        return nt;
      } catch { /* fall through */ }
    }
    return '';
  }

  function stopLive() {
    liveWanted = false;
    clearTimeout(liveTimer);
    liveTimer = null;
    const s = liveWs;
    liveWs = null;
    if (s) { try { s.close(); } catch { /* ignore */ } }
    setLiveStatus('idle');
  }

  async function connectLive() {
    if (liveAuthFailed || liveConnecting) return;
    if (liveWs && (liveWs.readyState === 0 || liveWs.readyState === 1)) return;
    if (document.hidden) return;
    liveConnecting = true;
    try {
      const t = await ensureLiveToken();
      if (!t) {
        liveWanted = false;
        setLiveStatus('sign in');
        if (token) {
          token = '';
          autoAttempted = '';
          del(K.token);
        }
        showLogin('Session expired — log in again.');
        return;
      }
      liveWanted = true;
      setLiveErr('');
      setLiveStatus('connecting');
      const sock = new WebSocket(LIVE_SOCKET);
      liveWs = sock;
      let sub = false;
      sock.onopen = () => {
        try { sock.send('hello@rsindicator:' + t); } catch { try { sock.close(); } catch { /* ignore */ } }
      };
      sock.onmessage = (ev) => {
        const raw = String(ev.data || '').trim().replace(/^"|"$/g, '');
        if (!raw || raw.includes('ping') || raw.startsWith('Subscribed to')) return;
        if (raw === 'REQ_OK' && !sub) {
          sub = true;
          try { sock.send('subscribe@rsindicator|RESILIENCE:' + t); } catch { /* ignore */ }
          setLiveStatus('live');
          return;
        }
        if (raw.includes('auth-failed')) {
          liveAuthFailed = true;
          liveWanted = false;
          setLiveStatus('auth failed');
          setLiveErr(raw);
          if (liveWs === sock) liveWs = null;
          try { sock.close(); } catch { /* ignore */ }
          token = '';
          autoAttempted = '';
          del(K.token);
          showLogin('Session expired — log in again.');
          return;
        }
        try {
          const j = JSON.parse(raw);
          const arr = Array.isArray(j) ? j : [j];
          let had = false;
          for (const p of arr) {
            if (p && p.params) { ingestLive(p); had = true; }
          }
          if (had) { liveRetry = 0; renderLive(); }
        } catch { /* ignore partial frames */ }
      };
      sock.onerror = () => { if (liveWs === sock) setLiveStatus('socket error'); };
      sock.onclose = () => {
        if (liveWs === sock) liveWs = null;
        if (!liveWanted || liveAuthFailed) {
          if (!liveAuthFailed) setLiveStatus('closed');
          return;
        }
        setLiveStatus('closed');
        clearTimeout(liveTimer);
        const delay = Math.min(30000, 5000 * Math.pow(2, liveRetry++));
        liveTimer = setTimeout(() => { if (!document.hidden && liveWanted) connectLive(); }, delay);
      };
    } finally {
      liveConnecting = false;
    }
  }

  // ── Vela live quote relay UI ─────────────────────────────────────────────
  function velaLiveVisible() {
    return !!(el.liveCard && !el.liveCard.classList.contains('hidden')
      && el.tabs && !el.tabs.classList.contains('hidden')
      && !document.hidden);
  }

  function velaConfig() {
    return { url: relayBaseUrl(velaUrl), key: String(velaKey || '').trim() };
  }

  function renderVela() {
    if (!el.velaLive) return;
    if (velaFormError) {
      el.velaLive.dataset.state = 'error';
      el.velaStatus.textContent = 'error';
      el.velaStatus.title = velaFormError;
      el.velaES.textContent = 'ES —';
      el.velaNQ.textContent = 'NQ —';
      el.velaAge.textContent = velaFormError;
      el.velaAge.title = velaFormError;
      return;
    }
    const cfg = velaConfig();
    if (!cfg.url || !cfg.key) {
      el.velaLive.dataset.state = 'disconnected';
      el.velaStatus.textContent = 'disconnected';
      el.velaStatus.title = 'Set the Vela relay URL and key';
      el.velaES.textContent = 'ES —';
      el.velaNQ.textContent = 'NQ —';
      el.velaAge.textContent = 'set relay URL and key';
      el.velaAge.title = '';
      return;
    }
    const data = velaData;
    if (!data) {
      const labels = {
        connecting: 'connecting',
        auth: 'key rejected',
        offline: 'offline',
        timeout: 'timeout',
        error: 'error',
      };
      const label = labels[velaState] || 'waiting';
      const notes = {
        connecting: 'connecting…',
        auth: 'relay key rejected',
        offline: 'relay unreachable',
        timeout: 'relay timed out',
        error: velaErr || 'relay error',
      };
      const age = notes[velaState] || velaErr || 'waiting for relay';
      el.velaLive.dataset.state = velaState === 'connecting' ? 'connecting'
        : velaState === 'auth' ? 'auth'
          : ['offline', 'timeout', 'error'].includes(velaState) ? 'error' : 'disconnected';
      el.velaStatus.textContent = label;
      el.velaStatus.title = velaErr || age;
      el.velaES.textContent = 'ES —';
      el.velaNQ.textContent = 'NQ —';
      el.velaAge.textContent = age;
      el.velaAge.title = velaErr || age;
      return;
    }
    const sym = data.symbols || {};
    const es = sym.ES;
    const nq = sym.NQ;
    el.velaES.textContent = relayQuoteText('ES', es);
    el.velaNQ.textContent = relayQuoteText('NQ', nq);
    const entries = [es, nq].filter(Boolean);
    const okEntries = entries.filter((e) => !e.error && Number.isFinite(Number(e.price))
      && e.lastBar && Number.isFinite(Number(e.lastBar.t)));
    const errors = entries.filter((e) => e && e.error);
    const asOfMs = Date.parse(data.asOf);
    const elapsed = Number.isFinite(asOfMs) ? Math.max(0, Date.now() - asOfMs) : 0;
    let newestT = 0;
    let newestAge = Infinity;
    for (const e of okEntries) {
      const t = Number(e.lastBar.t);
      if (t > newestT) newestT = t;
    }
    for (const e of okEntries) {
      if (Number(e.lastBar.t) !== newestT) continue;
      const ownAge = Number(e.ageMs);
      const age = (Number.isFinite(ownAge) ? Math.max(0, ownAge) : Math.max(0, Date.now() - newestT)) + elapsed;
      if (age < newestAge) newestAge = age;
    }
    let state = 'live';
    let label = 'live';
    let detail = '';
    let ageText = '—';
    if (!okEntries.length) {
      state = 'error';
      label = 'error';
      detail = velaErr || errors.map((e) => e.error).filter(Boolean).join('; ') || 'no quotes';
      ageText = detail;
    } else {
      if (newestT) {
        const clock = zonedTime(newestT, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        ageText = `bar ${clock} · ${relayAgeText(newestAge)}`;
      }
      if (velaState === 'auth') {
        state = 'auth'; label = 'key rejected'; detail = velaErr || 'relay key rejected';
      } else if (velaState === 'offline' || velaState === 'timeout') {
        state = 'stale'; label = velaState; detail = velaErr || 'relay unreachable';
        ageText += ` · ${velaState}`;
      } else if (velaState === 'error') {
        state = 'error'; label = 'error'; detail = velaErr || 'relay error';
      } else if (errors.length) {
        state = 'error';
        label = errors.length === entries.length ? 'error' : 'partial';
        detail = velaErr || errors.map((e) => e.error).filter(Boolean).join('; ');
      } else if (isRelayStale(newestAge)) {
        state = 'stale'; label = 'stale';
      }
    }
    el.velaLive.dataset.state = state;
    el.velaStatus.textContent = label;
    el.velaStatus.title = detail;
    el.velaAge.textContent = ageText;
    el.velaAge.title = detail;
  }

  function saveVelaSettings() {
    const rawUrl = String(el.velaUrl ? el.velaUrl.value : velaUrl).trim();
    const rawKey = String(el.velaKey ? el.velaKey.value : velaKey).trim();
    if (!rawUrl && !rawKey) {
      velaUrl = '';
      velaKey = '';
      velaFormError = '';
      del(K.velaUrl);
      del(K.velaKey);
      velaData = null;
      velaErr = '';
      velaState = 'disconnected';
      if (el.velaUrl) el.velaUrl.value = '';
      if (el.velaKey) el.velaKey.value = '';
      renderVela();
      return false;
    }
    const url = relayBaseUrl(rawUrl);
    if (!url) {
      velaFormError = 'enter a valid http(s) relay URL';
      renderVela();
      return false;
    }
    velaFormError = '';
    velaUrl = url;
    velaKey = rawKey;
    if (url) set(K.velaUrl, url);
    else del(K.velaUrl);
    if (rawKey) set(K.velaKey, rawKey);
    else del(K.velaKey);
    if (el.velaUrl) el.velaUrl.value = url;
    velaData = null;
    velaErr = '';
    velaState = rawKey ? 'connecting' : 'disconnected';
    renderVela();
    return !!(url && rawKey);
  }

  async function pollVela() {
    if (velaInFlight) return;
    if (!velaLiveVisible()) return;
    const cfg = velaConfig();
    if (!cfg.url || !cfg.key) {
      velaData = null;
      velaErr = '';
      velaState = 'disconnected';
      renderVela();
      return;
    }
    velaInFlight = true;
    const seq = ++velaSeq;
    if (!velaData) {
      velaState = 'connecting';
      renderVela();
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(); } catch { /* ignore */ } }, 6000);
    try {
      const res = await fetch(`${cfg.url}/state?symbols=ES,NQ`, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + cfg.key },
        signal: ctl.signal,
        cache: 'no-store',
      });
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (seq !== velaSeq) return;
      if (res.status === 401 || res.status === 403) {
        velaState = 'auth';
        velaErr = 'relay key rejected';
        renderVela();
        return;
      }
      if (!res.ok || !body || !body.ok) {
        if (body && body.symbols) {
          velaData = body;
          velaState = 'error';
          velaErr = String(body.error || `relay HTTP ${res.status}`);
        } else if (body && body.error) {
          velaState = 'error';
          velaErr = String(body.error);
        } else {
          velaState = 'error';
          velaErr = `relay HTTP ${res.status}`;
        }
        renderVela();
        return;
      }
      velaData = body;
      velaState = 'live';
      velaErr = '';
      velaFormError = '';
      renderVela();
    } catch (e) {
      if (seq !== velaSeq) return;
      const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
      velaState = aborted ? 'timeout' : 'offline';
      velaErr = aborted ? 'relay timed out' : 'relay unreachable';
      renderVela();
    } finally {
      clearTimeout(timer);
      if (seq === velaSeq) velaInFlight = false;
    }
  }

  function stopVelaPolling() {
    if (velaTimer) { clearInterval(velaTimer); velaTimer = null; }
    velaInFlight = false;
    velaSeq += 1;
  }

  function startVelaPolling() {
    stopVelaPolling();
    velaTimer = setInterval(() => {
      if (velaLiveVisible()) pollVela();
    }, 2000);
    if (velaLiveVisible()) pollVela();
  }

  function initVelaUi() {
    if (el.velaUrl) el.velaUrl.value = velaUrl;
    if (el.velaKey) el.velaKey.value = velaKey;
    if (el.velaSave) {
      el.velaSave.addEventListener('click', () => {
        if (saveVelaSettings()) pollVela();
      });
    }
    if (el.velaConnect) {
      el.velaConnect.addEventListener('click', () => {
        if (saveVelaSettings()) pollVela();
      });
    }
    [el.velaUrl, el.velaKey].forEach((input) => {
      if (!input) return;
      input.addEventListener('input', () => { if (velaFormError) { velaFormError = ''; renderVela(); } });
    });
    renderVela();
  }

  function initLiveUi() {
    if (!el.liveCard) return;
    el.liveSeg.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        el.liveSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        liveKeep = b.dataset.k;
        renderLive();
      });
    });
    const cv = el.liveCanvas;
    cv.addEventListener('wheel', (e) => {
      const r = liveCurrentRange();
      if (!r) return;
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (e.clientX - rect.left - 2) / Math.max(1, rect.width - 4)));
      zoomLive(e.deltaY > 0 ? 1.25 : 1 / 1.25, f);
    }, { passive: false });
    cv.addEventListener('pointerdown', (e) => {
      const r = liveCurrentRange();
      if (!r) return;
      liveDrag = { id: e.pointerId, x: e.clientX, a: r.a, b: r.b };
      try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    cv.addEventListener('pointermove', (e) => {
      if (!liveDrag || e.pointerId !== liveDrag.id) return;
      const r = liveCurrentRange();
      if (!r) return;
      const rect = cv.getBoundingClientRect();
      const pxPerMs = Math.max(1, rect.width - 4) / Math.max(1, liveDrag.b - liveDrag.a);
      const dt = (liveDrag.x - e.clientX) / pxPerMs;
      let a = liveDrag.a + dt;
      let b = liveDrag.b + dt;
      if (a < r.d0) { b += r.d0 - a; a = r.d0; }
      if (b > r.d1) { a -= b - r.d1; b = r.d1; }
      liveView = { a, b };
      renderLive();
    });
    const endDrag = (e) => { if (liveDrag && e.pointerId === liveDrag.id) liveDrag = null; };
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);
    cv.addEventListener('dblclick', () => { liveView = { a: null, b: null }; renderLive(); });
    el.liveFit.addEventListener('click', () => { liveView = { a: null, b: null }; renderLive(); });
    el.liveMinus.addEventListener('click', () => zoomLive(1.25, 0.5));
    el.livePlus.addEventListener('click', () => zoomLive(1 / 1.25, 0.5));
    window.addEventListener('resize', () => {
      if (!el.liveCard.classList.contains('hidden')) renderLive();
    });
    const tick = () => {
      el.liveClock.textContent = zonedTime(new Date(), {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }) + ' ' + zoneLabel();
      if (velaLiveVisible()) renderVela();
    };
    tick();
    setInterval(tick, 1000);
    setInterval(() => {
      if (!el.liveCard.classList.contains('hidden')) renderLive();
    }, 5000);
  }

  function renderTab() {
    if (!el.tabs) return;
    document.querySelectorAll('#tabs .tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === activeTab));
    el.appCard.classList.toggle('hidden', activeTab !== 'pull');
    el.liveCard.classList.toggle('hidden', activeTab !== 'live');
    if (activeTab === 'live') {
      renderLive();
      if (velaLiveVisible()) pollVela();
    } else {
      setPullLabel();
    }
  }

  const showLogin = (msg = '') => {
    stopLive();
    stopVelaPolling();
    el.tabs?.classList.add('hidden');
    el.liveCard?.classList.add('hidden');
    el.appCard.classList.add('hidden');
    el.loginCard.classList.remove('hidden');
    el.loginMsg.textContent = msg;
    el.status.textContent = 'Login';
    el.status.dataset.state = 'idle';
    el.email.value = get(K.email);
    el.password.value = get(K.password);
    el.remember.checked = !!get(K.password);
  };

  const showApp = () => {
    el.loginCard.classList.add('hidden');
    el.tabs?.classList.remove('hidden');
    const until = fmtExp(token);
    el.meta.textContent = until ? `Charting token valid until ${until}` : 'Charting token loaded';
    setStatus('Ready', 'ready');
    liveAuthFailed = false;
    liveRetry = 0;
    startVelaPolling();
    renderTab();
    connectLive();
    syncFromCache();
  };

  const setStatus = (text, state = 'idle') => {
    el.status.textContent = text;
    el.status.dataset.state = state;
  };

  async function doLogin() {
    const email = el.email.value.trim();
    const password = el.password.value;
    if (!email || !password) {
      el.loginMsg.textContent = 'Enter email and password.';
      return;
    }
    el.loginBtn.disabled = true;
    el.loginMsg.textContent = 'Logging in…';
    try {
      const nt = await loginCharting(email, password);
      token = nt;
      set(K.token, nt);
      set(K.email, email);
      if (el.remember.checked) set(K.password, password);
      else del(K.password);
      el.loginMsg.textContent = '';
      showApp();
    } catch (e) {
      el.loginMsg.textContent = /Failed to fetch|Load failed|NetworkError/i.test(e.message || '')
        ? 'Login failed: network error. Check the connection and try again.'
        : (e.message || 'Login failed');
    } finally {
      el.loginBtn.disabled = false;
    }
  }

  async function copyBlock() {
    const text = el.block.value;
    if (!text) return;
    let ok = false;
    try {
      if (window.VarisBridge && typeof window.VarisBridge.copy === 'function') {
        window.VarisBridge.copy(text);
        ok = true;
      }
    } catch { /* fall through */ }
    if (!ok) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          ok = true;
        }
      } catch { /* fall through */ }
    }
    if (!ok) {
      try {
        el.block.focus();
        el.block.select();
        el.block.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
      } catch { /* ignore */ }
    }
    el.copyBtn.textContent = ok ? 'Copied' : 'Select all';
    setTimeout(() => { el.copyBtn.textContent = 'Copy block'; }, 1600);
  }

  function renderResult(res, fromCache = false) {
    const symbols = res.symbols ?? (res.entries ? res.entries.length : 0);
    el.block.value = res.block;
    el.summary.textContent = `Session ${res.date}${res.stale ? ` (stale; expected ${res.expected})` : ''}`
      + ` · ${symbols} symbols`
      + ` · zones ${res.stats.zones}/${res.stats.etfs}`
      + ` · hpa ${res.stats.hpa}/${res.stats.etfs}`;
    el.cacheNote.textContent = fromCache
      ? `Cached from the ${slotLabel(res.phase)} pull at ${fmtEtTime(res.fetchedAt)} ET`
      : `Pulled at ${fmtEtTime(res.fetchedAt)} ET (${slotLabel(res.phase)})`;
    el.result.classList.remove('hidden');
    el.warn.classList.add('hidden');
    el.warn.textContent = '';
    if (res.stale) {
      el.warn.textContent = `Stale data: showing ${res.date} while ${res.expected} is expected.`;
      el.warn.classList.remove('hidden');
    } else if (res.optionsSkipped) {
      el.warn.textContent = 'HP/MHP and zones are pulled only 09:30–17:00 ET on a weekday. The block has DD and Dyn levels only until the open.';
      el.warn.classList.remove('hidden');
    } else if (res.stats.zones < res.stats.etfs) {
      el.warn.textContent = `Zones only ${res.stats.zones}/${res.stats.etfs}: see the pull log for which ETFs are missing.`;
      el.warn.classList.remove('hidden');
    }
  }

  function setPullLabel() {
    if (busy) { el.pullBtn.textContent = 'Pulling…'; return; }
    el.pullBtn.textContent = el.result.classList.contains('hidden') ? 'Pull levels' : 'Force refresh';
  }

  function autoPullIfDue() {
    if (busy || document.hidden) return;
    if (el.tabs?.classList.contains('hidden')) return;
    const hasSavedLogin = !!(get(K.email) && get(K.password));
    if (!token || decodeJwtExp(token) <= Date.now() + 60000) {
      if (!hasSavedLogin) {
        token = '';
        autoAttempted = '';
        del(K.token);
        showLogin('Session expired — log in again.');
        return;
      }
    }
    const due = slotFor(new Date());
    if (!needsRefresh(readCache(), due)) return;
    const key = `${due.date}|${due.phase}`;
    if (autoAttempted === key) return;
    autoAttempted = key;
    doPull(true);
  }

  function syncFromCache() {
    const due = slotFor(new Date());
    const cache = readCache();
    if (cache && cache.date === due.date) {
      renderResult(cache, true);
      if (Number(cache.phaseRank) < due.rank) {
        el.cacheNote.textContent += ` · ${slotLabel(due.phase)} refresh due`;
      }
    } else {
      el.result.classList.add('hidden');
      el.warn.classList.add('hidden');
      el.cacheNote.textContent = '';
    }
    setPullLabel();
    autoPullIfDue();
  }

  async function doPull(auto = false) {
    if (busy) return;
    busy = true;
    el.pullBtn.disabled = true;
    setPullLabel();
    el.progress.hidden = false;
    el.progressText.textContent = auto ? 'Refreshing…' : 'Fetching…';
    el.warn.classList.add('hidden');
    el.log.textContent = '';
    setStatus('Pulling', 'busy');
    try {
      let t = token || get(K.token);
      if (!t || decodeJwtExp(t) <= Date.now() + 60000) {
        const email = el.email.value.trim();
        const password = el.password.value;
        if (!email || !password) throw new AuthError('Login expired — log in again.');
        t = await loginCharting(email, password);
        token = t;
        set(K.token, t);
        el.meta.textContent = `Charting token valid until ${fmtExp(t)}`;
      }
      const slot = slotFor(new Date());
      const res = await pullLevels({
        token: t,
        now: new Date(),
        onLog: (m) => {
          appendLog(m);
          el.progressText.textContent = m.slice(0, 96);
        },
      });
      res.phase = slot.phase;
      res.phaseRank = slot.rank;
      writeCache(res, slot);
      autoAttempted = `${slot.date}|${slot.phase}`;
      renderResult(res, false);
      setStatus('Done', 'done');
    } catch (e) {
      appendLog(`error: ${e.message || e}`);
      if (e instanceof AuthError || e.isAuth) {
        token = '';
        autoAttempted = '';
        del(K.token);
        el.progress.hidden = true;
        showLogin('Session expired — log in again.');
      } else {
        el.warn.textContent = e.message || String(e);
        el.warn.classList.remove('hidden');
        setStatus('Error', 'error');
      }
    } finally {
      busy = false;
      el.pullBtn.disabled = false;
      el.progress.hidden = true;
      setPullLabel();
    }
  }

  el.loginBtn.addEventListener('click', doLogin);
  el.password.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  el.email.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.password.focus(); });
  el.pullBtn.addEventListener('click', () => doPull(false));
  el.copyBtn.addEventListener('click', copyBlock);
  document.querySelectorAll('#tabs .tab').forEach((b) => {
    b.addEventListener('click', () => {
      activeTab = b.dataset.tab === 'live' ? 'live' : 'pull';
      set(K.tab, activeTab);
      renderTab();
    });
  });
  el.logoutBtn.addEventListener('click', () => {
    token = '';
    autoAttempted = '';
    stopLive();
    stopVelaPolling();
    liveAuthFailed = false;
    liveSeries = { NQ: [], SP: [], RU: [] };
    lastArb = { NQ: null, SP: null, RU: null };
    lastDD = { NQ: null, SP: null, RU: null };
    liveView = { a: null, b: null };
    del(K.token);
    del(K.password);
    del(K.cache);
    del(K.live);
    del(K.velaKey);
    velaKey = '';
    velaFormError = '';
    velaData = null;
    velaErr = '';
    velaState = 'disconnected';
    if (el.velaKey) el.velaKey.value = '';
    if (liveSaveT) clearTimeout(liveSaveT);
    liveSaveT = null;
    el.password.value = '';
    el.remember.checked = false;
    el.result.classList.add('hidden');
    el.warn.classList.add('hidden');
    el.cacheNote.textContent = '';
    el.log.textContent = '';
    el.liveErr.textContent = '';
    renderLive();
    renderVela();
    showLogin('Logged out.');
  });

  function initTimeZone() {
    const sel = el.tzSelect;
    if (!sel) return;
    let zones = [];
    try { zones = Intl.supportedValuesOf('timeZone'); } catch { /* fallback below */ }
    if (!zones.length) {
      zones = [
        'Europe/Paris', 'Europe/London', 'America/New_York', 'America/Chicago',
        'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo',
        'Australia/Sydney', 'UTC',
      ];
    }
    if (!zones.includes('UTC')) zones.push('UTC');
    zones = [...new Set(zones)];
    zones.sort((a, b) => (a === 'Europe/Paris' ? -1 : b === 'Europe/Paris' ? 1 : a.localeCompare(b)));
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = 'auto';
    auto.textContent = 'Current time zone (device)';
    sel.appendChild(auto);
    const group = document.createElement('optgroup');
    group.label = 'Custom time zone';
    for (const z of zones) {
      const o = document.createElement('option');
      o.value = z;
      o.textContent = z === 'Europe/Paris' ? 'EU CET (Europe/Paris)' : z.replace(/_/g, ' ');
      group.appendChild(o);
    }
    sel.appendChild(group);
    const saved = get(K.tz) || 'auto';
    if (saved !== 'auto' && !zones.includes(saved)) {
      const o = document.createElement('option');
      o.value = saved;
      o.textContent = saved;
      group.appendChild(o);
    }
    sel.value = saved;
    displayZone = saved;
    sel.addEventListener('change', () => {
      displayZone = sel.value || 'auto';
      set(K.tz, displayZone);
      renderLive();
    });
  }

  initVelaUi();
  restoreLive();
  initTimeZone();
  initLiveUi();
  if (overlayMode && window.VarisBridge && typeof window.VarisBridge.resize === 'function') {
    const sendOverlayHeight = () => {
      const m = document.querySelector('main');
      if (!m) return;
      try { window.VarisBridge.resize(Math.ceil(m.getBoundingClientRect().height)); } catch { /* ignore */ }
    };
    const updateOverlayCompact = () => {
      document.documentElement.classList.toggle('compact', window.innerHeight < 340);
      sendOverlayHeight();
    };
    if (typeof ResizeObserver !== 'undefined') {
      const m = document.querySelector('main');
      if (m) new ResizeObserver(sendOverlayHeight).observe(m);
    }
    window.addEventListener('resize', updateOverlayCompact);
    setTimeout(updateOverlayCompact, 120);
    setTimeout(updateOverlayCompact, 800);
  }
  el.email.value = get(K.email);
  if (get(K.password)) {
    el.password.value = get(K.password);
    el.remember.checked = true;
  }
  if (token && decodeJwtExp(token) > Date.now() + 60000) showApp();
  else if (get(K.email) && get(K.password)) showLogin('Saved login found — tap Log in.');
  else showLogin();

  setInterval(() => {
    if (document.hidden) return;
    autoPullIfDue();
    if (liveWanted && !liveWs) connectLive();
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveLive();
    } else {
      autoPullIfDue();
      if (liveWanted && !liveWs) connectLive();
      if (activeTab === 'live' && !el.liveCard.classList.contains('hidden')) {
        renderLive();
        pollVela();
      }
    }
  });
  window.addEventListener('pagehide', saveLive);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUi);
  else initUi();
}
