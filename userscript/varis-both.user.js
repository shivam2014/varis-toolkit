// ==UserScript==
// @name         VARIS one-tap
// @namespace    varis-bands
// @version      7.2
// @description  Pulls the Rocket Scooter block and writes it into the VARIS indicator on TradingView
// @match        https://rocket.place/pro-plus/*
// @match        https://www.tradingview.com/*
// @grant        GM_setClipboard
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @inject-into  page
// @run-at       document-idle
// ==/UserScript==

// Same sources and arithmetic as ~/varis-ri/ri.mjs, but in the page:
//   - auth token from localStorage.token (minted by the app on load)
//   - ddbands + dyn-hp from rocketscooter.com (CORS is open)
//   - hpa (09:30 options book) is posted per ETF while the US session is open,
//     so HP/MHP fill on the phone too
//   - liquidity zones come from the public monthly-map feed (one GET per ETF),
//     kept in raw ETF prices; field 17 carries that session's ETF 09:30 open so
//     the chart scales them with its own open, like the RS extension.
//   - the contract month is chosen by expiry, with index futures rolled eight
//     days early like TradingView, not by the map order; every quoted month
//     rides along in field 12 so the chart can re-pick by price
//   - at the bell the 09:30 book lands up to 09:31:55 ET; the script waits for
//     LastOpen instead of shipping a block with no HP/MHP and no zones
//   - the block is 18 fields: 11 numbers, month map, chosen month, etfHp,
//     etfMhp, etfPrev, etfOpen, zone list. Every field is carried through the
//     per-day merge, so the clipboard block matches what Apply writes.
//   - the per-day localStorage record merges field by field, so a later run
//     never loses fields an earlier run filled in.

(function () {
  'use strict';

  const HOST = location.hostname;
  const IS_RS = HOST.indexOf('rocket.place') >= 0;
  const IS_TV = HOST.indexOf('tradingview.com') >= 0;

  const BTN_ID = 'varis-ri-copy';
  const AUTO_FOR_MS = 120_000;
  const API = 'https://api.rocketscooter.com/platform/api/v1';
  const CUTOFF_MINS = 17 * 60 + 35; // 17:35 ET, after the 17:30 publication
  const HP_OPEN_MINS = 9 * 60 + 30; // 09:30 print anchor
  const HP_CLOSE_MINS = 17 * 60;
  const HP_BELL_END_SECS = 9 * 3600 + 32 * 60 + 30; // 09:32:30 ET, after the book publishes
  const started = Date.now();

  // Internal ddbands code → TradingView root.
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

  let toast;
  let done = false;
  let busy = false;
  let nextAt = 0;

  const style = (el, css) => Object.assign(el.style, css);

  function makeUI() {
    if (!document.getElementById(BTN_ID)) {
      const btn = document.createElement('button');
      btn.id = BTN_ID;
      btn.textContent = '⧉ VARIS';
      style(btn, {
        position: 'fixed', right: '14px', bottom: '14px', zIndex: 2147483647,
        padding: '10px 14px', borderRadius: '10px', border: '0',
        background: '#2f6df6', color: '#fff', font: '600 14px system-ui, sans-serif',
        boxShadow: '0 6px 20px rgba(0,0,0,.35)', cursor: 'pointer', opacity: '.95',
      });
      btn.addEventListener('click', () => { nextAt = 0; collect(true); });
      document.body.appendChild(btn);
    }
    if (!toast || !toast.isConnected) {
      toast = document.createElement('div');
      style(toast, {
        position: 'fixed', right: '14px', bottom: '62px', zIndex: 2147483647,
        maxWidth: '78vw', padding: '8px 12px', borderRadius: '8px',
        background: 'rgba(0,0,0,.88)', color: '#fff', font: '12px ui-monospace, monospace',
        whiteSpace: 'pre-wrap', pointerEvents: 'none', opacity: '0', transition: 'opacity .2s',
      });
      document.body.appendChild(toast);
    }
  }

  function say(msg, ms = 3200) {
    if (!toast) return;
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(say.t);
    say.t = setTimeout(() => { toast.style.opacity = '0'; }, ms);
  }

  // ── time helpers (America/New_York) ───────────────────────────────────────

  function etParts(now) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now);
    const g = (t) => (f.find((p) => p.type === t) || {}).value || '';
    const hour = Number(g('hour'));
    return {
      ymd: `${g('year')}-${g('month')}-${g('day')}`,
      mins: hour * 60 + Number(g('minute')),
      secs: hour * 3600 + Number(g('minute')) * 60 + Number(g('second') || 0),
    };
  }

  // Data for the session starting at 18:00 ET is published at 17:30 ET the
  // same calendar day, so before 17:35 ET the current session is yesterday.
  function expectedSessionDate(now) {
    const { ymd, mins } = etParts(now);
    const d = new Date(`${ymd}T00:00:00Z`);
    if (mins < CUTOFF_MINS) d.setUTCDate(d.getUTCDate() - 1);
    // No session on a weekend: ddbands and /hpa are keyed to the last weekday.
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  function alternateSessionDate(expected, now) {
    const { ymd } = etParts(now);
    const d = new Date(`${expected}T00:00:00Z`);
    if (expected === ymd) d.setUTCDate(d.getUTCDate() - 1);
    else d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  function isWeekdayEt(now) {
    const { ymd } = etParts(now);
    const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
    return dow > 0 && dow < 6;
  }

  function inOptionsWindow(now) {
    const { mins } = etParts(now);
    return isWeekdayEt(now) && mins >= HP_OPEN_MINS && mins <= HP_CLOSE_MINS;
  }

  // /hpa is static once the 09:30 book is written, so wait for it at the bell
  // instead of shipping a block with no HP/MHP and no open anchor for zones.
  // The platform writes man_HP/man_MHP between 09:30:45 and 09:31:55 ET; give
  // it through 09:32:30, and only during the first five minutes after the open.
  function bellDeadline(now) {
    const { mins, secs } = etParts(now);
    if (!isWeekdayEt(now) || mins < HP_OPEN_MINS || mins > HP_OPEN_MINS + 5) return 0;
    if (secs >= HP_BELL_END_SECS) return 0;
    return now.getTime() + (HP_BELL_END_SECS - secs) * 1000;
  }

  // ── tick arithmetic ───────────────────────────────────────────────────────

  function tickDecimals(tick) {
    return decimalsOf(tick);
  }

  function decimalsOf(value) {
    const s = String(value);
    const e = s.indexOf('e');
    if (e >= 0) {
      const exp = Number(s.slice(e + 1));
      const mant = s.slice(0, e);
      const frac = mant.indexOf('.') >= 0 ? mant.split('.')[1].length : 0;
      return Math.max(0, frac - exp);
    }
    return s.indexOf('.') >= 0 ? s.length - s.indexOf('.') - 1 : 0;
  }

  // floor(value / tick) * tick, rounded to the tick's decimal count.
  function roundToTick(value, tick) {
    const t = Number(tick);
    const v = Number(value);
    if (!isFinite(v) || !isFinite(t) || t <= 0) return 0;
    const d = tickDecimals(t);
    const f = Math.floor(v / t + 1e-9);
    return Number((f * t).toFixed(d));
  }

  // Tick decimals only: the API sometimes ships closes with float drift
  // (GC 3876.6001) and the tick is the real display precision.
  function roundPrice(value, tick) {
    return Number(Number(value).toFixed(tickDecimals(tick)));
  }

  // /hpa only answers for the NEAREST monthly expiry; a later month returns
  // {"error":"Not Supported"} with a 200, which reads like an outage.
  function thirdFridayOf(year, month) {
    const d = new Date(Date.UTC(year, month - 1, 1));
    while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCDate(d.getUTCDate() + 14);
    return d;
  }

  function nextMonthlyExp(now) {
    const { ymd } = etParts(now);
    const [y, m] = ymd.split('-').map(Number);
    const today = new Date(ymd + 'T00:00:00Z');
    let d = thirdFridayOf(y, m);
    if (d < today) d = m === 12 ? thirdFridayOf(y + 1, 1) : thirdFridayOf(y, m + 1);
    return d.toISOString().slice(0, 10);
  }

  async function askHpa(body, token) {
    try {
      const r = await fetch('https://api.rocketscooter.com/platform/api/v1/hpa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
      if (!r.ok) return null;
      const j = await r.json();
      // HP and MHP publish independently (UNG ships MHP only).
      if (!j || j.error) return null;
      const hp = Number(j.man_HP) > 0 ? Number(j.man_HP) : 0;
      const mhp = Number(j.man_MHP) > 0 ? Number(j.man_MHP) : 0;
      const prevClose = Number(j.PrevDayClose);
      if (!(prevClose > 0) || !(hp > 0 || mhp > 0)) return null;
      return {
        hp: hp,
        mhp: mhp,
        prevClose: prevClose,
        open: Number(j.LastOpen) > 0 ? Number(j.LastOpen) : 0,
      };
    } catch (e) {
      return null;
    }
  }

  async function postHpa(etf, date, exp, token, bellUntil = 0) {
    const body = { symbol: etf.toLowerCase(), filter: 'auto', mode: 'weekly', monthlyExp: exp, date };
    // the big chains (SPY, GLD, SLV) intermittently come back empty; one retry
    let row = await askHpa(body, token);
    if (!row) {
      await new Promise((res) => setTimeout(res, 1200));
      row = await askHpa(body, token);
    }
    // At the bell the book can answer before the opening print lands. Poll
    // until LastOpen is present so HP/MHP and the zones can be scaled.
    if (bellUntil) {
      while (Date.now() < bellUntil && (!row || !(row.open > 0))) {
        const wait = Math.max(1000, Math.min(5000, bellUntil - Date.now()));
        await new Promise((res) => setTimeout(res, wait));
        const next = await askHpa(body, token);
        if (next) row = next;
      }
    }
    return row;
  }

  async function fetchHpaBy(rows, date, token, now) {
    const out = {};
    const exp = nextMonthlyExp(now);
    const bellUntil = bellDeadline(now);
    const seen = {};
    for (const row of rows) {
      const etf = ETF_MAP[row.root];
      if (!etf || seen[etf]) continue;
      seen[etf] = true;
      const h = await postHpa(etf, date, exp, token, bellUntil);
      if (h) out[etf] = h;
    }
    return out;
  }

  // Public endpoint: the liquidity zones the RS extension draws. The platform
  // keys the *data* by the prior calendar day; this feed is keyed by the actual
  // RTH date, so use the next weekday after the data date.
  function nextSessionDate(ymd) {
    const d = new Date(ymd + 'T00:00:00Z');
    do {
      d.setUTCDate(d.getUTCDate() + 1);
    } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
    return d.toISOString().slice(0, 10);
  }

  async function fetchZones(etf, dataDate) {
    try {
      const sessionDate = nextSessionDate(dataDate);
      const r = await fetch('https://api.rocketscooter.com/rsindicator-api/monthly-map?symbol=' + encodeURIComponent(etf) + '&date=' + sessionDate);
      if (!r.ok) return '';
      const list = await r.json();
      const groups = new Map();
      for (const it of list || []) {
        if (!it || it.shape !== 'rectangle' || !it.params) continue;
        const title = String(it.title || '').toUpperCase();
        if (title.indexOf('BULL ZONE') < 0 && title.indexOf('BEAR ZONE') < 0) continue;
        const lo = Number(it.params.fromPrice);
        const hi = Number(it.params.toPrice);
        if (!(hi > lo) || !(lo > 0)) continue;
        const g = groups.get(it.params.fromTime) || [];
        g.push({ kind: title.indexOf('BEAR') >= 0 ? 'BEAR' : 'BULL', lo: lo, hi: hi });
        groups.set(it.params.fromTime, g);
      }
      const etDay = function (ms) {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
      };
      let pick = null;
      for (const [start, zones] of groups) {
        if (etDay(Number(start)) === sessionDate) { pick = { start: Number(start), zones: zones }; break; }
      }
      if (!pick) {
        for (const [start, zones] of groups) {
          const s = Number(start);
          if (etDay(s) <= sessionDate && (!pick || s > pick.start)) pick = { start: s, zones: zones };
        }
      }
      return pick ? pick.zones.map(function (z) { return z.kind + ':' + z.lo + '-' + z.hi; }).join('|') : '';
    } catch (e) {
      return '';
    }
  }

  // Raw ETF zones only mean something once the session's 09:30 open is known:
  // the chart multiplies them by its own open / this ETF open.
  async function fetchZonesBy(hpaBy, dataDate) {
    const zoneBy = {};
    for (const etf of Object.keys(hpaBy)) {
      if (!(Number(hpaBy[etf] && hpaBy[etf].open) > 0)) continue;
      const z = await fetchZones(etf, dataDate);
      if (z) zoneBy[etf] = z;
    }
    return zoneBy;
  }

  // ── API ───────────────────────────────────────────────────────────────────
  async function api(path, token, opts) {
    const o = opts || {};
    const res = await fetch(API + path, {
      method: o.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(o.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
    if (res.status === 401 || res.status === 403) {
      const e = new Error('token rejected');
      e.auth = true;
      throw e;
    }
    if (!res.ok) throw new Error(`${o.method || 'GET'} ${path} → ${res.status}`);
    try { return await res.json(); } catch (e) { return null; }
  }

  function getDdBands(date, token) {
    return api(`/ddbands/${date}?tickerList=${TICKERS.join(',')}`, token).then(
      (j) => (Array.isArray(j) ? j : []),
    );
  }

  // The payload has no "active" flag, and its month map does not always lead
  // with the live contract (gold and silver lead with the November month, which
  // is already in delivery). Choose by expiry instead.
  const MONTH_CODE = { F: 1, G: 2, H: 3, J: 4, K: 5, M: 6, N: 7, Q: 8, U: 9, V: 10, X: 11, Z: 12 };
  const ROLLS_EARLY = ['GC', 'MGC', 'MQO', 'SI', 'QI', 'SIL', 'HG', 'PL', 'CL', 'QM', 'NG', 'RB', 'HO'];
  // TradingView rolls its continuous index series about eight days before the
  // front contract expires; match that or the block stays a month behind the chart.
  const ROLL_EARLY = ['NQ', 'MNQ', 'ES', 'MES', 'YM', 'MYM', 'RTY', 'M2K'];
  const ROLL_DAYS = 8;

  function monthParts(key) {
    const m = /^([FGHJKMNQUVXZ])(\d{2})$/.exec(String(key).trim().toUpperCase());
    if (!m) return null;
    return { code: m[1] + m[2], month: MONTH_CODE[m[1]], year: 2000 + Number(m[2]) };
  }

  function thirdFriday(year, month) {
    const first = new Date(Date.UTC(year, month - 1, 1));
    const toFriday = (5 - first.getUTCDay() + 7) % 7;
    return new Date(Date.UTC(year, month - 1, 1 + toFriday + 14));
  }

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
    return ROLLS_EARLY.indexOf(root) >= 0 ? lastWeekdayBefore(p.year, p.month) : thirdFriday(p.year, p.month);
  }

  function pickFront(root, keys, todayIso) {
    const today = new Date(todayIso + 'T00:00:00Z');
    const parsed = keys.map(monthParts).filter(Boolean).map(function (p) {
      p.expiry = expiryOf(root, p);
      return p;
    });
    const live = parsed.filter(function (p) { return p.expiry > today; })
      .sort(function (a, b) { return a.expiry - b.expiry; });
    if (live.length) {
      let at = 0;
      if (ROLL_EARLY.indexOf(root) >= 0 && live.length > 1) {
        const days = (live[0].expiry - today) / 86400000;
        if (days <= ROLL_DAYS) at = 1;
      }
      return { chosen: live[at], dropped: parsed.filter(function (p) { return p.expiry <= today; }) };
    }
    const byDate = parsed.slice().sort(function (a, b) { return a.year - b.year || a.month - b.month; });
    return { chosen: byDate[byDate.length - 1] || null, dropped: [] };
  }

  function rowsFromDdBands(records, todayIso) {
    const rows = [];
    for (const rec of records) {
      const months = Object.keys((rec && rec.closePrice) || {});
      if (!months.length) continue;
      const code = String(rec.exchangeSymbol || rec.symbol || '').trim();
      const root = CODE_MAP[code] || code;
      if (!root) continue;

      const pick = pickFront(root, months, todayIso);
      const front = pick.chosen ? pick.chosen.code : months[0];
      const close = Number(rec.closePrice[front]);
      const riMonths = Object.keys(rec.ri || {});
      const rawRi = Number(rec.ri && (rec.ri[front] !== undefined ? rec.ri[front] : rec.ri[riMonths[0]]));
      const tick = Number(rec.tickSize) > 0 ? Number(rec.tickSize) : 1;
      if (!isFinite(close) || !isFinite(rawRi)) continue;

      const map = months.map(function (k) {
        const p = monthParts(k);
        const px = Number(rec.closePrice[k]);
        return p && isFinite(px) && px > 0 ? { code: p.code, px: roundPrice(px, tick) } : null;
      }).filter(Boolean);

      rows.push({ root: root, tick: tick, close: close, rawRi: rawRi, month: front, months: map });
    }
    return rows;
  }

  function dynFrom(records) {
    const by = {};
    for (const rec of records || []) {
      const etf = String((rec && rec.symbol) || '').toUpperCase();
      if (!etf) continue;
      const close = Number(rec.close);
      if (rec.mode === 'weekly') {
        const hp = Number(rec.hp);
        if (!isFinite(hp)) continue;
        by[etf] = Object.assign({}, by[etf], { hp: hp, close: close });
      } else if (rec.mode === 'monthly') {
        const mhp = Number(rec.hp);
        if (!isFinite(mhp)) continue;
        by[etf] = Object.assign({}, by[etf], { mhp: mhp, closeM: close });
      }
    }
    return by;
  }

  // Monday's session record is published Sunday evening under the raw ET date,
  // not the weekend-rolled trading date. Ask for both; the newer record wins.
  async function fetchDyn(date, token) {
    const dates = [...new Set([date, etParts(new Date()).ymd])];
    const out = [];
    for (const d of dates) {
      try {
        const recs = await api('/dyn-hp/' + d, token);
        if (Array.isArray(recs)) out.push(...recs);
      } catch (e) {}
    }
    return out;
  }

  function buildEntries(rows, dynBy, hpaBy = {}, zoneBy = {}) {
    const out = [];
    const seen = new Set();

    for (const row of rows) {
      if (!row.root || seen.has(row.root)) continue;
      const tick = row.tick > 0 ? row.tick : 1;
      const close = Number(row.close);
      const ri = roundToTick(row.rawRi, tick);
      const ddU = roundPrice(close + ri, tick);
      const ddL = roundPrice(close - ri, tick);

      // 17:30 estimate, ETF hedge pressure scaled by futures close / ETF close.
      let dynHP = 0;
      let dynMHP = 0;
      const dyn = dynBy[ETF_MAP[row.root]];
      if (dyn) {
        const weekClose = Number(dyn.close);
        const monthClose = Number(dyn.closeM) > 0 ? Number(dyn.closeM) : weekClose;
        if (weekClose > 0 && isFinite(Number(dyn.hp))) {
          dynHP = roundToTick(Number(dyn.hp) * (close / weekClose), tick);
        }
        if (monthClose > 0 && isFinite(Number(dyn.mhp))) {
          dynMHP = roundToTick(Number(dyn.mhp) * (close / monthClose), tick);
        }
      }

      // 09:30 options calculation, same index/ETF scaling, only present
      // after the open.
      let hp = 0;
      let mhp = 0;
      const h = hpaBy[ETF_MAP[row.root]];
      if (h && Number(h.prevClose) > 0) {
        const k = close / Number(h.prevClose);
        if (isFinite(h.hp) && Number(h.hp) > 0) hp = roundToTick(Number(h.hp) * k, tick);
        if (isFinite(h.mhp) && Number(h.mhp) > 0) mhp = roundToTick(Number(h.mhp) * k, tick);
      }

      const map = (row.months || []).map(function (m) { return m.code + ':' + m.px; }).join('|');
      // Always 18 fields, so a missing value never shifts the ones after it.
      const fields = [ri, ddU, ddL, dynHP, dynMHP, hp, mhp, 0, 0, 0, 0];
      fields.push(map);
      fields.push(row.month || '');
      // raw ETF values, so the chart can re-anchor HP/MHP to the 09:30 open
      const opt0 = hpaBy[ETF_MAP[row.root]];
      fields.push(opt0 ? opt0.hp : 0, opt0 ? opt0.mhp : 0, opt0 ? opt0.prevClose : 0);
      // ETF 09:30 open + raw zone bounds; Pine scales them with its own open.
      // Without the open anchor the raw ETF bounds cannot be drawn on futures.
      const open0 = opt0 && Number(opt0.open) > 0 ? Number(opt0.open) : 0;
      const z = open0 > 0 ? zoneBy[ETF_MAP[row.root]] : '';
      fields.push(open0, z || '');

      seen.add(row.root);
      out.push({ root: row.root, fields: fields });
    }

    return out.sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
  }

  // Keep every field an earlier run filled in; newer non-zero values win.
  // All 18 slots are kept, so the clipboard block carries the month, the ETF
  // row and the zone list exactly like the Apply path.
  function mergeFields(prev, next) {
    const p = prev || [];
    const n = next || [];
    const num = (i) => {
      const after = n[i] !== undefined ? String(n[i]) : '0';
      const before = p[i] !== undefined ? String(p[i]) : '0';
      return Number(after) ? after : (Number(before) ? before : '0');
    };
    const str = (i) => (n[i] ? String(n[i]) : (p[i] ? String(p[i]) : ''));
    const out = [];
    for (let i = 0; i <= 10; i++) out.push(num(i));
    out.push(str(11));                 // month map
    out.push(str(12));                 // chosen contract month
    for (let i = 13; i <= 16; i++) out.push(num(i));
    out.push(str(17));                 // raw zone list
    return out;
  }

  function blockFromFields(fieldsByRoot) {
    return Object.keys(fieldsByRoot)
      .sort()
      .map((root) => {
        const raw = (fieldsByRoot[root] || []).slice();
        while (raw.length < 18) raw.push('');
        const f = raw.map((v, i) => (
          i <= 10 || (i >= 13 && i <= 16) ? String(Number(v) || 0) : String(v == null ? '' : v)
        ));
        return f.slice(0, 11).some((x) => x !== '0') ? `${root}=${f.join('/')}` : null;
      })
      .filter(Boolean)
      .join(', ');
  }

  // ── copy ──────────────────────────────────────────────────────────────────

  async function copy(text) {
    try {
      if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); return true; }
    } catch (e) { /* fall through */ }
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    style(ta, { position: 'fixed', top: '-1000px', opacity: '0' });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }

  // ── collect ───────────────────────────────────────────────────────────────

  async function collect(manual) {
    if (busy) return;
    busy = true;
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        if (manual) say('No token yet — reload rocket.place');
        return;
      }

      const now = new Date();
      const expected = expectedSessionDate(now);

      let date = expected;
      let records = await getDdBands(expected, token);
      if (!records.length) {
        const other = alternateSessionDate(expected, now);
        records = await getDdBands(other, token);
        if (records.length) date = other;
      }
      if (!records.length) {
        nextAt = Date.now() + 15_000;
        if (manual) say(`No ddbands data for ${expected} yet`);
        return;
      }

      const rows = rowsFromDdBands(records, date);
      if (!rows.length) {
        nextAt = Date.now() + 15_000;
        if (manual) say('ddbands returned no RI rows');
        return;
      }

      let dynBy = {};
      try {
        dynBy = dynFrom(await fetchDyn(date, token));
      } catch (e) {
        if (e.auth) throw e;
        console.log('[VARIS] dyn-hp failed:', e.message);
      }

      const hpaBy = inOptionsWindow(now) ? await fetchHpaBy(rows, date, token, now) : {};
      const zoneBy = await fetchZonesBy(hpaBy, date);
      const entries = buildEntries(rows, dynBy, hpaBy, zoneBy);
      const key = `varis-ri:${date}`;

      let day = { date: date, fields: {} };
      try { day = Object.assign(day, JSON.parse(localStorage.getItem(key) || '{}')); } catch (e) { /* ignore */ }
      day.date = date;
      day.fields = day.fields || {};
      for (const e of entries) {
        day.fields[e.root] = mergeFields(day.fields[e.root], e.fields.map(String));
      }
      try { localStorage.setItem(key, JSON.stringify(day)); } catch (e) { /* ignore */ }

      const block = blockFromFields(day.fields);
      const ok = await copy(block);
      done = true;
      nextAt = 0;

      const stale = date !== expected ? ` · STALE ${date}` : '';
      say(ok
        ? `VARIS ${date}${stale} · copied ${entries.length} symbols\n${block.slice(0, 80)}…`
        : `VARIS: copy blocked — tap ⧉${stale}`, ok ? 3600 : 6000);
      console.log('[VARIS]', date, block);
    } catch (e) {
      nextAt = Date.now() + 15_000;
      if (e.auth) {
        done = true;
        say('Token rejected — reload rocket.place, then tap ⧉', 6000);
      } else {
        console.log('[VARIS] failed:', e && e.message);
        if (manual) say(`VARIS failed: ${e && e.message}`);
      }
    } finally {
      busy = false;
    }
  }

  // ── TradingView side ──────────────────────────────────────────────────────
  if (IS_TV) {
    const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    const tvApi = () => W.TradingViewApi;

    const gmGet = async (k) => { try { return await GM_getValue(k, null); } catch (e) { return null; } };
    const gmSet = async (k, v) => { try { await GM_setValue(k, v); } catch (e) {} };

    function tokenState(st) {
      if (!st || !st.token) return 'no login saved — open rocket.place once';
      let exp = 0;
      try {
        const raw = st.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        exp = JSON.parse(atob(raw)).exp || 0;
      } catch (e) {}
      if (exp && exp * 1000 < Date.now()) return 'login expired — open rocket.place once';
      return 'ok';
    }

    async function freshBlock() {
      const st = await gmGet('rsToken');
      const state = tokenState(st);
      if (state !== 'ok') return { error: state + '\nuse Open rocket.place, then Apply again' };
      const now = new Date();
      const date = expectedSessionDate(now);
      let records;
      try { records = await getDdBands(date, st.token); }
      catch (e) { return { error: 'RS fetch failed: ' + e.message }; }
      if (!records || !records.length) return { error: 'RS has no data for ' + date };
      let dynBy = {};
      try { dynBy = dynFrom(await fetchDyn(date, st.token)); } catch (e) {}
      const rows = rowsFromDdBands(records, date);
      if (!rows.length) return { error: 'no usable rows for ' + date };

      // 09:30 HP/MHP per ETF, scaled onto the futures. The nearest expiry is
      // mandatory — a later month answers {"error":"Not Supported"} with a 200.
      // /hpa is only useful while the book exists; at the bell fetchHpaBy waits
      // for LastOpen so the zones carry their open anchor.
      let hpaBy = {};
      try { hpaBy = await fetchHpaBy(rows, date, st.token, now); } catch (e) {}
      const zoneBy = await fetchZonesBy(hpaBy, date);
      const entries = buildEntries(rows, dynBy, hpaBy, zoneBy);
      if (!entries.length) return { error: 'empty block for ' + date };
      const block = entries.map((e) => e.root + '=' + e.fields.join('/')).join(', ');
      return { block: block, date: date, roots: entries.length };
    }

    async function applyToPanes(block) {
      const A = tvApi();
      if (!A || typeof A.chart !== 'function') return { error: 'no chart API on this build' };
      const panes = typeof A.chartsCount === 'function' ? A.chartsCount() : 1;
      const parts = [];
      let hits = 0;
      let varisPane = 0;
      for (let i = 0; i < panes; i++) {
        let chart;
        try { chart = A.chart(i); } catch (e) { continue; }
        if (!chart) continue;
        const studies = await chart.getAllStudies();
        const study = studies.find((x) => /varis/i.test(x.name || ''));
        if (!study) { parts.push('p' + (i + 1) + ': none'); continue; }
        const sa = chart.getStudyById(study.id);
        const info = await sa.getInputsInfo();
        const field = (info.find((x) => /^data override$/i.test(x.name || '')) || {}).id;
        const toggle = (info.find((x) => /use data override/i.test(x.name || '')) || {}).id;
        if (!field) { parts.push('p' + (i + 1) + ': no field'); continue; }
        const vals = [];
        if (toggle) vals.push({ id: toggle, value: true });
        vals.push({ id: field, value: block });
        await sa.setInputValues(vals);
        const back = (await sa.getInputValues()).find((v) => v.id === field);
        const len = back && typeof back.value === 'string' ? back.value.length : 0;
        if (len) { hits++; if (!varisPane) varisPane = i; }
        parts.push('p' + (i + 1) + ': ' + len);
      }
      if (!hits) return { error: 'no VARIS in this layout\n' + parts.join(' · ') };
      let saved = 'not saved';
      try {
        await A.saveChartOrShowTitleDialog();
        // autosave is debounced; checking straight away always reads dirty
        await new Promise((r) => setTimeout(r, 1500));
        saved = (typeof A.shouldBeSaved === 'function' && A.shouldBeSaved()) ? 'save needs a name' : 'saved';
      } catch (e) { saved = 'save failed: ' + (e && e.message ? e.message : e); }
      return { text: parts.join(' · ') + ' · ' + saved, pane: varisPane };
    }

    // ── panel ───────────────────────────────────────────────────────────────
    const wrap = document.createElement('div');
    wrap.id = 'varis-one-tap';
    wrap.style.cssText = 'position:fixed;right:10px;bottom:80px;z-index:2147483647;width:min(340px,92vw);max-height:64vh;overflow:auto;background:#11161f;color:#d8dfe7;border:1px solid #2a3446;border-radius:10px;padding:10px;font:13px/1.35 -apple-system,Roboto,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.55);display:none';

    // Header doubles as the drag handle; the × closes the panel.
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:6px;cursor:move;touch-action:none';
    const title = document.createElement('div');
    title.textContent = 'VARIS one-tap v7.2';
    title.style.cssText = 'font-weight:600;flex:1';
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.style.cssText = 'border:0;background:transparent;color:#d8dfe7;font-size:20px;line-height:1;padding:0 6px;cursor:pointer';
    closeBtn.addEventListener('click', () => { wrap.style.display = 'none'; });
    head.append(title, closeBtn);

    const sub = document.createElement('div');
    sub.textContent = 'Fetches RS, writes every pane, saves.';
    sub.style.cssText = 'opacity:.7;margin-bottom:8px';

    const status = document.createElement('div');
    status.style.cssText = 'margin:8px 0;font:11px ui-monospace,monospace;white-space:pre-wrap;color:#8fd18f';

    function mkBtn(label, fn) {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin:0 6px 6px 0;padding:8px 12px;border-radius:6px;border:1px solid #33405a;background:#1b2433;color:#d8dfe7;font-size:13px';
      b.addEventListener('click', () => fn());
      return b;
    }

    const TEMPLATE = 'tmp';

    // Templates are the reliable sync path: a layout can arrive without its
    // indicator settings, a template does not. Load before writing, save after.
    async function loadTemplate() {
      const A = tvApi();
      try {
        await A.chart(0).applyStudyTemplate(TEMPLATE);
        await new Promise((r) => setTimeout(r, 2000));
        return TEMPLATE + ' loaded';
      } catch (e) {
        return TEMPLATE + ' not loaded';
      }
    }


    async function runApply() {
      status.textContent = 'fetching…';
      const fresh = await freshBlock();
      if (fresh.error) { status.textContent = fresh.error; return fresh.error; }
      status.textContent = fresh.roots + ' symbols · ' + fresh.date + ' · writing…';
      const res = await applyToPanes(fresh.block);
      status.textContent = res.error
        ? res.error
        : fresh.roots + ' symbols · ' + fresh.date + '\n' + res.text;
      return res.error || res.text;
    }

    async function diag() {
      const A = tvApi();
      const st = await gmGet('rsToken');
      const lines = ['api ' + (A ? 'yes' : 'no') + ' · panes ' + (A && A.chartsCount ? A.chartsCount() : '?')];
      lines.push('login ' + tokenState(st));
      if (A && A.chart) {
        try {
          const c = A.chart(0);
          const all = await c.getAllStudies();
          lines.push('studies ' + all.length);
          for (const s of all.slice(0, 5)) lines.push('  ' + s.name);
          const v = all.find((s) => /varis/i.test(s.name || ''));
          if (v) {
            const info = await c.getStudyById(v.id).getInputsInfo();
            const f = info.find((i) => /^data override$/i.test(i.name || ''));
            lines.push('override ' + (f ? f.id : 'missing'));
          }
        } catch (e) { lines.push('studies failed'); }
      }
      status.textContent = lines.join('\n');
    }

    const loginBtn = mkBtn('Open rocket.place', () => {
      window.open('https://rocket.place/pro-plus/scanner', '_blank');
      status.textContent = 'log in there, then come back and Apply';
    });
    wrap.append(head, sub, mkBtn('Apply', runApply), loginBtn, mkBtn('Diag', diag), status);

    // Draggable bubble: position is remembered per device, so it can be moved
    // off whatever sits underneath it. A press that does not move is a tap.
    const POS_KEY = 'bubblePos';
    let pos = null;
    let drag = null;

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    function placeBubble() {
      const w = bubble.offsetWidth || 62;
      const h = bubble.offsetHeight || 40;
      if (!pos) pos = { x: window.innerWidth - w - 10, y: window.innerHeight - h - 10 };
      pos.x = clamp(pos.x, 4, window.innerWidth - w - 4);
      pos.y = clamp(pos.y, 4, window.innerHeight - h - 4);
      bubble.style.left = pos.x + 'px';
      bubble.style.top = pos.y + 'px';
      bubble.style.right = 'auto';
      bubble.style.bottom = 'auto';
    }

    const PANEL_KEY = 'panelPos';
    let panelPos = null;

    function applyPanelPos() {
      const bw = wrap.offsetWidth || 340;
      const bh = Math.min(wrap.scrollHeight || 260, window.innerHeight * 0.6);
      panelPos.x = clamp(panelPos.x, 6, window.innerWidth - bw - 6);
      panelPos.y = clamp(panelPos.y, 6, window.innerHeight - bh - 6);
      wrap.style.left = panelPos.x + 'px';
      wrap.style.top = panelPos.y + 'px';
      wrap.style.right = 'auto';
      wrap.style.bottom = 'auto';
    }

    function placePanel() {
      if (panelPos) { applyPanelPos(); return; }
      const bw = wrap.offsetWidth || 340;
      const bh = Math.min(wrap.scrollHeight || 260, window.innerHeight * 0.6);
      const below = pos ? pos.y < window.innerHeight / 2 : false;
      const y = below ? pos.y + 48 : pos.y - bh - 8;
      wrap.style.left = clamp(pos.x + 40 - bw, 8, window.innerWidth - bw - 8) + 'px';
      wrap.style.top = clamp(y, 8, window.innerHeight - bh - 8) + 'px';
      wrap.style.right = 'auto';
      wrap.style.bottom = 'auto';
    }

    let pdrag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.target === closeBtn) return;
      const r = wrap.getBoundingClientRect();
      pdrag = { dx: e.clientX - r.x, dy: e.clientY - r.y };
      try { head.setPointerCapture(e.pointerId); } catch (err) {}
    });
    head.addEventListener('pointermove', (e) => {
      if (!pdrag) return;
      panelPos = { x: e.clientX - pdrag.dx, y: e.clientY - pdrag.dy };
      applyPanelPos();
    });
    head.addEventListener('pointerup', () => {
      if (!pdrag) return;
      pdrag = null;
      if (panelPos) gmSet(PANEL_KEY, panelPos);
    });

    const bubble = document.createElement('button');
    bubble.textContent = 'VARIS';
    bubble.style.cssText = 'position:fixed;z-index:2147483646;padding:10px 14px;border-radius:999px;border:1px solid #33405a;background:#c62828;color:#fff;font:600 13px -apple-system,Roboto,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5);touch-action:none';

    bubble.addEventListener('pointerdown', (e) => {
      if (!pos) placeBubble();
      drag = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, moved: false };
      try { bubble.setPointerCapture(e.pointerId); } catch (err) {}
    });
    bubble.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const nx = e.clientX - drag.dx;
      const ny = e.clientY - drag.dy;
      if (Math.abs(nx - pos.x) + Math.abs(ny - pos.y) > 4) drag.moved = true;
      pos.x = nx; pos.y = ny;
      placeBubble();
    });
    bubble.addEventListener('pointerup', () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (moved) { gmSet(POS_KEY, pos); return; }
      placePanel();
      wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
    });

    document.body.append(bubble, wrap);
    gmGet(POS_KEY).then((p) => { if (p && typeof p.x === 'number') pos = p; placeBubble(); });
    gmGet(PANEL_KEY).then((p) => { if (p && typeof p.x === 'number') panelPos = p; });
    window.addEventListener('resize', () => { placeBubble(); });

    // shortcut: tradingview.com/chart/<id>/#varis-apply
    async function auto() {
      if (!/varis-apply/i.test(location.hash)) return;
      wrap.style.display = 'block';
      for (let i = 0; i < 20; i++) {
        const A = tvApi();
        if (A && A.chart) {
          try {
            const all = await A.chart(0).getAllStudies();
            if (all && all.length) break;
          } catch (e) {}
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      await runApply();
      history.replaceState(null, '', location.pathname + location.search);
    }
    auto();
  }

  // ── auto-run ──────────────────────────────────────────────────────────────

  function tick() {
    makeUI();
    if (IS_RS) { try { const t = localStorage.getItem('token'); if (t) GM_setValue('rsToken', { token: t, at: Date.now() }); } catch (e) {} }
    if (done || busy) return;
    if (Date.now() - started > AUTO_FOR_MS) { done = true; return; }
    if (Date.now() < nextAt) return;
    if (!localStorage.getItem('token')) return;
    collect(false);
  }

  if (IS_RS) {
    tick();
    const timer = setInterval(tick, 1200);
    window.addEventListener('beforeunload', () => clearInterval(timer));
  }
})();
