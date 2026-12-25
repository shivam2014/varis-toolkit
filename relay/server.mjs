#!/usr/bin/env node
// Local Node HTTP adapter for the Vela relay core.
// Reads process env plus an optional gitignored relay/.dev.vars file.
// Never prints request headers, cookies or tokens.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from './core.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));

function readDevVars(file) {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(s);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

const env = { ...readDevVars(path.join(DIR, '.dev.vars')), ...process.env };
const portRaw = String(env.PORT || '8787').trim();
const port = Number.isInteger(Number(portRaw)) && Number(portRaw) > 0 ? Number(portRaw) : 8787;
const host = String(env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const relay = createRelay(env);

function forwardedHeaders(src) {
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'accept', 'origin']) {
    const value = src[name];
    if (typeof value === 'string' && value) headers.set(name, value);
  }
  return headers;
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = `http://${req.headers.host || `${host}:${port}`}${req.url || '/'}`;
    const request = new Request(requestUrl, {
      method: req.method || 'GET',
      headers: forwardedHeaders(req.headers),
    });
    const response = await relay.fetch(request);
    res.statusCode = response.status;
    for (const [name, value] of response.headers) res.setHeader(name, value);
    const body = Buffer.from(await response.arrayBuffer());
    res.end(body);
  } catch {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ ok: false, error: 'Internal relay error' }));
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Vela relay: port ${port} is already in use`);
  } else {
    console.error('Vela relay: failed to start');
  }
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log(`Vela relay listening on http://${host}:${port}`);
  if (!env.RELAY_KEY) console.log('warning: RELAY_KEY is not set; /state will reject requests');
  if (!env.VELA_SESSION_COOKIE && !env.VELA_DATA_TOKEN) {
    console.log('warning: no Vela credentials set; /state will report unavailable credentials');
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
