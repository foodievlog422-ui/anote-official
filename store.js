// Order + wallet store. One async interface for every backend:
//
//   await store.load()        -> { orders, wallets, deposits }
//   await store.save(state)   -> persists { orders, wallets, deposits }
//   store.kind                -> 'supabase' | 'json-file' | 'memory'
//   store.persistent          -> true only when state survives a serverless
//                                recycle / redeploy (Supabase). The JSON
//                                file is fine locally, but on Vercel it
//                                lives in ephemeral /tmp, so it is NOT
//                                persistent there.
//
// Production: Supabase/Postgres via plain fetch to the PostgREST REST API
// (zero new dependencies). The whole app state is one JSONB row
// (public.anote_state, id='main' — see sql/001_anote_state.sql) because
// logic.js already works on a single { orders, wallets, deposits } state
// object; splitting into per-entity tables would be a much riskier rewrite
// of the money logic for no benefit at this scale.
//
// Concurrency: every save is a compare-and-swap on a `version` column.
// load() remembers the version it read; save() only writes if the row is
// still at that version, otherwise it throws STORE_CONFLICT instead of
// silently overwriting another instance's wallet/order update. server.js
// also serializes API requests within one instance, so conflicts can only
// come from a second Vercel instance — the request then fails closed
// (500 / webhook retry) rather than losing money state.
'use strict';

const fs = require('fs');
const path = require('path');

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function normalize(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    orders: Array.isArray(d.orders) ? d.orders : [],
    wallets: d.wallets && typeof d.wallets === 'object' && !Array.isArray(d.wallets) ? d.wallets : {},
    deposits: Array.isArray(d.deposits) ? d.deposits : [],
    specialOffers: d.specialOffers && typeof d.specialOffers === 'object' && !Array.isArray(d.specialOffers) ? d.specialOffers : {},
    apologyGrants: d.apologyGrants && typeof d.apologyGrants === 'object' && !Array.isArray(d.apologyGrants) ? d.apologyGrants : {},
    yearly649Grants: d.yearly649Grants && typeof d.yearly649Grants === 'object' && !Array.isArray(d.yearly649Grants) ? d.yearly649Grants : {},
    ownerCopyGrants: d.ownerCopyGrants && typeof d.ownerCopyGrants === 'object' && !Array.isArray(d.ownerCopyGrants) ? d.ownerCopyGrants : {},
    broadcasts: d.broadcasts && typeof d.broadcasts === 'object' && !Array.isArray(d.broadcasts) ? d.broadcasts : {},
    manualCredits: d.manualCredits && typeof d.manualCredits === 'object' && !Array.isArray(d.manualCredits) ? d.manualCredits : {},
    voiceGrants: d.voiceGrants && typeof d.voiceGrants === 'object' && !Array.isArray(d.voiceGrants) ? d.voiceGrants : {},
  };
}

function createMemoryStore(initial) {
  let data = normalize(clone(initial || {}));
  return {
    kind: 'memory',
    persistent: false,
    async load() { return clone(data); },
    async save(state) { data = normalize(clone(state || {})); },
  };
}

function createJsonFileStore(file) {
  return {
    kind: 'json-file',
    persistent: false, // ephemeral on Vercel/Render free — local/dev only
    file,
    async load() {
      try {
        return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      return normalize({});
    },
    async save(state) {
      const data = normalize(state || {});
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, file); // atomic on same filesystem
    },
  };
}

function storeConflictError() {
  const err = new Error('Store was updated by another request. Please try again.');
  err.code = 'STORE_CONFLICT';
  return err;
}

// Supabase REST store. `url` is the project URL
// (https://<project-ref>.supabase.co), `serviceRoleKey` the service_role
// key — server-side only, from env, never sent to the Mini App. The key
// bypasses RLS; sql/001_anote_state.sql enables RLS with no policies and
// grants only service_role, so anon/authenticated get nothing.
function createSupabaseStore(options) {
  const o = options || {};
  const baseUrl = String(o.url || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  const serviceRoleKey = String(o.serviceRoleKey || '').trim();
  const table = String(o.table || 'anote_state').trim();
  const rowId = String(o.rowId || 'main').trim();
  const fetchImpl = o.fetchImpl || globalThis.fetch;
  const timeoutMs = o.timeoutMs || 10000;
  if (!/^https?:\/\//.test(baseUrl)) {
    throw new Error('Supabase store: SUPABASE_URL must be an http(s) project URL');
  }
  if (!serviceRoleKey) throw new Error('Supabase store: service role key is required');
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) {
    throw new Error('Supabase store: invalid table name "' + table + '"');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(rowId)) {
    throw new Error('Supabase store: invalid row id "' + rowId + '"');
  }
  if (typeof fetchImpl !== 'function') throw new Error('Supabase store: fetch is not available');

  // undefined = never loaded (save refused: no version to compare against)
  // null      = loaded, row does not exist yet (save inserts version 1)
  // number    = loaded row version (save is a CAS update to version+1)
  let loadedVersion;

  async function request(method, query, body) {
    const headers = {
      apikey: serviceRoleKey,
      authorization: 'Bearer ' + serviceRoleKey,
      accept: 'application/json',
    };
    const init = { method, headers };
    if (body != null) {
      headers['content-type'] = 'application/json';
      headers.prefer = 'return=representation';
      init.body = JSON.stringify(body);
    }
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(timeoutMs);
    }
    const res = await fetchImpl(baseUrl + '/rest/v1/' + table + query, init);
    const text = typeof res.text === 'function' ? await res.text() : '';
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON body */ }
    return { res, json, text };
  }

  function fail(action, r) {
    // Status + PostgREST error body only — never the key or project URL.
    const detail = (r.json && (r.json.message || r.json.code)) || r.text || '';
    const err = new Error('Supabase store ' + action + ' failed (HTTP ' + r.res.status + ')' +
      (detail ? ': ' + String(detail).slice(0, 200) : ''));
    err.code = 'STORE_UNAVAILABLE';
    err.status = r.res.status;
    return err;
  }

  return {
    kind: 'supabase',
    persistent: true,
    table,
    async load() {
      const r = await request('GET',
        '?id=eq.' + encodeURIComponent(rowId) + '&select=state,version');
      if (!r.res.ok) throw fail('load', r);
      const rows = Array.isArray(r.json) ? r.json : [];
      if (!rows.length) {
        loadedVersion = null;
        return normalize({});
      }
      loadedVersion = Number.isInteger(rows[0].version) ? rows[0].version : 1;
      return normalize(rows[0].state);
    },
    async save(state) {
      if (loadedVersion === undefined) {
        throw new Error('Supabase store: load() must be called before save()');
      }
      const data = normalize(state || {});
      const now = new Date().toISOString();
      if (loadedVersion === null) {
        // Insert-only (no merge-duplicates): if another instance created
        // the row first, PostgREST returns 409 and we fail closed.
        const r = await request('POST', '', {
          id: rowId, state: data, version: 1, updated_at: now,
        });
        if (r.res.status === 409) throw storeConflictError();
        if (!r.res.ok) throw fail('save', r);
        loadedVersion = 1;
        return;
      }
      const nextVersion = loadedVersion + 1;
      const r = await request('PATCH',
        '?id=eq.' + encodeURIComponent(rowId) + '&version=eq.' + loadedVersion,
        { state: data, version: nextVersion, updated_at: now });
      if (!r.res.ok) throw fail('save', r);
      const rows = Array.isArray(r.json) ? r.json : [];
      if (!rows.length) throw storeConflictError(); // version moved under us
      loadedVersion = Number.isInteger(rows[0].version) ? rows[0].version : nextVersion;
    },
  };
}

// Pick the store from config: Supabase when both env values are set,
// otherwise the local JSON file (dev/demo). Partial Supabase config
// (only URL or only key) counts as NOT configured — server.js fails
// closed in production Vercel when payment is ready in that case.
function isSupabaseConfigured(cfg) {
  const s = (cfg && cfg.store) || {};
  return Boolean(String(s.supabaseUrl || '').trim() &&
    String(s.supabaseServiceRoleKey || '').trim());
}

function createStoreFromConfig(cfg, options) {
  const o = options || {};
  if (isSupabaseConfigured(cfg)) {
    return createSupabaseStore({
      url: cfg.store.supabaseUrl,
      serviceRoleKey: cfg.store.supabaseServiceRoleKey,
      table: cfg.store.table,
      fetchImpl: o.fetchImpl,
    });
  }
  return createJsonFileStore(cfg.dataFile);
}

module.exports = {
  createMemoryStore,
  createJsonFileStore,
  createSupabaseStore,
  createStoreFromConfig,
  isSupabaseConfigured,
  normalizeState: normalize,
};
