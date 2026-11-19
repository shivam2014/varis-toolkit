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
  const i = content.indexOf('NQ=');
  const tplNq = i >= 0 ? content.slice(i, i + 70) : 'none';

  const s = (await c.getAllStudies()).find(x => /varis/i.test(x.name || ''));
  const sa = c.getStudyById(s.id);
  const info = await sa.getInputsInfo();
  const fid = (info.find(x => /^data override$/i.test(x.name || '')) || {}).id;
  const v = (await sa.getInputValues()).find(x => x.id === fid);
  const cur = typeof v.value === 'string' ? v.value : '';
  const j = cur.indexOf('NQ=');
  const curNq = j >= 0 ? cur.slice(j, j + 70) : 'none';

  const apiTpl = Object.getOwnPropertyNames(Object.getPrototypeOf(A)).filter(n => /template/i.test(n));
  return { tplNq, curNq, same: tplNq === curNq, apiTpl, chartTpl: Object.getOwnPropertyNames(Object.getPrototypeOf(c)).filter(n => /template/i.test(n)) };
});
console.log(JSON.stringify(out));
await ctx.close();
