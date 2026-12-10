// Read the Rocket Scooter liquidity map over its socket.
// The token is the charting-platform login token (~/.varis-ri/.charting-token),
// not the website token. Shapes are per session; the caller gets the latest.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

// The socket accepts browser clients only: without a browser user-agent and an
// Origin it drops the handshake. Node's built-in WebSocket cannot send headers.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const ORIGIN = 'https://www.rocketscooter.com';

export const TOKEN_PATH = path.join(os.homedir(), 'varis-ri', '.charting-token');

export function readToken() {
  try {
    return fs.readFileSync(TOKEN_PATH, 'utf8').trim();
  } catch {
    return '';
  }
}

// One subscription, one ETF. Resolves with the newest session's shapes.
export async function liqMap(etf, token = readToken(), waitMs = 12000) {
  if (!token) throw new Error('no charting token');
  const shapes = [];
  let requestSent = false;

  await new Promise((resolve, reject) => {
    const ws = new WebSocket('wss://api.rocketscooter.com/rsindicator', {
      headers: { 'User-Agent': UA, Origin: ORIGIN },
    });
    const finish = (err) => {
      clearTimeout(timer);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => finish(), waitMs);
    ws.on('open', () => ws.send(`hello@rsindicator:${token}`));
    ws.on('message', (data) => {
      const raw = String(data).trim().replace(/^"|"$/g, '');
      if (!raw || raw.includes('ping') || raw === 'REQ_OK' || raw.startsWith('Subscribed to')) {
        if (raw === 'REQ_OK' && !requestSent) {
          ws.send(`subscribe@rsindicator|${etf}:${token}`);
          requestSent = true;
        }
        return;
      }
      if (raw.includes('auth-failed')) return finish(new Error(raw));
      try {
        const arr = JSON.parse(raw);
        for (const s of Array.isArray(arr) ? arr : [arr]) {
          if (s && s.title && s.params) shapes.push(s);
        }
      } catch { /* ignore partial frames */ }
      // the full map arrives as one batch; stop once zones are present
      if (shapes.some((s) => s.title === 'Bull Zone' || s.title === 'Bear Zone')) {
        setTimeout(() => finish(), 400);
      }
    });
    ws.on('error', () => finish(new Error('socket error')));
  });

  if (shapes.length === 0) return null;

  const sessions = new Map();
  for (const s of shapes) {
    const t = Number(s.params.fromTime);
    if (!Number.isFinite(t)) continue;
    if (!sessions.has(t)) sessions.set(t, []);
    sessions.get(t).push(s);
  }
  if (sessions.size === 0) return null;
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

  return {
    fromTime: newest,
    open: line('Open'),
    prevClose: line('PrevDayClose'),
    hp: line('HP'),
    mhp: line('MHP'),
    zones,
  };
}
