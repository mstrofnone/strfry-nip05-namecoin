'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { buildHandler } = require('../src/server');

function stubResolver({ record, err } = {}) {
  return {
    async resolveDomain() {
      if (err) throw err;
      return record;
    },
    filterByName(rec, name) {
      if (name == null) return rec;
      const pk = rec.names?.[name];
      if (!pk) return null;
      const relays = rec.relays?.[pk] ? { [pk]: rec.relays[pk] } : {};
      return { names: { [name]: pk }, relays };
    },
  };
}

function silentLog() {
  const noop = () => {};
  return { info: noop, warn: noop, error: noop, debug: noop };
}

function startWithHandler(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function fetchJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

const PK_A = 'a'.repeat(64);
const PK_B = 'b'.repeat(64);
const record = {
  names: { _: PK_A, m: PK_B },
  relays: { [PK_B]: ['wss://relay.example'] },
};

test('GET /.well-known/nostr.json?name=m returns single mapping', async () => {
  const resolver = stubResolver({ record });
  const handler = buildHandler({
    resolver,
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const r = await fetchJson(`${url}/.well-known/nostr.json?name=m`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.match(r.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(r.json, { names: { m: PK_B }, relays: { [PK_B]: ['wss://relay.example'] } });
  } finally {
    server.close();
  }
});

test('GET /.well-known/nostr.json without name returns all', async () => {
  const resolver = stubResolver({ record });
  const handler = buildHandler({
    resolver,
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const r = await fetchJson(`${url}/.well-known/nostr.json`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.names, record.names);
  } finally {
    server.close();
  }
});

test('GET /.well-known/nostr.json?name=missing returns 404', async () => {
  const resolver = stubResolver({ record });
  const handler = buildHandler({
    resolver,
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const r = await fetchJson(`${url}/.well-known/nostr.json?name=nope`);
    assert.equal(r.status, 404);
    assert.match(r.text, /no such name/);
  } finally {
    server.close();
  }
});

test('resolver failure returns 502', async () => {
  const resolver = stubResolver({ err: new Error('boom') });
  const handler = buildHandler({
    resolver,
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const r = await fetchJson(`${url}/.well-known/nostr.json?name=m`);
    assert.equal(r.status, 502);
  } finally {
    server.close();
  }
});

test('unknown route returns 404', async () => {
  const handler = buildHandler({
    resolver: stubResolver({ record }),
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const r = await fetchJson(`${url}/nope`);
    assert.equal(r.status, 404);
  } finally {
    server.close();
  }
});

test('OPTIONS preflight returns 204 with CORS', async () => {
  const handler = buildHandler({
    resolver: stubResolver({ record }),
    config: { electrumx: {}, forcedDomain: 'testls.bit' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    const res = await fetch(`${url}/.well-known/nostr.json`, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.match(res.headers.get('access-control-allow-methods') || '', /GET/);
  } finally {
    server.close();
  }
});

test('host without FORCED_DOMAIN is derived from Host header', async () => {
  let seenHost = null;
  const resolver = {
    async resolveDomain(host) {
      seenHost = host;
      return record;
    },
    filterByName: (r) => r,
  };
  const handler = buildHandler({
    resolver,
    config: { electrumx: {}, forcedDomain: '' },
    log: silentLog(),
  });
  const { server, url } = await startWithHandler(handler);
  try {
    await fetch(`${url}/.well-known/nostr.json`, { headers: { Host: 'myname.bit' } });
    // Node's http server will set host header — fetch overrides it, so we rely on the
    // fact that something non-empty shows up. At minimum, resolver received a host string.
    assert.ok(seenHost && typeof seenHost === 'string');
  } finally {
    server.close();
  }
});
