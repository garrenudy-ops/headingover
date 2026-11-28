// Opt-in keyword flow: START / JOIN / HELP / STOP with signature check and a fake Blobs store. No network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { createHandler } = require('../netlify/functions/sms');
const { computeSignature } = require('../src/twilio-sig');
const M = require('../src/messages');
const { makeDb, memoryKv } = require('./helpers');
const { OptInDb } = require('../src/optin');

process.env.TWILIO_AUTH_TOKEN = 'test_token_not_real';
process.env.ALLOWED_FROM = '+15550001111';
const URL_ = 'https://headingover.com/.netlify/functions/sms';
const MGR = '+15557770001', CREW = '+15557770002', CREW2 = '+15557770003', REVIEWER = '+15557770009';
let n = 0;

async function send(handler, from, body) {
  const p = new URLSearchParams({ From: from, To: M.NUMBER_E164, Body: body, MessageSid: `SMtest${++n}` });
  const r = await handler({ httpMethod: 'POST', headers: { 'x-twilio-signature': computeSignature(process.env.TWILIO_AUTH_TOKEN, URL_, p) }, body: p.toString() });
  const msgs = [...r.body.matchAll(/<Message>([\s\S]*?)<\/Message>/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  return { status: r.statusCode, msgs };
}
const mk = () => { const x = makeDb(); return { ...x, h: createHandler({ db: x.db, parseActions: async () => ({ ok: true, actions: [] }), runActions: async () => [] }) }; };

test('wording matches the 10DLC resubmission doc verbatim (when the doc is on this box)', () => {
  const p = '/workspace/headingover-legal/final/twilio-campaign-resubmission.md';
  if (!fs.existsSync(p)) return;
  const doc = fs.readFileSync(p, 'utf8');
  for (const s of [M.OPT_IN, M.HELP, M.OPT_OUT]) assert.ok(doc.includes(s), `doc is missing: ${s}`);
});

test('START: opt-in confirmation + ready-to-forward line and sms: link with a 4-digit code', async () => {
  const { h, kv } = mk();
  const r = await send(h, MGR, 'START');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.msgs.length, 2);
  assert.strictEqual(r.msgs[0], "HeadingOver Schedule Alerts: You're signed up for schedule texts. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: headingover.com/sms-terms");
  const code = /JOIN (\d{4}) to/.exec(r.msgs[1])[1];
  assert.strictEqual(r.msgs[1], `Get our schedule by text: text JOIN ${code} to (227) 239-9416. Msg & data rates may apply. Reply STOP anytime.\nsms:+12272399416?&body=JOIN%20${code}`);
  const rec = kv.json(`manager/${MGR}`);
  assert.deepStrictEqual([rec.optedIn, rec.code, !!rec.optedInAt], [true, code, true]);
  assert.strictEqual(kv.json(`code/${code}`).managerPhone, MGR);
  const log = kv.keys('log/').map((k) => kv.json(k));
  assert.deepStrictEqual(log.map((e) => [e.type, e.phone, e.body]), [['START', MGR, 'START']]);
  assert.match(log[0].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(log[0].messageSid);
});

test('START again / UNSTOP / lowercase keep the same code; works from any number', async () => {
  const { h } = mk();
  const code = (m) => /JOIN (\d{4}) to/.exec(m.msgs[1])[1];
  const a = code(await send(h, MGR, 'start'));
  assert.strictEqual(code(await send(h, MGR, 'Start.')), a);
  assert.strictEqual(code(await send(h, MGR, 'UNSTOP')), a);
  assert.notStrictEqual(code(await send(h, REVIEWER, 'START')), undefined);
});

test('crew codes are unique across managers', async () => {
  const { db } = mk();
  const seen = new Set();
  for (let i = 0; i < 200; i++) { const m = await db.startManager(`+1555888${String(i).padStart(4, '0')}`); assert.match(m.code, /^\d{4}$/); seen.add(m.code); }
  assert.strictEqual(seen.size, 200);
});

test('code collision retries until it finds a free code', async () => {
  const kv = memoryKv(); const db = new OptInDb(kv);
  const real = kv.setJSON; let first = true;
  kv.setJSON = async (k, v, o) => { if (k.startsWith('code/') && first) { first = false; return { modified: false }; } return real(k, v, o); };
  assert.match((await db.startManager(MGR)).code, /^\d{4}$/);
});

test('JOIN <code>: crew member opts in and gets the doc confirmation; record links to the manager', async () => {
  const { h, kv } = mk();
  const code = /JOIN (\d{4}) to/.exec((await send(h, MGR, 'START')).msgs[1])[1];
  for (const [phone, text] of [[CREW, `JOIN ${code}`], [CREW2, `join${code}`]]) {
    const r = await send(h, phone, text);
    assert.deepStrictEqual(r.msgs, [M.OPT_IN]);
    const rec = kv.json(`crew/${phone}`);
    assert.deepStrictEqual([rec.optedIn, rec.managerPhone, rec.code], [true, MGR, code]);
  }
  const types = kv.keys('log/').map((k) => kv.json(k).type).sort();
  assert.deepStrictEqual(types, ['JOIN', 'JOIN', 'START']);
});

test('JOIN with a bad / missing / opted-out-manager code gets a short help reply and no opt-in', async () => {
  const { h, kv } = mk();
  const code = /JOIN (\d{4}) to/.exec((await send(h, MGR, 'START')).msgs[1])[1];
  const wrong = code === '0000' ? '0001' : '0000';
  for (const t of [`JOIN ${wrong}`, 'JOIN', 'JOIN abcd', 'JOIN 12345', 'JOIN 12']) {
    assert.deepStrictEqual((await send(h, CREW, t)).msgs, [M.BAD_CODE], t);
  }
  assert.ok(!kv.m.has(`crew/${CREW}`));
  assert.match(M.BAD_CODE, /^HeadingOver: .*code/);
  await send(h, MGR, 'STOP');
  assert.deepStrictEqual((await send(h, CREW, `JOIN ${code}`)).msgs, [M.BAD_CODE]);
  assert.ok(kv.keys('log/').map((k) => kv.json(k).type).includes('JOIN_FAILED'));
});

test('HELP from any number gets the HELP reply', async () => {
  const { h } = mk();
  for (const w of ['HELP', 'help', 'Help!']) assert.deepStrictEqual((await send(h, REVIEWER, w)).msgs, [M.HELP]);
});

test('STOP family: no reply from us, opt-out recorded with a timestamp for manager and crew', async () => {
  const { h, kv } = mk();
  const code = /JOIN (\d{4}) to/.exec((await send(h, MGR, 'START')).msgs[1])[1];
  await send(h, CREW, `JOIN ${code}`);
  await send(h, MGR, 'JOIN ' + code); // manager also crew of itself, to test both records
  for (const w of ['STOP', 'stop', 'STOP ALL', 'stopall', 'END', 'CANCEL', 'UNSUBSCRIBE', 'QUIT', 'Stop.']) {
    const r = await send(h, CREW, w);
    assert.deepStrictEqual(r.msgs, [], w);
    assert.strictEqual(r.status, 200);
  }
  const crew = kv.json(`crew/${CREW}`);
  assert.deepStrictEqual([crew.optedIn, !!crew.optedOutAt], [false, true]);
  await send(h, MGR, 'STOP');
  assert.deepStrictEqual([kv.json(`manager/${MGR}`).optedIn, kv.json(`crew/${MGR}`).optedIn], [false, false]);
  assert.ok(kv.json(`manager/${MGR}`).history.some((x) => x.type === 'STOP'));
  // opted-out numbers get nothing back for anything except START/HELP/JOIN
  assert.deepStrictEqual((await send(h, CREW, 'hello?')).msgs, []);
});

test('re-START after STOP re-opts in with the same code; crew must JOIN again', async () => {
  const { h, kv } = mk();
  const code = /JOIN (\d{4}) to/.exec((await send(h, MGR, 'START')).msgs[1])[1];
  await send(h, CREW, `JOIN ${code}`); await send(h, CREW, 'STOP');
  assert.strictEqual(kv.json(`crew/${CREW}`).optedIn, false);
  assert.strictEqual(/JOIN (\d{4}) to/.exec((await send(h, CREW, 'START')).msgs[1])[1] === code, false); // new manager record for CREW
  assert.strictEqual(kv.json(`crew/${CREW}`).optedIn, false, 'START alone does not make someone crew');
  await send(h, MGR, 'STOP');
  const again = await send(h, MGR, 'START');
  assert.match(again.msgs[1], new RegExp(`JOIN ${code} to`));
  assert.deepStrictEqual([kv.json(`manager/${MGR}`).optedIn, kv.json(`manager/${MGR}`).optedOutAt], [true, null]);
  await send(h, CREW, `JOIN ${code}`);
  assert.strictEqual(kv.json(`crew/${CREW}`).optedIn, true);
});

test('calendar commands: ALLOWED_FROM only, and only after START; others never get a command run', async () => {
  const x = makeDb(); let ran = 0;
  const h = createHandler({ db: x.db, parseActions: async () => ({ ok: true, actions: [{ intent: 'cancel', customerName: 'x' }] }), runActions: async (a) => { ran++; return [{ ok: true, text: 'ok' }]; } });
  const ALLOWED = '+15550001111';
  assert.deepStrictEqual((await send(h, ALLOWED, 'cancel x job')).msgs, [M.NEED_START]); // allowlisted but not opted in
  assert.deepStrictEqual((await send(h, REVIEWER, 'cancel x job')).msgs, [M.NOT_SET_UP]); // not allowlisted
  await send(h, ALLOWED, 'START');
  assert.deepStrictEqual((await send(h, ALLOWED, 'cancel x job')).msgs, ['HeadingOver: Done. ok.']);
  const code = x.kv.json(`manager/${ALLOWED}`).code;
  await send(h, CREW, `JOIN ${code}`);
  assert.deepStrictEqual((await send(h, CREW, 'cancel x job')).msgs, [M.NOT_SET_UP]); // crew can't run commands
  assert.strictEqual(ran, 1);
  await send(h, ALLOWED, 'STOP');
  assert.deepStrictEqual((await send(h, ALLOWED, 'cancel x job')).msgs, []);
  assert.strictEqual(ran, 1);
});

test('signature still enforced on every keyword (no record written when rejected)', async () => {
  const { h, kv } = mk();
  for (const body of ['START', 'JOIN 1234', 'STOP', 'HELP']) {
    const p = new URLSearchParams({ From: MGR, Body: body });
    const r = await h({ httpMethod: 'POST', headers: { 'x-twilio-signature': 'bad' }, body: p.toString() });
    assert.strictEqual(r.statusCode, 403);
  }
  assert.strictEqual(kv.m.size, 0);
});

test('storage failure: START/JOIN never claim an opt-in; STOP still returns empty 200', async () => {
  const kv = memoryKv(); kv.setJSON = async () => { throw new Error('blobs down'); };
  const h = createHandler({ db: new OptInDb(kv) });
  assert.deepStrictEqual((await send(h, MGR, 'START')).msgs, [M.TRY_AGAIN]);
  assert.deepStrictEqual((await send(h, CREW, 'JOIN 1234')).msgs, [M.TRY_AGAIN]);
  const s = await send(h, CREW, 'STOP');
  assert.deepStrictEqual([s.status, s.msgs], [200, []]);
});

test('TwiML is valid XML: two messages for START, escaped ampersands', async () => {
  const x = makeDb();
  const h = createHandler({ db: x.db });
  const p = new URLSearchParams({ From: MGR, Body: 'START' });
  const r = await h({ httpMethod: 'POST', headers: { 'x-twilio-signature': computeSignature(process.env.TWILIO_AUTH_TOKEN, URL_, p) }, body: p.toString() });
  assert.strictEqual(r.headers['Content-Type'], 'text/xml');
  assert.strictEqual((r.body.match(/<Message>/g) || []).length, 2);
  assert.doesNotMatch(r.body, /& /); // every & escaped
  assert.match(r.body, /Msg &amp; data rates/);
});
