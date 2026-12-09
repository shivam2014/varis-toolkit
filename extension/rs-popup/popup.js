// RS Live popup: charting login, RESILIENCE socket, canvas.
const $ = (id) => document.getElementById(id);
const KEY = 'varis-a90eb2e5e0';
const SKEY = 'varis-series-v1';

let token = null;
let ws = null;
let keep = 'NQ';
let series = { NQ: [], SP: [], RU: [] };
let lastArb = { NQ: 0, SP: 0, RU: 0 };
let lastDD = { NQ: 0, SP: 0, RU: 0 };
let status = 'idle';
let view = { a: null, b: null };
let drag = null;
let saveT = null;

const COLORS = { HG: '#7fb2ff', MHP: '#f0a020', HP: '#b8c0cc' };
const ARB_MULT = { NQ: 22222, SP: 7777, RU: 0 };

function setStatus(t) { status = t; $('status').textContent = t; }
function setErr(t) { $('err').textContent = t || ''; }
function showLogin(on) { $('login').classList.toggle('on', on); }

async function getStore() {
  return new Promise((res) => chrome.storage.local.get([KEY], (r) => res(r[KEY] || null)));
}
async function setStore(v) {
  return new Promise((res) => chrome.storage.local.set({ [KEY]: v }, res));
}

// Keep the captured session across popup closes. The socket only sends live
// points, so whatever was recorded earlier today is all there is.
function saveSoon() {
  if (saveT) return;
  saveT = setTimeout(() => {
    saveT = null;
    const out = { NQ: series.NQ, SP: series.SP, RU: series.RU };
    chrome.storage.local.set({ [SKEY]: { series: out, arb: lastArb, dd: lastDD } });
  }, 10000);
}

async function restore() {
  const r = await new Promise((res) => chrome.storage.local.get([SKEY], (v) => res(v[SKEY] || null)));
  if (!r || !r.series) return;
  for (const k of ['NQ', 'SP', 'RU']) {
    if (Array.isArray(r.series[k])) series[k] = r.series[k];
  }
  if (r.arb) lastArb = { ...lastArb, ...r.arb };
  if (r.dd) lastDD = { ...lastDD, ...r.dd };
}

async function login(email, password) {
  const r = await fetch('https://rocket.place/auth/charting-platform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, key: 'tradingview-i90oklsjhb2yxjfv' }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.message || ('login ' + r.status));
  }
  const j = await r.json();
  const t = j.token || j.access_token || j.accessToken;
  if (!t) throw new Error('no token in response');
  return t;
}

function connect() {
  if (!token) { showLogin(true); return; }
  if (ws) { try { ws.close(); } catch {} ws = null; }
  setStatus('connecting');
  const sock = new WebSocket('wss://api.rocketscooter.com/rsindicator');
  ws = sock;
  let hello = false, sub = false;
  sock.onopen = () => { sock.send('hello@rsindicator:' + token); hello = true; };
  sock.onmessage = (ev) => {
    const raw = String(ev.data).trim().replace(/^"|"$/g, '');
    if (!raw || raw.includes('ping') || raw.startsWith('Subscribed')) return;
    if (raw === 'REQ_OK' && !sub) {
      sock.send('subscribe@rsindicator|RESILIENCE:' + token);
      sub = true;
      setStatus('live');
      return;
    }
    if (raw.includes('auth-failed')) {
      setStatus('auth failed');
      setErr(raw);
      token = null;
      setStore(null);
      showLogin(true);
      try { sock.close(); } catch {}
      return;
    }
    try {
      const j = JSON.parse(raw);
      const arr = Array.isArray(j) ? j : [j];
      for (const p of arr) ingest(p);
      render();
    } catch {}
  };
  sock.onerror = () => setStatus('socket error');
  sock.onclose = () => { if (status === 'live') setStatus('closed'); };
}

function ingest(p) {
  const raw = Number(p?.params?.time);
  if (!Number.isFinite(raw)) return;
  // seconds or milliseconds, whichever the feed sends
  const t = raw < 1e11 ? raw * 1000 : raw;
  const v = p?.params?.value;
  if (!v) return;
  for (const k of ['NQ', 'SP', 'RU']) {
    const row = v[k];
    if (!row) continue;
    const s = series[k];
    if (s.length && s[s.length - 1].t === t) {
      s[s.length - 1] = { t, HG: Number(row.HG), MHP: Number(row.MHP), HP: Number(row.HP) };
    } else {
      s.push({ t, HG: Number(row.HG), MHP: Number(row.MHP), HP: Number(row.HP) });
      if (s.length > 600) s.shift();
    }
    const a = Number(row.ARB);
    if (Number.isFinite(a)) lastArb[k] = a;
    const dd = Number(row.DD);
    if (Number.isFinite(dd)) lastDD[k] = dd;
  }
  saveSoon();
}

function fmt(x) { return Number.isFinite(x) ? x.toFixed(2) : '—'; }

function etTime(t) {
  return new Date(t).toLocaleTimeString('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function etOffsetMs(d) {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' }).format(d);
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(s);
  if (!m) return -5 * 3600e3;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 3600e3 + Number(m[3]) * 60e3);
}

function etStartMs(ymd, hh, mm) {
  const [Y, M, D] = ymd.split('-').map(Number);
  const guess = Date.UTC(Y, M - 1, D, hh, mm);
  return guess - etOffsetMs(new Date(guess));
}

// The socket keeps sending overnight, so fitting everything squeezes the session
// into a few pixels. Default to today's 09:30, or the last four hours before it.
function defaultRange(d0, d1) {
  const last = new Date(d1);
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(last);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(last);
  const mins = (Number(parts.find((x) => x.type === 'hour').value) % 24) * 60
    + Number(parts.find((x) => x.type === 'minute').value);
  const bell = etStartMs(ymd, 9, 30);
  let a = mins >= 570 ? bell : d1 - 4 * 3600e3;
  a = Math.min(a, d1 - 30 * 60000);
  return { a: Math.max(d0, a), b: d1 };
}

function drawAxis(ctx, W, H, AX, v0, v1) {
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
    ctx.fillText(etTime(t), px, H - 4);
  }
}

function render() {
  const s = series[keep];
  const last = s[s.length - 1] || {};
  $('vHG').textContent = 'HG ' + fmt(last.HG);
  $('vMHP').textContent = 'MHP ' + fmt(last.MHP);
  $('vHP').textContent = 'HP ' + fmt(last.HP);
  $('vDD').textContent = 'DD ' + (Number.isFinite(lastDD.SP) ? lastDD.SP.toFixed(2) : '—');
  const mult = ARB_MULT[keep];
  $('vARB').textContent = mult ? 'ARB ' + (lastArb[keep] * mult).toFixed(2) + ' pts' : 'ARB —';

  const cv = $('c');
  const ctx = cv.getContext('2d');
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

  if (s.length < 2) { drawAxis(ctx, W, H, AX, null, null); return; }
  const d0 = s[0].t, d1 = s[s.length - 1].t;
  const def = defaultRange(d0, d1);
  let v0 = view.a == null ? def.a : view.a;
  let v1 = view.b == null ? def.b : view.b;
  if (v1 <= v0) { v0 = d0; v1 = d1; }
  const span = Math.max(60000, v1 - v0);
  if (v1 - v0 > d1 - d0) { v0 = d0; v1 = d1; }
  if (v0 < d0) { v0 = d0; v1 = Math.min(d1, d0 + span); }
  if (v1 > d1) { v1 = d1; v0 = Math.max(d0, d1 - span); }
  if (v1 - v0 < 60000) v1 = v0 + 60000;

  const x = (t) => ((t - v0) / Math.max(1, v1 - v0)) * (W - 4) + 2;
  // Scale to what is on screen (zero stays centred), so a quiet session still
  // shows shape instead of three flat lines inside a fixed +-100 box.
  let maxAbs = 0;
  for (const p of s) {
    if (p.t < v0 || p.t > v1) continue;
    maxAbs = Math.max(maxAbs, Math.abs(p.HG || 0), Math.abs(p.MHP || 0), Math.abs(p.HP || 0));
  }
  const yMax = Math.min(100, Math.max(10, Math.ceil(maxAbs / 10) * 10));
  const y = (v) => Math.max(2, Math.min(PH - 2, mid - (Math.max(-yMax, Math.min(yMax, v)) / yMax) * (PH / 2 - 4)));
  const line = (key) => {
    ctx.strokeStyle = COLORS[key];
    ctx.lineWidth = 1.6;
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
  drawAxis(ctx, W, H, AX, v0, v1);
}

function etClock() {
  const now = new Date().toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false });
  $('clock').textContent = now + ' ET';
}

document.querySelectorAll('.seg button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
    keep = b.dataset.k;
    render();
  });
});

function currentRange() {
  const s = series[keep];
  if (s.length < 2) return null;
  const d0 = s[0].t, d1 = s[s.length - 1].t;
  const def = defaultRange(d0, d1);
  return {
    a: view.a == null ? def.a : view.a,
    b: view.b == null ? def.b : view.b,
    d0,
    d1,
  };
}

const cvEl = $('c');

cvEl.addEventListener('wheel', (e) => {
  const r = currentRange();
  if (!r) return;
  e.preventDefault();
  const { d0, d1 } = r;
  let a = r.a;
  let b = r.b;
  const span = Math.max(60000, b - a);
  const rect = cvEl.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (e.clientX - rect.left - 2) / Math.max(1, rect.width - 4)));
  const pivot = a + span * f;
  const k = e.deltaY > 0 ? 1.25 : 1 / 1.25;
  const ns = Math.max(5 * 60000, Math.min(d1 - d0, span * k));
  let na = pivot - ns * f;
  let nb = na + ns;
  if (na < d0) { na = d0; nb = d0 + ns; }
  if (nb > d1) { nb = d1; na = d1 - ns; }
  view = { a: na, b: nb };
  render();
}, { passive: false });

cvEl.addEventListener('mousedown', (e) => {
  const r = currentRange();
  if (!r) return;
  drag = { x: e.clientX, a: r.a, b: r.b };
});

window.addEventListener('mouseup', () => { drag = null; });

window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const r = currentRange();
  if (!r) return;
  const rect = cvEl.getBoundingClientRect();
  const pxPerMs = Math.max(1, rect.width - 4) / Math.max(1, drag.b - drag.a);
  const dt = (drag.x - e.clientX) / pxPerMs;
  let a = drag.a + dt;
  let b = drag.b + dt;
  if (a < r.d0) { b += r.d0 - a; a = r.d0; }
  if (b > r.d1) { a -= b - r.d1; b = r.d1; }
  view = { a, b };
  render();
});

cvEl.addEventListener('dblclick', () => { view = { a: null, b: null }; render(); });

$('btnLogin').addEventListener('click', async () => {
  setErr('');
  try {
    const t = await login($('email').value.trim(), $('pass').value);
    token = t;
    await setStore(t);
    $('pass').value = '';
    showLogin(false);
    connect();
  } catch (e) {
    setErr(String(e.message || e));
  }
});

$('btnToken').addEventListener('click', async () => {
  if (!token) { setErr('no token yet'); return; }
  try { await navigator.clipboard.writeText(token); setErr('token copied to clipboard'); }
  catch (e) { setErr('copy failed: ' + e.message); }
});

$('btnLogout').addEventListener('click', async () => {
  token = null;
  await setStore(null);
  if (ws) { try { ws.close(); } catch {} ws = null; }
  setStatus('signed out');
  showLogin(true);
});

$('btnWin').addEventListener('click', () => {
  chrome.windows.create({ url: 'popup.html', type: 'popup', width: 460, height: 400 });
});

(async () => {
  etClock();
  setInterval(etClock, 1000);
  setInterval(render, 5000);
  await restore();
  render();
  const saved = await getStore();
  if (saved) {
    token = saved;
    showLogin(false);
    connect();
  } else {
    setStatus('sign in');
    showLogin(true);
  }
})();
