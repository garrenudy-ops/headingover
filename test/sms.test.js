// Local tests: fake Netlify events, no network. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const twilio = require('twilio');
const { createHandler, escapeXml } = require('../netlify/functions/sms');
const { computeSignature } = require('../src/twilio-sig');
const { stripFences, normalize } = require('../src/parser');
const tz = require('../src/tz');
const { makeDb, dbWithManager } = require('./helpers');

process.env.TWILIO_AUTH_TOKEN = 'test_token_not_real';
process.env.ALLOWED_FROM = '+15551230001, +15551230002';
const URL_ = 'https://headingover.com/.netlify/functions/sms';

function ev(from, body, { sign = true, token = process.env.TWILIO_AUTH_TOKEN } = {}) {
  const p = new URLSearchParams({ From: from, To: '+12272399416', Body: body, MessageSid: 'SMtest' });
  const headers = {};
  if (sign) headers['x-twilio-signature'] = computeSignature(token, URL_, p);
  return { httpMethod: 'POST', headers, body: p.toString() };
}
let DB;
test.beforeEach(async () => { DB = await dbWithManager('+15551230001'); });
const fakeParse = (actions) => async () => ({ ok: true, actions });
const fakeRun = async (actions) => actions.map((a) => ({ ok: true, text: `ran ${a.intent}` }));

test('signature algorithm matches the official twilio library', () => {
  const p = new URLSearchParams({ From: '+1555', Body: 'hi & bye', To: '+1' });
  const mine = computeSignature('tok', URL_, p);
  assert.ok(twilio.validateRequest('tok', mine, URL_, Object.fromEntries(p)));
});

test('rejects missing / wrong signature, accepts valid one', async () => {
  const h = createHandler({ db: DB.db, parseActions: fakeParse([{ intent: 'cancel' }]), runActions: fakeRun });
  assert.strictEqual((await h(ev('+15551230001', 'x', { sign: false }))).statusCode, 403);
  assert.strictEqual((await h(ev('+15551230001', 'x', { token: 'wrong' }))).statusCode, 403);
  assert.strictEqual((await h(ev('+15551230001', 'x'))).statusCode, 200);
});

test('non-POST is 405', async () => {
  assert.strictEqual((await createHandler({ db: DB.db })({ httpMethod: 'GET', headers: {} })).statusCode, 405);
});

test('production handler has no bypass', async () => {
  const { handler } = require('../netlify/functions/sms');
  assert.strictEqual((await handler({ ...ev('+15551230001', 'x', { sign: false }), __skipSignature: true, skipSignature: true })).statusCode, 403);
});

test('allowlist: others get polite refusal and nothing runs', async () => {
  let ran = false;
  const h = createHandler({ db: DB.db, parseActions: fakeParse([]), runActions: async () => { ran = true; return []; } });
  const r = await h(ev('+19998887777', 'move johnson'));
  assert.match(r.body, /HeadingOver: This number isn&apos;t set up yet\./);
  assert.strictEqual(ran, false);
});

test('STOP family gets no reply; HELP replies even if not allowlisted', async () => {
  const h = createHandler({ db: DB.db, parseActions: fakeParse([]), runActions: fakeRun });
  for (const w of ['STOP', 'stop', 'Stop.', 'Cancel', 'unsubscribe', 'QUIT', 'END', 'STOPALL', 'opt out']) {
    assert.ok((await h(ev('+15551230001', w))).body.endsWith('<Response></Response>'), w);
  }
  const help = await h(ev('+19998887777', 'help'));
  assert.match(help.body, /<Message>HeadingOver Schedule Alerts: schedule texts for your crew\. Email hello@headingover\.com for help\. Msg &amp; data rates may apply\. Reply STOP to opt out\.<\/Message>/);
});

test('reply is escaped XML and never claims crew were texted', async () => {
  const h = createHandler({ db: DB.db,
    parseActions: fakeParse([{ intent: 'book' }]),
    runActions: async () => [{ ok: true, text: 'A & B <x> "q"' }],
  });
  const r = await h(ev('+15551230001', 'go'));
  assert.match(r.body, /HeadingOver: Done\. A &amp; B &lt;x&gt; &quot;q&quot;\./);
  assert.doesNotMatch(r.body, /crew texted/i);
  assert.strictEqual(escapeXml(`<&>"'`), '&lt;&amp;&gt;&quot;&apos;');
});

test('partial failure drops the "Done." prefix', async () => {
  const h = createHandler({ db: DB.db,
    parseActions: fakeParse([{}, {}]),
    runActions: async () => [{ ok: false, text: "Couldn't find Johnson in the next 14 days" }, { ok: true, text: 'Mike marked out today' }],
  });
  const r = await h(ev('+15551230001', 'go'));
  assert.match(r.body, /<Message>HeadingOver: Couldn&apos;t find Johnson in the next 14 days\. Mike marked out today\.<\/Message>/);
});

test('parser failure and empty actions give plain replies', async () => {
  const bad = createHandler({ db: DB.db, parseActions: async () => ({ ok: false, actions: [] }), runActions: fakeRun });
  assert.match((await bad(ev('+15551230001', 'x'))).body, /Sorry, I couldn&apos;t read that/);
  const none = createHandler({ db: DB.db, parseActions: fakeParse([]), runActions: fakeRun });
  assert.match((await none(ev('+15551230001', 'x'))).body, /Not sure what to do/);
});

test('base64 bodies and mixed-case headers work', async () => {
  const e = ev('+15551230001', 'hello');
  const h = createHandler({ db: DB.db, parseActions: fakeParse([{ intent: 'cancel' }]), runActions: fakeRun });
  const r = await h({ httpMethod: 'POST', headers: { 'X-Twilio-Signature': e.headers['x-twilio-signature'] }, body: Buffer.from(e.body).toString('base64'), isBase64Encoded: true });
  assert.strictEqual(r.statusCode, 200);
  assert.match(r.body, /HeadingOver: Done\. ran cancel\./);
});

test('parser: fence stripping and Denver offset normalisation', () => {
  assert.deepStrictEqual(JSON.parse(stripFences('```json\n{"a":1}\n```')), { a: 1 });
  assert.deepStrictEqual(JSON.parse(stripFences('Sure!\n```\n{"a":1}\n```')), { a: 1 });
  const now = new Date('2026-11-28T05:00:00Z'); // Fri Nov 27 22:00 Denver
  const [a] = normalize({ actions: [{ intent: 'reschedule', customerName: 'Johnson', startTime: '2026-12-03T13:00:00Z' }] }, now);
  assert.strictEqual(a.startTime, '2026-12-03T13:00:00-07:00');
  const [b] = normalize([{ intent: 'book', customerName: 'X', startTime: '2026-07-01T09:00:00-07:00' }], now);
  assert.strictEqual(b.startTime, '2026-07-01T09:00:00-06:00'); // MDT in summer
  assert.deepStrictEqual(normalize([{ intent: 'weird' }, null], now), []);
  const [c] = normalize([{ intent: 'crew_out', crewName: 'Mike' }], now);
  assert.strictEqual(c.date, '2026-11-27');
});

test('tz formatting', () => {
  const now = new Date('2026-11-28T05:00:00Z');
  assert.strictEqual(tz.formatWhen(new Date('2026-12-03T20:00:00Z'), now), 'Thu 1:00 PM');
  assert.strictEqual(tz.formatWhen(new Date('2026-12-20T16:30:00Z'), now), 'Sun Dec 20 9:30 AM');
  assert.strictEqual(tz.formatDay('2026-11-27', now), 'today');
});
