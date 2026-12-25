import test from 'node:test';
import assert from 'node:assert/strict';

import { cookiesToHeader } from '../vela-login.mjs';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const unix = (ms) => Math.floor(ms / 1000);

function cookie(name, value, domain, path = '/', expires = -1) {
  return { name, value, domain, path, expires };
}

function headerMap(header) {
  const map = new Map();
  for (const part of header ? header.split('; ') : []) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return map;
}

test('cookiesToHeader includes parent luxalgo.com and vela host cookies with path and domain filters', () => {
  const header = cookiesToHeader([
    cookie('parent', 'parent-value', '.luxalgo.com', '/', unix(NOW) + 3600),
    cookie('bare', 'bare-value', 'luxalgo.com', '/'),
    cookie('sub', 'sub-value', 'api.luxalgo.com', '/'),
    cookie('vela', 'vela-value', 'vela.luxalgo.com', '/'),
    cookie('dotted-vela', 'dotted-vela-value', '.vela.luxalgo.com', '/'),
    cookie('api', 'api-value', '.luxalgo.com', '/api/account'),
    cookie('exact', 'exact-value', '.luxalgo.com', '/api/account/token'),
    cookie('other-path', 'no', '.luxalgo.com', '/api/other'),
    cookie('unrelated', 'no', 'example.com', '/'),
    cookie('lookalike', 'no', 'notluxalgo.com', '/'),
    cookie('suffix', 'no', 'luxalgo.com.evil.com', '/'),
    cookie('expired', 'no', 'vela.luxalgo.com', '/', unix(NOW) - 1),
    cookie('session', 'session-value', '.luxalgo.com', '/'),
  ], NOW);

  const map = headerMap(header);
  assert.equal(map.get('parent'), 'parent-value');
  assert.equal(map.get('bare'), 'bare-value');
  assert.equal(map.get('sub'), 'sub-value');
  assert.equal(map.get('vela'), 'vela-value');
  assert.equal(map.get('dotted-vela'), 'dotted-vela-value');
  assert.equal(map.get('api'), 'api-value');
  assert.equal(map.get('exact'), 'exact-value');
  assert.equal(map.get('session'), 'session-value');
  assert.equal(map.has('other-path'), false);
  assert.equal(map.has('unrelated'), false);
  assert.equal(map.has('lookalike'), false);
  assert.equal(map.has('suffix'), false);
  assert.equal(map.has('expired'), false);
});

test('cookiesToHeader keeps duplicate names to the most specific path then host', () => {
  const header = cookiesToHeader([
    cookie('session', 'parent-root', '.luxalgo.com', '/'),
    cookie('session', 'vela-root', 'vela.luxalgo.com', '/'),
    cookie('session', 'vela-api', '.vela.luxalgo.com', '/api'),
    cookie('other', 'parent-root', '.luxalgo.com', '/'),
    cookie('other', 'vela-root', 'vela.luxalgo.com', '/'),
    cookie('dot', 'parent-root', '.luxalgo.com', '/'),
    cookie('dot', 'dotted-vela-root', '.vela.luxalgo.com', '/'),
  ], NOW);

  const map = headerMap(header);
  assert.equal(map.get('session'), 'vela-api');
  assert.equal(map.get('other'), 'vela-root');
  assert.equal(map.get('dot'), 'dotted-vela-root');

  const names = (header ? header.split('; ') : []).map((part) => part.slice(0, part.indexOf('=')));
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.length, 3);
});
