// HTTP sidecar serving /.well-known/nostr.json backed by Namecoin/ElectrumX.
// Framework-free: built-in `http` module only.

'use strict';

const http = require('http');
const url = require('url');

const { createResolver } = require('./resolver');
const { ping } = require('./electrumx');
const { LRUCache } = require('./cache');

function makeLogger(level) {
  const levels = { silent: 0, info: 1, debug: 2 };
  const n = levels[level] ?? 1;
  const emit = (tag, min, args) => {
    if (n >= min) console.log(`[${new Date().toISOString()}] [${tag}]`, ...args);
  };
  return {
    info: (...a) => emit('info', 1, a),
    warn: (...a) => emit('warn', 1, a),
    error: (...a) => emit('error', 1, a),
    debug: (...a) => emit('debug', 2, a),
  };
}

function envInt(name, def) {
  const v = process.env[name];
  if (v == null || v === '') return def;
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`env ${name} must be an integer`);
  return n;
}

function envBool(name, def) {
  const v = process.env[name];
  if (v == null || v === '') return def;
  return /^(1|true|yes|on)$/i.test(v);
}

function loadConfig(env = process.env) {
  return {
    port: envInt('PORT', 8787),
    bindAddr: env.BIND_ADDR || '127.0.0.1',
    electrumx: {
      host: env.NAMECOIN_ELECTRUMX_HOST || '127.0.0.1',
      port: envInt('NAMECOIN_ELECTRUMX_PORT', 50002),
      useTls: envBool('NAMECOIN_ELECTRUMX_TLS', true),
      certPinSha256: env.NAMECOIN_ELECTRUMX_CERT_PIN || '',
      timeoutMs: envInt('NAMECOIN_ELECTRUMX_TIMEOUT_MS', 10_000),
    },
    forcedDomain: env.FORCED_DOMAIN || '',
    cacheTtlMs: envInt('CACHE_TTL_MS', 5 * 60 * 1000),
    logLevel: env.LOG_LEVEL || 'info',
  };
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': 'public, max-age=60',
  });
  res.end(buf);
}

function sendText(res, status, body, extraHeaders = {}) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': buf.length,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    ...extraHeaders,
  });
  res.end(buf);
}

function pickHost(req, forcedDomain) {
  if (forcedDomain) return forcedDomain;
  const raw = req.headers['host'] || '';
  return raw.split(':')[0] || '';
}

function buildHandler({ resolver, config, log }) {
  return async function handler(req, res) {
    try {
      // CORS preflight
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Max-Age': '86400',
        });
        return res.end();
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendText(res, 405, 'method not allowed\n', { Allow: 'GET, HEAD, OPTIONS' });
      }

      const parsed = url.parse(req.url, true);
      const pathname = parsed.pathname || '/';

      if (pathname === '/healthz') {
        try {
          await ping(config.electrumx);
          return sendText(res, 200, 'ok\n');
        } catch (e) {
          log.warn('healthz failed:', e.message);
          return sendText(res, 503, 'electrumx unreachable\n');
        }
      }

      if (pathname === '/.well-known/nostr.json') {
        const host = pickHost(req, config.forcedDomain);
        if (!host) return sendText(res, 400, 'missing Host header\n');
        log.debug(`resolve host=${host} name=${parsed.query.name ?? '(all)'}`);

        let record;
        try {
          record = await resolver.resolveDomain(host);
        } catch (e) {
          log.warn(`resolve ${host} failed:`, e.message);
          return sendText(res, 502, 'upstream name resolution failed\n');
        }

        const name = parsed.query.name;
        const filtered = resolver.filterByName(record, name);
        if (name != null && !filtered) {
          return sendText(res, 404, `no such name: ${name}\n`);
        }
        return sendJson(res, 200, filtered);
      }

      // Minimal root response so curl + ops people see *something* helpful.
      if (pathname === '/') {
        return sendJson(res, 200, {
          service: 'strfry-nip05-namecoin',
          version: '0.1.0',
          endpoints: ['/.well-known/nostr.json', '/healthz'],
        });
      }

      return sendText(res, 404, 'not found\n');
    } catch (e) {
      log.error('handler crash:', e);
      try {
        sendText(res, 500, 'internal error\n');
      } catch {}
    }
  };
}

function createServer(config = loadConfig()) {
  const log = makeLogger(config.logLevel);
  const cache = new LRUCache({ max: 500, ttlMs: config.cacheTtlMs });
  const resolver = createResolver({ electrumx: config.electrumx, cache, log });
  const handler = buildHandler({ resolver, config, log });
  const server = http.createServer(handler);
  return { server, handler, resolver, config, log };
}

function startServer(config = loadConfig()) {
  const { server, log } = createServer(config);
  server.listen(config.port, config.bindAddr, () => {
    log.info(
      `strfry-nip05-namecoin listening on http://${config.bindAddr}:${config.port}` +
        (config.forcedDomain ? ` (forced domain: ${config.forcedDomain})` : ''),
    );
    log.info(
      `ElectrumX: ${config.electrumx.useTls ? 'tls' : 'tcp'}://${config.electrumx.host}:${
        config.electrumx.port
      }${config.electrumx.certPinSha256 ? ' [pinned]' : ''}`,
    );
  });

  const shutdown = (signal) => {
    log.info(`received ${signal}, shutting down`);
    server.close(() => process.exit(0));
    // Force-exit if close hangs on keepalive sockets.
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

module.exports = { loadConfig, createServer, startServer, buildHandler };
