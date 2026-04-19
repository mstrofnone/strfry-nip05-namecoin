// Resolves a host like "testls.bit" or "example.com" into a NIP-05 JSON object
// by querying ElectrumX for the Namecoin `d/<label>` record and normalizing the
// several JSON shapes that exist in the wild into the canonical NIP-05 response:
//
//   { names: { <local>: <hex pubkey> }, relays: { <hex pubkey>: [wss://...] } }
//
// Accepts the same extended value formats as Amethyst / nostur-ios-public, e.g.:
//
//   {"nostr":"<hex>"}                                  // simple: maps "_"
//   {"nostr":{"pubkey":"<hex>","relays":[...]}}        // id/ style
//   {"nostr":{"names":{...},"relays":{...}}}           // full d/ style

'use strict';

const { nameShow } = require('./electrumx');
const { LRUCache } = require('./cache');

const HEX64 = /^[0-9a-f]{64}$/i;

function hostToNamecoinKey(host) {
  // Strip port, lowercase, drop trailing dot, drop www.
  let h = String(host || '').toLowerCase().trim();
  h = h.replace(/:\d+$/, '').replace(/\.$/, '');
  h = h.replace(/^www\./, '');
  if (!h) return null;
  // Use the label immediately left of ".bit" (or the full host if no dot).
  // For example.com, we assume the operator wants d/example, not d/example.com.
  const parts = h.split('.').filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return `d/${parts[0]}`;
  // testls.bit -> d/testls
  // foo.testls.bit -> d/testls (NIP-05 record lives on the registrable label)
  // For non-.bit hosts we keep the same "second-last label" heuristic so the
  // sidecar can front a regular domain that maps to a .bit record of the same
  // base label. Operators with weirder setups should set FORCED_DOMAIN.
  const label = parts[parts.length - 2];
  return `d/${label}`;
}

function parseValueToRecord(rawValue) {
  // Value is a JSON string stored on-chain. It may itself be a string, or it
  // may already be parsed if an ElectrumX build hands us an object.
  let obj = rawValue;
  if (typeof rawValue === 'string') {
    try {
      obj = JSON.parse(rawValue);
    } catch {
      throw new Error('Namecoin value is not valid JSON');
    }
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('Namecoin value is not an object');
  }
  const nostr = obj.nostr;
  const names = {};
  const relays = {};

  const addRelaysFor = (pk, rs) => {
    if (!Array.isArray(rs)) return;
    const clean = rs.filter((r) => typeof r === 'string' && /^wss?:\/\//i.test(r));
    if (clean.length) relays[pk] = clean;
  };

  if (typeof nostr === 'string' && HEX64.test(nostr)) {
    names._ = nostr.toLowerCase();
  } else if (nostr && typeof nostr === 'object') {
    if (typeof nostr.pubkey === 'string' && HEX64.test(nostr.pubkey)) {
      const pk = nostr.pubkey.toLowerCase();
      names._ = pk;
      addRelaysFor(pk, nostr.relays);
    }
    if (nostr.names && typeof nostr.names === 'object') {
      for (const [k, v] of Object.entries(nostr.names)) {
        if (typeof v === 'string' && HEX64.test(v)) {
          names[k] = v.toLowerCase();
        }
      }
    }
    if (nostr.relays && typeof nostr.relays === 'object' && !Array.isArray(nostr.relays)) {
      for (const [pk, rs] of Object.entries(nostr.relays)) {
        if (HEX64.test(pk)) addRelaysFor(pk.toLowerCase(), rs);
      }
    }
  }

  if (Object.keys(names).length === 0) {
    throw new Error('Namecoin value has no nostr names');
  }

  return { names, relays };
}

function createResolver({ electrumx, cache, log }) {
  const store = cache || new LRUCache({ max: 500, ttlMs: 5 * 60 * 1000 });

  async function resolveDomain(host) {
    const key = hostToNamecoinKey(host);
    if (!key) throw new Error('invalid host');

    const cached = store.get(key);
    if (cached) {
      log?.debug?.(`cache hit for ${key}`);
      return cached;
    }

    log?.debug?.(`electrumx name_show ${key}`);
    const value = await nameShow(electrumx, key);
    if (value == null) throw new Error(`Namecoin name ${key} has no value`);
    const record = parseValueToRecord(value);
    store.set(key, record);
    return record;
  }

  function filterByName(record, name) {
    const allNames = record.names || {};
    if (name == null) {
      // Caller wants the whole directory.
      const relays = {};
      for (const pk of Object.values(allNames)) {
        if (record.relays && record.relays[pk]) relays[pk] = record.relays[pk];
      }
      return { names: allNames, relays };
    }
    const wanted = String(name).toLowerCase();
    const pk = allNames[wanted] || allNames[name];
    if (!pk) return null;
    const relays = record.relays && record.relays[pk] ? { [pk]: record.relays[pk] } : {};
    return { names: { [wanted]: pk }, relays };
  }

  return { resolveDomain, filterByName, _store: store };
}

module.exports = { createResolver, hostToNamecoinKey, parseValueToRecord };
