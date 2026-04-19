'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { hostToNamecoinKey, parseValueToRecord } = require('../src/resolver');

test('hostToNamecoinKey strips port and www and derives the registrable label', () => {
  assert.equal(hostToNamecoinKey('testls.bit'), 'd/testls');
  assert.equal(hostToNamecoinKey('TESTLS.BIT:443'), 'd/testls');
  assert.equal(hostToNamecoinKey('www.testls.bit'), 'd/testls');
  assert.equal(hostToNamecoinKey('foo.testls.bit'), 'd/testls');
  assert.equal(hostToNamecoinKey('example.com'), 'd/example');
  assert.equal(hostToNamecoinKey('bare'), 'd/bare');
  assert.equal(hostToNamecoinKey(''), null);
  assert.equal(hostToNamecoinKey(null), null);
});

test('parseValueToRecord: simple {"nostr":"<hex>"} maps to _', () => {
  const hex = 'a'.repeat(64);
  const rec = parseValueToRecord(JSON.stringify({ nostr: hex }));
  assert.deepEqual(rec.names, { _: hex });
  assert.deepEqual(rec.relays, {});
});

test('parseValueToRecord: extended form with names + relays', () => {
  const a = '1'.repeat(64);
  const b = '2'.repeat(64);
  const rec = parseValueToRecord(
    JSON.stringify({
      nostr: {
        names: { _: a, alice: b, bad: 'not-hex' },
        relays: { [b]: ['wss://relay.example', 'http://nope'], bogus: ['wss://x'] },
      },
    }),
  );
  assert.deepEqual(rec.names, { _: a, alice: b });
  assert.deepEqual(rec.relays, { [b]: ['wss://relay.example'] });
});

test('parseValueToRecord: id/ style with pubkey + relays', () => {
  const a = 'c'.repeat(64);
  const rec = parseValueToRecord(
    JSON.stringify({ nostr: { pubkey: a, relays: ['wss://one', 'wss://two'] } }),
  );
  assert.deepEqual(rec.names, { _: a });
  assert.deepEqual(rec.relays, { [a]: ['wss://one', 'wss://two'] });
});

test('parseValueToRecord: accepts object (not just string) values', () => {
  const a = 'd'.repeat(64);
  const rec = parseValueToRecord({ nostr: a });
  assert.deepEqual(rec.names, { _: a });
});

test('parseValueToRecord: rejects garbage', () => {
  assert.throws(() => parseValueToRecord('not json'));
  assert.throws(() => parseValueToRecord(JSON.stringify({})));
  assert.throws(() => parseValueToRecord(JSON.stringify({ nostr: { names: { a: 'short' } } })));
});
