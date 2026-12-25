import test from 'node:test';
import assert from 'node:assert/strict';

import {
  expectedSessionDate,
  alternateSessionDate,
  etParts,
  isOptionsWindow,
  bellDeadline,
  nextMonthlyExp,
  nextSessionDate,
  monthParts,
  pickFront,
  rowsFromDdBands,
  dynFrom,
  buildEntries,
  buildBlock,
  decodeJwtExp,
  roundToTick,
  roundPrice,
  slotFor,
  slotLabel,
  needsRefresh,
  relayBaseUrl,
  relayAgeText,
  relayQuoteText,
  isRelayStale,
  DEFAULT_RELAY_URL,
  relayPairPayload,
  relayPairUrl,
  parsePairResponse,
  entryLevels,
  parseZoneString,
  zoneScaleFactor,
  analyzeZones,
  rsSnapshot,
  velaPrices,
  setupConfluence,
  marketBanner,
  evaluateSymbolSetup,
  evaluateSetupBoard,
  confluenceMatrix,
  compactSetupBadge,
  directionOf,
  signedDisplay,
  valueWithArrow,
  ARB_MULT,
} from '../app.js';

test('expectedSessionDate follows the 17:35 ET cutoff and skips weekends', () => {
  // Fri Dec 18 2026, 09:35 ET -> Thursday's session
  assert.equal(expectedSessionDate(new Date('2026-12-18T14:35:00Z')), '2026-12-17');
  // Fri Dec 18 2026, 17:36 ET -> Friday's session
  assert.equal(expectedSessionDate(new Date('2026-12-18T22:36:00Z')), '2026-12-18');
  // Sun Dec 20 2026, 10:00 ET -> Friday's session
  assert.equal(expectedSessionDate(new Date('2026-12-20T15:00:00Z')), '2026-12-18');
  // Mon Dec 21 2026, 09:00 ET -> Friday's session
  assert.equal(expectedSessionDate(new Date('2026-12-21T14:00:00Z')), '2026-12-18');
});

test('alternateSessionDate is the other branch of expectedSessionDate', () => {
  assert.equal(alternateSessionDate('2026-12-17', new Date('2026-12-18T14:35:00Z')), '2026-12-18');
  assert.equal(alternateSessionDate('2026-12-18', new Date('2026-12-18T14:35:00Z')), '2026-12-17');
});

test('options window and bell deadline are New York time', () => {
  const before = etParts(new Date('2026-12-18T14:29:00Z')); // 09:29 ET
  const at = etParts(new Date('2026-12-18T14:30:00Z'));     // 09:30 ET
  const close = etParts(new Date('2026-12-18T22:00:00Z'));  // 17:00 ET
  const after = etParts(new Date('2026-12-18T22:01:00Z'));  // 17:01 ET
  assert.equal(isOptionsWindow(before), false);
  assert.equal(isOptionsWindow(at), true);
  assert.equal(isOptionsWindow(close), true);
  assert.equal(isOptionsWindow(after), false);

  const bell = new Date('2026-12-18T14:30:05Z'); // 09:30:05 ET
  const dl = bellDeadline(bell);
  assert.equal(dl - bell.getTime(), 145000);
  assert.equal(bellDeadline(new Date('2026-12-18T14:32:30Z')), 0);
  assert.equal(bellDeadline(new Date('2026-12-18T14:31:00Z')) - new Date('2026-12-18T14:31:00Z').getTime(), 90000);
});

test('nextMonthlyExp picks the nearest third Friday', () => {
  assert.equal(nextMonthlyExp(new Date('2026-12-18T14:00:00Z')), '2026-12-18');
  assert.equal(nextMonthlyExp(new Date('2026-12-19T14:00:00Z')), '2027-01-15');
});

test('nextSessionDate moves to the next weekday', () => {
  assert.equal(nextSessionDate('2026-12-17'), '2026-12-18');
  assert.equal(nextSessionDate('2026-12-18'), '2026-12-21');
});

test('index futures roll eight days before expiry; other roots use expiry', () => {
  const nq = ['Z26', 'H27', 'M27'];
  assert.equal(pickFront('NQ', nq, '2026-12-09').chosen.code, 'Z26'); // 9 days to Dec 18
  assert.equal(pickFront('NQ', nq, '2026-12-10').chosen.code, 'H27'); // 8 days to Dec 18
  assert.equal(pickFront('NQ', nq, '2026-12-17').chosen.code, 'H27');

  const gc = ['X26', 'Z26', 'F27', 'G27', 'H27'];
  assert.equal(pickFront('GC', gc, '2026-12-18').chosen.code, 'F27');
});

test('rowsFromDdBands chooses March for NQ and keeps the month map', () => {
  const rows = rowsFromDdBands([{
    exchangeSymbol: 'NQ',
    tickSize: 0.25,
    closePrice: { Z26: 26095.75, H27: 26367.25, M27: 26660 },
    ri: { H27: 289.5 },
  }], '2026-12-18');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].root, 'NQ');
  assert.equal(rows[0].month, 'H27');
  assert.equal(rows[0].close, 26367.25);
  assert.equal(rows[0].rawRi, 289.5);
  assert.equal(rows[0].months.length, 3);
});

test('buildEntries emits the same fields as the desktop puller', () => {
  const rows = rowsFromDdBands([{
    exchangeSymbol: 'NQ',
    tickSize: 0.25,
    closePrice: { Z26: 26095.75, H27: 26367.25, M27: 26660 },
    ri: { H27: 289.5 },
  }], '2026-12-18');
  const dynBy = dynFrom([
    { symbol: 'QQQ', mode: 'weekly', hp: 638, close: 638.5 },
    { symbol: 'QQQ', mode: 'monthly', hp: 636, close: 636.5 },
  ]);
  const hpaBy = { QQQ: { hp: 635, mhp: 633, prevClose: 631.85, open: 637.66 } };
  const zoneBy = { QQQ: 'BEAR:608.8-635|BULL:639-660' };

  const entries = buildEntries(rows, dynBy, hpaBy, zoneBy);
  const f = entries[0].fields;
  assert.equal(entries[0].root, 'NQ');
  assert.equal(entries[0].month, 'H27');
  assert.equal(f.length, 18);
  assert.equal(f[0], 289.5);
  assert.equal(f[1], 26656.75);
  assert.equal(f[2], 26077.75);
  assert.equal(f[3], roundToTick(638 * (26367.25 / 638.5), 0.25));
  assert.equal(f[4], roundToTick(636 * (26367.25 / 636.5), 0.25));
  assert.equal(f[5], roundToTick(635 * (26367.25 / 631.85), 0.25));
  assert.equal(f[6], roundToTick(633 * (26367.25 / 631.85), 0.25));
  assert.equal(f[11], 'Z26:26095.75|H27:26367.25|M27:26660');
  assert.equal(f[12], 'H27');
  assert.equal(f[13], 635);
  assert.equal(f[14], 633);
  assert.equal(f[15], 631.85);
  assert.equal(f[16], 637.66);
  assert.equal(f[17], zoneBy.QQQ);

  const noOpen = buildEntries(rows, dynBy, { QQQ: { ...hpaBy.QQQ, open: 0 } }, zoneBy)[0].fields;
  assert.equal(noOpen.length, 16);
  const block = buildBlock(rows, dynBy, hpaBy, zoneBy);
  assert.ok(block.startsWith('NQ=289.5/26656.75/26077.75/'));
  assert.ok(block.endsWith('/H27/635/633/631.85/637.66/BEAR:608.8-635|BULL:639-660'));
});

test('buildBlock sorts roots alphabetically', () => {
  const mk = (root) => ({
    root,
    tick: 0.25,
    close: 100,
    rawRi: 1,
    month: 'H27',
    months: [{ code: 'H27', px: 100 }],
  });
  const block = buildBlock([mk('NQ'), mk('ES'), mk('GC')]);
  assert.equal(block.split(', ').map((s) => s.split('=')[0]).join(','), 'ES,GC,NQ');
});

test('decodeJwtExp reads the exp claim', () => {
  const payload = Buffer.from(JSON.stringify({ exp: 1700000000 })).toString('base64url');
  assert.equal(decodeJwtExp(`e30.${payload}.sig`), 1700000000000);
  assert.equal(decodeJwtExp('not-a-token'), 0);
});

test('rounding helpers match tick precision', () => {
  assert.equal(roundToTick(26367.29, 0.25), 26367.25);
  assert.equal(roundPrice(3876.6001, 0.1), 3876.6);
  assert.equal(roundPrice(26367.25000001, 0.25), 26367.25);
  assert.deepEqual(monthParts('H27'), { code: 'H27', month: 3, year: 2027 });
});

test('slotFor marks the three daily pull phases in New York time', () => {
  // Thu 17:35 ET: after the 17:30 publication, new data date, pre-open phase
  assert.deepEqual(slotFor(new Date('2026-12-17T22:35:00Z')), { date: '2026-12-17', phase: 'globex', rank: 1 });
  assert.equal(slotFor(new Date('2026-12-17T23:00:00Z')).phase, 'globex'); // 18:00 ET
  // Fri before the open is still the overnight phase for Thursday's data date
  assert.deepEqual(slotFor(new Date('2026-12-18T14:29:59Z')), { date: '2026-12-17', phase: 'globex', rank: 1 });
  assert.deepEqual(slotFor(new Date('2026-12-18T14:30:00Z')), { date: '2026-12-17', phase: 'open30', rank: 2 });
  assert.deepEqual(slotFor(new Date('2026-12-18T14:34:59Z')), { date: '2026-12-17', phase: 'open30', rank: 2 });
  assert.deepEqual(slotFor(new Date('2026-12-18T14:35:00Z')), { date: '2026-12-17', phase: 'open35', rank: 3 });
  assert.equal(slotFor(new Date('2026-12-18T22:34:00Z')).phase, 'open35'); // 17:34 ET
  assert.deepEqual(slotFor(new Date('2026-12-18T22:35:00Z')), { date: '2026-12-18', phase: 'globex', rank: 1 });
  // Saturday stays on Friday's data date, overnight phase
  assert.deepEqual(slotFor(new Date('2026-12-19T15:00:00Z')), { date: '2026-12-18', phase: 'globex', rank: 1 });
  // Monday 09:30 ET catches up Friday's session date to the open phase
  assert.deepEqual(slotFor(new Date('2026-12-21T14:30:00Z')), { date: '2026-12-18', phase: 'open30', rank: 2 });
});

test('needsRefresh refreshes a new date or a later phase only', () => {
  const due35 = { date: '2026-12-17', phase: 'open35', rank: 3 };
  assert.equal(needsRefresh(null, due35), true);
  assert.equal(needsRefresh({ date: '2026-12-16', phaseRank: 3 }, due35), true);
  assert.equal(needsRefresh({ date: '2026-12-17', phaseRank: 2 }, due35), true);
  assert.equal(needsRefresh({ date: '2026-12-17', phaseRank: 3 }, due35), false);
  assert.equal(needsRefresh({ date: '2026-12-17' }, due35), true);
  assert.equal(needsRefresh({ date: '2026-12-17', phaseRank: 1 }, { date: '2026-12-17', phase: 'open30', rank: 2 }), true);
});

test('slotLabel names the phases', () => {
  assert.equal(slotLabel('globex'), 'pre-open 17:35 ET');
  assert.equal(slotLabel('open30'), '09:30 ET');
  assert.equal(slotLabel('open35'), '09:35 ET');
});

test('relay pair helpers build payloads and parse owner-gated responses', () => {
  assert.equal(DEFAULT_RELAY_URL, 'https://vr.bankpipe.workers.dev');
  assert.equal(relayPairUrl(DEFAULT_RELAY_URL), 'https://vr.bankpipe.workers.dev/pair');
  assert.equal(relayPairUrl(''), '');
  assert.deepEqual(relayPairPayload(' rocket-jwt '), { token: 'rocket-jwt' });
  assert.equal(relayPairPayload(''), null);

  const ok = parsePairResponse(200, { ok: true, relayKey: 'test-relay-key', owner: 'owner@example.com' });
  assert.deepEqual(ok, {
    ok: true,
    relayKey: 'test-relay-key',
    owner: 'owner@example.com',
    unauthorized: false,
    error: '',
  });
  for (const code of [401, 403]) {
    const denied = parsePairResponse(code, { ok: false, error: 'no' });
    assert.equal(denied.ok, false);
    assert.equal(denied.unauthorized, true);
    assert.equal(denied.relayKey, '');
    assert.equal(denied.error, 'Vela relay: not authorized for this login');
  }
  assert.equal(parsePairResponse(503, {}).error, 'Vela relay: not configured');
  const malformed = parsePairResponse(200, { ok: true, relayKey: '' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.relayKey, '');
  assert.equal(malformed.error, 'Vela relay: pairing unavailable');
});

function makeEntry(root, overrides = {}) {
  const o = {
    ri: 100, ddU: 6200, ddL: 5600, hp: 5800, mhp: 6000,
    etfHp: 580, etfMhp: 600, etfPrevClose: 580, etfOpen: 0, zones: '',
    ...overrides,
  };
  const f = new Array(18).fill(0);
  f[0] = o.ri; f[1] = o.ddU; f[2] = o.ddL; f[5] = o.hp; f[6] = o.mhp;
  f[13] = o.etfHp; f[14] = o.etfMhp; f[15] = o.etfPrevClose; f[16] = o.etfOpen;
  f[17] = o.zones;
  return { root, month: 'H27', fields: f, map: '' };
}

function makeLevels(overrides = {}) {
  return entryLevels(makeEntry('ES', overrides));
}

function runSetup(price, levelOverrides = {}, ctx = {}) {
  return evaluateSymbolSetup({
    root: ctx.root || 'ES',
    price,
    levels: makeLevels(levelOverrides),
    rs: { arb: 50, res: 1, mres: 1, wres: 1, ...(ctx.rs || {}) },
    dd: ctx.dd === undefined ? 0.7 : ctx.dd,
    barRange: ctx.barRange || 0,
    eventDay: !!ctx.eventDay,
  });
}

test('entry levels and ETF zone scaling derive futures pivots and pockets', () => {
  const lv = makeLevels({ zones: 'BULL:300-310|BEAR:320-330' });
  assert.equal(lv.ri, 100);
  assert.equal(lv.mhp, 6000);
  assert.equal(lv.hp, 5800);
  assert.equal(lv.etfMhp, 600);
  assert.equal(lv.etfPrevClose, 580);
  assert.equal(lv.zones, 'BULL:300-310|BEAR:320-330');
  assert.equal(parseZoneString('BULL:300-310|BEAR:320-330|junk').length, 2);
  assert.ok(Math.abs(zoneScaleFactor(lv) - 10) < 1e-9);

  const ip = analyzeZones(lv.zones, lv, 3005);
  assert.deepEqual(ip.bull, [{ kind: 'BULL', lo: 3000, hi: 3100 }]);
  assert.deepEqual(ip.bear, [{ kind: 'BEAR', lo: 3200, hi: 3300 }]);
  assert.equal(ip.bzb.value, 3000);
  assert.equal(ip.brzt.value, 3300);
  assert.equal(ip.pocket, 'IP');
  assert.equal(ip.sandwich, false);

  const hpFallback = makeLevels({ mhp: 0, etfMhp: 0, hp: 5800, etfHp: 580, etfPrevClose: 1 });
  assert.ok(Math.abs(zoneScaleFactor(hpFallback) - 10) < 1e-9);
  const closeFallback = makeLevels({ mhp: 0, hp: 0, etfMhp: 0, etfHp: 0, etfPrevClose: 500, ddU: 1100, ddL: 900 });
  assert.ok(Math.abs(zoneScaleFactor(closeFallback) - 2) < 1e-9);

  const lp = analyzeZones('BEAR:100-110|BULL:120-130', makeLevels({ mhp: 200, etfMhp: 200 }), 1205);
  assert.equal(lp.pocket, 'LP');
  const sandwich = analyzeZones(
    'BULL:100-110|BEAR:120-130|BULL:140-150',
    makeLevels({ mhp: 200, etfMhp: 200 }),
    105,
  );
  assert.equal(sandwich.sandwich, true);
  assert.equal(sandwich.bzb.value, 100);
  assert.equal(sandwich.nextBullPivot, 140);
});

test('confluence matrix uses SP/NQ RS values, shared SP DD, scaled ARB, and Vela prices', () => {
  const liveSeries = {
    SP: [{ t: 1, HG: 10, MHP: -5, HP: 2 }, { t: 2, HG: 12, MHP: -2, HP: 4 }],
    NQ: [{ t: 2, HG: -3, MHP: 6, HP: -1 }],
    RU: [],
  };
  const lastArb = { SP: 0.01, NQ: -0.002 };
  const lastDD = { SP: 0.62 };
  const velaData = {
    symbols: {
      ES: { price: 6000.5, lastBar: { h: 6002, l: 5999 } },
      NQ: { price: 28246.5, lastBar: { h: 28250, l: 28240 } },
    },
  };
  const snap = rsSnapshot(liveSeries, lastArb, lastDD);
  assert.equal(snap.dd, 0.62);
  assert.equal(snap.SP.res, 12);
  assert.equal(snap.SP.mres, -2);
  assert.equal(snap.SP.wres, 4);
  assert.equal(snap.SP.arb, 0.01 * ARB_MULT.SP);
  assert.equal(snap.NQ.arb, -0.002 * ARB_MULT.NQ);
  assert.equal(snap.NQ.res, -3);

  const prices = velaPrices(velaData);
  assert.equal(prices.ES, 6000.5);
  assert.equal(prices.NQ, 28246.5);
  assert.equal(prices.ranges.ES, 3);
  assert.equal(prices.ranges.NQ, 10);
  assert.equal(velaPrices({ symbols: { ES: { error: 'x' } } }).ES, null);

  const matrix = confluenceMatrix({ liveSeries, lastArb, lastDD, velaData });
  assert.equal(matrix.dd, 0.62);
  const sp = matrix.rows.find((r) => r.key === 'SP');
  const nq = matrix.rows.find((r) => r.key === 'NQ');
  assert.equal(sp.price, 6000.5);
  assert.equal(sp.res, 12);
  assert.equal(sp.arb, 0.01 * ARB_MULT.SP);
  assert.equal(nq.price, 28246.5);
  assert.equal(nq.mres, 6);
  assert.equal(nq.res, -3);

  assert.equal(directionOf(12), 'up');
  assert.equal(directionOf(-2), 'down');
  assert.equal(directionOf(0), 'flat');
  assert.equal(directionOf(null), 'flat');
  assert.equal(signedDisplay(12.5), '+12.50');
  assert.equal(signedDisplay(-2), '-2.00');
  assert.equal(signedDisplay(null), '—');
  assert.equal(valueWithArrow(12.5), '▲ +12.50');
  assert.equal(valueWithArrow(-2), '▼ -2.00');
  assert.equal(valueWithArrow(null), '—');
});

test('market banner verdict covers long, short, mixed, event day, and missing pull levels', () => {
  const lv = makeLevels({ mhp: 6000 });
  const rsSp = { res: 5, mres: 2, wres: 1 };
  const rsNq = { res: 4, mres: 3, wres: 1 };
  const long = marketBanner({ dd: 0.7, priceEs: 6005, levelsEs: lv, rsSp, rsNq, hasPull: true });
  assert.equal(long.verdict, 'Long bias · 5/5 confluence');
  assert.equal(long.size, 'Big');
  assert.equal(long.tone, 'long');

  const four = marketBanner({
    dd: 0.7, priceEs: 6005, levelsEs: lv, rsSp,
    rsNq: { res: -1, mres: 3, wres: 1 }, hasPull: true,
  });
  assert.equal(four.verdict, 'Long bias · 4/5 confluence');
  assert.equal(four.size, 'Medium');

  const mixed = marketBanner({
    dd: 0.7, priceEs: 6005, levelsEs: lv,
    rsSp: { res: 1, mres: -1, wres: 1 },
    rsNq: { res: 1, mres: -1, wres: 1 }, hasPull: true,
  });
  assert.equal(mixed.verdict, 'Mixed · wait for level');

  const shortOnly = marketBanner({
    dd: 0.3, priceEs: 6005, levelsEs: lv,
    rsSp: { res: 1, mres: 1, wres: 1 },
    rsNq: { res: 1, mres: -1, wres: 1 }, hasPull: true,
  });
  assert.equal(shortOnly.verdict, 'Short only with full confluence');

  const shortFull = marketBanner({
    dd: 0.3, priceEs: 5995, levelsEs: lv,
    rsSp: { res: -1, mres: -2, wres: -1 },
    rsNq: { res: -1, mres: -3, wres: -1 }, hasPull: true,
  });
  assert.equal(shortFull.verdict, 'Short bias · 5/5 confluence');

  const none = marketBanner({ dd: null, priceEs: null, levelsEs: null, rsSp: null, rsNq: null, hasPull: false });
  assert.equal(none.verdict, 'No data / pull levels needed');

  const event = marketBanner({ dd: 0.7, priceEs: 6005, levelsEs: lv, rsSp, rsNq, eventDay: true, hasPull: true });
  assert.equal(event.verdict, 'Event day · stand aside or tiny size');
  assert.equal(event.size, 'Small / Sit out');
  assert.equal(event.tone, 'event');

  const noPull = marketBanner({ dd: 0.7, priceEs: null, levelsEs: null, rsSp, rsNq, hasPull: false });
  assert.equal(noPull.verdict, 'Long bias · 4/5 confluence');
  assert.equal(noPull.note, 'Pull levels needed');
});

test('MHP bounce, break watch, HP bounce, and DD band setups classify with stop/target guidance', () => {
  const bounce = runSetup(6005, {}, { barRange: 20, rs: { arb: 50 } });
  assert.equal(bounce.name, 'MHP Bounce · Long');
  assert.equal(bounce.direction, 'long');
  assert.equal(bounce.size, 'Big');
  assert.equal(bounce.entry.name, 'MHP');
  assert.equal(bounce.entry.price, 6000);
  assert.equal(bounce.entry.distance, 5);
  assert.equal(bounce.stop.distance, 100);
  assert.equal(bounce.stop.value, 5900);
  assert.equal(bounce.target.value, 6200);
  assert.equal(bounce.confluence.score, 5);
  assert.equal(compactSetupBadge(bounce), 'MHP BOUNCE · LONG · BIG');

  const smaller = runSetup(6005, {}, { dd: 0.3 });
  assert.equal(smaller.name, 'MHP Bounce · Long');
  assert.equal(smaller.size, 'Small');

  const stopByArb = runSetup(6005, {}, { barRange: 20, rs: { arb: 250 } });
  assert.equal(stopByArb.stop.distance, 250);
  assert.equal(stopByArb.stop.value, 5750);

  const shortBounce = runSetup(5995, { hp: 6100 }, { dd: 0.3, rs: { mres: -2, wres: -1 } });
  assert.equal(shortBounce.name, 'MHP Bounce · Short');
  assert.equal(shortBounce.direction, 'short');
  assert.equal(shortBounce.size, 'Medium');
  assert.equal(shortBounce.stop.value, 6100);
  assert.equal(shortBounce.target.value, 5600);
  assert.equal(compactSetupBadge(shortBounce), 'MHP BOUNCE · SHORT · MEDIUM');

  const shortWatch = runSetup(5995, { hp: 6100 }, { dd: 0.3, rs: { mres: -2, wres: 1 } });
  assert.equal(shortWatch.name, 'MHP Break watch');
  assert.equal(shortWatch.direction, 'none');
  assert.equal(compactSetupBadge(shortWatch), 'MHP BREAK · WATCH');

  const breakUp = runSetup(6005, {}, { dd: 0.7, rs: { mres: -1, wres: 1 } });
  assert.equal(breakUp.name, 'MHP Break watch');
  assert.match(breakUp.stat, /Break above ~9% rare/);

  const hpBounce = runSetup(5805, {}, { dd: 0.7, rs: { mres: -1, wres: 2 } });
  assert.equal(hpBounce.name, 'HP Bounce · Long');
  assert.equal(hpBounce.size, 'Big');
  assert.match(hpBounce.stat, /82\.5%/);
  assert.equal(compactSetupBadge(hpBounce), 'HP BOUNCE · LONG · BIG');

  const hpBreak = runSetup(5795, {}, { dd: 0.3, rs: { mres: -1, wres: -1 } });
  assert.equal(hpBreak.name, 'HP Break watch');
  assert.notEqual(hpBreak.direction, 'short');
  assert.equal(compactSetupBadge(hpBreak), 'HP BREAK · WATCH');

  const lower = runSetup(5605, {}, { dd: 0.7 });
  assert.equal(lower.name, 'Lower DD Band · Long');
  assert.equal(lower.size, 'Big');
  assert.equal(lower.target.value, 5800);
  const lowerWeak = runSetup(5605, {}, { dd: 0.3, rs: { mres: -1, wres: -1 } });
  assert.equal(lowerWeak.name, 'Lower DD Band · Long');
  assert.equal(lowerWeak.size, 'Small');
  assert.match(lowerWeak.note, /all-three-bearish/);

  const scalp = runSetup(6205, {}, { dd: 0.7 });
  assert.equal(scalp.name, 'Upper DD Band · Scalp only');
  assert.equal(scalp.direction, 'none');
  assert.match(scalp.note, /do not hold/);

  const upperShort = runSetup(6205, { mhp: 6300, hp: 6250 }, { dd: 0.3, rs: { mres: -1, wres: -1 } });
  assert.equal(upperShort.name, 'Upper DD Band · Short');
  assert.equal(upperShort.direction, 'short');
  assert.equal(upperShort.size, 'Medium');
});

test('zone setups classify BZB, sandwich, BrZT, proximity, missing data, and event day', () => {
  const bzb = runSetup(5905, { zones: 'BULL:590-592|BEAR:580-582' }, { dd: 0.7 });
  assert.equal(bzb.name, 'LP Long · BZB');
  assert.equal(bzb.direction, 'long');
  assert.equal(bzb.size, 'Big');
  assert.match(bzb.note, /Liquidity pocket/);
  assert.equal(compactSetupBadge(bzb), 'LP LONG · BZB · BIG');

  const sandwich = runSetup(6005, {
    mhp: 6500, hp: 6400, ddU: 6600, ddL: 5700, etfMhp: 650,
    zones: 'BULL:580-582|BEAR:590-592|BULL:600-602',
  }, { dd: 0.7 });
  assert.equal(sandwich.name, 'Sandwich · LP Long (BZB)');
  assert.match(sandwich.note, /bear zone between two bull zones/i);
  assert.equal(sandwich.size, 'Big');

  const bearLong = runSetup(5918, {
    mhp: 6500, hp: 6400, ddU: 6600, ddL: 5700, etfMhp: 650,
    zones: 'BULL:570-572|BEAR:590-592',
  }, { dd: 0.7 });
  assert.equal(bearLong.name, 'BrZT Long · Liquidity pocket');
  assert.equal(bearLong.direction, 'long');
  assert.match(bearLong.note, /do not short/i);

  const bearShort = runSetup(5918, {
    mhp: 6500, hp: 6400, ddU: 6600, ddL: 5700, etfMhp: 650,
    zones: 'BULL:570-572|BEAR:590-592',
  }, { dd: 0.3, rs: { mres: -1, wres: -1 } });
  assert.equal(bearShort.name, 'BrZT Short');
  assert.equal(bearShort.direction, 'short');
  assert.equal(compactSetupBadge(bearShort), 'BRZT · SHORT · MEDIUM');

  const bearAside = runSetup(5918, {
    mhp: 6500, hp: 6400, ddU: 6600, ddL: 5700, etfMhp: 650,
    zones: 'BULL:570-572|BEAR:590-592',
  }, { dd: 0.3, rs: { mres: -1, wres: 1 } });
  assert.equal(bearAside.name, 'BrZT · Stand aside');
  assert.equal(bearAside.direction, 'none');
  assert.equal(compactSetupBadge(bearAside), 'STAND ASIDE');

  const far = runSetup(6015.1, {}, {});
  assert.equal(far.name, 'No setup at price');
  assert.equal(far.active, false);
  assert.equal(compactSetupBadge(far), 'STAND ASIDE');
  const edge = runSetup(6015, {}, {});
  assert.equal(edge.name, 'MHP Bounce · Long');
  const smallRi = runSetup(6000.6, { ri: 1 }, {});
  assert.equal(smallRi.name, 'No setup at price');
  const smallRiEdge = runSetup(6000.4, { ri: 1 }, {});
  assert.equal(smallRiEdge.name, 'MHP Bounce · Long');

  const noPull = evaluateSymbolSetup({ root: 'ES', price: 6000, levels: null, rs: { mres: 1 }, dd: 0.7 });
  assert.equal(noPull.needsPull, true);
  assert.equal(noPull.name, 'Pull levels needed');
  assert.equal(compactSetupBadge(noPull), 'PULL LEVELS NEEDED');
  const noPrice = evaluateSymbolSetup({ root: 'ES', price: null, levels: makeLevels(), rs: { mres: 1 }, dd: 0.7 });
  assert.equal(noPrice.name, 'No setup at price');
  assert.equal(compactSetupBadge(noPrice), 'STAND ASIDE');

  const event = runSetup(6005, {}, { eventDay: true });
  assert.equal(event.name, 'MHP Bounce · Long');
  assert.equal(event.size, 'Small');
  assert.match(event.note, /Event day/);
  assert.equal(compactSetupBadge(event, true), 'EVENT · STAND ASIDE');
});

test('setup board evaluates ES and NQ separately and selects the compact badge', () => {
  const entries = [
    makeEntry('ES', { mhp: 6000, hp: 5800, ddU: 6200, ddL: 5600 }),
    makeEntry('NQ', { mhp: 28300, hp: 28200, ddU: 28600, ddL: 28000 }),
  ];
  const liveSeries = {
    SP: [{ t: 1, HG: 5, MHP: 1, HP: 1 }],
    NQ: [{ t: 1, HG: 4, MHP: 2, HP: 1 }],
    RU: [],
  };
  const lastArb = { SP: 0.01, NQ: 0.001 };
  const lastDD = { SP: 0.7 };
  const velaData = {
    symbols: {
      ES: { price: 6005, lastBar: { h: 6010, l: 6000 } },
      NQ: { price: 28305, lastBar: { h: 28310, l: 28300 } },
    },
  };
  const board = evaluateSetupBoard({ cacheEntries: entries, liveSeries, lastArb, lastDD, velaData });
  assert.equal(board.hasPull, true);
  assert.equal(board.es.name, 'MHP Bounce · Long');
  assert.equal(board.nq.name, 'MHP Bounce · Long');
  assert.equal(board.badge, 'MHP BOUNCE · LONG · BIG');
  assert.equal(board.matrix.rows[0].price, 6005);
  assert.equal(board.matrix.rows[1].price, 28305);

  const oneSide = evaluateSetupBoard({
    cacheEntries: entries,
    liveSeries,
    lastArb,
    lastDD,
    velaData: {
      symbols: {
        ES: { price: 6015.1, lastBar: { h: 6020, l: 6010 } },
        NQ: { price: 28305, lastBar: { h: 28310, l: 28300 } },
      },
    },
  });
  assert.equal(oneSide.es.name, 'No setup at price');
  assert.equal(oneSide.nq.name, 'MHP Bounce · Long');
  assert.equal(oneSide.badge, 'MHP BOUNCE · LONG · BIG');

  const noPull = evaluateSetupBoard({ cacheEntries: [], liveSeries, lastArb, lastDD, velaData });
  assert.equal(noPull.hasPull, false);
  assert.equal(noPull.badge, 'PULL LEVELS NEEDED');
  assert.equal(noPull.es.name, 'Pull levels needed');
  assert.match(noPull.banner.verdict, /Long bias/);
  assert.equal(noPull.banner.note, 'Pull levels needed');
  assert.equal(noPull.matrix.rows[0].price, 6005);

  const event = evaluateSetupBoard({ cacheEntries: entries, liveSeries, lastArb, lastDD, velaData, eventDay: true });
  assert.equal(event.badge, 'EVENT · STAND ASIDE');
  assert.equal(event.banner.verdict, 'Event day · stand aside or tiny size');
});

test('relay helpers normalize the URL, quote labels, ages and stale state', () => {
  assert.equal(relayBaseUrl(' https://relay.example/// '), 'https://relay.example');
  assert.equal(relayBaseUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(relayBaseUrl('ftp://relay.example'), '');
  assert.equal(relayBaseUrl('not a url'), '');
  assert.equal(relayBaseUrl(''), '');

  assert.equal(relayQuoteText('NQ', { symbol: 'NQ1!', price: 28246.5 }), 'NQ 28246.50');
  assert.equal(relayQuoteText('ES', { symbol: 'ES1!', error: 'Vela data API returned HTTP 500' }), 'ES err');
  assert.equal(relayQuoteText('NQ', undefined), 'NQ —');

  assert.equal(relayAgeText(0), 'now');
  assert.equal(relayAgeText(2500), '3s ago');
  assert.equal(relayAgeText(125000), '2m ago');
  assert.equal(relayAgeText(7200000), '2h ago');

  assert.equal(isRelayStale(30000), false);
  assert.equal(isRelayStale(120000), false);
  assert.equal(isRelayStale(120001), true);
  assert.equal(isRelayStale(undefined), true);
});
