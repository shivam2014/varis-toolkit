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
  const d = A.studyTemplatesDrawerApi;
  if (!d) return { drawer: false };
  const proto = [];
  for (let o = Object.getPrototypeOf(d); o && proto.length < 40; o = Object.getPrototypeOf(o)) {
    proto.push(...Object.getOwnPropertyNames(o));
  }
  return { drawer: true, methods: [...new Set(proto)].filter(n => /template|save|list|get|apply|create/i.test(n)).slice(0, 30), keys: Object.keys(d).slice(0, 20) };
});
console.log(JSON.stringify(out, null, 1).slice(0, 1200));
await ctx.close();
