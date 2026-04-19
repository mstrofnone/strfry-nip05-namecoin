// Live integration test. Skipped unless LIVE_ELECTRUMX=1.
// Boots the server against a real ElectrumX and curls /.well-known/nostr.json.
//
//   LIVE_ELECTRUMX=1 \
//   NAMECOIN_ELECTRUMX_HOST=127.0.0.1 NAMECOIN_ELECTRUMX_PORT=50002 \
//   FORCED_DOMAIN=testls.bit \
//   node --test test/live.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createServer, loadConfig } = require('../src/server');

const skip = process.env.LIVE_ELECTRUMX !== '1';

test('live: resolve m@testls.bit via real ElectrumX', { skip }, async () => {
  const cfg = loadConfig();
  cfg.port = 0; // ephemeral
  cfg.logLevel = 'debug';
  const { server } = createServer(cfg);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/.well-known/nostr.json?name=m`;
    const res = await fetch(url);
    const body = await res.json();
    console.log('live response:', JSON.stringify(body, null, 2));
    assert.equal(res.status, 200);
    assert.ok(body.names);
    assert.ok(body.names.m);
    assert.match(body.names.m, /^[0-9a-f]{64}$/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
