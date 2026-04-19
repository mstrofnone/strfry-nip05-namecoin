'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { LRUCache } = require('../src/cache');

test('LRUCache: get/set', () => {
  const c = new LRUCache({ max: 2, ttlMs: 1000 });
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('b'), 2);
  assert.equal(c.size, 2);
});

test('LRUCache: evicts oldest', () => {
  const c = new LRUCache({ max: 2, ttlMs: 1000 });
  c.set('a', 1);
  c.set('b', 2);
  c.get('a'); // refresh a
  c.set('c', 3); // should evict b
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('c'), 3);
});

test('LRUCache: TTL expiry', async () => {
  const c = new LRUCache({ max: 10, ttlMs: 25 });
  c.set('k', 'v');
  assert.equal(c.get('k'), 'v');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(c.get('k'), undefined);
});
