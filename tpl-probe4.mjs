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
  const probe = async (name) => {
    try {
      const s = await c.getStudyTemplateSnapshot(name);
      const content = typeof s.content === 'string' ? s.content : JSON.stringify(s.content);
      return { name, ok: true, len: content.length, hasNQ: content.includes('NQ=') };
    } catch (e) { return { name, ok: false, err: String(e && e.message || e).slice(0, 80) }; }
  };
  return { tmp: await probe('tmp'), bogus: await probe('zzz-not-a-template'), blank: await probe('') };
});
console.log(JSON.stringify(out));
await ctx.close();
