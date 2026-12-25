#!/usr/bin/env node
// One-time interactive Vela login seed for the private relay.
//
//   node scripts/vela-login.mjs
//   node scripts/vela-login.mjs --out relay/.vela-session.json --profile relay/profile
//
// Opens a headed Chromium profile, waits for a logged-in vela.luxalgo.com
// session, verifies that /api/account/token issues a data token, then writes
// the Cookie header to a gitignored JSON file with mode 600. It never prints
// the cookie or the token.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VELA_ORIGIN = 'https://vela.luxalgo.com';
const TOKEN_PATH = '/api/account/token';
const SESSION_PATH = '/api/auth/get-session';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function usage() {
  console.log(`Usage: node scripts/vela-login.mjs [options]

Options:
  --out <file>       Cookie seed output (default: relay/.vela-session.json)
  --profile <dir>    Persistent browser profile (default: relay/profile)
  --timeout <sec>    How long to wait for sign-in (default: 600)
  -h, --help         Show this help

The script opens a headed browser, waits for Vela sign-in, writes the cookie
header to the gitignored output file with mode 600, and prints how to copy it
into VELA_SESSION_COOKIE. It never prints the cookie.`);
}

function parseArgs(argv) {
  const opts = {
    out: path.join(ROOT, 'relay', '.vela-session.json'),
    profile: path.join(ROOT, 'relay', 'profile'),
    timeoutSec: 600,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if (name === '--out' || name === '--profile' || name === '--timeout') {
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new Error(`Missing value for ${name}`);
      }
      if (name === '--out') opts.out = path.resolve(process.cwd(), value);
      else if (name === '--profile') opts.profile = path.resolve(process.cwd(), value);
      else {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout must be a positive number of seconds');
        opts.timeoutSec = n;
      }
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function cookieHostRank(rawDomain) {
  const raw = String(rawDomain || '').trim().toLowerCase();
  const leadingDot = raw.startsWith('.');
  const domain = raw.replace(/^\.+/, '');
  if (!(domain === 'luxalgo.com' || domain.endsWith('.luxalgo.com'))) return null;
  const exactVela = domain === 'vela.luxalgo.com';
  const rank = domain.split('.').length + (exactVela ? 10 : 0) + (exactVela && !leadingDot ? 1 : 0);
  return { domain, rank };
}

export function cookiesToHeader(cookies, nowMs = Date.now(), tokenPath = TOKEN_PATH) {
  const parts = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || !c.name) continue;
    const host = cookieHostRank(c.domain);
    if (!host) continue;
    const expires = Number(c.expires);
    if (Number.isFinite(expires) && expires > 0 && expires * 1000 <= nowMs) continue;
    let cookiePath = String(c.path || '/');
    if (!cookiePath.startsWith('/')) cookiePath = `/${cookiePath}`;
    const pathMatches = tokenPath === cookiePath
      || tokenPath.startsWith(cookiePath.endsWith('/') ? cookiePath : `${cookiePath}/`);
    if (!pathMatches) continue;
    parts.push({ path: cookiePath, name: c.name, value: c.value, hostRank: host.rank, domain: host.domain });
  }
  parts.sort((a, b) => b.path.length - a.path.length
    || b.hostRank - a.hostRank
    || b.domain.length - a.domain.length);
  const seen = new Set();
  const out = [];
  for (const c of parts) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    out.push(`${c.name}=${c.value}`);
  }
  return out.join('; ');
}

async function fetchWithCookie(url, cookie, timeoutMs = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => { try { ctl.abort(); } catch { /* ignore */ } }, timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Cookie: cookie,
        Origin: VELA_ORIGIN,
        Referer: `${VELA_ORIGIN}/`,
        'User-Agent': UA,
      },
      signal: ctl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function hasLiveSession(cookie) {
  try {
    const res = await fetchWithCookie(`${VELA_ORIGIN}${SESSION_PATH}`, cookie);
    if (!res.ok) return false;
    const j = await res.json().catch(() => null);
    return !!(j && (j.session || j.user));
  } catch {
    return false;
  }
}

async function tokenEndpointWorks(cookie) {
  try {
    const res = await fetchWithCookie(`${VELA_ORIGIN}${TOKEN_PATH}`, cookie);
    if (!res.ok) return false;
    const j = await res.json().catch(() => null);
    const token = j && j.data && j.data.token;
    return typeof token === 'string' && token.length > 0;
  } catch {
    return false;
  }
}

async function writeSecret(outPath, cookie) {
  const dir = path.dirname(outPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const payload = {
    origin: VELA_ORIGIN,
    savedAt: new Date().toISOString(),
    cookie,
    howToUse: [
      'Copy the cookie field into the relay secret VELA_SESSION_COOKIE.',
      'Local dev: add VELA_SESSION_COOKIE=<cookie> to relay/.dev.vars (gitignored).',
      'Cloudflare: jq -r .cookie relay/.vela-session.json | npx wrangler secret put VELA_SESSION_COOKIE',
      'Never commit this file or paste the cookie into logs, chats or public pages.',
    ],
  };
  const tmp = `${outPath}.tmp-${process.pid}`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, outPath);
    await fs.chmod(outPath, 0o600);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`vela-login: ${err.message}`);
    console.error('Run with --help for usage.');
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    usage();
    return;
  }

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('Playwright is not available. Install dependencies in the repo root with "npm install" (and "npx playwright install chromium" if the browser is missing), then retry.');
    process.exitCode = 1;
    return;
  }

  await fs.mkdir(opts.profile, { recursive: true, mode: 0o700 });
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(opts.profile, {
      headless: false,
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/New_York',
      args: ['--disable-blink-features=AutomationControlled'],
    });
  } catch {
    console.error('Could not launch a headed Chromium browser. Ensure a desktop display is available and run "npx playwright install chromium", then retry.');
    process.exitCode = 1;
    return;
  }

  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto('https://vela.luxalgo.com/', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
    console.log('Waiting for Vela sign-in in the opened browser...');
    console.log('Sign in to your own Vela account. The cookie is never printed.');

    const deadline = Date.now() + opts.timeoutSec * 1000;
    let lastNote = 0;
    let saved = false;
    while (Date.now() < deadline) {
      const cookies = await ctx.cookies().catch(() => []);
      const header = cookiesToHeader(cookies);
      if (header) {
        if (await hasLiveSession(header) && await tokenEndpointWorks(header)) {
          await writeSecret(opts.out, header);
          saved = true;
          break;
        }
      }
      if (Date.now() - lastNote > 30_000) {
        lastNote = Date.now();
        if (!header) console.log('Still waiting for Vela cookies...');
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    if (!saved) {
      console.error('Timed out waiting for a logged-in Vela session. Nothing was written. Re-run and finish sign-in in the browser.');
      process.exitCode = 1;
      return;
    }

    console.log(`Vela session cookie saved to ${opts.out} (mode 600).`);
    console.log('Copy the "cookie" field into the relay secret VELA_SESSION_COOKIE:');
    console.log('  Local: add VELA_SESSION_COOKIE=<cookie from the file> to relay/.dev.vars');
    console.log(`  Cloudflare: jq -r .cookie ${opts.out} | npx wrangler secret put VELA_SESSION_COOKIE`);
    console.log('The cookie was not printed here. Never commit the file or share the cookie.');
  } finally {
    await ctx.close().catch(() => {});
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(() => {
    console.error('vela-login: unexpected failure; no cookie was printed.');
    process.exitCode = 1;
  });
}
