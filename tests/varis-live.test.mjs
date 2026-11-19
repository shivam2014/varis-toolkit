import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC_URL = new URL('../userscript/varis-live.user.js', import.meta.url);
const source = readFileSync(SRC_URL, 'utf8');

function loadCore() {
  const sandbox = {
    __VARIS_LIVE_CORE_ONLY__: true,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'varis-live.user.js' });
  assert.ok(sandbox.VarisLiveCore, 'core exported behind the test flag');
  return sandbox.VarisLiveCore;
}

const core = loadCore();

// Objects built inside the vm have a different prototype; compare their plain
// JSON shape rather than their realm identity.
const plain = (v) => JSON.parse(JSON.stringify(v));

// ── metadata and safety ─────────────────────────────────────────────────────

test('metadata targets both sides of the handoff', () => {
  assert.match(source, /==UserScript==/);
  assert.match(source, /@match\s+https:\/\/rocket\.place\/\*/);
  assert.match(source, /@match\s+https:\/\/www\.tradingview\.com\/\*/);
  assert.match(source, /@grant\s+GM_setValue/);
  assert.match(source, /@grant\s+GM_getValue/);
});

test('the userscript reads localStorage.token exactly once (rocket.place capture)', () => {
  const reads = source.match(/localStorage\.getItem\(\s*['"]token['"]\s*\)/g) || [];
  assert.equal(reads.length, 1);
});

test('the token is never passed to console', () => {
  const lines = source.split('\n');
  for (const line of lines) {
    if (/console\.(log|info|debug|warn|error)/.test(line)) {
      assert.doesNotMatch(line, /token/i, `console line may not mention token: ${line}`);
    }
  }
});

test('only the two Rocket Scooter endpoints are hard-coded', () => {
  assert.match(source, /wss:\/\/rocketscooter\.com\/resilience/);
  assert.match(source, /https:\/\/rocketscooter\.com\/platform\/api\/v1/);
  const insecure = source.match(/http:\/\//g) || [];
  assert.equal(insecure.length, 0);
});

// ── symbol and ETF mapping ──────────────────────────────────────────────────

test('rootFromSymbol unwraps exchanges and contract codes', () => {
  assert.equal(core.rootFromSymbol('CME_MINI_DL:NQ1!'), 'NQ');
  assert.equal(core.rootFromSymbol('CME_MINI:ES1!'), 'ES');
  assert.equal(core.rootFromSymbol('CME_MINI:NQZ2026'), 'NQ');
  assert.equal(core.rootFromSymbol('CME_MINI:ESZ26'), 'ES');
  assert.equal(core.rootFromSymbol('CME_MINI_DL:MNQ1!'), 'MNQ');
  assert.equal(core.rootFromSymbol('CME_MINI:M2K1!'), 'M2K');
  assert.equal(core.rootFromSymbol('NASDAQ:QQQ'), 'QQQ');
  assert.equal(core.rootFromSymbol('AMEX:IWM'), 'IWM');
  assert.equal(core.rootFromSymbol('BATS:SPY'), 'SPY');
  assert.equal(core.rootFromSymbol(' cme_mini:nq1! '), 'NQ');
  assert.equal(core.rootFromSymbol(''), null);
  assert.equal(core.rootFromSymbol(null), null);
});

test('etfForRoot maps the index roots used by the panel', () => {
  assert.equal(core.etfForRoot('ES'), 'SPY');
  assert.equal(core.etfForRoot('NQ'), 'QQQ');
  assert.equal(core.etfForRoot('RTY'), 'IWM');
  assert.equal(core.etfForRoot('MES'), 'SPY');
  assert.equal(core.etfForRoot('MNQ'), 'QQQ');
  assert.equal(core.etfForRoot('SPY'), null);
  assert.equal(core.etfForRoot('NOPE'), null);
});

// ── nearest monthly expiry ──────────────────────────────────────────────────

test('thirdFriday returns the calendar third Friday', () => {
  assert.equal(core.thirdFriday(2026, 10), '2026-11-20');
  assert.equal(core.thirdFriday(2027, 0), '2027-01-15');
  assert.equal(core.thirdFriday(2028, 2), '2028-03-17');
  assert.equal(core.thirdFriday(2026, 11), '2026-12-18');
});

test('nearestMonthlyExpiry keeps this month while it is still ahead', () => {
  assert.equal(core.nearestMonthlyExpiry('2026-11-13'), '2026-11-20');
  assert.equal(core.nearestMonthlyExpiry('2026-11-20'), '2026-11-20');
  assert.equal(core.nearestMonthlyExpiry('2026-11-21'), '2026-12-18');
  assert.equal(core.nearestMonthlyExpiry('2026-12-18'), '2026-12-18');
  assert.equal(core.nearestMonthlyExpiry('2026-12-19'), '2027-01-15');
  assert.equal(core.nearestMonthlyExpiry('2027-01-01'), '2027-01-15');
});

test('nearestMonthlyExpiry rejects a malformed date', () => {
  assert.throws(() => core.nearestMonthlyExpiry('20-11-2026'), /date/i);
});

// ── ARB ─────────────────────────────────────────────────────────────────────

test('arbSpeed implements the platform formula', () => {
  const mcap = 70176920365468;
  const imcap = 70350718563288;
  const px = 6812.25;
  const expected = (imcap - mcap) / (mcap / px);
  assert.ok(Math.abs(core.arbSpeed(mcap, imcap, px) - expected) < 1e-9);
  const qqq = core.arbSpeed(4234766000000, 4234766000000, 24512.5);
  assert.equal(qqq, 0);
});

test('arbSpeed leaves blanks rather than guessing', () => {
  assert.equal(core.arbSpeed(0, 1, 100), null);
  assert.equal(core.arbSpeed(1, 0, 100), null);
  assert.equal(core.arbSpeed(1, 2, 0), null);
  assert.equal(core.arbSpeed(null, 2, 100), null);
  assert.equal(core.arbSpeed(1, 2, NaN), null);
  assert.equal(core.arbSpeed('x', 2, 100), null);
});

// ── pockets ─────────────────────────────────────────────────────────────────

const liquidityWalls = [
  { strike: '100.00', call: 0, put: 500 },
  { strike: '105.00', call: 400, put: 0 },
];
const illiquidityWalls = [
  { strike: '100.00', call: 500, put: 0 },
  { strike: '105.00', call: 0, put: 400 },
];

test('findPocket finds the liquidity case', () => {
  assert.deepEqual(plain(core.findPocket(102, liquidityWalls)), { type: 'liquidity', lo: 100, hi: 105 });
});

test('findPocket finds the illiquidity case', () => {
  assert.deepEqual(plain(core.findPocket(102, illiquidityWalls)), { type: 'illiquidity', lo: 100, hi: 105 });
});

test('findPocket refuses same-side walls and out-of-range prices', () => {
  const calls = [
    { strike: 100, call: 500, put: 0 },
    { strike: 105, call: 400, put: 0 },
  ];
  const puts = [
    { strike: 100, call: 0, put: 500 },
    { strike: 105, call: 0, put: 400 },
  ];
  assert.equal(core.findPocket(102, calls), null);
  assert.equal(core.findPocket(102, puts), null);
  assert.equal(core.findPocket(99, liquidityWalls), null);
  assert.equal(core.findPocket(106, liquidityWalls), null);
  assert.equal(core.findPocket(102, []), null);
  assert.equal(core.findPocket(102, null), null);
  assert.equal(core.findPocket(0, liquidityWalls), null);
});

test('findPocket sorts numerically and ignores empty walls', () => {
  const walls = [
    { strike: '110.00', call: 0, put: 0 },
    { strike: '105.00', call: 400, put: 0 },
    { strike: '100.00', call: 0, put: 500 },
  ];
  assert.deepEqual(plain(core.findPocket(102, walls)), { type: 'liquidity', lo: 100, hi: 105 });
});

test('pocketStats reports type, range and both percentage targets', () => {
  const s = core.pocketStats(102, liquidityWalls, 1);
  assert.equal(s.type, 'L');
  assert.equal(s.lo, 100);
  assert.equal(s.hi, 105);
  assert.ok(Math.abs(s.up - (100 * (105 - 102)) / 102) < 1e-9);
  assert.ok(Math.abs(s.down - (100 * (102 - 100)) / 100) < 1e-9);
});

test('pocketStats scales the walls for an index price', () => {
  const s = core.pocketStats(204, liquidityWalls, 2);
  assert.equal(s.type, 'L');
  assert.equal(s.lo, 200);
  assert.equal(s.hi, 210);
  assert.ok(Math.abs(s.up - (100 * (210 - 204)) / 204) < 1e-9);
  assert.ok(Math.abs(s.down - (100 * (204 - 200)) / 200) < 1e-9);
});

test('pocketStats labels illiquidity as I and returns null when there is no pocket', () => {
  assert.equal(core.pocketStats(102, illiquidityWalls, 1).type, 'I');
  assert.equal(core.pocketStats(99, liquidityWalls, 1), null);
});

// ── socket message classifier ───────────────────────────────────────────────

test('classifyMessage distinguishes ping, rows, live, alerts and auth', () => {
  assert.equal(core.classifyMessage('"ping"').kind, 'ping');
  assert.equal(core.classifyMessage('ping').kind, 'ping');

  const rows = core.classifyMessage(JSON.stringify([
    { val: { srhg: 1 }, time: '09:30' },
    { val: { srhg: 2 }, time: '09:31' },
  ]));
  assert.equal(rows.kind, 'rows');
  assert.equal(rows.value.srhg, 2);

  const live = core.classifyMessage(JSON.stringify({ srhg: -37.47, smcap: 1, state: 'OPEN' }));
  assert.equal(live.kind, 'live');
  assert.equal(live.value.srhg, -37.47);

  const alerts = core.classifyMessage(JSON.stringify({ alerts: { SPY: 'red:D' }, announcement: {} }));
  assert.equal(alerts.kind, 'alerts');
  assert.equal(alerts.value.alerts.SPY, 'red:D');

  assert.equal(core.classifyMessage('{"auth-failed":"bad"}').kind, 'auth');
  assert.equal(core.classifyMessage('"auth-failed"').kind, 'auth');
  assert.equal(core.classifyMessage('auth-failed').kind, 'auth');
  assert.equal(core.classifyMessage('{"eventsLog":[]}').kind, 'other');
  assert.equal(core.classifyMessage('not json').kind, 'other');
  assert.equal(core.classifyMessage('[]').kind, 'other');
});

// ── chart panes ─────────────────────────────────────────────────────────────

test('parseVarisBlock reads the exact futures-scaled hp/mhp fields', () => {
  const block = 'NQ=291.75/30048/29464.5/28270.5/28270.5/28370.5/28375.25/0/0/0/0, '
    + 'ES=41.25/7450/7370/7350.5/7350.5/7360.5/7358.5/0/0/0/0, '
    + 'RTY=0/0/0/0/0/0/0/0/0/0/0';
  const parsed = core.parseVarisBlock(block);
  assert.deepEqual(plain(parsed.NQ), { hp: 28370.5, mhp: 28375.25 });
  assert.deepEqual(plain(parsed.ES), { hp: 7360.5, mhp: 7358.5 });
  assert.equal(parsed.RTY, undefined);
  assert.equal(Object.keys(core.parseVarisBlock('')).length, 0);
  assert.equal(Object.keys(core.parseVarisBlock(null)).length, 0);
});

test('buildSnapshot prefers the VARIS block over pane scaling', () => {
  const s = core.buildSnapshot({
    res,
    panes: [],
    hpa: {},
    varis: { ES: { hp: 7400, mhp: 7390 }, NQ: { hp: 28000, mhp: 28100 } },
    now,
    token: true,
    ws: 'open',
  });
  assert.equal(s.resRows[0].hpPrice, 7400);
  assert.equal(s.resRows[0].mhpPrice, 7390);
  assert.equal(s.resRows[1].hpPrice, 28000);
  assert.equal(s.resRows[1].mhpPrice, 28100);
  assert.equal(s.resRows[2].hpPrice, null);
});

test('sessionDate rolls to the prior weekday before the 17:30 publication', () => {
  assert.equal(core.sessionDate(new Date('2026-11-19T21:23:00Z')), '2026-11-18');
  assert.equal(core.sessionDate(new Date('2026-11-19T22:40:00Z')), '2026-11-19');
  assert.equal(core.sessionDate(new Date('2026-11-23T14:00:00Z')), '2026-11-20');
});

test('parseRisk keeps the front-month close for the index roots', () => {
  const dd = [
    { exchangeSymbol: 'ES', closePrice: { Z26: 7340.25, H27: 7417.75 } },
    { symbol: 'NQ', closePrice: { Z26: 26500, H27: 26700 } },
    { exchangeSymbol: 'GC', closePrice: { Z26: 4000 } },
    { exchangeSymbol: 'RTY', closePrice: { Z26: 2700 } },
  ];
  const parsed = core.parseRisk(dd);
  assert.deepEqual(plain(parsed), {
    ES: { close: 7340.25, month: 'Z26' },
    NQ: { close: 26500, month: 'Z26' },
    RTY: { close: 2700, month: 'Z26' },
  });
  assert.equal(Object.keys(core.parseRisk(null)).length, 0);
});

test('buildSnapshot uses /ddbands close when the block has zeroes and no pane exists', () => {
  const s = core.buildSnapshot({
    res,
    panes: [],
    hpa,
    risk: { ES: { close: 7340.25 }, NQ: { close: 26500 }, RTY: { close: 2700 } },
    now,
    token: true,
    ws: 'open',
  });
  const esHp = 640 * (7340.25 / 630);
  const esMhp = 645 * (7340.25 / 630);
  const nqHp = 512 * (26500 / 500);
  const nqMhp = 520 * (26500 / 500);
  const rtyHp = 240 * (2700 / 235);
  assert.ok(Math.abs(s.resRows[0].hpPrice - esHp) < 1e-9);
  assert.ok(Math.abs(s.resRows[0].mhpPrice - esMhp) < 1e-9);
  assert.ok(Math.abs(s.resRows[1].hpPrice - nqHp) < 1e-9);
  assert.ok(Math.abs(s.resRows[1].mhpPrice - nqMhp) < 1e-9);
  assert.ok(Math.abs(s.resRows[2].hpPrice - rtyHp) < 1e-9);
});

test('pickPanePrice matches an exact root and skips blanks', () => {
  const panes = [
    { root: 'MES', price: 6799, delay: 0 },
    { root: 'ES', price: 0, delay: 0 },
    { root: 'ES', price: 6812.25, delay: 0 },
    { root: 'NQ', price: 24512.5, delay: 10 },
  ];
  assert.equal(core.pickPanePrice(panes, 'ES'), 6812.25);
  assert.equal(core.pickPanePrice(panes, 'NQ'), 24512.5);
  assert.equal(core.pickPanePrice(panes, 'RTY'), null);
  assert.equal(core.pickPanePrice(null, 'ES'), null);
});

test('pickPanePrice falls back to a micro alias when the full-size pane is absent', () => {
  assert.equal(core.pickPanePrice([{ root: 'MNQ', alias: 'NQ', price: 24512.5 }], 'NQ'), 24512.5);
  assert.equal(core.pickPanePrice([{ root: 'MES', alias: 'ES', price: 6812.25 }], 'ES'), 6812.25);
  assert.equal(core.pickPanePrice([{ root: 'MNQ', alias: 'NQ', price: 0 }], 'NQ'), null);
});

test('isDelayedSymbol detects the _DL exchange prefix', () => {
  assert.equal(core.isDelayedSymbol('CME_MINI_DL:NQ1!'), true);
  assert.equal(core.isDelayedSymbol('CME_MINI:NQ1!'), false);
  assert.equal(core.isDelayedSymbol('NASDAQ:AAPL'), false);
  assert.equal(core.isDelayedSymbol(''), false);
});

test('tvDelay surfaces the first non-zero chart delay', () => {
  assert.equal(core.tvDelay([{ delay: 0 }, { delay: 10 }]), 10);
  assert.equal(core.tvDelay([{ delay: null }, { delay: 0 }]), null);
  assert.equal(core.tvDelay([{ delay: '15' }]), 15);
  assert.equal(core.tvDelay([{ delay: '15 min' }]), '15 min');
  assert.equal(core.tvDelay([{ delay: true }]), true);
  assert.equal(core.tvDelay([]), null);
});

// ── time helpers ────────────────────────────────────────────────────────────

test('etParts reads America/New_York across DST', () => {
  assert.deepEqual(
    plain(core.etParts(new Date('2026-11-19T16:47:05Z'))),
    { ymd: '2026-11-19', mins: 707, hhmmss: '11:47:05' },
  );
  assert.deepEqual(
    plain(core.etParts(new Date('2026-07-15T13:30:00Z'))),
    { ymd: '2026-07-15', mins: 570, hhmmss: '09:30:00' },
  );
});

test('hpaAllowed skips the 08:00-09:30 ET platform blackout', () => {
  assert.equal(core.hpaAllowed(479), true);
  assert.equal(core.hpaAllowed(480), false);
  assert.equal(core.hpaAllowed(569), false);
  assert.equal(core.hpaAllowed(570), true);
});

// ── snapshot and rendering ──────────────────────────────────────────────────

const res = {
  srhg: -37.47, srmhp: -55.31, shp: -62.46, sdd: 0.57,
  nrhg: -20.06, nrmhp: -63.35, nhp: -60.32,
  ruhg: -37.27,
  smcap: 70176920365468, simcap: 70350718563288,
  nmcap: 4234766000000, nimcap: 4239766000000,
};

const hpaWalls = {
  SPY: [
    { strike: '635.00', call: 0, put: 500 },
    { strike: '645.00', call: 400, put: 0 },
  ],
  QQQ: [
    { strike: '505.00', call: 500, put: 0 },
    { strike: '520.00', call: 0, put: 400 },
  ],
  IWM: [
    { strike: '235.00', call: 0, put: 500 },
    { strike: '245.00', call: 400, put: 0 },
  ],
};

const hpa = {
  SPY: { Price: 640, PrevDayClose: 630, man_HP: 640, man_MHP: 645, man_HP_walls: hpaWalls.SPY },
  QQQ: { Price: 512, PrevDayClose: 500, man_HP: 512, man_MHP: 520, man_HP_walls: hpaWalls.QQQ },
  IWM: { Price: 240, PrevDayClose: 235, man_HP: 240, man_MHP: 245, man_HP_walls: hpaWalls.IWM },
};

const now = Date.parse('2026-11-19T16:47:05Z');

function snapshot(overrides = {}) {
  return core.buildSnapshot({
    res,
    panes: [
      { root: 'ES', price: 6812.25, delay: 0 },
      { root: 'NQ', price: 24512.5, delay: 10 },
    ],
    hpa,
    now,
    lastResAt: now - 2000,
    hpaAt: now - 34000,
    token: true,
    ws: 'open',
    ...overrides,
  });
}

test('buildSnapshot maps the three resilience rows exactly', () => {
  const s = snapshot();
  const rows = plain(s.resRows);
  assert.deepEqual(rows.map((r) => r.label), ['ES', 'NQ', 'RTY']);
  assert.deepEqual(rows.map((r) => r.etf), ['SPY', 'QQQ', 'IWM']);
  assert.equal(rows[0].dd, 0.57);
  assert.equal(rows[0].hg, -37.47);
  assert.equal(rows[0].mhp, -55.31);
  assert.ok(Math.abs(rows[0].hpPrice - 6812.25) < 1e-6);
  assert.ok(Math.abs(rows[0].mhpPrice - 6865.470703125) < 1e-6);
  assert.equal(rows[1].dd, null);
  assert.ok(Math.abs(rows[1].hpPrice - 24512.5) < 1e-6);
  assert.ok(Math.abs(rows[1].mhpPrice - 24895.5078125) < 1e-6);
  assert.equal(rows[2].hg, -37.27);
  assert.equal(rows[2].hpPrice, null);
  assert.equal(rows[2].mhpPrice, null);
});

test('buildSnapshot fills ARB only where the pane and caps exist', () => {
  const s = snapshot();
  assert.equal(s.arbRows.length, 2);
  assert.equal(s.arbRows[0].label, 'ES');
  assert.equal(s.arbRows[0].price, 6812.25);
  assert.ok(Math.abs(s.arbRows[0].speed - core.arbSpeed(res.smcap, res.simcap, 6812.25)) < 1e-9);
  assert.equal(s.arbRows[1].label, 'NQ');
  assert.equal(s.arbRows[1].price, 24512.5);

  const blank = snapshot({ panes: [{ root: 'NQ', price: 24512.5, delay: 0 }] });
  assert.equal(blank.arbRows[0].price, null);
  assert.equal(blank.arbRows[0].speed, null);
  assert.ok(Number.isFinite(blank.arbRows[1].speed));
});

test('buildSnapshot builds ETF pockets then scaled index pockets', () => {
  const s = snapshot();
  assert.deepEqual(plain(s.pocketRows.map((r) => r.label)), ['SPY', 'QQQ', 'IWM', 'ES', 'NQ']);
  assert.equal(s.pocketRows[0].type, 'L');
  assert.equal(s.pocketRows[1].type, 'I');
  const es = s.pocketRows[3];
  const factor = 6812.25 / 640;
  assert.equal(es.type, 'L');
  assert.ok(Math.abs(es.lo - 635 * factor) < 1e-9);
  assert.ok(Math.abs(es.hi - 645 * factor) < 1e-9);
});

test('buildSnapshot omits index pockets when the pane is missing', () => {
  const s = snapshot({ panes: [] });
  assert.deepEqual(plain(s.pocketRows.map((r) => r.label)), ['SPY', 'QQQ', 'IWM']);
});

test('buildSnapshot separates loaded walls from a pocket-free book', () => {
  const noPocket = snapshot({
    hpa: {
      SPY: {
        Price: 640,
        man_HP_walls: [
          { strike: '635.00', call: 500, put: 0 },
          { strike: '645.00', call: 400, put: 0 },
        ],
      },
    },
  });
  assert.equal(noPocket.hpaReady, true);
  assert.equal(noPocket.pocketRows.length, 0);
  assert.match(core.formatSnapshot(noPocket), /no pocket in range/);
  assert.equal(snapshot({ hpa: {} }).hpaReady, false);
});

test('buildSnapshot reports ages, delay and token state', () => {
  const s = snapshot();
  assert.equal(s.delay, 10);
  assert.equal(s.resAge, 2);
  assert.equal(s.hpaAge, 34);
  assert.equal(s.token, true);
  assert.equal(s.ws, 'open');
});

test('formatSnapshot renders the panel without leaking a token', () => {
  const text = core.formatSnapshot(snapshot());
  assert.match(text, /RS LIVE/);
  assert.match(text, /11:47:05 ET/);
  assert.match(text, /RESILIENCE/);
  assert.match(text, /ES: DD: 0\.57\s+Res: -37\.47 \| -55\.31\s+HP: 6812\.25\s+MHP: 6865\.47/);
  assert.match(text, /NQ: Res: -20\.06 \| -63\.35\s+HP: 24512\.50\s+MHP: 24895\.51/);
  assert.match(text, /RTY: Res: -37\.27\s+HP: —\s+MHP: —/);
  assert.match(text, /ARB/);
  assert.match(text, /ES\s+6812\.25/);
  assert.match(text, /POCKETS/);
  assert.match(text, /SPY\s+L\s+635\.00/);
  assert.match(text, /TV delay 10/);
  assert.doesNotMatch(text, /eyJ/);
});

test('formatSnapshot explains a missing token instead of going blank', () => {
  const text = core.formatSnapshot(snapshot({ token: false, res: null, hpa: {} }));
  assert.match(text, /no RS token/);
  assert.match(text, /rocket\.place/);
  assert.match(text, /TV delay 10/);
});

test('formatSnapshot keeps a closed socket visible', () => {
  const text = core.formatSnapshot(snapshot({ ws: 'closed', lastResAt: null }));
  assert.match(text, /ws off/);
  assert.match(text, /hpa 34s/);
});
