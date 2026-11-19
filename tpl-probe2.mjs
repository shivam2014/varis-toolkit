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
  const c = A.chart(0);
  const snap = await c.getStudyTemplateSnapshot('tmp');
  const content = typeof snap.content === 'string' ? snap.content : JSON.stringify(snap.content);
  const res = await c.createStudyTemplate('tmp');
  return {
    snapKeys: Object.keys(snap),
    contentLen: content.length,
    hasNQ: content.includes('NQ='),
    hasZ26: content.includes('Z26:'),
    resKeys: res && typeof res === 'object' ? Object.keys(res).slice(0, 10) : String(res).slice(0, 40),
    resSample: res && typeof res === 'object' ? JSON.stringify(res).slice(0, 300) : null,
  };
});
console.log(JSON.stringify(out, null, 1).slice(0, 1500));
await ctx.close();
