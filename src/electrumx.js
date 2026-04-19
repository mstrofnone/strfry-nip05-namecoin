// Minimal ElectrumX JSON-RPC client for Namecoin name resolution.
//
// Two lookup paths:
//
//   1. `blockchain.name.show` — offered by some Namecoin ElectrumX builds.
//      Returns `{ name, value, ... }` directly. We try this first.
//
//   2. Scripthash path — supported by every Namecoin ElectrumX.
//      We build the canonical "name index script":
//        OP_NAME_UPDATE(0x53) <push name> <push ""> OP_2DROP OP_DROP OP_RETURN
//      hash it (SHA-256 reversed, Electrum style) and call
//      `blockchain.scripthash.get_history`, then fetch the most recent
//      transaction with verbose=true. The Namecoin-aware server returns the
//      parsed `nameOp` on the relevant vout, so we don't need a full script
//      parser — we just read `nameOp.value`.
//
// Connections are one-shot (open → RPC → close). Good enough for the sidecar
// — concurrency is bounded by the HTTP server's accepted connections, and
// ElectrumX caches name lookups cheaply on its end.

'use strict';

const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

function connect({ host, port, useTls, certPinSha256, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, sock) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(sock);
    };

    let socket;
    if (useTls) {
      socket = tls.connect(
        {
          host,
          port,
          rejectUnauthorized: false, // self-signed is normal; pin below is the real trust
          servername: host,
        },
        () => {
          if (certPinSha256) {
            const cert = socket.getPeerCertificate(true);
            if (!cert || !cert.raw) {
              socket.destroy();
              return done(new Error('ElectrumX TLS: no peer certificate'));
            }
            const fp = crypto.createHash('sha256').update(cert.raw).digest('hex');
            const want = certPinSha256.toLowerCase().replace(/:/g, '');
            if (fp.toLowerCase() !== want) {
              socket.destroy();
              return done(new Error(`ElectrumX TLS cert pin mismatch: got ${fp}`));
            }
          }
          done(null, socket);
        },
      );
    } else {
      socket = net.connect({ host, port }, () => done(null, socket));
    }

    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      done(new Error('ElectrumX connection timeout'));
    });
    socket.on('error', (err) => done(err));
  });
}

function rpcCall(clientConf, method, params) {
  return new Promise(async (resolve, reject) => {
    let socket;
    try {
      socket = await connect(clientConf);
    } catch (err) {
      return reject(err);
    }

    const id = Math.floor(Math.random() * 1e9);
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || [] }) + '\n';

    let buf = '';
    let done = false;
    const finish = (err, result) => {
      if (done) return;
      done = true;
      try { socket.end(); } catch {}
      try { socket.destroy(); } catch {}
      if (err) reject(err);
      else resolve(result);
    };

    socket.setTimeout(clientConf.timeoutMs || 10_000, () => finish(new Error('ElectrumX read timeout')));
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const line = buf.slice(0, nl);
      try {
        const msg = JSON.parse(line);
        if (msg.id !== id) {
          buf = buf.slice(nl + 1);
          return;
        }
        if (msg.error) {
          const e = new Error(
            `ElectrumX error: ${typeof msg.error === 'string' ? msg.error : JSON.stringify(msg.error)}`,
          );
          e.rpcError = msg.error;
          return finish(e);
        }
        finish(null, msg.result);
      } catch (e) {
        finish(new Error(`ElectrumX parse error: ${e.message}`));
      }
    });
    socket.on('error', (err) => finish(err));
    socket.on('close', () => { if (!done) finish(new Error('ElectrumX connection closed before response')); });

    socket.write(payload);
  });
}

// ─── Scripthash name lookup ────────────────────────────────────────────────

const OP_NAME_UPDATE = 0x53;
const OP_2DROP = 0x6d;
const OP_DROP = 0x75;
const OP_RETURN = 0x6a;

function pushData(bytes) {
  const len = bytes.length;
  if (len < 0x4c) return Buffer.concat([Buffer.from([len]), bytes]);
  if (len <= 0xff) return Buffer.concat([Buffer.from([0x4c, len]), bytes]);
  if (len <= 0xffff) {
    const h = Buffer.alloc(3);
    h[0] = 0x4d;
    h.writeUInt16LE(len, 1);
    return Buffer.concat([h, bytes]);
  }
  throw new Error('pushdata too big');
}

function buildNameIndexScript(name) {
  return Buffer.concat([
    Buffer.from([OP_NAME_UPDATE]),
    pushData(Buffer.from(name, 'utf8')),
    Buffer.from([0x00]), // OP_0 == empty push ""
    Buffer.from([OP_2DROP, OP_DROP, OP_RETURN]),
  ]);
}

function electrumScriptHash(script) {
  const h = crypto.createHash('sha256').update(script).digest();
  return Buffer.from(h).reverse().toString('hex');
}

/**
 * Fetch the latest NAME_UPDATE value for a Namecoin name via the scripthash
 * path. Returns the raw value string (JSON usually) or throws.
 */
async function nameShowViaScriptHash(clientConf, name) {
  const script = buildNameIndexScript(name);
  const sh = electrumScriptHash(script);
  const hist = await rpcCall(clientConf, 'blockchain.scripthash.get_history', [sh]);
  if (!Array.isArray(hist) || hist.length === 0) {
    throw new Error(`Namecoin name not found: ${name}`);
  }
  // Most recent is at the end.
  const latest = hist[hist.length - 1];
  const tx = await rpcCall(clientConf, 'blockchain.transaction.get', [latest.tx_hash, true]);

  // Walk vouts, find the one carrying a nameOp matching our name.
  for (const vout of tx.vout || []) {
    const nameOp = vout.scriptPubKey && vout.scriptPubKey.nameOp;
    if (!nameOp) continue;
    if (nameOp.name !== name) continue;
    if (nameOp.op !== 'name_update' && nameOp.op !== 'name_firstupdate') continue;
    if (typeof nameOp.value === 'string') return nameOp.value;
    // Some encodings hand back an object — pass through for the resolver.
    return nameOp.value;
  }
  throw new Error(`no nameOp vout found for ${name} in tx ${latest.tx_hash}`);
}

/**
 * Try `blockchain.name.show` first, fall back to the scripthash path.
 * Returns the raw value (usually a JSON string).
 */
async function nameShow(clientConf, name) {
  try {
    const res = await rpcCall(clientConf, 'blockchain.name.show', [name]);
    if (res && (res.value !== undefined || res.Value !== undefined)) {
      return res.value ?? res.Value;
    }
    // Unexpected shape — fall through.
  } catch (e) {
    // -32601 = method not found. Most public ElectrumX servers lack name.show.
    const code = e.rpcError && e.rpcError.code;
    const msg = String(e.message || '');
    const methodMissing = code === -32601 || /unknown method|not found|not supported/i.test(msg);
    if (!methodMissing) throw e;
  }
  return nameShowViaScriptHash(clientConf, name);
}

async function ping(clientConf) {
  // server.ping returns null on success; fall through to server.version for
  // older builds that reject the no-params call.
  try {
    return await rpcCall(clientConf, 'server.ping', []);
  } catch {
    return rpcCall(clientConf, 'server.version', ['strfry-nip05-namecoin', '1.4']);
  }
}

module.exports = {
  rpcCall,
  nameShow,
  nameShowViaScriptHash,
  ping,
  buildNameIndexScript,
  electrumScriptHash,
};
