// Shared fakes for tests (no network). In-memory stand-in for a Netlify Blobs Store.
const { OptInDb } = require('../src/optin');

function memoryKv() {
  const m = new Map();
  const kv = {
    m,
    async get(key) { return m.has(key) ? JSON.parse(m.get(key)) : null; },
    async setJSON(key, value, opts = {}) {
      if (opts.onlyIfNew && m.has(key)) return { modified: false };
      m.set(key, JSON.stringify(value));
      return { modified: true };
    },
    async list({ prefix = '' } = {}) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
    keys(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
    json(key) { return JSON.parse(m.get(key)); },
  };
  return kv;
}

function makeDb(clock) { const kv = memoryKv(); return { kv, db: new OptInDb(kv, clock) }; }

// A db where `phone` has already texted START (a manager who opted in).
async function dbWithManager(phone) { const x = makeDb(); await x.db.startManager(phone, { body: 'START', sid: 'SMseed' }); return x; }

module.exports = { memoryKv, makeDb, dbWithManager };
