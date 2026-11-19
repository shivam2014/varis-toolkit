import { chromium } from 'playwright';
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36';
const ctx = await chromium.launchPersistentContext('/Users/shivam94/varis-toolkit/scripts/profile-tv', {
  headless: false, viewport: { width: 430, height: 900 }, locale: 'en-US', timezoneId: 'America/New_York', userAgent: UA,
});
const p = ctx.pages()[0] ?? (await ctx.newPage());
await p.goto('https://www.tradingview.com/chart/AB9Ncq2S/', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
await new Promise(r => setTimeout(r, 18000));
const out = await p.evaluate(async () => {
  const A = window.TradingViewApi;
  if (!A) return { api: false };
  const c = A.chart(0);
  let before = 'none';
  try { const s0 = await c.getStudyTemplateSnapshot('tmp'); before = s0 && s0.meta_info ? JSON.stringify(s0.meta_info).slice(0, 200) : 'no-meta'; } catch (e) { before = 'err ' + e.message; }
  let res = null, err = null;
  try { res = await c.createStudyTemplate('tmp'); } catch (e) { err = String(e && e.message || e).slice(0, 120); }
  await new Promise(r => setTimeout(r, 2500));
  const dialog = [...document.querySelectorAll('[role=dialog], [class*=modal], [class*=dialog]')].filter(e => e.getClientRects().length).map(e => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 120));
  let after = 'none';
  try { const s1 = await c.getStudyTemplateSnapshot('tmp'); after = s1 && s1.meta_info ? JSON.stringify(s1.meta_info).slice(0, 200) : 'no-meta'; } catch (e) { after = 'err ' + e.message; }
  return { before, res: String(res).slice(0, 60), err, dialog, after };
});
console.log(JSON.stringify(out, null, 1).slice(0, 1200));
await ctx.close();
