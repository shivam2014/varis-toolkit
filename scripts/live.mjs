#!/usr/bin/env node
// Live Rocket Scooter panel without CQG:
//   resilience   from wss://rocketscooter.com/resilience (token only, ~2s updates)
//   ARB          (index fair-value "speed") from resilience cap fields + your ES/NQ quote
//   pockets      from /hpa man_HP_walls + current price (ETF price from /hpa, or your quote)
//
// Usage:
//   node scripts/live.mjs
//   node scripts/live.mjs --es=6812.25 --nq=24512.5
//   node scripts/live.mjs --quotes=quotes.json       # re-read every 2s
//   node scripts/live.mjs --once --json               # one snapshot, NDJSON
//
// Quote file keys: ES, NQ, RTY, SPY, QQQ, IWM (numbers). Missing futures quotes
// leave ARB blank and show ETF pockets only.
//
// The browser is only used for the RS token, exactly like scripts/ri.mjs.

import { chromium } from 'playwright';
import fs from 'node:fs';

const HOME = process.env.HOME;
const PROFILE = `${HOME}/varis-ri/profile`;
const APP = 'https://rocket.place/pro-plus/scanner';
const API = 'https://rocketscooter.com/platform/api/v1';
const WS_URL = 'wss://rocketscooter.com/resilience';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const flag = (name) => argv.includes(`--${name}`);
const ONCE = flag('once');
const JSON_OUT = flag('json');
const QUOTES_FILE = opt('quotes');

const ROOT_ETF = { ES: 'SPY', NQ: 'QQQ', RTY: 'IWM' };
const ETFs = ['SPY', 'QQQ', 'IWM'];

const state = {
  token: null,
  res: null,
  alerts: {},
  market: null,
  hpa: {},
  quotes: {},
  lastResAt: 0,
  lastHpaAt: 0,
  ws: null,
  wsClosedAt: 0,
};

// ── token (same profile as ri.mjs) ──────────────────────────────────────────

async function getToken() {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true,
    viewport: { width: 1200, height: 800 },
    locale: 'en-US',
    timezoneId: 'America/New_York',
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const token = await page.evaluate(() => localStorage.getItem('token')).catch(() => null);
      if (token) return token;
      if (/login|signin|auth/i.test(page.url())) return null;
      await page.waitForTimeout(1000);
    }
    return null;
  } finally {
    await ctx.close().catch(() => {});
  }
}

// ── time / expiry ───────────────────────────────────────────────────────────

function etNow() {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t)?.value ?? '';
  return { ymd: `${g('year')}-${g('month')}-${g('day')}`, hhmmss: `${g('hour')}:${g('minute')}:${g('second')}`, dow: g('weekday') };
}

function thirdFriday(y, m) {
  const d = new Date(Date.UTC(y, m, 1));
  let n = 0;
  while (true) {
    if (d.getUTCDay() === 5 && ++n === 3) return d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1);
  }
}

function nearestExpiry() {
  const today = etNow().ymd;
  const now = new Date(`${today}T12:00:00Z`);
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  let exp = thirdFriday(y, m);
  if (exp < today) exp = thirdFriday(y, m + 1);
  return exp;
}

// ── HTTP ────────────────────────────────────────────────────────────────────

async function api(path, init = {}, retry = true) {
  const r = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${state.token}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  if ((r.status === 401 || r.status === 403) && retry) {
    log('token rejected — minting a new one');
    state.token = await getToken();
    if (!state.token) throw new Error('RS login expired. Run: node scripts/ri.mjs --login');
    return api(path, init, false);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

async function refreshHpa() {
  const date = etNow().ymd;
  const exp = nearestExpiry();
  const next = {};
  for (const etf of ETFs) {
    const body = JSON.stringify({ symbol: etf.toLowerCase(), filter: 'auto', mode: 'weekly', monthlyExp: exp, date });
    try {
      const r = await api('/hpa', { method: 'POST', body });
      const j = r.json;
      if (j?.man_HP_walls?.length && j.Price > 0) next[etf] = j;
    } catch (e) {
      log(`hpa ${etf}: ${e.message}`);
    }
  }
  if (Object.keys(next).length) {
    state.hpa = next;
    state.lastHpaAt = Date.now();
  }
}

// ── quotes (your feed; optional) ────────────────────────────────────────────

function loadQuotes() {
  if (QUOTES_FILE) {
    try {
      const j = JSON.parse(fs.readFileSync(QUOTES_FILE, 'utf8'));
      for (const [k, v] of Object.entries(j)) {
        const n = Number(v);
        if (Number.isFinite(n)) state.quotes[k.toUpperCase()] = n;
      }
    } catch {}
  }
  for (const root of [...Object.keys(ROOT_ETF), ...ETFs]) {
    const v = Number(opt(root.toLowerCase()) ?? opt(root));
    if (Number.isFinite(v) && v > 0) state.quotes[root] = v;
  }
}

function quote(key) {
  const q = state.quotes[key];
  return Number.isFinite(q) && q > 0 ? q : null;
}

function etfPrice(etf) {
  return quote(etf) ?? (state.hpa[etf]?.Price > 0 ? state.hpa[etf].Price : null);
}

// ── pocket algorithm (copied from the platform bundle) ──────────────────────

function findPocket(price, walls) {
  if (!price || !walls?.length) return null;
  const t = walls
    .map((w) => ({ call: Number(w.call), put: Number(w.put), strike: Number(w.strike) }))
    .filter((w) => Number.isFinite(w.strike) && (w.call > 0 || w.put > 0))
    .sort((a, b) => a.strike - b.strike);
  if (!t.length || price < t[0].strike || price > t[t.length - 1].strike) return null;
  let prev = t[0];
  for (let i = 0; i < t.length; i++) {
    const n = t[i];
    if (n.strike >= price) {
      if (n.call > 0 && prev.call > 0) return null;
      if (n.put > 0 && prev.put > 0) return null;
      if (n.call > 0 && prev.put > 0) return { type: 'liquidity', lo: prev.strike, hi: n.strike };
      if (n.put > 0 && prev.call > 0) return { type: 'illiquidity', lo: prev.strike, hi: n.strike };
    }
    prev = n;
  }
  return null;
}

function pocketRow(label, price, walls, factor = 1, digits = 2) {
  const p = findPocket(price, walls);
  const fmt = (n) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (!p) return { label, price: fmt(price), type: 'none', range: '—', up: '—', down: '—' };
  const lo = p.lo * factor;
  const hi = p.hi * factor;
  return {
    label,
    price: fmt(price),
    type: p.type,
    range: `${fmt(lo)}–${fmt(hi)}`,
    up: Math.abs((100 * (hi - price)) / price).toFixed(2) + '%',
    down: Math.abs((100 * (price - lo)) / lo).toFixed(2) + '%',
  };
}

// ── ARB ("speed" study): (imcap - mcap) / (mcap / futuresPrice) ─────────────

function arb(mcap, imcap, futures) {
  if (!mcap || !imcap || !futures) return null;
  const v = (imcap - mcap) / (mcap / futures);
  return Number.isFinite(v) ? v : null;
}

// ── rendering ───────────────────────────────────────────────────────────────

function pad(s, n, right = false) {
  s = String(s);
  return right ? s.padStart(n) : s.padEnd(n);
}

function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (cells) => cells.map((c, i) => (i === 0 ? pad(c, widths[i]) : pad(c, widths[i], true))).join('  ');
  return [line(headers), line(widths.map((w) => '─'.repeat(w))), ...rows.map(line)].join('\n');
}

function render() {
  const r = state.res || {};
  const resRows = [
    ['SP', r.srhg ?? '—', r.srmhp ?? '—', r.shp ?? '—', r.sdd ?? '—'],
    ['NQ', r.nrhg ?? '—', r.nrmhp ?? '—', r.nhp ?? '—', '—'],
    ['RU', r.ruhg ?? '—', '—', '—', '—'],
  ];

  const es = quote('ES');
  const nq = quote('NQ');
  const spyArb = arb(r.smcap, r.simcap, es);
  const nqArb = arb(r.nmcap, r.nimcap, nq);
  const arbRows = [
    ['SP', es ? es.toFixed(2) : '—', spyArb == null ? '—' : spyArb.toFixed(3)],
    ['NQ', nq ? nq.toFixed(2) : '—', nqArb == null ? '—' : nqArb.toFixed(3)],
  ];

  const pocketRows = [];
  for (const etf of ETFs) {
    const j = state.hpa[etf];
    const px = etfPrice(etf);
    if (!j || !px) continue;
    pocketRows.push({ ...pocketRow(etf, px, j.man_HP_walls), isIndex: false });
    const root = Object.keys(ROOT_ETF).find((k) => ROOT_ETF[k] === etf);
    const fut = quote(root);
    if (fut) {
      const factor = fut / px;
      const scaled = j.man_HP_walls.map((w) => ({ ...w, strike: Number(w.strike) * factor }));
      pocketRows.push({ ...pocketRow(root, fut, scaled), isIndex: true });
    }
  }

  const t = etNow();
  const age = state.lastHpaAt ? Math.round((Date.now() - state.lastHpaAt) / 1000) + 's' : '—';
  const lines = [];
  lines.push(`RS LIVE  ${t.hhmmss} ET  ${t.dow}  market ${state.market ?? '—'}  ws ${state.lastResAt ? Math.round((Date.now() - state.lastResAt) / 1000) + 's' : '—'}  hpa ${age}`);
  lines.push('');
  lines.push('RESILIENCE (%)');
  lines.push(table(['INDEX', 'HG', 'MHP', 'HP', 'DD'], resRows));
  lines.push('');
  lines.push('ARB (index pts)');
  lines.push(table(['INDEX', 'FUTURES', 'SPEED'], arbRows));
  if (!es || !nq) lines.push('  set --es=… / --nq=… (or a --quotes file) to fill ARB');
  lines.push('');
  lines.push('LIQUIDITY POCKETS (HP walls, 09:30 book)');
  if (pocketRows.length) {
    lines.push(table(['SYM', 'PRICE', 'TYPE', 'RANGE', 'UP%', 'DOWN%'],
      pocketRows.map((p) => [p.label, p.price, p.type, p.range, p.up, p.down])));
    if (pocketRows.some((p) => p.isIndex)) lines.push('  index rows scaled from ETF walls by live futures/ETF');
  } else {
    lines.push('  waiting for /hpa…');
  }
  if (Object.keys(state.alerts).length) lines.push('', 'ALERTS  ' + Object.entries(state.alerts).map(([k, v]) => `${k} ${v}`).join('  '));
  return lines.join('\n');
}

function paint() {
  const out = render();
  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({ at: new Date().toISOString(), text: out, state: { res: state.res, hpa: Object.fromEntries(Object.entries(state.hpa).map(([k, v]) => [k, { Price: v.Price, prev: v.PrevDayClose }])), quotes: state.quotes, alerts: state.alerts, market: state.market } }) + '\n');
    return;
  }
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
  process.stdout.write(out + '\n');
}

const log = (...a) => (JSON_OUT ? console.error : console.log)('[live]', ...a);

// ── websocket ───────────────────────────────────────────────────────────────

function connectWs() {
  if (typeof WebSocket !== 'function') {
    log('Node has no global WebSocket (need Node 22+).');
    process.exit(1);
  }
  const ws = new WebSocket(WS_URL);
  state.ws = ws;
  ws.onopen = () => {
    log('resilience socket open');
    ws.send(`hello:${state.token}`);
  };
  ws.onmessage = (e) => {
    const s = String(e.data);
    if (s === '"ping"' || s === 'ping') return;
    let j;
    try { j = JSON.parse(s); } catch { return; }
    if (Array.isArray(j)) {
      const last = j[j.length - 1];
      if (last?.val) {
        state.res = last.val;
        state.lastResAt = Date.now();
      }
    } else if (j?.srhg != null) {
      state.res = j;
      state.alerts = j.alerts || state.alerts;
      state.market = j.state ?? state.market;
      state.lastResAt = Date.now();
    } else if (j?.authFailed || s.includes('auth-failed')) {
      log('resilience auth failed — refreshing token');
      refreshTokenSoon();
    }
  };
  ws.onclose = () => {
    state.wsClosedAt = Date.now();
    setTimeout(connectWs, 3000);
  };
  ws.onerror = () => {};
}

let refreshing = false;
async function refreshTokenSoon() {
  if (refreshing) return;
  refreshing = true;
  try {
    state.token = await getToken();
    if (state.token && state.ws) {
      try { state.ws.close(); } catch {}
    }
  } finally {
    refreshing = false;
  }
}

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  loadQuotes();
  state.token = await getToken();
  if (!state.token) {
    console.error('Not logged in. Run: node scripts/ri.mjs --login');
    process.exit(2);
  }
  await refreshHpa();
  connectWs();

  setInterval(() => {
    if (QUOTES_FILE) loadQuotes();
  }, 2000);

  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await refreshHpa(); } finally { busy = false; }
  }, 60000);

  setInterval(paint, 2000);
  if (!ONCE) paint();

  if (ONCE) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (state.res && state.lastHpaAt) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    paint();
    process.exit(0);
  }
}

process.on('SIGINT', () => {
  try { state.ws?.close(); } catch {}
  process.exit(0);
});

main().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
