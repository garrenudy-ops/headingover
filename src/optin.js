// Opt-in / opt-out records (proof of consent) on top of a tiny key-value store.
// kv interface = the subset of a Netlify Blobs Store we use:
//   get(key, {type:'json'}) -> object|null,  setJSON(key, value, {onlyIfNew?}) -> {modified}
//   list({prefix}) -> {blobs:[{key}]}   (only used by tests / audits)
// Keys:  manager/<e164>  code/<4 digits>  crew/<e164>  log/<ISO time>-<rand>   (append-only event log)
const crypto = require('crypto');

const STORE_NAME = 'headingover-optin';
const HISTORY_MAX = 50;

// Lambda-compatible functions only get an edge URL from connectLambda (no uncached URL), so a
// 'strong' read throws BlobsConsistencyError there. Ask for strong reads, fall back to eventual.
// (New keys are visible immediately either way; only updates can lag, by up to 60s.)
function withStrongReads(store) {
  return {
    async get(key, o) {
      try { return await store.get(key, { ...o, consistency: 'strong' }); }
      catch (e) { if (e && e.name === 'BlobsConsistencyError') return store.get(key, o); throw e; }
    },
    setJSON: (key, value, o) => store.setJSON(key, value, o),
    list: (o) => store.list(o),
  };
}

async function blobsStore(event) {
  const { connectLambda, getStore } = require('@netlify/blobs');
  connectLambda(event); // required for Lambda-compatible (exports.handler) functions
  return withStrongReads(getStore({ name: STORE_NAME }));
}

class OptInDb {
  constructor(kv, clock = () => new Date()) { this.kv = kv; this.now = clock; }

  get(key) { return this.kv.get(key, { type: 'json' }); }
  put(key, value) { return this.kv.setJSON(key, value); }

  async log(type, phone, extra = {}) {
    const at = this.now().toISOString();
    const key = `log/${at}-${crypto.randomBytes(3).toString('hex')}`;
    await this.put(key, { type, phone, at, ...extra });
    return at;
  }

  static pushHistory(rec, type, at, sid) {
    rec.history = [...(rec.history || []), { type, at, messageSid: sid || null }].slice(-HISTORY_MAX);
  }

  // START / UNSTOP: register (or re-activate) a manager; stable 4-digit crew code.
  async startManager(phone, { body, sid } = {}) {
    const at = await this.log('START', phone, { body, messageSid: sid || null });
    let rec = await this.get(`manager/${phone}`);
    if (!rec) {
      const code = await this.reserveCode(phone, at);
      rec = { phone, code, firstOptInAt: at, history: [] };
    }
    rec.optedIn = true;
    rec.optedInAt = at;
    rec.optedOutAt = null;
    OptInDb.pushHistory(rec, 'START', at, sid);
    await this.put(`manager/${phone}`, rec);
    return rec;
  }

  // 4-digit code, reserved atomically (onlyIfNew) so two managers can never share one.
  async reserveCode(phone, at) {
    for (let i = 0; i < 60; i++) {
      const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
      const r = await this.kv.setJSON(`code/${code}`, { code, managerPhone: phone, createdAt: at }, { onlyIfNew: true });
      if (r && r.modified) return code;
    }
    throw new Error('could not reserve a crew code');
  }

  // JOIN <code>: the texting number opts itself in as crew of the manager who owns the code.
  async joinCrew(phone, code, { body, sid } = {}) {
    const owner = /^\d{4}$/.test(code || '') ? await this.get(`code/${code}`) : null;
    const mgr = owner ? await this.get(`manager/${owner.managerPhone}`) : null;
    if (!mgr || !mgr.optedIn) {
      await this.log('JOIN_FAILED', phone, { body, messageSid: sid || null });
      return { ok: false };
    }
    const at = await this.log('JOIN', phone, { body, messageSid: sid || null, managerPhone: mgr.phone, code });
    let rec = (await this.get(`crew/${phone}`)) || { phone, firstOptInAt: at, history: [] };
    rec.managerPhone = mgr.phone;
    rec.code = code;
    rec.optedIn = true;
    rec.optedInAt = at;
    rec.optedOutAt = null;
    OptInDb.pushHistory(rec, 'JOIN', at, sid);
    await this.put(`crew/${phone}`, rec);
    return { ok: true, managerPhone: mgr.phone };
  }

  // STOP family: record it everywhere this number is known. We send nothing (Twilio does).
  async optOut(phone, { body, sid } = {}) {
    const at = await this.log('STOP', phone, { body, messageSid: sid || null });
    for (const kind of ['manager', 'crew']) {
      const rec = await this.get(`${kind}/${phone}`);
      if (!rec) continue;
      rec.optedIn = false;
      rec.optedOutAt = at;
      OptInDb.pushHistory(rec, 'STOP', at, sid);
      await this.put(`${kind}/${phone}`, rec);
    }
  }

  async logHelp(phone, { body, sid } = {}) { await this.log('HELP', phone, { body, messageSid: sid || null }); }

  // { manager, crew, optedOut } — optedOut = we hold a record and every record is opted out.
  async status(phone) {
    const manager = await this.get(`manager/${phone}`);
    const crew = await this.get(`crew/${phone}`);
    const recs = [manager, crew].filter(Boolean);
    return { manager, crew, optedOut: recs.length > 0 && recs.every((r) => !r.optedIn) };
  }
}

module.exports = { OptInDb, blobsStore, withStrongReads, STORE_NAME };
