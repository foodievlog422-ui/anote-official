// Order + wallet store with a small interface so a real DB (Supabase) can
// replace the local JSON file later without touching server.js logic.
//
// Interface used by server.js:
//   store.load()          -> { orders, wallets, deposits }
//   store.save(state)     -> persists { orders, wallets, deposits }
//   store.kind            -> 'json-file' | 'memory'
//
// Production note: Render free has no persistent disk and Vercel's
// filesystem is ephemeral (/tmp), so this JSON file is for local/dev only
// — wallet balances/deposits included. Before real launch, implement this
// same interface on Supabase/Postgres.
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
  };
}

function createMemoryStore(initial) {
  let data = normalize(clone(initial || {}));
  return {
    kind: 'memory',
    load() { return clone(data); },
    save(state) { data = normalize(clone(state || {})); },
  };
}

function createJsonFileStore(file) {
  return {
    kind: 'json-file',
    file,
    load() {
      try {
        return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      return normalize({});
    },
    save(state) {
      const data = normalize(state || {});
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, file); // atomic on same filesystem
    },
  };
}

module.exports = { createMemoryStore, createJsonFileStore };
