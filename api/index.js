// Vercel serverless entry. Store selection: Supabase/Postgres when
// ANOTE_SUPABASE_URL + ANOTE_SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_*
// equivalents) are set in the Vercel env — that is the persistent store
// orders/wallets/deposits need. Without them it falls back to ephemeral
// /tmp JSON, and server.js then fails closed in production while payment
// is ready (503 STORE_NOT_PERSISTENT) so balances cannot silently vanish.
// Table setup: sql/001_anote_state.sql. Locally, run `node server.js`.
'use strict';

const { createHandler } = require('../server.js');
const { loadConfig } = require('../config.js');
const { createStoreFromConfig } = require('../store.js');

const cfg = loadConfig();
if (!process.env.DATA_FILE) cfg.dataFile = '/tmp/anote-orders.json';
// Public test deploy: demo admin stays OFF unless explicitly enabled in env.
if (!process.env.DEMO_ADMIN) cfg.demoAdmin = false;
if (!cfg.botUsername) cfg.botUsername = 'anoteofficialbot';
const handler = createHandler({ config: cfg, store: createStoreFromConfig(cfg) });

// vercel.json rewrites /api/* and /tg/* here with ?__path=<original path>
// so the shared handler sees the real route.
module.exports = (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const original = url.searchParams.get('__path');
    if (original && original.startsWith('/')) {
      url.searchParams.delete('__path');
      const qs = url.searchParams.toString();
      req.url = original + (qs ? '?' + qs : '');
    }
  } catch (e) { /* fall through with original url */ }
  return handler(req, res);
};
