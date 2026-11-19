// ==UserScript==
// @name         VARIS live
// @namespace    varis-bands
// @version      1.1
// @description  Live Rocket Scooter resilience, ARB, HP pockets and Monthly Map zones on the TradingView mobile chart
// @match        https://rocket.place/*
// @match        https://www.tradingview.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @inject-into  page
// @run-at       document-idle
// ==/UserScript==

// Two sides, one token:
//   rocket.place  reads localStorage.token into this script's own GM storage.
//   tradingview   reads the chart price for the visible index panes, the RS
//                 resilience socket for the live fields, and /hpa for the
//                 09:30 walls. No CQG, no order path.
//
// The token is only ever written to GM storage and sent to rocketscooter.com.
// It is never logged, rendered, or sent to TradingView.

(function () {
  'use strict';

  // -- pure core -------------------------------------------------------------
  // Kept free of DOM/browser access so tests/varis-live.test.mjs can load the
  // whole userscript in node:vm and exercise these functions directly.

  const ETF_ROOTS = ['SPY', 'QQQ', 'IWM'];

  const ROOT_ETF = {
    ES: 'SPY', MES: 'SPY',
    NQ: 'QQQ', MNQ: 'QQQ',
    RTY: 'IWM', M2K: 'IWM',
  };

  // Micros track the same index; their pane price can drive the same ARB and
  // pocket rows when the full-size contract is not on the layout.
  const MICRO_ALIAS = { MNQ: 'NQ', MES: 'ES', M2K: 'RTY' };

  // TradingView's own scanner quote, used only when the root has no pane.
  const QUOTE_SYMBOL = { ES: 'CME_MINI:ES1!', NQ: 'CME_MINI:NQ1!', RTY: 'CME_MINI:RTY1!' };

  function scannerSymbol(root) {
    return QUOTE_SYMBOL[root] || null;
  }

  function parseScannerQuote(json) {
    if (!json || typeof json !== 'object') return null;
    const price = Number(json.close);
    if (!Number.isFinite(price) || price <= 0) return null;
    return { price, mode: json.update_mode || null };
  }

  const INDEX_ROWS = [
    { label: 'SP', root: 'ES', etf: 'SPY', mcap: 'smcap', imcap: 'simcap' },
    { label: 'NQ', root: 'NQ', etf: 'QQQ', mcap: 'nmcap', imcap: 'nimcap' },
  ];

  function rootFromSymbol(symbol) {
    if (symbol == null) return null;
    let base = String(symbol).trim().toUpperCase().split(':').pop().replace(/\s+/g, '');
    if (!base) return null;
    if (ETF_ROOTS.indexOf(base) >= 0) return base;
    // Continuous (NQ1!) and dated (NQZ2026, ESZ26) contracts.
    base = base.replace(/[FGHJKMNQUVXZ]\d{1,4}$/, '');
    base = base.replace(/\d!$/, '').replace(/!$/, '');
    return base || null;
  }

  function etfForRoot(root) {
    return ROOT_ETF[root] || null;
  }

  function isDelayedSymbol(symbol) {
    // TradingView marks delayed exchange feeds with a _DL suffix, e.g.
    // CME_MINI_DL:NQ1!. symbolExt().delay is not always populated for these.
    return /(^|[:_-])DL([:_-]|$)/i.test(String(symbol || ''));
  }

  function thirdFriday(year, monthIndex) {
    const d = new Date(Date.UTC(year, monthIndex, 1));
    let n = 0;
    for (;;) {
      if (d.getUTCDay() === 5 && ++n === 3) return d.toISOString().slice(0, 10);
      d.setUTCDate(d.getUTCDate() + 1);
    }
  }

  function nearestMonthlyExpiry(todayYmd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(todayYmd || ''));
    if (!m) throw new Error('date must be YYYY-MM-DD');
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    let exp = thirdFriday(y, mo);
    // On expiry day itself the current month is still the nearest expiry.
    if (exp < todayYmd) exp = thirdFriday(y, mo + 1);
    return exp;
  }

  function priorSessionYmd(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (!Number.isFinite(d.getTime())) return null;
    if (d.toISOString().slice(0, 10) !== ymd) return null;
    do {
      d.setUTCDate(d.getUTCDate() - 1);
    } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
    return d.toISOString().slice(0, 10);
  }

  function etParts(date) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(date);
    const g = (t) => (f.find((p) => p.type === t) || {}).value || '';
    const hour = Number(g('hour'));
    return {
      ymd: `${g('year')}-${g('month')}-${g('day')}`,
      mins: hour * 60 + Number(g('minute')),
      hhmmss: `${g('hour')}:${g('minute')}:${g('second')}`,
    };
  }

  function hpaAllowed(mins) {
    return mins < 8 * 60 || mins >= 9 * 60 + 30;
  }

  // ddbands is the *prior completed* session until the 17:30 ET publication.
  function sessionDate(date) {
    const et = etParts(date || new Date());
    const d = new Date(et.ymd + 'T00:00:00Z');
    if (et.mins < 17 * 60 + 35) d.setUTCDate(d.getUTCDate() - 1);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  function arbSpeed(mcap, imcap, futuresPrice) {
    const a = Number(mcap);
    const b = Number(imcap);
    const p = Number(futuresPrice);
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(p)) return null;
    if (a <= 0 || b <= 0 || p <= 0) return null;
    return (b - a) / (a / p);
  }

  function findPocket(price, walls) {
    const px = Number(price);
    if (!Number.isFinite(px) || px <= 0 || !Array.isArray(walls)) return null;
    const dense = walls
      .filter((w) => w && typeof w === 'object')
      .map((w) => ({ call: Number(w.call), put: Number(w.put), strike: Number(w.strike) }))
      .filter((w) => Number.isFinite(w.strike) && (w.call > 0 || w.put > 0))
      .sort((a, b) => a.strike - b.strike);
    if (!dense.length) return null;
    if (px < dense[0].strike || px > dense[dense.length - 1].strike) return null;

    let prev = dense[0];
    for (let i = 0; i < dense.length; i++) {
      const w = dense[i];
      if (w.strike >= px) {
        if (w.call > 0 && prev.call > 0) return null;
        if (w.put > 0 && prev.put > 0) return null;
        if (w.call > 0 && prev.put > 0) return { type: 'liquidity', lo: prev.strike, hi: w.strike };
        if (w.put > 0 && prev.call > 0) return { type: 'illiquidity', lo: prev.strike, hi: w.strike };
      }
      prev = w;
    }
    return null;
  }

  function pocketStats(price, walls, factor) {
    const px = Number(price);
    const f = factor == null ? 1 : Number(factor);
    if (!Number.isFinite(px) || px <= 0 || !Number.isFinite(f) || f <= 0) return null;
    const scaled = (Array.isArray(walls) ? walls : [])
      .filter((w) => w && typeof w === 'object')
      .map((w) => ({ call: w.call, put: w.put, strike: Number(w.strike) * f }));
    const p = findPocket(px, scaled);
    if (!p) return null;
    const lo = p.lo;
    const hi = p.hi;
    return {
      type: p.type === 'liquidity' ? 'L' : 'I',
      lo,
      hi,
      up: Math.abs((100 * (hi - px)) / px),
      down: Math.abs((100 * (px - lo)) / lo),
    };
  }

  function classifyMessage(raw) {
    const s = typeof raw === 'string' ? raw : String(raw == null ? '' : raw);
    if (!s) return { kind: 'other', value: null };
    if (s === 'ping' || s === '"ping"') return { kind: 'ping', value: null };
    if (s.indexOf('auth-failed') >= 0) return { kind: 'auth', value: null };

    let j;
    try { j = JSON.parse(s); } catch (e) { return { kind: 'other', value: null }; }
    if (Array.isArray(j)) {
      const last = j[j.length - 1];
      if (!last || !last.val) return { kind: 'other', value: null };
      return { kind: 'rows', value: last.val };
    }
    if (!j || typeof j !== 'object') return { kind: 'other', value: null };
    if (j['auth-failed']) return { kind: 'auth', value: null };
    if (j.srhg != null) return { kind: 'live', value: j };
    if (j.alerts) return { kind: 'alerts', value: j };
    return { kind: 'other', value: null };
  }

  function pickPanePrice(panes, root, quotes) {
    if (!Array.isArray(panes)) return null;
    const priceOf = (pane) => {
      const n = Number(pane && pane.price);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    // Prefer the full-size contract; fall back to its micro alias.
    for (const pane of panes) {
      if (pane && pane.root === root) {
        const n = priceOf(pane);
        if (n != null) return n;
      }
    }
    for (const pane of panes) {
      if (pane && pane.alias === root) {
        const n = priceOf(pane);
        if (n != null) return n;
      }
    }
    const q = quotes && quotes[root];
    const n = Number(q && q.price);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function tvDelay(panes) {
    if (!Array.isArray(panes)) return null;
    for (const pane of panes) {
      const raw = pane && pane.delay;
      if (raw == null || raw === '' || raw === 0 || raw === '0') continue;
      if (typeof raw === 'boolean') return raw ? true : null;
      const n = Number(raw);
      if (Number.isFinite(n)) return n;
      return String(raw);
    }
    return null;
  }

  function numOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  // Parse the one-tap block written into the VARIS "Data override" input:
  //   ROOT=ri/ddU/ddL/dynHP/dynMHP/hp/mhp/bullLo/bullHi/bearLo/bearHi
  // hp/mhp are already scaled to the futures contract by ri.mjs.
  function parseVarisBlock(text) {
    const out = {};
    if (!text || typeof text !== 'string') return out;
    for (const part of text.split(',')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const root = part.slice(0, eq).trim().toUpperCase();
      if (!root) continue;
      const fields = part.slice(eq + 1).split('/');
      const hp = numOrNull(fields[5]);
      const mhp = numOrNull(fields[6]);
      const hpVal = hp != null && hp > 0 ? hp : null;
      const mhpVal = mhp != null && mhp > 0 ? mhp : null;
      if (hpVal == null && mhpVal == null) continue;
      out[root] = { hp: hpVal, mhp: mhpVal };
    }
    return out;
  }

  // Front-month close from /ddbands. HP/MHP are static for the session, so the
  // platform's futuresClose / ETF PrevDayClose ratio is the right conversion.
  function parseRisk(records) {
    const out = {};
    if (!Array.isArray(records)) return out;
    for (const rec of records) {
      if (!rec) continue;
      const root = String(rec.exchangeSymbol || rec.symbol || '').trim().toUpperCase();
      if (!ROOT_ETF[root]) continue;
      const close = rec.closePrice || {};
      const month = Object.keys(close)[0];
      const value = numOrNull(close[month]);
      if (value != null && value > 0) out[root] = { close: value, month };
    }
    return out;
  }

  function ageSeconds(now, at) {
    if (now == null || at == null || at === '') return null;
    const n = Number(now);
    const a = Number(at);
    if (!Number.isFinite(n) || !Number.isFinite(a) || a > n) return null;
    return Math.max(0, Math.round((n - a) / 1000));
  }

  // -- monthly map (platform nt() zone rule) ---------------------------------
  // The platform returns an object keyed "0".."17" plus fromCache. Each value
  // is one expiry: {Mode, currentExp, lines:[{strike, call, put}], spyHp, ...}.
  // Bull/Bear boxes come from the call/put levels, not from the strike.

  function parseMonthlyMap(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return []; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];

    const out = [];
    for (const key of Object.keys(obj)) {
      if (key === 'fromCache' || key === 'fromMC' || key === 'error') continue;
      const v = obj[key];
      if (!v || typeof v !== 'object') continue;
      const exp = String(v.currentExp || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) continue;
      if (v.success === false || v.error) continue;
      const mode = v.Mode === 'Monthly' ? 'Monthly'
        : v.Mode === 'Weekly' ? 'Weekly'
          : String(v.Mode || '');
      const lines = (Array.isArray(v.lines) ? v.lines : [])
        .filter((l) => l && typeof l === 'object')
        .map((l) => ({
          strike: numOrNull(l.strike),
          call: numOrNull(l.call) || 0,
          put: numOrNull(l.put) || 0,
        }))
        .filter((l) => l.strike != null);
      out.push({
        key, mode, currentExp: exp, lines, success: true,
        spyHp: numOrNull(v.spyHp),
      });
    }
    out.sort((a, b) => a.currentExp.localeCompare(b.currentExp) || a.key.localeCompare(b.key));
    return out;
  }

  // Exact port of the platform bundle nt(): step = smallest adjacent strike gap
  // / 5. A call level opens a bull box (call .. call + step); a put level opens
  // a bear box. A following level on the same side extends the open box, which
  // is how contiguous strikes become one wide zone instead of many thin ones.
  function deriveMonthlyZones(lines) {
    const empty = { bull: [], bear: [], step: 0 };
    if (!Array.isArray(lines) || !lines.length) return empty;
    const rows = lines
      .filter((l) => l && typeof l === 'object')
      .map((l) => ({
        strike: Number(l.strike),
        call: Number(l.call) || 0,
        put: Number(l.put) || 0,
      }))
      .filter((l) => Number.isFinite(l.strike));
    if (!rows.length) return empty;

    let min = 1e5;
    if (rows.length < 2) min = 0;
    for (let i = 1; i < rows.length; i++) {
      const gap = rows[i].strike - rows[i - 1].strike;
      if (min > gap) min = gap;
    }
    const step = (min > 0 ? min : 0) / 5;

    const bull = [];
    const bear = [];
    let inCall = false;
    let inPut = false;
    for (const row of rows) {
      if (inCall || row.call === 0) {
        if (inCall && row.call !== 0) {
          bull[bull.length - 1].end = row.call;
        } else if (inPut || row.put === 0) {
          if (inPut && row.put !== 0) bear[bear.length - 1].end = row.put;
        } else {
          inCall = false;
          inPut = true;
          bear.push({ start: row.put, end: row.put + step });
        }
      } else {
        inCall = true;
        inPut = false;
        bull.push({ start: row.call, end: row.call + step });
      }
    }

    const norm = (z) => ({ lo: Math.min(z.start, z.end), hi: Math.max(z.start, z.end) });
    return { bull: bull.map(norm), bear: bear.map(norm), step };
  }

  function pickMonthlyMapEntry(entries, ymd) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) ? ymd : null;
    if (!day) return null;
    const list = (Array.isArray(entries) ? entries : [])
      .filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.currentExp || '')))
      .filter((e) => Array.isArray(e.lines) && e.lines.length);
    if (!list.length) return null;

    const future = list.filter((e) => e.currentExp >= day);
    const source = future.length ? future : list;
    const month = day.slice(0, 7);
    const inMonth = source.filter((e) => e.currentExp.slice(0, 7) === month);
    const pool = inMonth.length ? inMonth : source;
    const monthly = pool.filter((e) => e.mode === 'Monthly');
    const side = monthly.length ? monthly : pool;
    if (inMonth.length) {
      side.sort((a, b) => a.currentExp.localeCompare(b.currentExp));
      return side[side.length - 1];
    }
    const target = Date.parse(day + 'T00:00:00Z');
    const dist = (e) => Math.abs(Date.parse(e.currentExp + 'T00:00:00Z') - target);
    side.sort((a, b) => {
      const d = dist(a) - dist(b);
      if (d !== 0) return d;
      if (a.mode === b.mode) return 0;
      return a.mode === 'Monthly' ? -1 : 1;
    });
    return side[0];
  }

  function scaleMonthlyZones(zones, factor) {
    if (!zones || !Array.isArray(zones.bull) || !Array.isArray(zones.bear)) return null;
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return null;
    const scale = (z) => ({ lo: z.lo * f, hi: z.hi * f });
    return {
      bull: zones.bull.map(scale),
      bear: zones.bear.map(scale),
      step: (Number(zones.step) || 0) * f,
    };
  }

  function monthlyMapDraws(input) {
    const src = input || {};
    const monthly = src.monthly || {};
    const hpa = src.hpa || {};
    const panes = Array.isArray(src.panes) ? src.panes : [];
    const out = [];

    for (const pane of panes) {
      if (!pane || pane.index == null) continue;
      const etf = etfForRoot(pane.root);
      if (!etf) continue;
      const pack = monthly[etf];
      if (!pack || !Array.isArray(pack.entries)) continue;
      const entry = pickMonthlyMapEntry(pack.entries, src.ymd);
      if (!entry) continue;
      const etfPx = numOrNull(hpa[etf] && hpa[etf].Price);
      const futPx = numOrNull(pane.price);
      if (etfPx == null || etfPx <= 0 || futPx == null || futPx <= 0) continue;
      const factor = futPx / etfPx;
      const scaled = scaleMonthlyZones(deriveMonthlyZones(entry.lines), factor);
      if (!scaled || (!scaled.bull.length && !scaled.bear.length)) continue;
      out.push({
        paneIndex: pane.index,
        root: pane.root,
        etf,
        date: entry.currentExp,
        mode: entry.mode,
        factor,
        bull: scaled.bull,
        bear: scaled.bear,
      });
    }
    return out;
  }

  // TradingView mobile returns {index, value:[time,o,h,l,c,v]}; charting library
  // builds return {time, value:[...]}. Accept both instead of assuming one.
  function barTime(last) {
    if (!last || typeof last !== 'object') return null;
    const raw = last.time != null ? last.time
      : (Array.isArray(last.value) ? last.value[0] : null);
    const t = Number(raw);
    return Number.isFinite(t) && t > 0 ? t : null;
  }

  function buildSnapshot(input) {
    const src = input || {};
    const r = src.res || {};
    const panes = Array.isArray(src.panes) ? src.panes : [];
    const hpa = src.hpa || {};
    const now = Number.isFinite(Number(src.now)) ? Number(src.now) : Date.now();

    const block = src.varis || {};
    const risk = src.risk || {};
    const quotes = src.quotes || {};
    const blockLevel = (root, key) => {
      const b = block[root];
      const n = b && b[key];
      const v = numOrNull(n);
      return v != null && v > 0 ? v : null;
    };
    const level = (etf, key, root) => {
      // The one-tap block has the exact futures-scaled hp/mhp for this root.
      const fromBlock = blockLevel(root, key === 'man_HP' ? 'hp' : 'mhp');
      if (fromBlock != null) return fromBlock;
      const j = hpa[etf] || {};
      const v = numOrNull(j[key]);
      // /ddbands + /hpa PrevDayClose is the platform's own conversion and works
      // even when the block has 0 and the pane for this root is absent.
      const r = risk[root];
      const prev = numOrNull(j.PrevDayClose);
      if (v != null && r && r.close > 0 && prev > 0) return v * (r.close / prev);
      const etfPx = numOrNull(j.Price);
      const futPx = pickPanePrice(panes, root, quotes);
      if (v == null || etfPx == null || etfPx <= 0 || futPx == null) return null;
      return v * (futPx / etfPx);
    };
    const resRows = [
      {
        label: 'ES', etf: 'SPY',
        hg: numOrNull(r.srhg), mhp: numOrNull(r.srmhp), hp: numOrNull(r.shp), dd: numOrNull(r.sdd),
        hpPrice: level('SPY', 'man_HP', 'ES'), mhpPrice: level('SPY', 'man_MHP', 'ES'),
      },
      {
        label: 'NQ', etf: 'QQQ',
        hg: numOrNull(r.nrhg), mhp: numOrNull(r.nrmhp), hp: numOrNull(r.nhp), dd: null,
        hpPrice: level('QQQ', 'man_HP', 'NQ'), mhpPrice: level('QQQ', 'man_MHP', 'NQ'),
      },
      {
        label: 'RTY', etf: 'IWM',
        hg: numOrNull(r.ruhg), mhp: null, hp: null, dd: null,
        hpPrice: level('IWM', 'man_HP', 'RTY'), mhpPrice: level('IWM', 'man_MHP', 'RTY'),
      },
    ];

    const arbRows = INDEX_ROWS.map((row) => {
      const price = pickPanePrice(panes, row.root, quotes);
      return {
        label: row.root,
        price,
        speed: price == null ? null : arbSpeed(r[row.mcap], r[row.imcap], price),
      };
    });

    const pocketRows = [];
    for (const etf of ETF_ROOTS) {
      const j = hpa[etf];
      const px = numOrNull(j && j.Price);
      if (!j || px == null || px <= 0 || !Array.isArray(j.man_HP_walls)) continue;
      const stats = pocketStats(px, j.man_HP_walls, 1);
      if (stats) pocketRows.push(Object.assign({ label: etf }, stats));
    }
    for (const row of INDEX_ROWS) {
      const j = hpa[row.etf];
      const etfPx = numOrNull(j && j.Price);
      const futPx = pickPanePrice(panes, row.root, quotes);
      if (!j || etfPx == null || etfPx <= 0 || !Array.isArray(j.man_HP_walls) || futPx == null) continue;
      const stats = pocketStats(futPx, j.man_HP_walls, futPx / etfPx);
      if (stats) pocketRows.push(Object.assign({ label: row.root }, stats));
    }

    return {
      now,
      resRows,
      arbRows,
      pocketRows,
      hpaReady: ETF_ROOTS.some((etf) => {
        const j = hpa[etf];
        return !!j && Array.isArray(j.man_HP_walls) && Number(j.Price) > 0;
      }),
      delay: tvDelay(panes),
      resAge: ageSeconds(now, src.lastResAt),
      hpaAge: ageSeconds(now, src.hpaAt),
      token: !!src.token,
      ws: src.ws || 'off',
      mapStatus: src.mapStatus ? String(src.mapStatus) : '',
    };
  }

  function padRight(s, n) {
    s = String(s);
    while (s.length < n) s += ' ';
    return s;
  }

  function padLeft(s, n) {
    s = String(s);
    while (s.length < n) s = ' ' + s;
    return s;
  }

  function fmt(v, digits) {
    if (v == null || !Number.isFinite(Number(v))) return '-';
    return Number(v).toFixed(digits);
  }

  function formatSnapshot(s) {
    const src = s || {};
    const now = Number.isFinite(Number(src.now)) ? Number(src.now) : Date.now();
    const at = etParts(new Date(now));
    const ws = src.ws === 'open' ? 'open'
      : src.ws === 'connecting' ? '...'
        : src.ws === 'auth' ? 'auth' : 'off';
    const lines = [];

    let head = `RS LIVE  ${at.hhmmss} ET  ws ${ws}`;
    if (src.resAge != null) head += `  res ${src.resAge}s`;
    if (src.hpaAge != null) head += `  hpa ${src.hpaAge}s`;
    lines.push(head);
    if (!src.token) lines.push('no RS token - open rocket.place once');
    else if (src.ws === 'auth') lines.push('token rejected - open rocket.place to refresh');

    lines.push('RES  (RS %)');
    for (const row of src.resRows || []) {
      const parts = [];
      if (row.dd != null) parts.push('DD: ' + fmt(row.dd, 2));
      parts.push('RES: ' + fmt(row.hg, 2) + (row.mhp != null ? ' | ' + fmt(row.mhp, 2) : ''));
      parts.push('HP: ' + fmt(row.hpPrice, 2));
      parts.push('MHP: ' + fmt(row.mhpPrice, 2));
      lines.push(row.label + ': ' + parts.join('  '));
    }

    lines.push('ARB  (Speed, index points)');
    lines.push('      ' + padLeft('Price', 10) + padLeft('Speed', 10));
    for (const row of src.arbRows || []) {
      lines.push(padRight(row.label, 6) + padLeft(fmt(row.price, 2), 10) + padLeft(fmt(row.speed, 3), 10));
    }

    lines.push('POCKETS  (I/L Pocket, 09:30 walls)');
    if (!(src.pocketRows || []).length) {
      lines.push(src.hpaReady ? '  no Pocket in range' : '  waiting for /hpa...');
    } else {
      lines.push('      ' + padRight('POCKET', 8) + padLeft('RANGE', 19) + padLeft('WallTgtU', 10) + padLeft('WallTgtD', 10));
      for (const row of src.pocketRows) {
        const range = `${fmt(row.lo, 2)}-${fmt(row.hi, 2)}`;
        const kind = row.type === 'L' ? 'L Pocket' : 'I Pocket';
        lines.push(padRight(row.label, 6) + padRight(kind, 8)
          + padLeft(range, 19) + padLeft(fmt(row.up, 2), 10) + padLeft(fmt(row.down, 2), 10));
      }
    }

    if (src.mapStatus) lines.push('MAP  ' + src.mapStatus);
    if (src.delay != null) lines.push(src.delay === true ? 'TV delayed' : `TV delay ${src.delay}`);
    return lines.join('\n');
  }

  const core = {
    ETF_ROOTS,
    ROOT_ETF,
    MICRO_ALIAS,
    QUOTE_SYMBOL,
    scannerSymbol,
    parseScannerQuote,
    INDEX_ROWS,
    rootFromSymbol,
    etfForRoot,
    isDelayedSymbol,
    thirdFriday,
    nearestMonthlyExpiry,
    priorSessionYmd,
    etParts,
    hpaAllowed,
    sessionDate,
    arbSpeed,
    findPocket,
    pocketStats,
    parseVarisBlock,
    parseRisk,
    classifyMessage,
    pickPanePrice,
    tvDelay,
    parseMonthlyMap,
    deriveMonthlyZones,
    pickMonthlyMapEntry,
    scaleMonthlyZones,
    monthlyMapDraws,
    barTime,
    buildSnapshot,
    formatSnapshot,
  };

  if (typeof globalThis !== 'undefined' && globalThis.__VARIS_LIVE_CORE_ONLY__) {
    globalThis.VarisLiveCore = core;
    return;
  }

  // -- runtime ---------------------------------------------------------------

  const API = 'https://rocketscooter.com/platform/api/v1';
  const WS_URL = 'wss://rocketscooter.com/resilience';
  const TOKEN_KEY = 'rsToken';
  const TOKEN_WATCH_MS = 15_000;
  const HPA_EVERY_MS = 60_000;
  const PANE_EVERY_MS = 1_000;

  const HOST = location.hostname;
  const IS_RS = HOST.indexOf('rocket.place') >= 0;
  const IS_TV = HOST.indexOf('tradingview.com') >= 0;

  const gmGet = async (key) => {
    try { return await GM_getValue(key, null); } catch (e) { return null; }
  };
  const gmSet = async (key, value) => {
    try { await GM_setValue(key, value); return true; } catch (e) { return false; }
  };

  function tokenFromRecord(record) {
    if (!record) return null;
    if (typeof record === 'string') return record;
    return record.token || null;
  }

  // -- rocket.place: capture the token this script's own GM storage ----------

  if (IS_RS) {
    let saved = null;
    const capture = async () => {
      let token = null;
      try { token = localStorage.getItem('token'); } catch (e) { /* private mode */ }
      if (!token || token === saved) return;
      saved = token;
      if (!(await gmSet(TOKEN_KEY, { token, at: Date.now() }))) saved = null;
    };
    capture();
    const timer = setInterval(capture, 1500);
    window.addEventListener('beforeunload', () => clearInterval(timer));
    return;
  }

  if (!IS_TV) return;

  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const tvApi = () => W.TradingViewApi || null;

  let panel = null;
  let panelText = null;
  let token = null;
  let deadToken = null;
  let ws = null;
  let wsState = 'off';
  let wsAttempt = 0;
  let reconnectTimer = null;
  let res = null;
  let lastResAt = null;
  let hpa = {};
  let hpaAt = null;
  let hpaBusy = false;
  let risk = {};
  let riskBusy = false;
  let quotes = {};
  let panes = [];
  let varis = null;
  let varisBusy = false;
  let stopped = false;
  let monthly = {};
  let monthlyBusy = false;
  let monthlyStatus = '';
  let monthlyKey = '';
  let monthlyFailKey = '';
  let monthlyShapes = [];
  let monthlyDrawBusy = false;

  function mountPanel() {
    if (panel && panel.isConnected) return;
    panel = document.createElement('div');
    panel.id = 'varis-live-panel';
    Object.assign(panel.style, {
      position: 'fixed', left: '8px', bottom: '48px', zIndex: '2147483646',
      maxWidth: 'min(96vw, 520px)', padding: '5px 7px', borderRadius: '8px',
      background: 'rgba(8,10,14,.82)', color: '#e8edf5',
      font: '10px/1.25 ui-monospace, SFMono-Regular, Menlo, monospace',
      whiteSpace: 'pre', overflow: 'hidden', pointerEvents: 'none',
      userSelect: 'none', boxShadow: '0 4px 14px rgba(0,0,0,.35)',
    });
    panelText = document.createElement('div');
    panelText.style.whiteSpace = 'pre';
    panel.appendChild(panelText);
    document.body.appendChild(panel);
  }

  function paint() {
    if (!panel || !panelText) return;
    panelText.textContent = formatSnapshot(buildSnapshot({
      res, panes, hpa, varis, risk, quotes, now: Date.now(), lastResAt, hpaAt, token: !!token, ws: wsState,
      mapStatus: monthlyStatus,
    }));
    panel.style.display = 'block';
  }

  function setWs(state) {
    wsState = state;
    paint();
  }

  async function loadToken() {
    token = tokenFromRecord(await gmGet(TOKEN_KEY));
    if (!token) setWs('off');
  }

  // -- chart panes -----------------------------------------------------------

  function readPanes(A) {
    const out = [];
    let count = 0;
    let probe = false;
    try {
      if (typeof A.chartsCount === 'function') count = Number(A.chartsCount()) || 0;
    } catch (e) { count = 0; }
    if (!count) { count = 8; probe = true; }

    for (let i = 0; i < count; i++) {
      try {
        const chart = A.chart(i);
        if (!chart) {
          if (probe && i > 0) break;
          continue;
        }
        const symbol = typeof chart.symbol === 'function' ? chart.symbol() : '';
        const root = rootFromSymbol(symbol);
        if (!root) continue;
        const alias = MICRO_ALIAS[root] || null;

        let delay = null;
        try {
          const ext = typeof chart.symbolExt === 'function' ? chart.symbolExt() : null;
          if (ext && ext.delay != null) delay = ext.delay;
        } catch (e) { /* not ready */ }
        if ((delay == null || delay === 0 || delay === '0') && isDelayedSymbol(symbol)) delay = true;

        let price = null;
        try {
          const last = chart.getSeries().data().last();
          const value = last && last.value;
          const close = value && typeof value === 'object' && value.length >= 5 ? value[4] : null;
          const n = Number(close);
          if (Number.isFinite(n) && n > 0) price = n;
        } catch (e) { /* series not ready */ }

        out.push({ index: i, root, alias, price, delay });
      } catch (e) {
        if (probe && i > 0) break;
      }
    }
    return out;
  }

  // Read the VARIS "Data override" block from the chart studies. This gives
  // exact futures-scaled hp/mhp for every root, even when that root has no pane.
  async function readVaris(A) {
    if (!A || typeof A.chart !== 'function') return null;
    let count = 1;
    try {
      if (typeof A.chartsCount === 'function') count = Number(A.chartsCount()) || 1;
    } catch (e) { count = 1; }
    for (let i = 0; i < count; i++) {
      try {
        const chart = A.chart(i);
        if (!chart || typeof chart.getAllStudies !== 'function') continue;
        const studies = await chart.getAllStudies();
        const study = (studies || []).find((s) => /varis/i.test((s && s.name) || ''));
        if (!study) continue;
        const sa = chart.getStudyById(study.id);
        if (!sa) continue;
        const info = await sa.getInputsInfo();
        const field = (info || []).find((x) => /^data override$/i.test((x && x.name) || ''));
        if (!field) continue;
        const vals = await sa.getInputValues();
        const row = (vals || []).find((v) => v && v.id === field.id);
        const parsed = parseVarisBlock(row && row.value);
        if (Object.keys(parsed).length) return parsed;
      } catch (e) { /* study not ready on this pane */ }
    }
    return null;
  }

  async function refreshVaris(A) {
    if (varisBusy) return;
    varisBusy = true;
    try {
      const next = await readVaris(A);
      if (next && Object.keys(next).length) {
        varis = next;
        paint();
      }
    } catch (e) { /* keep the last block */ }
    finally { varisBusy = false; }
  }

  // -- resilience socket -----------------------------------------------------

  function scheduleReconnect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    const wait = Math.min(30_000, 3_000 * Math.pow(2, Math.min(wsAttempt, 3)));
    wsAttempt += 1;
    reconnectTimer = setTimeout(connectWs, wait);
  }

  function connectWs() {
    if (stopped) return;
    if (!token) { setWs('off'); return; }
    if (deadToken === token) { setWs('auth'); return; }
    clearTimeout(reconnectTimer);
    setWs('connecting');

    let sock;
    try { sock = new WebSocket(WS_URL); } catch (e) { scheduleReconnect(); return; }
    ws = sock;

    sock.onopen = () => {
      wsAttempt = 0;
      setWs('open');
      try { sock.send('hello:' + token); } catch (e) { /* closed immediately */ }
    };

    sock.onmessage = (event) => {
      const msg = classifyMessage(event && event.data);
      if (msg.kind === 'auth') { authFailed(); return; }
      if (msg.kind === 'rows' && msg.value) {
        res = Object.assign({}, res, msg.value);
        lastResAt = Date.now();
        paint();
        return;
      }
      if (msg.kind === 'live' && msg.value) {
        res = msg.value;
        lastResAt = Date.now();
        paint();
        return;
      }
    };

    sock.onerror = () => { /* close follows */ };

    sock.onclose = () => {
      if (ws === sock) ws = null;
      if (stopped) return;
      if (!token || deadToken === token) { setWs(token ? 'auth' : 'off'); return; }
      setWs('connecting');
      scheduleReconnect();
    };
  }

  async function authFailed() {
    deadToken = token;
    setWs('auth');
    try { if (ws) ws.close(); } catch (e) { /* already closed */ }
    const next = tokenFromRecord(await gmGet(TOKEN_KEY));
    if (next && next !== deadToken) {
      token = next;
      deadToken = null;
      wsAttempt = 0;
      monthlyFailKey = '';
      connectWs();
      refreshHpa();
      refreshRisk();
      refreshMonthly();
    }
  }

  function pickUpToken() {
    if (token && wsState !== 'auth') return;
    gmGet(TOKEN_KEY).then((record) => {
      const next = tokenFromRecord(record);
      if (!next || next === token) return;
      token = next;
      deadToken = null;
      wsAttempt = 0;
      monthlyFailKey = '';
      connectWs();
      refreshHpa();
      refreshRisk();
      refreshMonthly();
    });
  }

  // -- /hpa ------------------------------------------------------------------

  async function refreshHpa() {
    if (hpaBusy || !token) return;
    const et = etParts(new Date());
    if (!hpaAllowed(et.mins)) return;

    hpaBusy = true;
    try {
      const exp = nearestMonthlyExpiry(et.ymd);
      const next = Object.assign({}, hpa);
      let ok = false;
      for (const etf of ETF_ROOTS) {
        const body = JSON.stringify({
          symbol: etf.toLowerCase(), filter: 'auto', mode: 'weekly',
          monthlyExp: exp, date: et.ymd,
        });
        const response = await fetch(API + '/hpa', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body,
        });
        if (response.status === 401 || response.status === 403) {
          authFailed();
          return;
        }
        if (!response.ok) continue;
        let json = null;
        try { json = await response.json(); } catch (e) { json = null; }
        if (json && Array.isArray(json.man_HP_walls) && Number(json.Price) > 0) {
          next[etf] = json;
          ok = true;
        }
      }
      if (ok) {
        hpa = next;
        hpaAt = Date.now();
        paint();
        scheduleMonthlyDraw();
      }
    } catch (e) {
      // Offline or the platform is between sessions: keep the last walls.
    } finally {
      hpaBusy = false;
    }
  }

  // -- monthly map fetch and shapes ------------------------------------------

  const MONTHLY_TIMEOUT_MS = 20_000;
  const MONTHLY_RETRY_MS = 10 * 60_000;
  const ZONE_BACK_DAYS = 30;
  const ZONE_FWD_DAYS = 2;
  const BULL_COLOR = '#D65E63';
  const BEAR_COLOR = '#40BA8A';

  function visibleEtfs() {
    const out = [];
    for (const pane of panes) {
      const etf = etfForRoot(pane && pane.root);
      if (etf && out.indexOf(etf) < 0) out.push(etf);
    }
    return out;
  }

  function monthlyDue(etf, date) {
    const pack = monthly[etf];
    if (!pack) return true;
    if (pack.date !== date) return true;
    if (Array.isArray(pack.entries) && pack.entries.length) return false;
    return Date.now() - pack.at > MONTHLY_RETRY_MS;
  }

  async function fetchMonthlyMap(etf, date) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), MONTHLY_TIMEOUT_MS) : null;
    try {
      const response = await fetch(API + '/hpa', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: etf.toLowerCase(), filter: 'auto', mode: 'monthly-map', date,
        }),
        signal: controller ? controller.signal : undefined,
      });
      if (response.status === 401) {
        monthly[etf] = { date, at: Date.now(), entries: [] };
        authFailed();
        return false;
      }
      if (!response.ok) {
        monthly[etf] = { date, at: Date.now(), entries: [] };
        monthlyStatus = response.status === 403 ? 'map 403' : 'map ' + response.status;
        return false;
      }
      let json = null;
      try { json = await response.json(); } catch (e) { json = null; }
      const entries = parseMonthlyMap(json);
      monthly[etf] = { date, at: Date.now(), entries };
      if (!entries.length) {
        monthlyStatus = 'map empty';
        return false;
      }
      return true;
    } catch (e) {
      monthly[etf] = { date, at: Date.now(), entries: [] };
      monthlyStatus = e && e.name === 'AbortError' ? 'map slow' : 'map off';
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function refreshMonthly() {
    if (monthlyBusy || !token) return;
    const date = priorSessionYmd(etParts(new Date()).ymd);
    if (!date) return;
    const need = visibleEtfs().filter((etf) => monthlyDue(etf, date));
    if (!need.length) return;

    monthlyBusy = true;
    try {
      let loaded = false;
      for (const etf of need) {
        if (await fetchMonthlyMap(etf, date)) loaded = true;
        if (!token) break;
      }
      if (loaded) monthlyStatus = '';
      scheduleMonthlyDraw();
    } catch (e) {
      // Keep the live panel and the existing walls on any map failure.
    } finally {
      monthlyBusy = false;
      paint();
    }
  }

  function lastBarTime(chart) {
    try {
      return barTime(chart.getSeries().data().last());
    } catch (e) {
      return null;
    }
  }

  async function addShape(chart, points, options) {
    if (!chart || typeof chart.createMultipointShape !== 'function') return null;
    try {
      const id = await Promise.resolve(chart.createMultipointShape(points, options));
      return id == null ? null : id;
    } catch (e) {
      return null;
    }
  }

  function removeMonthlyShapes() {
    for (const shape of monthlyShapes) {
      try { shape.chart.removeEntity(shape.id); } catch (e) { /* chart gone */ }
    }
    monthlyShapes = [];
  }

  async function drawMonthlyMap() {
    if (monthlyDrawBusy || stopped) return;
    const A = tvApi();
    if (!A) return;
    const date = priorSessionYmd(etParts(new Date()).ymd);
    const plan = monthlyMapDraws({ monthly, hpa, panes, ymd: date });
    if (!plan.length) {
      removeMonthlyShapes();
      monthlyKey = '';
      monthlyFailKey = '';
      return;
    }

    const signature = date + '|' + plan.map((row) => (
      `${row.paneIndex}:${row.root}:${row.date}:${row.bull.length}/${row.bear.length}`
    )).join(',');
    if ((signature === monthlyKey && monthlyShapes.length) || signature === monthlyFailKey) return;

    monthlyDrawBusy = true;
    try {
      removeMonthlyShapes();
      const created = [];
      for (const row of plan) {
        let chart = null;
        try { chart = A.chart(row.paneIndex); } catch (e) { chart = null; }
        if (!chart) continue;
        const t = lastBarTime(chart);
        if (!t) continue;
        const from = t - ZONE_BACK_DAYS * 86400;
        const to = t + ZONE_FWD_DAYS * 86400;

        const sides = [
          { zones: row.bull, color: BULL_COLOR, label: 'Bull Zone' },
          { zones: row.bear, color: BEAR_COLOR, label: 'Bear Zone' },
        ];
        for (const side of sides) {
          for (const zone of side.zones) {
            if (stopped) break;
            const rect = await addShape(chart, [
              { time: from, price: zone.lo },
              { time: to, price: zone.hi },
            ], {
              shape: 'rectangle',
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: {
                backgroundColor: side.color,
                color: side.color,
                transparency: 82,
                linewidth: 1,
              },
            });
            if (rect != null) created.push({ id: rect, chart, paneIndex: row.paneIndex });

            const label = await addShape(chart, [
              { time: to, price: (zone.lo + zone.hi) / 2 },
            ], {
              shape: 'text',
              text: side.label,
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: { color: side.color, fontsize: 10 },
            });
            if (label != null) created.push({ id: label, chart, paneIndex: row.paneIndex });
          }
        }
      }

      if (created.length) {
        monthlyShapes = created;
        monthlyKey = signature;
        monthlyStatus = '';
      } else {
        monthlyFailKey = signature;
        monthlyStatus = 'map n/a';
      }
    } catch (e) {
      monthlyStatus = 'map n/a';
    } finally {
      monthlyDrawBusy = false;
      paint();
    }
  }

  function scheduleMonthlyDraw() {
    drawMonthlyMap().catch(() => { /* never break the live panel */ });
  }

  // -- boot ------------------------------------------------------------------

  async function refreshRisk() {
    if (riskBusy || !token) return;
    riskBusy = true;
    try {
      const date = sessionDate();
      const response = await fetch(API + '/ddbands/' + date + '?tickerList=ES,NQ,RTY', {
        headers: { Authorization: 'Bearer ' + token },
      });
      if (response.status === 401 || response.status === 403) { authFailed(); return; }
      if (!response.ok) return;
      let json = null;
      try { json = await response.json(); } catch (e) { json = null; }
      const next = parseRisk(json);
      if (Object.keys(next).length) {
        risk = next;
        paint();
      }
    } catch (e) {
      // Keep the last contract closes.
    } finally {
      riskBusy = false;
    }
  }

  async function refreshQuotes() {
    for (const root of ['ES', 'NQ', 'RTY']) {
      if (pickPanePrice(panes, root)) continue;
      const sym = scannerSymbol(root);
      if (!sym) continue;
      try {
        const r = await fetch(
          'https://scanner.tradingview.com/symbol?symbol=' + encodeURIComponent(sym)
          + '&fields=close,update_mode&no_404=true&_=' + Date.now(),
          { credentials: 'include', cache: 'no-store' },
        );
        if (!r.ok) continue;
        let json = null;
        try { json = await r.json(); } catch (e) { json = null; }
        const q = parseScannerQuote(json);
        if (q) quotes[root] = q;
      } catch (e) {
        // Keep the last scanner quote.
      }
    }
    paint();
  }

  function start(A) {
    mountPanel();
    paint();

    setInterval(() => {
      panes = readPanes(A);
      paint();
      refreshMonthly();
      scheduleMonthlyDraw();
    }, PANE_EVERY_MS);
    panes = readPanes(A);

    setInterval(() => refreshVaris(A), 15000);
    refreshVaris(A);

    setInterval(refreshQuotes, 3000);
    refreshQuotes();

    loadToken().then(() => {
      connectWs();
      refreshHpa();
      refreshRisk();
      refreshMonthly();
    });

    setInterval(pickUpToken, TOKEN_WATCH_MS);
    setInterval(refreshHpa, HPA_EVERY_MS);
    setInterval(refreshRisk, 300000);
    setInterval(refreshMonthly, HPA_EVERY_MS);
    document.addEventListener('visibilitychange', paint);
    window.addEventListener('beforeunload', () => {
      stopped = true;
      clearTimeout(reconnectTimer);
      removeMonthlyShapes();
      try { if (ws) ws.close(); } catch (e) { /* already closed */ }
    });
  }

  let waited = 0;
  const boot = setInterval(() => {
    const A = tvApi();
    if (A) {
      clearInterval(boot);
      start(A);
      return;
    }
    waited += 1;
    if (waited >= 40) {
      clearInterval(boot);
      // Desktop builds do not expose TradingViewApi; stay quiet there.
      if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
        mountPanel();
        if (panelText) panelText.textContent = 'VARIS live: chart API not found';
      }
    }
  }, 500);
})();
