import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const vela = readFileSync(new URL('../pine/varis_bands_vela.pine', import.meta.url), 'utf8');
const plain = readFileSync(new URL('../pine/varis_bands.pine', import.meta.url), 'utf8');

for (const [name, src] of [['Vela', vela], ['plain', plain]]) {
  test(`${name}: RTH open comes from the 09:30 ET minute, not the first chart bar`, () => {
    assert.doesNotMatch(src, /if isRTH and na\(rthOpen\)\s*\n\s*rthOpen := open/);
    assert.match(src, /rthReq = request\.security\(/);
    assert.match(src, /== 570, open, 0/);
    assert.match(src, /== 570, time, 0/);
    assert.match(src, /rthReqTime >= today0930/);
    assert.match(src, /rthOpen := rthReq/);
    assert.match(src, /ta\.valuewhen\(/);
    assert.equal((src.match(/calc_bars_count = 4320/g) || []).length, 2, 'both 1m requests cap history');
  });

  test(`${name}: brackets are balanced`, () => {
    for (const [open, close] of [['(', ')'], ['[', ']']]) {
      assert.equal(src.split(open).length, src.split(close).length, `${open}${close} balanced`);
    }
  });
}

test('Vela keeps the open-pair scaling for HP and MHP', () => {
  assert.match(vela, /zK := rthOpen \/ dEtfOpen/);
  assert.match(vela, /dEtfHp \* zK/);
  assert.match(vela, /dEtfMhp \* zK/);
});
