# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0] - 2026-04-19

### Added

- Initial release.
- HTTP service at `/.well-known/nostr.json` backed by Namecoin ElectrumX.
- Name resolution via `blockchain.name.show` with automatic fallback to the
  scripthash + `blockchain.transaction.get` path, so the sidecar works against
  any Namecoin-aware ElectrumX (including the stock upstream).
- LRU + TTL caching (500 entries / 5 min by default).
- Support for three on-chain value shapes: plain `{"nostr":"<hex>"}`, extended
  `{"nostr":{"names":{...},"relays":{...}}}`, and `id/`-style
  `{"nostr":{"pubkey":"<hex>","relays":[...]}}`.
- `FORCED_DOMAIN` override for single-tenant deploys.
- CORS, `/healthz`, graceful SIGTERM, optional SHA-256 TLS cert pin.
- Dockerfile (multi-stage, non-root), nginx / Caddy / systemd examples.
- Unit tests + live integration test gated on `LIVE_ELECTRUMX=1`.
