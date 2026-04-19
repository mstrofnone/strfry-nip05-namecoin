'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildNameIndexScript, electrumScriptHash } = require('../src/electrumx');

test('buildNameIndexScript produces the canonical Namecoin name-index script', () => {
  // d/testls → 53 08 64 2f 74 65 73 74 6c 73 00 6d 75 6a
  const s = buildNameIndexScript('d/testls');
  assert.equal(s.toString('hex'), '5308642f746573746c73006d756a');
});

test('electrumScriptHash for d/testls matches the known value', () => {
  const s = buildNameIndexScript('d/testls');
  const sh = electrumScriptHash(s);
  assert.equal(sh, 'b519574e96740a4b3627674a0708e71a73e654a95117fc828b8e177a0579ab42');
});
