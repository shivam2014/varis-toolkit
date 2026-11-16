#!/usr/bin/env node
// Desktop apply: opens the chart in a Chromium profile that carries a mobile
// user-agent, then writes the block through TradingViewApi — the same call the
// phone userscript makes. No dialog, no paste.
//
//   node scripts/apply.mjs            # uses the block written by ri.mjs
//   VARIS_CHART=<url> node scripts/apply.mjs
//
// The mobile build is what exposes TradingViewApi on a logged-in account; the
// desktop build does not. The window is visible on purpose: the first run needs
// a TradingView login, and later runs are fast enough to watch.

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE = path.join(HERE, 'profile-tv');
const BLOCK_FILE = path.join(HERE, 'ri-data.txt');
const CHART = process.env.VARIS_CHART || 'https://www.tradingview.com/chart/AB9Ncq2S/';

const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36';

const log = (...a) => console.log(...a);

async function readBlock() {
  const raw = await fs.readFile(BLOCK_FILE, 'utf8').catch(() => '');
  const block = raw.trim();
  if (!block || !/=[^/\s]+\/[\d.]+/.test(block)) return null;
  return block;
}

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  viewport: { width: 430, height: 900 },
  locale: 'en-US',
  timezoneId: 'America/New_York',
  userAgent: UA,
  args: ['--disable-blink-features=AutomationControlled'],
});

const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(CHART, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});

// Wait for the app, then for a VARIS study to appear. First run needs a login.
let ready = false;
for (let i = 0; i < 90; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  try {
    ready = await page.evaluate(async () => {
      const A = window.TradingViewApi;
      if (!A || !A.chart) return false;
      try {
        const all = await A.chart(0).getAllStudies();
        return Array.isArray(all) && all.some((s) => /varis/i.test(s.name || ''));
      } catch (e) { return false; }
    });
  } catch (e) { ready = false; }
  if (ready) break;
  if (i === 15) log('waiting for TradingView… log in if asked, and open the chart with VARIS');
}

if (!ready) {
  log('no VARIS study found on this chart.');
  log('Open the layout that has the indicator, then run again with VARIS_CHART=<url>.');
  await ctx.close();
  process.exit(3);
}

const block = await readBlock();
if (!block) {
  log('no block in scripts/ri-data.txt — run scripts/ri.mjs first.');
  await ctx.close();
  process.exit(4);
}

const result = await page.evaluate(async (b) => {
  const A = window.TradingViewApi;
  const panes = typeof A.chartsCount === 'function' ? A.chartsCount() : 1;
  const parts = [];
  let hits = 0;
  let varisPane = 0;
  for (let i = 0; i < panes; i++) {
    const chart = A.chart(i);
    const studies = await chart.getAllStudies();
    const study = studies.find((s) => /varis/i.test(s.name || ''));
    if (!study) { parts.push('p' + (i + 1) + ': none'); continue; }
    const sa = chart.getStudyById(study.id);
    const info = await sa.getInputsInfo();
    const field = (info.find((x) => /^data override$/i.test(x.name || '')) || {}).id;
    const toggle = (info.find((x) => /use data override/i.test(x.name || '')) || {}).id;
    if (!field) { parts.push('p' + (i + 1) + ': no field'); continue; }
    const vals = [];
    if (toggle) vals.push({ id: toggle, value: true });
    vals.push({ id: field, value: b });
    await sa.setInputValues(vals);
    const back = (await sa.getInputValues()).find((v) => v.id === field);
    const len = back && typeof back.value === 'string' ? back.value.length : 0;
    if (len) { hits++; if (!varisPane) varisPane = i; }
    parts.push('p' + (i + 1) + ': ' + len);
  }
  if (!hits) return { error: 'no VARIS in this layout' };
  let saved = 'not saved';
  try {
    await A.saveChartOrShowTitleDialog();
    await new Promise((r) => setTimeout(r, 1500));
    saved = (typeof A.shouldBeSaved === 'function' && A.shouldBeSaved()) ? 'save needs a name' : 'saved';
  } catch (e) { saved = 'save failed: ' + (e && e.message ? e.message : e); }

  // Templates survive where a layout sync does not: refresh 'tmp' after each write.
  try {
    await A.chart(varisPane || 0).createStudyTemplate('tmp');
    saved += ' · tmp saved';
  } catch (e) { saved += ' · tmp save failed'; }
  return { text: parts.join(' · ') + ' · ' + saved };
}, block);

if (result.error) log(result.error);
else log(block.length + ' chars · ' + result.text);

await ctx.close();
process.exit(result.error ? 5 : 0);
