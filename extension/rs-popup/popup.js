// RS Live popup: charting login, RESILIENCE socket, canvas.
const $ = (id) => document.getElementById(id);
const KEY = 'varis-a90eb2e5e0';

let token = null;
let ws = null;
let keep = 'NQ';
let series = { NQ: [], SP: [], RU: [] };
let lastArb = { NQ: 0, SP: 0, RU: 0 };
let lastDD = { NQ: 0, SP: 0, RU: 0 };
let status = 'idle';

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
  const t = Number(p?.params?.time);
  const v = p?.params?.value;
  if (!Number.isFinite(t) || !v) return;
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
}

function fmt(x) { return Number.isFinite(x) ? x.toFixed(2) : '—'; }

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
  const y0 = H / 2;
  ctx.strokeStyle = '#59616f';
  ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(W, y0); ctx.stroke();
  ctx.setLineDash([]);

  if (s.length < 2) return;
  const t0 = s[0].t, t1 = s[s.length - 1].t;
  const x = (t) => ((t - t0) / Math.max(1, t1 - t0)) * (W - 4) + 2;
  const y = (v) => Math.max(2, Math.min(H - 2, y0 - (Math.max(-100, Math.min(100, v)) / 100) * (H / 2 - 4)));
  const line = (key) => {
    ctx.strokeStyle = COLORS[key];
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    s.forEach((p, i) => { const px = x(p.t), py = y(p[key]); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    ctx.stroke();
  };
  line('HG'); line('MHP'); line('HP');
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
