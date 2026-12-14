#!/usr/bin/env node
// Pull the Rocket Scooter levels straight from the platform API and rebuild the
// VARIS data block. The browser is only used for the auth token
// (localStorage.token on rocket.place) — the RI / DD table is never scraped.
//
//   node ri.mjs --login     visible browser, log in once, session saved
//   node ri.mjs             headless: API, build block, patch the Pine file,
//                           copy the block to the clipboard
//   node ri.mjs --debug     dump debug.html / debug.png on failure
//   node ri.mjs --force     accept a stale session (data date != expected)
//   node ri.mjs --contracts print the month chosen for each root and why
//
// Block format (one entry per symbol, 11 base fields, then optional groups):
//   ROOT=ri/ddU/ddL/dynHP/dynMHP/hp/mhp/bullLo/bullHi/bearLo/bearHi[/MONTH:CLOSE|...][/Z26][/etfHp/etfMhp/etfPrev/etfOpen/zoneList]
//
//   The 12th field lists every month the platform quoted, so the chart can
//   re-pick the contract itself: "X26:4128.7|Z26:3881.7|F27:3898.8".
//   The 13th names the month the puller chose. The next three are the raw ETF
//   HP/MHP and previous close. When the ETF 09:30 open and the liquidity zones
//   exist, two more follow: that open, and "BULL:642-720|BEAR:544.8-635" in raw
//   ETF prices. The chart scales those with its own open, like the RS extension.
//
//   dynHP / dynMHP  the 17:30 estimated-OI model (dyn-hp, ETF-scaled)
//   hp / mhp        the 09:30 options calculation, only after the open
//   bull / bear     zone bounds, 0 until the platform publishes them
//
// Exit codes: 0 ok, 1 unexpected, 2 not logged in, 5 no data, 6 stale refused.

import { chromium } from 'playwright';
import { liqMap, readToken as readChartingToken, TOKEN_PATH } from './liq.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { format } from 'node:util';
import { fileURLToPath } from 'node:url';

const HOME    = os.homedir();
const ROOT    = path.join(HOME, 'varis-ri');
const PROFILE = path.join(ROOT, 'profile');
const HIST    = path.join(ROOT, 'ri-history');
const OUT_TXT = path.join(ROOT, 'ri-data.txt');
const PINE    = path.join(HOME, 'Downloads', 'varis-bands', 'varis_bands.pine');
// A second copy kept in step for the Vela chart; its code may differ, the block must not.
const VELA    = path.join(HOME, 'Downloads', 'varis-bands', 'varis_bands_vela.pine');

const APP = 'https://rocket.place/pro-plus/scanner';
const API = 'https://api.rocketscooter.com/platform/api/v1';

const LOGIN = process.argv.includes('--login');
const DEBUG = process.argv.includes('--debug');
const FORCE = process.argv.includes('--force');
const CONTRACTS = process.argv.includes('--contracts');

// 17:30 ET publication, plus a few minutes of slack before trusting "today".
const CUTOFF_MINS = 17 * 60 + 35;
// The 09:30 options calculation is only meaningful while the session is open.
const HP_OPEN_MINS = 9 * 60 + 30; // the 09:30 print is the anchor; retry below covers the first seconds
const HP_CLOSE_MINS = 17 * 60;

// Internal ddbands codes → TradingView roots.
const CODE_MAP = { 17: 'ZB', 21: 'ZN', C: 'ZC', AD: '6A', NE: '6N', '6EM': '6E' };

// Futures root → ETF whose options book produces the HP levels.
const ETF_MAP = {
  NQ: 'QQQ', MNQ: 'QQQ', ES: 'SPY', MES: 'SPY', YM: 'DIA', MYM: 'DIA',
  RTY: 'IWM', M2K: 'IWM', GC: 'GLD', MGC: 'GLD', MQO: 'GLD',
  SI: 'SLV', QI: 'SLV', CL: 'USO', QM: 'USO', NG: 'UNG', VX: 'UVXY',
};

// tickerList is mandatory; without it the server answers 400.
const TICKERS = [
  'NQ', 'MNQ', 'MES', 'ES', 'YM', 'RTY', 'M2K', 'GC', 'SI', 'CL', 'NG', 'VX',
  'HG', 'RB', 'HO', 'PL', 'ZS', 'UB', 'HE', 'BTC', 'LN', 'YK', 'IBV',
  '6EM', 'C', '17', '21', 'AD', 'NE',
];

// Used only if the server rejects something in TICKERS above.
const TICKERS_CORE = [
  'NQ', 'ES', 'YM', 'RTY', 'GC', 'SI', 'CL', 'NG', 'VX', 'HG', 'RB', 'HO',
  'PL', 'UB', 'HE', 'BTC', '6EM', 'C', '17', '21', 'AD', 'NE',
];

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
// The socket wants the charting-platform token, not the website token. It
// expires every few days; the password lives in the macOS Keychain, so this
// refreshes it silently and the daily run needs no browser.
function tokenExpiry(t) {
  try {
    const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
    return Number(p.exp) * 1000 || 0;
  } catch {
    return 0;
  }
}

async function freshChartingToken() {
  let t = '';
  try {
    t = (await fs.readFile(TOKEN_PATH, 'utf8')).trim();
  } catch {}
  if (t && tokenExpiry(t) > Date.now() + 60_000) return t;
  const email = (await fs.readFile(path.join(ROOT, '.charting-email'), 'utf8').catch(() => '')).trim();
  if (!email) throw new Error('no charting email saved');
  const password = execFileSync('security', ['find-generic-password', '-s', 'rs-charting', '-w'], { encoding: 'utf8' }).trim();
  if (!password) throw new Error('no Keychain password');
  const res = await fetch('https://rocket.place/auth/charting-platform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, key: 'tradingview-i90oklsjhb2yxjfv' }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`charting login ${res.status} ${j.message || ''}`);
  }
  const j = await res.json();
  const nt = j.token || j.access_token || j.accessToken;
  if (!nt) throw new Error('charting login returned no token');
  await fs.writeFile(TOKEN_PATH, nt, { mode: 0o600 });
  log('charting token refreshed');
  return nt;
}

const log = (...a) => console.log(`[${stamp()}] ` + format(...a));

// ── time helpers (America/New_York) ─────────────────────────────────────────

function etParts(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(now);
  const g = (t) => p.find((x) => x.type === t)?.value ?? '';
  const hour = Number(g('hour'));
  return {
    ymd: `${g('year')}-${g('month')}-${g('day')}`,
    mins: hour * 60 + Number(g('minute')),
    hhmm: `${g('hour')}:${g('minute')}`,
    dow: g('weekday'),
  };
}

// Data for the session starting at 18:00 ET is published at 17:30 ET the same
// calendar day. Before 17:35 ET the current session is still yesterday's date.
function expectedSessionDate(now = new Date()) {
  const { ymd, mins } = etParts(now);
  const d = new Date(`${ymd}T00:00:00Z`);
  if (mins < CUTOFF_MINS) d.setUTCDate(d.getUTCDate() - 1);
  // No session on a weekend: /hpa and ddbands are keyed to the last weekday.
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// The date the other branch of expectedSessionDate() would have picked.
function alternateSessionDate(expected, now = new Date()) {
  const { ymd } = etParts(now);
  const d = new Date(`${expected}T00:00:00Z`);
  if (expected === ymd) d.setUTCDate(d.getUTCDate() - 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function isWeekday(dow) {
  return dow === 'Mon' || dow === 'Tue' || dow === 'Wed' || dow === 'Thu' || dow === 'Fri';
}

function isOptionsWindow(et) {
  return isWeekday(et.dow) && et.mins >= HP_OPEN_MINS && et.mins <= HP_CLOSE_MINS;
}

// The /hpa endpoint only answers for the NEAREST monthly expiry. Asking for a
// later month returns {"lines":[],"error":"Not Supported","fromMC":true} — which
// looks like an outage but is a parameter mismatch. So: this month's third
// Friday while it is still ahead, next month's after that.
function thirdFridayOf(year, month) {
  const d = new Date(Date.UTC(year, month - 1, 1));
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 14);
  return d;
}

function nextMonthlyExp(now = new Date()) {
  const { ymd } = etParts(now);
  const [y, m] = ymd.split('-').map(Number);
  const today = new Date(ymd + 'T00:00:00Z');
  let d = thirdFridayOf(y, m);
  if (d < today) d = m === 12 ? thirdFridayOf(y + 1, 1) : thirdFridayOf(y, m + 1);
  return d.toISOString().slice(0, 10);
}

// ── tick arithmetic (pure) ──────────────────────────────────────────────────

function tickDecimals(tick) {
  return decimalsOf(tick);
}

function decimalsOf(value) {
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

// floor(value / tick) * tick, rounded to the tick's decimal count.
function roundToTick(value, tick) {
  const t = Number(tick);
  const v = Number(value);
  if (!Number.isFinite(v) || !Number.isFinite(t) || t <= 0) return 0;
  const d = tickDecimals(t);
  const f = Math.floor(v / t + 1e-9);
  return Number((f * t).toFixed(d));
}

// close ± ri keeps the close's own precision (ZB: 107.625 + 0.5 = 108.125);
// the tick's decimals are only the minimum, so float noise is still trimmed.
function roundPrice(value, tick) {
  // Tick decimals only: the API sometimes ships closes with float drift
  // (GC 3876.6001), and the instrument's tick is the display precision.
  return Number(Number(value).toFixed(tickDecimals(tick)));
}

// ── API payload → plain rows ────────────────────────────────────────────────

// The payload has no "active" flag: closePrice, ri and maintenance are all keyed
// by contract month, and for gold closePrice is the only one that varies. So the
// contract is chosen by expiry, never by the map's insertion order (which leads
// with the expired November contract for GC and SI).
const MONTH_CODE = { F: 1, G: 2, H: 3, J: 4, K: 5, M: 6, N: 7, Q: 8, U: 9, V: 10, X: 11, Z: 12 };

// Products that stop trading before their delivery month, so the delivery month
// itself is already dead. Metals go into notice at the start of the month;
// energies expire about a week before the delivery month begins.
const ROLLS_EARLY = new Set(['GC', 'MGC', 'MQO', 'SI', 'QI', 'SIL', 'HG', 'PL', 'CL', 'QM', 'NG', 'RB', 'HO']);

function monthParts(key) {
  const m = /^([FGHJKMNQUVXZ])(\d{2})$/.exec(String(key).trim().toUpperCase());
  if (!m) return null;
  return { code: m[1] + m[2], month: MONTH_CODE[m[1]], year: 2000 + Number(m[2]) };
}

// Third Friday of a month, UTC midnight. Index, FX, rates and ags.
function thirdFriday(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const toFriday = (5 - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month - 1, 1 + toFriday + 14));
}

// Last weekday of the month before delivery, UTC midnight. Metals and energy.
function lastWeekdayBefore(year, month) {
  const d = new Date(Date.UTC(year, month - 1, 0));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

function expiryOf(root, p) {
  if (root === 'VX') {
    const y = p.month === 12 ? p.year + 1 : p.year;
    const m = p.month === 12 ? 1 : p.month + 1;
    const d = thirdFriday(y, m);
    d.setUTCDate(d.getUTCDate() - 30);
    return d;
  }
  return ROLLS_EARLY.has(root) ? lastWeekdayBefore(p.year, p.month) : thirdFriday(p.year, p.month);
}

// TradingView rolls its continuous index series about eight days before the
// front contract expires, well before the contract itself stops trading. Match
// that, or the levels stay a contract behind the chart for the last week.
const ROLL_EARLY = new Set(['NQ', 'MNQ', 'ES', 'MES', 'YM', 'MYM', 'RTY', 'M2K']);
const ROLL_DAYS = 8;

function pickFront(root, keys, todayIso) {
  const today = new Date(todayIso + 'T00:00:00Z');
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


function rowsFromDdBands(records, todayIso) {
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

// dyn-hp array → { QQQ: { hp, mhp, close, closeM } }
function dynFrom(records) {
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

// ── block building (pure, no network) ───────────────────────────────────────

function buildEntries(rows, dynBy = {}, hpaBy = {}, zoneBy = {}) {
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

    // 17:30 estimate, ETF hedge pressure scaled by futures close / ETF close.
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

    // 09:30 options calculation, scaled by futures close / ETF prev day close.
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
    // raw ETF values, so the chart can re-anchor HP/MHP to the 09:30 open
    const opt0 = hpaBy?.[ETF_MAP[root]];
    fields.push(opt0 ? opt0.hp : 0, opt0 ? opt0.mhp : 0, opt0 ? opt0.prevClose : 0);
    // 17/18: ETF 09:30 open + raw liquidity zones. Only when both exist,
    // because Pine scales the bounds by its own open / this ETF open.
    const zones = zoneBy?.[ETF_MAP[root]];
    if (zones && opt0 && Number(opt0.open) > 0) {
      fields.push(Number(opt0.open), zones);
    }

    seen.add(root);
    out.push({ root, month: row.month, fields, map });
  }

  return out.sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
}

function buildBlock(rows, dynBy = {}, hpaBy = {}, zoneBy = {}) {
  return buildEntries(rows, dynBy, hpaBy, zoneBy)
    .map((e) => `${e.root}=${e.fields.join('/')}`)
    .join(', ');
}

// ── HTTP ────────────────────────────────────────────────────────────────────

class AuthError extends Error {}

function isTransient(e) {
  const s = String(e?.code || e?.message || '') + ' ' + String(e?.cause?.code || '');
  return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|UND_ERR|fetch failed|socket hang up/i.test(s);
}

async function api(pathname, { token, method = 'GET', body } = {}) {
  const payload = body ? JSON.stringify(body) : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(API + pathname, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: payload,
      });
      const text = await res.text();
      if (res.status === 401 || res.status === 403) {
        throw new AuthError(`${method} ${pathname} → ${res.status} ${text.slice(0, 200)}`);
      }
      if (!res.ok) {
        const err = new Error(`${method} ${pathname} → ${res.status} ${text.slice(0, 200)}`);
        if (attempt < 2 && res.status >= 500) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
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
      // Cloudflare resets a burst of parallel TLS connections now and then.
      if (attempt < 2 && isTransient(e)) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
}

async function ddbands(date, token) {
  try {
    return await api(`/ddbands/${date}?tickerList=${TICKERS.join(',')}`, { token });
  } catch (e) {
    if (e instanceof AuthError || !/→ 400\b/.test(e.message)) throw e;
    log('ddbands rejected the full ticker list, retrying with the core list');
    return api(`/ddbands/${date}?tickerList=${TICKERS_CORE.join(',')}`, { token });
  }
}

// Returns 'ok' when the token is accepted, 'auth' when it is not.
async function probeAuth(token) {  try {
    await api(`/ddbands/${expectedSessionDate()}?tickerList=NQ`, { token });
    return 'ok';
  } catch (e) {
    if (e instanceof AuthError) return 'auth';
    return 'ok'; // any other answer still means the bearer token was accepted
  }
}

// Run a list through a fixed number of workers. The API resets a big burst, so
// the limit is deliberately small; it still cuts wall time by 2-3x.
async function pool(items, limit, fn) {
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

async function hpaLevels(token, etfs, date, monthlyExp, allowWait = false) {
  const out = {};
  await pool(etfs, 3, async (etf) => {
    try {
      const body = { symbol: etf.toLowerCase(), filter: 'auto', mode: 'weekly', monthlyExp, date };
      let j = await api('/hpa', { token, method: 'POST', body });
      // the big chains (SPY, GLD, SLV) intermittently come back empty; one retry
      if (!j || j.error || !(Number(j.man_HP) > 0)) {
        await new Promise((res) => setTimeout(res, 1200));
        j = await api('/hpa', { token, method: 'POST', body });
      }
      // At the bell the book can answer before the opening print lands. LastOpen
      // is the anchor the chart scales with, so wait for it instead of shipping
      // a row that cannot be scaled.
      let open = Number(j?.LastOpen);
      for (let wait = 0; allowWait && wait < 2 && !(open > 0); wait++) {
        await new Promise((res) => setTimeout(res, wait === 0 ? 3000 : 6000));
        j = await api('/hpa', { token, method: 'POST', body });
        open = Number(j?.LastOpen);
      }
      const hp = Number(j?.man_HP);
      const mhp = Number(j?.man_MHP);
      const prevClose = Number(j?.PrevDayClose);
      // HP and MHP publish independently: UNG often ships MHP with no HP.
      // Keep whichever exists instead of dropping the ETF and its zones.
      if (j && !j.error && prevClose > 0 && (hp > 0 || mhp > 0)) {
        out[etf] = { hp: hp > 0 ? hp : 0, mhp: mhp > 0 ? mhp : 0, prevClose, open: open > 0 ? open : 0 };
      } else {
        log('hpa %s empty: %s', etf, (j && j.error) ? j.error : `hp=${j?.man_HP} mhp=${j?.man_MHP} prev=${j?.PrevDayClose}`);
      }
    } catch (e) {
      if (e instanceof AuthError) throw e;
      log('hpa %s skipped: %s', etf, e.message);
    }
  });
  return out;
}

// ── liquidity zones (public endpoint, raw ETF prices) ───────────────────────

const MAP_API = 'https://api.rocketscooter.com/rsindicator-api/monthly-map';

// The RS extension draws every monthly-map rectangle, scaled by
// futures 09:30 open / ETF 09:30 open. The chart knows its own open, so the
// block carries the raw bounds plus the ETF open and Pine does the scaling.
// The platform keys the *data* by the prior calendar day; this feed is keyed by
// the actual RTH date, so the caller passes the session date (data date + 1
// weekday). The evening pull already belongs to the next session.
async function monthlyZones(etf, sessionDate) {
  try {
    const res = await fetch(`${MAP_API}?symbol=${encodeURIComponent(etf)}&date=${sessionDate}`);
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

    const etDay = (ms) =>
      new Intl.DateTimeFormat('en-CA', {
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
    log('monthly-map %s skipped: %s', etf, e.message);
    return '';
  }
}

// ddbands keys a session by the prior calendar day (it opens at 18:00 ET).
function nextSessionDate(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

// ── browser: token only ─────────────────────────────────────────────────────

async function openBrowser(headless) {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless,
    viewport: { width: 1600, height: 1000 },
    locale: 'en-US',
    timezoneId: 'America/New_York',
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  return { ctx, page };
}

async function readToken(page) {
  return page.evaluate(() => localStorage.getItem('token')).catch(() => null);
}

// Headless: load the app once and take whatever token it mints. Polling (rather
// than waitForFunction) survives the client-side redirect to /login, which would
// otherwise destroy the execution context.
async function grabToken(page, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  while (Date.now() < deadline) {
    const token = await readToken(page);
    if (token) return token;
    if (/login|signin|auth/i.test(page.url())) return null;
    await page.waitForTimeout(1000);
  }
  return null;
}

// --login: wait until a token exists AND the API accepts it.
async function loginWait(page) {
  const deadline = Date.now() + 10 * 60_000;
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
  let lastNote = 0;
  while (Date.now() < deadline) {
    const token = await readToken(page);
    if (token && (await probeAuth(token)) === 'ok') return token;
    if (Date.now() - lastNote > 30_000) {
      lastNote = Date.now();
      log('Waiting for login … (url: %s)', page.url());
    }
    await page.waitForTimeout(2000);
  }
  return null;
}

async function dumpDebug(page, note) {
  const html = path.join(ROOT, 'debug.html');
  const png = path.join(ROOT, 'debug.png');
  const msg = note instanceof Error ? note.stack || note.message : String(note ?? '');
  try {
    if (page && !page.isClosed()) {
      await fs.writeFile(html, await page.content());
      await page.screenshot({ path: png, fullPage: true });
    } else {
      await fs.writeFile(
        html,
        `<!doctype html><meta charset="utf-8"><pre>${msg.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</pre>`,
      );
    }
  } catch (e) {
    log('debug dump failed: %s', e.message);
  }
  log('debug files: %s, %s', html, png);
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  await fs.mkdir(HIST, { recursive: true });

  let ctx = null;
  let page = null;

  try {
    ({ ctx, page } = await openBrowser(!LOGIN));

    const token = LOGIN ? await loginWait(page) : await grabToken(page);

    if (!token) {
      if (DEBUG) await dumpDebug(page, 'no token');
      const url = page?.url?.() || '-';
      if (LOGIN) log('Login not completed — no usable token (url: %s).', url);
      else log('Not logged in (url: %s). Run: node ri.mjs --login', url);
      process.exitCode = 2;
      return;
    }

    if (LOGIN) {
      log('Logged in — session saved in %s', PROFILE);
      return;
    }

    const et = etParts();
    const now = new Date();
    const expected = expectedSessionDate(now);
    log('ET %s %s — expected session %s', et.dow, et.hhmm, expected);

    // The browser is only needed for the token; free it before the API work
    // unless --debug wants a page to screenshot on failure.
    if (!DEBUG) {
      await ctx.close().catch(() => {});
      ctx = null;
      page = null;
    }

    let date = expected;
    let dd = await ddbands(expected, token);
    if (!Array.isArray(dd) || !dd.length) {
      const other = alternateSessionDate(expected, now);
      log('ddbands %s is empty — trying %s', expected, other);
      dd = await ddbands(other, token);
      if (Array.isArray(dd) && dd.length) date = other;
      else dd = [];
    }
    if (!dd.length) {
      log('No ddbands data for %s or %s — nothing published yet.', expected, alternateSessionDate(expected, now));
      process.exitCode = 5;
      return;
    }

    if (date !== expected) {
      log('WARNING: stale data (%s) — expected %s', date, expected);
      if (!FORCE) {
        log('Staying put: %s and the Pine file were not touched. Re-run with --force to accept.', OUT_TXT);
        process.exitCode = 6;
        return;
      }
    }

    // The Sunday-evening record for Monday's session lives under the raw ET
    // date, not the weekend-rolled trading date. Fetch both and let the newer
    // record win.
    const base = new Date(et.ymd + 'T00:00:00Z');
    const dynDates = [...new Set([date, ...Array.from({ length: 4 }, (_, i) => {
      const d = new Date(base);
      d.setUTCDate(d.getUTCDate() - i);
      return d.toISOString().slice(0, 10);
    })])].sort();
    const dynLists = await pool(dynDates, 2, (d) => api(`/dyn-hp/${d}`, { token }));
    const dynRecords = dynLists.flat();
    const dynBy = dynFrom(dynRecords);
    log('dyn-hp %s: %d ETFs', date, Object.keys(dynBy).length);

    const rows = rowsFromDdBands(dd, et.ymd);
    if (!rows.length) {
      log('ddbands %s returned no usable RI rows.', date);
      process.exitCode = 5;
      return;
    }

    if (CONTRACTS) {
      for (const r of rows) {
        log('  %s → %s%s', r.root.padEnd(4), r.month, r.dropped.length ? `  (dropped ${r.dropped.join(', ')})` : '');
      }
    }

    let hpaBy = {};
    let zoneBy = {};
    let hpaSource = null;
    if (isOptionsWindow(et) && date === expected) {
      const etfs = [...new Set(rows.map((r) => ETF_MAP[r.root]).filter(Boolean))];
      const exp = nextMonthlyExp(now);
      hpaBy = await hpaLevels(token, etfs, date, exp, et.mins <= HP_OPEN_MINS + 4);
      const n = Object.keys(hpaBy).length;
      if (n) hpaSource = date;
      log('hpa %s: %d/%d ETFs (exp %s)', date, n, etfs.length, exp);
      const sessionDate = nextSessionDate(date);
      // The liquidity map socket is the source the RS chart uses: its zones are
      // shifted from monthly-map and it carries that session's ETF open.
      let liqToken = '';
      try {
        liqToken = await freshChartingToken();
      } catch (e) {
        log('charting token unavailable: %s', e.message);
        liqToken = readChartingToken();
      }
      const liqBy = {};
      if (liqToken) {
        // One socket at a time. The server drops most of a parallel burst, and a
        // single subscription is dropped now and then, so each ETF gets a retry.
        for (const etf of etfs) {
          for (let attempt = 0; attempt < 2; attempt++) {
            let m = null;
            try {
              m = await liqMap(etf, liqToken, 8000);
            } catch { m = null; }
            if (m) { liqBy[etf] = m; break; }
            await new Promise((r) => setTimeout(r, 500));
          }
        }
        const lMissing = etfs.filter((e) => !liqBy[e]);
        log('liqmap %s: %d/%d ETFs%s', date, Object.keys(liqBy).length, etfs.length, lMissing.length ? ` (missing ${lMissing.join(', ')})` : '');
      }
      for (const etf of etfs) {
        const m = liqBy[etf];
        if (m && m.zones.length) {
          zoneBy[etf] = m.zones.map((z) => `${z.kind}:${z.lo}-${z.hi}`).join('|');
          if (m.hp > 0 && m.mhp > 0 && m.prevClose > 0) {
            hpaBy[etf] = { hp: m.hp, mhp: m.mhp, prevClose: m.prevClose, open: m.open };
          }
          continue;
        }
        const zones = await monthlyZones(etf, sessionDate);
        // The open can come from either source; the socket entry often has it
        // even when its zone list is empty.
        const openNow = Number(hpaBy[etf]?.open) || Number(m?.open) || 0;
        if (openNow > 0) {
          if (hpaBy[etf]) hpaBy[etf].open = openNow;
          else if (Number(m?.prevClose) > 0) hpaBy[etf] = { hp: 0, mhp: 0, prevClose: Number(m.prevClose), open: openNow };
        }
        if (zones && openNow > 0) zoneBy[etf] = zones;
      }
      const zMissing = etfs.filter((e) => !zoneBy[e]);
      log('zones %s: %d/%d ETFs%s', date, Object.keys(zoneBy).length, etfs.length, zMissing.length ? ` (missing ${zMissing.join(', ')})` : '');
    } else {
      log('hpa skipped — outside 09:35–17:00 ET on a weekday, or data is not for the open session');
    }

    const entries = buildEntries(rows, dynBy, hpaBy, zoneBy);
    const block = buildBlock(rows, dynBy, hpaBy, zoneBy);

    await fs.writeFile(OUT_TXT, block + '\n');
    await fs.writeFile(
      path.join(HIST, `${date}.json`),
      JSON.stringify(
        {
          date,
          fetchedAt: new Date().toISOString(),
          sources: { ddbands: date, dynhp: date, hpa: hpaSource },
          rows: entries,
        },
        null,
        2,
      ) + '\n',
    );

    let patched = false;
    try {
      const src = await fs.readFile(PINE, 'utf8');
      const re = /(RI_DATA\s*=\s*")([^"]*)(")/;
      if (re.test(src)) {
        await fs.writeFile(PINE, src.replace(re, (_m, a, _o, b) => a + block + b));
        patched = true;
      } else {
        log('Pine patch skipped: RI_DATA line not found in %s', PINE);
      }
    } catch (e) {
      log('Pine patch skipped: %s', e.message);
    }

    // The Vela copy has its own (older, proven) code; only the data line syncs.
    try {
      const vsrc = await fs.readFile(VELA, 'utf8');
      const vre = /(RI_DATA\s*=\s*")([^"]*)(")/;
      if (vre.test(vsrc)) {
        await fs.writeFile(VELA, vsrc.replace(vre, (_m, a, _o, b) => a + block + b));
        log('vela copy patched');
      }
    } catch {
      // no Vela copy on this machine: nothing to sync
    }

    let copied = false;
    try {
      execFileSync('pbcopy', { input: block });
      copied = true;
    } catch {
      log('pbcopy unavailable — copy %s manually.', OUT_TXT);
    }

    log(
      'session %s · %d symbols · %d chars · pine %s · clipboard %s%s',
      date,
      entries.length,
      block.length,
      patched ? 'patched' : 'not patched',
      copied ? 'ok' : 'manual',
      date !== expected ? ' · forced stale' : '',
    );
  } catch (e) {
    if (e instanceof AuthError) {
      log('Token rejected (%s). Run: node ri.mjs --login', e.message);
      process.exitCode = 2;
      return;
    }
    if (DEBUG) await dumpDebug(page, e);
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
}

const SELF = fileURLToPath(import.meta.url);
const IS_MAIN = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SELF;
if (IS_MAIN) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

// Pure helpers, exported so they can be tested without a browser or network.
export { buildBlock, buildEntries, expectedSessionDate, roundToTick, rowsFromDdBands, dynFrom };
