// Run: node --test store.test.js  (or: npm test)
// Fake PostgREST only — no test calls the real Supabase API.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createMemoryStore, createJsonFileStore, createSupabaseStore,
  createStoreFromConfig, isSupabaseConfigured,
} = require('./store.js');
const { loadConfig } = require('./config.js');

// Minimal in-memory PostgREST for public.anote_state: GET by id,
// insert-only POST (409 on duplicate id), PATCH filtered by id+version.
function fakePostgrest(seedRow) {
  let row = seedRow ? JSON.parse(JSON.stringify(seedRow)) : null;
  const calls = [];
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body == null ? '' : JSON.stringify(body)),
  });
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body });
    const u = new URL(url);
    if (opts.method === 'GET') return respond(200, row ? [row] : []);
    if (opts.method === 'POST') {
      if (row) return respond(409, { code: '23505', message: 'duplicate key' });
      row = JSON.parse(opts.body);
      return respond(201, [row]);
    }
    if (opts.method === 'PATCH') {
      const wantVersion = Number((u.searchParams.get('version') || '').replace('eq.', ''));
      if (!row || row.version !== wantVersion) return respond(200, []);
      row = { ...row, ...JSON.parse(opts.body) };
      return respond(200, [row]);
    }
    return respond(405, { message: 'method not allowed' });
  };
  return { fetchImpl, calls, row: () => row };
}
const supa = (fake) => createSupabaseStore({
  url: 'https://proj.example.supabase.co',
  serviceRoleKey: 'service-role-test-key',
  fetchImpl: fake.fetchImpl,
});

test('supabase store: empty load, insert on first save, reload in a new instance', async () => {
  const fake = fakePostgrest(null);
  const a = supa(fake);
  assert.equal(a.kind, 'supabase');
  assert.equal(a.persistent, true);
  assert.deepEqual(await a.load(), { orders: [], wallets: {}, deposits: [], specialOffers: {}, apologyGrants: {}, yearly649Grants: {}, ownerCopyGrants: {}, broadcasts: {}, manualCredits: {}, voiceGrants: {} });
  await a.save({ orders: [{ id: 'GS-1' }], wallets: { '111': 14900 }, deposits: [] });
  assert.equal(fake.row().version, 1);
  // Simulated serverless recycle: brand-new store instance, same DB.
  const b = supa(fake);
  const state = await b.load();
  assert.equal(state.wallets['111'], 14900);
  assert.equal(state.orders[0].id, 'GS-1');
  await b.save({ ...state, wallets: { '111': 100 } });
  assert.equal(fake.row().version, 2);
  assert.equal(fake.row().state.wallets['111'], 100);
  // REST shape: table path, service-role headers, no key in the URL.
  assert.ok(fake.calls[0].url.startsWith(
    'https://proj.example.supabase.co/rest/v1/anote_state?id=eq.main'));
  assert.equal(fake.calls[0].headers.apikey, 'service-role-test-key');
  assert.equal(fake.calls[0].headers.authorization, 'Bearer service-role-test-key');
  for (const c of fake.calls) assert.ok(!c.url.includes('service-role-test-key'));
});

test('supabase store: seeded SQL row (version 1) loads and CAS-updates', async () => {
  const fake = fakePostgrest({
    id: 'main', version: 1,
    state: { orders: [], wallets: {}, deposits: [], specialOffers: {}, apologyGrants: {}, yearly649Grants: {}, ownerCopyGrants: {}, broadcasts: {}, manualCredits: {}, voiceGrants: {} },
  });
  const s = supa(fake);
  await s.load();
  await s.save({ orders: [], wallets: { '9': 500 }, deposits: [] });
  assert.equal(fake.row().version, 2);
});

test('supabase store: stale writer gets STORE_CONFLICT, winner data intact', async () => {
  const fake = fakePostgrest({ id: 'main', version: 3, state: { orders: [], wallets: { '1': 1000 }, deposits: [] } });
  const a = supa(fake); const b = supa(fake);
  const stateA = await a.load();
  const stateB = await b.load();
  await a.save({ ...stateA, wallets: { '1': 2000 } });
  await assert.rejects(
    () => b.save({ ...stateB, wallets: { '1': 9999 } }),
    (e) => e.code === 'STORE_CONFLICT');
  assert.equal(fake.row().state.wallets['1'], 2000, 'no silent overwrite');
});

test('supabase store: insert race and save-before-load fail closed', async () => {
  const fake = fakePostgrest(null);
  const a = supa(fake); const b = supa(fake);
  await a.load(); await b.load();
  await a.save({ orders: [], wallets: { '1': 1 }, deposits: [] });
  await assert.rejects(
    () => b.save({ orders: [], wallets: { '1': 2 }, deposits: [] }),
    (e) => e.code === 'STORE_CONFLICT');
  const fresh = supa(fakePostgrest(null));
  await assert.rejects(() => fresh.save({ orders: [], wallets: {}, deposits: [], specialOffers: {}, apologyGrants: {}, yearly649Grants: {}, ownerCopyGrants: {}, broadcasts: {}, manualCredits: {}, voiceGrants: {} }),
    /load\(\) must be called before save/);
});

test('supabase store: HTTP error is STORE_UNAVAILABLE and never leaks the key', async () => {
  const fetchImpl = async () => ({
    ok: false, status: 404,
    text: async () => JSON.stringify({ code: 'PGRST205', message: 'table not found' }),
  });
  const s = createSupabaseStore({
    url: 'https://proj.example.supabase.co', serviceRoleKey: 'secret-key-xyz', fetchImpl,
  });
  await assert.rejects(() => s.load(), (e) => {
    assert.equal(e.code, 'STORE_UNAVAILABLE');
    assert.ok(e.message.includes('404'));
    assert.ok(!e.message.includes('secret-key-xyz'));
    return true;
  });
  assert.throws(() => createSupabaseStore({
    url: 'https://x.supabase.co', serviceRoleKey: 'k', table: 'bad;drop', fetchImpl,
  }), /invalid table name/);
});

test('config: ANOTE_ env wins, SUPABASE_ works, partial config is not configured', () => {
  const both = loadConfig({
    ANOTE_SUPABASE_URL: 'https://anote.supabase.co/',
    ANOTE_SUPABASE_SERVICE_ROLE_KEY: 'anote-key',
    SUPABASE_URL: 'https://other.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'other-key',
  });
  assert.equal(both.store.supabaseUrl, 'https://anote.supabase.co');
  assert.equal(both.store.supabaseServiceRoleKey, 'anote-key');
  assert.equal(both.store.table, 'anote_state');
  assert.equal(isSupabaseConfigured(both), true);
  assert.equal(createStoreFromConfig(both).kind, 'supabase');

  const plain = loadConfig({
    SUPABASE_URL: 'https://plain.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k',
  });
  assert.equal(isSupabaseConfigured(plain), true);

  const partial = loadConfig({ SUPABASE_URL: 'https://plain.supabase.co' });
  assert.equal(isSupabaseConfigured(partial), false);
  const fallback = createStoreFromConfig(partial);
  assert.equal(fallback.kind, 'json-file');
  assert.equal(fallback.persistent, false);

  const vercel = loadConfig({ VERCEL: '1', VERCEL_ENV: 'production' });
  assert.equal(vercel.isVercel, true);
  assert.equal(vercel.vercelEnv, 'production');
});

test('memory + json-file stores: async roundtrip, not persistent', async () => {
  const mem = createMemoryStore({ wallets: { '1': 42 } });
  assert.equal(mem.persistent, false);
  assert.equal((await mem.load()).wallets['1'], 42);
  await mem.save({ orders: [{ id: 'GS-9' }], wallets: {}, deposits: [] });
  assert.equal((await mem.load()).orders[0].id, 'GS-9');

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'anote-store-')), 's.json');
  const json = createJsonFileStore(file);
  assert.equal(json.persistent, false);
  assert.deepEqual(await json.load(), { orders: [], wallets: {}, deposits: [], specialOffers: {}, apologyGrants: {}, yearly649Grants: {}, ownerCopyGrants: {}, broadcasts: {}, manualCredits: {}, voiceGrants: {} });
  await json.save({ orders: [], wallets: { '2': 700 }, deposits: [{ id: 'WALLET-1' }] });
  const reloaded = createJsonFileStore(file);
  assert.equal((await reloaded.load()).wallets['2'], 700);
});
