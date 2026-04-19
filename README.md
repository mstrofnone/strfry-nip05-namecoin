# strfry-nip05-namecoin

A tiny HTTP sidecar that serves [NIP-05](https://github.com/nostr-protocol/nips/blob/master/05.md)
`/.well-known/nostr.json` responses backed by [Namecoin](https://www.namecoin.org/)
`.bit` records resolved via [ElectrumX](https://github.com/namecoin/electrumx).

Any standard NIP-05 client — Damus, Amethyst, nostur, web clients — can verify
`alice@example.bit` identities without knowing anything about Namecoin. The
sidecar does the translation.

Despite the name, the service is not strfry-specific. Deploy it next to any
relay (or standalone on a plain HTTPS domain that you want backed by an
on-chain record).

## What it does

1. Client sees `nip05: "m@testls.bit"` on a Nostr profile.
2. Client fetches `https://testls.bit/.well-known/nostr.json?name=m`.
3. A reverse proxy (or direct `.bit` routing) forwards the request to this sidecar.
4. Sidecar queries ElectrumX for `d/testls` (tries `blockchain.name.show` first,
   falls back to the scripthash + `blockchain.transaction.get` path so it works
   against every Namecoin ElectrumX build, including stock upstream).

5. Sidecar parses the on-chain JSON value and responds with the NIP-05 shape:
   ```json
   { "names": { "m": "<hex pubkey>" }, "relays": { "<hex pubkey>": ["wss://..."] } }
   ```

No HTTP server on the .bit domain. No DNS. The trust anchor is the Namecoin
blockchain (mediated by the ElectrumX server you trust — run your own for real
security).

## Install

Requires Node.js >= 18. No runtime dependencies.

```bash
git clone https://github.com/mstrofnone/strfry-nip05-namecoin.git
cd strfry-nip05-namecoin
node bin/strfry-nip05-namecoin.js
```

Or via Docker:

```bash
docker build -t strfry-nip05-namecoin .
docker run --rm -p 8787:8787 \
  -e NAMECOIN_ELECTRUMX_HOST=electrumx.testls.space \
  -e NAMECOIN_ELECTRUMX_PORT=50002 \
  -e NAMECOIN_ELECTRUMX_TLS=true \
  -e FORCED_DOMAIN=testls.bit \
  strfry-nip05-namecoin
```

## Endpoints

| Path                          | Method | Description                                        |
| ----------------------------- | ------ | -------------------------------------------------- |
| `/.well-known/nostr.json`     | GET    | NIP-05 response. `?name=<local>` for single names. |
| `/healthz`                    | GET    | 200 if ElectrumX is reachable, else 503.           |
| `/`                           | GET    | Service metadata.                                  |

### Error responses (plaintext body)

- **400** — no `Host` header and no `FORCED_DOMAIN` configured.
- **404** — `?name=<x>` was asked for but not present in the on-chain record.
- **502** — ElectrumX query failed.

CORS: `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, OPTIONS`.

## Config (env vars)

| Variable                          | Default       | Notes                                                              |
| --------------------------------- | ------------- | ------------------------------------------------------------------ |
| `PORT`                            | `8787`        |                                                                    |
| `BIND_ADDR`                       | `127.0.0.1`   | Use `0.0.0.0` inside Docker.                                       |
| `NAMECOIN_ELECTRUMX_HOST`         | `127.0.0.1`   |                                                                    |
| `NAMECOIN_ELECTRUMX_PORT`         | `50002`       |                                                                    |
| `NAMECOIN_ELECTRUMX_TLS`          | `true`        | `true`/`false`.                                                    |
| `NAMECOIN_ELECTRUMX_CERT_PIN`     | —             | SHA-256 hex of DER-encoded server cert. Strongly recommended.      |
| `NAMECOIN_ELECTRUMX_TIMEOUT_MS`   | `10000`       |                                                                    |
| `FORCED_DOMAIN`                   | —             | If set, ignore `Host` and always resolve this `.bit` name.         |
| `CACHE_TTL_MS`                    | `300000`      | 5 minutes. LRU of 500 entries.                                     |
| `LOG_LEVEL`                       | `info`        | `silent` / `info` / `debug`.                                       |

## On-chain value formats

The sidecar accepts all three shapes found in the wild:

```json
// simple — maps the root (`_`) name
{ "nostr": "6cdebcca...18667d" }

// id/ style — single pubkey with relay hints
{ "nostr": { "pubkey": "6cdebcca...", "relays": ["wss://relay.example"] } }

// full d/ style — multi-user + per-pubkey relay hints
{
  "nostr": {
    "names":  { "_": "460c25e6...", "m": "6cdebcca..." },
    "relays": { "6cdebcca...": ["wss://relay.example", "wss://nos.lol"] }
  }
}
```

## Reverse proxy example (nginx)

Terminate TLS for a conventional domain and proxy to the sidecar. Visitors to
`https://example.com/.well-known/nostr.json?name=alice` get a mapping that
actually lives on-chain in `d/example`.

```nginx
server {
    listen 443 ssl http2;
    server_name example.com;
    ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

    add_header Access-Control-Allow-Origin "*" always;
    add_header Access-Control-Allow-Methods "GET, OPTIONS" always;

    location = /.well-known/nostr.json {
        proxy_pass http://127.0.0.1:8787/.well-known/nostr.json;
        proxy_set_header Host $host;
        proxy_http_version 1.1;
    }

    location / {
        proxy_pass http://127.0.0.1:7777;  # e.g. strfry
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
    }
}
```

Full copy lives in [`deploy/nginx.conf.example`](deploy/nginx.conf.example).

### Caddyfile

```caddy
example.com {
    handle /.well-known/nostr.json {
        reverse_proxy 127.0.0.1:8787
    }
    handle {
        reverse_proxy 127.0.0.1:7777
    }
}
```

See [`deploy/Caddyfile.example`](deploy/Caddyfile.example).

### systemd

See [`deploy/systemd.service.example`](deploy/systemd.service.example) for a
hardened unit with `ProtectSystem=strict`, `PrivateTmp`, the usual suspects.

## Security notes

- **Trust your ElectrumX.** This sidecar blindly trusts whatever JSON the
  server returns. Run your own ElectrumX (see [the deployment guide](https://github.com/namecoin/namecoin.org/pull/749))
  and set `NAMECOIN_ELECTRUMX_CERT_PIN` to the SHA-256 of its certificate.
- **Name expiry is not checked.** ElectrumX `blockchain.name.show` already
  refuses to return values for expired names; if you want belt-and-suspenders
  verification, add it as a follow-up.
- **No SPV proofs.** A malicious or compromised ElectrumX can return stale or
  invalid data. Again: run your own.
- **Bind to localhost** and put a TLS reverse proxy in front. Don't expose
  port 8787 to the internet.

## Tests

```bash
npm test
```

Live integration test against a real ElectrumX:

```bash
LIVE_ELECTRUMX=1 \
  NAMECOIN_ELECTRUMX_HOST=127.0.0.1 \
  NAMECOIN_ELECTRUMX_PORT=50002 \
  FORCED_DOMAIN=testls.bit \
  node --test test/live.js
```

Or just curl the running server:

```bash
NAMECOIN_ELECTRUMX_HOST=127.0.0.1 \
NAMECOIN_ELECTRUMX_PORT=50002 \
FORCED_DOMAIN=testls.bit \
node bin/strfry-nip05-namecoin.js &

curl -s 'http://localhost:8787/.well-known/nostr.json?name=m' | jq
```

## Related

- [NIP-05](https://github.com/nostr-protocol/nips/blob/master/05.md) — the spec this satisfies.
- [amethyst PR #1914](https://github.com/mstrofnone/amethyst/pull/1914) — Android client's Namecoin NIP-05 resolver (Kotlin).
- [nostur-ios-public PR #60](https://github.com/mstrofnone/nostur-ios-public/pull/60) — iOS client's resolver (Swift).
- [namecoin/electrumx](https://github.com/namecoin/electrumx) — upstream server.

## License

MIT © mstrofnone
