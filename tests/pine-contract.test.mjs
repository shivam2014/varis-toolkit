import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const vela = readFileSync(new URL('../pine/varis_bands_vela.pine', import.meta.url), 'utf8');
const plain = readFileSync(new URL('../pine/varis_bands.pine', import.meta.url), 'utf8');

function wantLine(src) {
  return src.split('\n').find((l) => l.trim().startsWith('string wantMonth ='));
}

for (const [name, src] of [['Vela', vela], ['plain', plain]]) {
  test(`${name}: contract priority is pin, dated symbol, puller month, metadata`, () => {
    const line = wantLine(src);
    assert.ok(line, 'wantMonth line exists');
    assert.match(line, /contractFix != "" \? contractFix/);
    assert.match(line, /tickerMonth != "" \? tickerMonth/);
    assert.match(line, /dChosen != "" \? dChosen/);
    assert.match(line, /: ccMonth$/);
    assert.ok(line.indexOf('tickerMonth != ""') < line.indexOf('dChosen != ""'), 'dated symbol before puller month');
    assert.ok(line.indexOf('dChosen != ""') < line.indexOf('ccMonth'), 'puller month before symbol metadata');
  });

  test(`${name}: never picks a month by price when a chosen month exists`, () => {
    assert.doesNotMatch(src, /^\s*string wantMonth = contractFix\s*$/m);
    assert.match(src, /pickMonth\(dMap, wantMonth\)/);
    assert.match(src, /str\.endswith\(syminfo\.ticker, "!"\)/);
    assert.match(src, /syminfo\.current_contract/);
  });

  test(`${name}: brackets are balanced`, () => {
    for (const [open, close] of [['(', ')'], ['[', ']']]) {
      assert.equal(src.split(open).length, src.split(close).length, `${open}${close} balanced`);
    }
  });
}

test('Vela tooltip no longer claims price decides the contract', () => {
  assert.match(vela, /continuous chart uses the month chosen by the puller/);
  assert.doesNotMatch(vela, /nearest the chart price wins/);
});
