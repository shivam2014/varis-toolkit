#!/usr/bin/env node
// One-click desktop front end: a local page with Fetch / Copy, so a desktop
// user never touches a terminal after the first launch.
//
//   node scripts/desktop.mjs        (or double-click start.command / start.bat)
//
// It shells out to ri.mjs (the same puller the CLI uses) and reads the block it
// writes, then hands it to the page. Applying on desktop stays manual: the
// logged-in desktop build does not expose TradingViewApi.

import http from 'node:http';
import { spawn, exec } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RI = path.join(HERE, 'ri.mjs');
const OUT = path.join(HERE, 'ri-data.txt');
const PORT = Number(process.env.VARIS_PORT || 8787);

const PAGE = String.raw`<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VARIS Toolkit</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0e12; color: #e6eaf1;
         font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { margin: 0 0 4px; font-size: 28px; letter-spacing: -0.02em; }
  .sub { color: #8b95a7; margin: 0 0 24px; }
  .row { display: flex; flex-wrap: wrap; gap: 10px; margin: 16px 0; }
  button { padding: 10px 16px; border-radius: 8px; border: 1px solid #33405a;
           background: #1b2433; color: #e6eaf1; font-size: 14px; cursor: pointer; }
  button.primary { background: #c62828; border-color: #c62828; font-weight: 600; }
  button:disabled { opacity: .5; cursor: default; }
  #status { min-height: 22px; color: #8fd18f; font: 12px ui-monospace, Menlo, monospace;
            white-space: pre-wrap; margin: 8px 0; }
  textarea { width: 100%; box-sizing: border-box; height: 160px; background: #0f141d;
             color: #c3cbd8; border: 1px solid #232b3a; border-radius: 8px; padding: 10px;
             font: 12px ui-monospace, Menlo, monospace; resize: vertical; }
  ol { color: #a7b1c0; padding-left: 20px; }
  code { font-family: ui-monospace, Menlo, monospace; color: #e6eaf1; }
  a { color: #e0898c; }
</style>
<main>
  <h1>VARIS Toolkit</h1>
  <p class="sub">Pull the risk levels, then paste them into the chart.</p>

  <div class="row">
    <button id="fetch" class="primary">Fetch levels</button>
    <button id="copy" disabled>Copy block</button>
    <button id="tv">Open TradingView</button>
    <button id="login">Log in to Rocket Scooter</button>
  </div>
  <div id="status"></div>
  <textarea id="block" spellcheck="false" placeholder="The block appears here after Fetch."></textarea>

  <ol>
    <li>Fetch, then <b>Copy block</b>.</li>
    <li>In TradingView: gear on <b>VARIS</b> → Inputs.</li>
    <li>Paste into <b>Data override</b>, tick <b>Use data override</b>, OK.</li>
  </ol>
  <p class="sub">Desktop builds do not expose the chart API, so this last step is manual.
  On the phone the userscript does it in one tap.</p>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const status = (t) => { $('status').textContent = t; };

  $('fetch').onclick = async () => {
    $('fetch').disabled = true;
    status('pulling…');
    try {
      const r = await fetch('/api/fetch');
      const j = await r.json();
      if (!j.ok) { status(j.error || 'failed'); return; }
      $('block').value = j.block;
      $('copy').disabled = false;
      status('got ' + j.block.length + ' chars · ' + (j.date || ''));
    } catch (e) {
      status('failed: ' + e.message);
    } finally {
      $('fetch').disabled = false;
    }
  };

  $('copy').onclick = async () => {
    await navigator.clipboard.writeText($('block').value);
    status('copied — paste into Data override');
  };

  $('tv').onclick = () => window.open('https://www.tradingview.com/chart/', '_blank');
  $('login').onclick = async () => { status('opening browser…'); await fetch('/api/login'); status('finish the login in the window that opened'); };
</script>`;

function run(args, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RI, ...args], { cwd: HERE });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const json = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }

  if (url.pathname === '/api/fetch') {
    const { code, out } = await run(['--contracts']);
    if (code !== 0) {
      const hint = code === 2 ? 'not logged in — use the login button' : 'pull failed; see the terminal';
      json({ ok: false, error: hint, log: out.slice(-600) });
      return;
    }
    try {
      const block = (await fs.readFile(OUT, 'utf8')).trim();
      const date = (out.match(/session (\d{4}-\d{2}-\d{2})/) || [])[1] || '';
      json({ ok: true, block, date });
    } catch (e) {
      json({ ok: false, error: 'block file missing' });
    }
    return;
  }

  if (url.pathname === '/api/login') {
    spawn(process.execPath, [RI, '--login'], { cwd: HERE, detached: true, stdio: 'ignore' }).unref();
    json({ ok: true });
    return;
  }

  res.writeHead(404); res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  const href = `http://127.0.0.1:${PORT}`;
  console.log(`VARIS desktop: ${href}`);
  const cmd = process.platform === 'darwin' ? `open "${href}"`
    : process.platform === 'win32' ? `start "" "${href}"`
    : `xdg-open "${href}"`;
  exec(cmd, () => {});
});
