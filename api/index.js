// Vercel serverless entry (test deploy). WARNING: Vercel's filesystem is
// ephemeral — the JSON order store will not persist between invocations.
// Replace store.js with a Supabase/Postgres implementation before real
// launch. Locally / on Render, run `node server.js` instead.
'use strict';

const { createHandler } = require('../server.js');
const { loadConfig } = require('../config.js');
const { createJsonFileStore } = require('../store.js');

const cfg = loadConfig();
if (!process.env.DATA_FILE) cfg.dataFile = '/tmp/anote-orders.json';
// Public test deploy: demo admin stays OFF unless explicitly enabled in env.
if (!process.env.DEMO_ADMIN) cfg.demoAdmin = false;
if (!cfg.botUsername) cfg.botUsername = 'anoteofficialbot';
const handler = createHandler({ config: cfg, store: createJsonFileStore(cfg.dataFile) });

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
