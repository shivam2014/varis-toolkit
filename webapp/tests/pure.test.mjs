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
