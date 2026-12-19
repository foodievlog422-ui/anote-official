// Order store with a small interface so a real DB (Supabase) can replace
// the local JSON file later without touching server.js logic.
//
// Interface used by server.js:
//   store.load()          -> { orders: [...] }
//   store.save(state)     -> persists { orders: [...] }
//   store.kind            -> 'json-file' | 'memory'
//
// Production note: Render free has no persistent disk and Vercel's
// filesystem is ephemeral, so this JSON file is for local/dev only.
// Before real launch, implement this same interface on Supabase/Postgres.
'use strict';

const fs = require('fs');
const path = require('path');

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function createMemoryStore(initial) {
  let data = clone(initial || { orders: [] });
  if (!Array.isArray(data.orders)) data = { orders: [] };
  return {
    kind: 'memory',
    load() { return clone(data); },
    save(state) { data = clone({ orders: (state && state.orders) || [] }); },
  };
}

function createJsonFileStore(file) {
  return {
    kind: 'json-file',
    file,
    load() {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && Array.isArray(parsed.orders)) return parsed;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      return { orders: [] };
    },
    save(state) {
      const data = { orders: (state && state.orders) || [] };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, file); // atomic on same filesystem
    },
  };
}

module.exports = { createMemoryStore, createJsonFileStore };
