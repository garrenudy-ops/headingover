// Full handler flow with FAKE Twilio signature, FAKE Anthropic client and an in-memory FAKE Google Calendar.
// No network, no secrets. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { createHandler } = require('../netlify/functions/sms');
const { computeSignature } = require('../src/twilio-sig');
const tz = require('../src/tz');
const { dbWithManager } = require('./helpers');

process.env.TWILIO_AUTH_TOKEN = 'test_token_not_real';
process.env.ALLOWED_FROM = '+15550001111';
const URL_ = 'https://headingover.com/.netlify/functions/sms';
let DB;
test.beforeEach(async () => { DB = await dbWithManager('+15550001111'); });
const NOW = new Date('2026-11-28T05:00:00Z'); // Fri Nov 27 2026, 10:00 PM Denver

function fakeCalendar() {
  const items = []; let n = 0; const calls = [];
  const t = (e) => new Date(e.start.dateTime || tz.denverWallToDate(...e.start.date.split('-').map(Number), 0, 0));
  const te = (e) => new Date(e.end.dateTime || tz.denverWallToDate(...e.end.date.split('-').map(Number), 0, 0));
  return {
    items, calls,
    events: {
      async list(p) {
        calls.push(['list', p.calendarId]);
        const lo = new Date(p.timeMin), hi = new Date(p.timeMax);
        const out = items.filter((e) => t(e) < hi && te(e) > lo).sort((a, b) => t(a) - t(b));
        return { data: { items: out.map((e) => JSON.parse(JSON.stringify(e))) } };
      },
      async insert(p) { const e = { id: `ev${++n}`, ...JSON.parse(JSON.stringify(p.resource)) }; items.push(e); calls.push(['insert', p.calendarId]); return { data: e }; },
      async patch(p) { const e = items.find((x) => x.id === p.eventId); Object.assign(e, JSON.parse(JSON.stringify(p.resource))); calls.push(['patch', p.calendarId]); return { data: e }; },
      async delete(p) { items.splice(items.findIndex((x) => x.id === p.eventId), 1); calls.push(['delete', p.calendarId]); return { data: {} }; },
    },
  };
}

function fakeAnthropic(reply) {
  const seen = [];
  return {
    seen,
    messages: { async create(args) { seen.push(args); return { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: typeof reply === 'function' ? reply(args) : reply }] }; } },
  };
}

async function send(handler, body, from = '+15550001111') {
  const p = new URLSearchParams({ From: from, To: '+12272399416', Body: body });
  const r = await handler({ httpMethod: 'POST', headers: { 'x-twilio-signature': computeSignature(process.env.TWILIO_AUTH_TOKEN, URL_, p) }, body: p.toString() });
  return { status: r.statusCode, reply: (/<Message>(.*)<\/Message>/.exec(r.body) || [])[1] };
}

const JOHNSON_AND_MIKE = '```json\n' + JSON.stringify({ actions: [
  { intent: 'reschedule', customerName: 'johnson', startTime: '2026-12-03T13:00:00Z' }, // wrong offset on purpose
  { intent: 'crew_out', crewName: 'mike', date: '2026-11-27' },
] }) + '\n```';

function seedJohnson(cal) {
  const start = tz.denverWallToDate(2026, 11, 28, 9, 0); // tomorrow 9 AM
  cal.items.push({ id: 'seed1', summary: 'Johnson · lawn', start: { dateTime: start.toISOString() }, end: { dateTime: new Date(start.getTime() + 90 * 60000).toISOString() } });
}

test('demo text: Johnson moves to Thu 1:00 PM (duration kept) and Mike is marked out; repeat is idempotent', async () => {
  const cal = fakeCalendar(); seedJohnson(cal);
  const ai = fakeAnthropic(JOHNSON_AND_MIKE);
  const h = createHandler({ db: DB.db, anthropic: ai, calendar: cal, now: () => NOW });

  const r1 = await send(h, "push johnson to thurs after lunch, mike's sick");
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.reply, 'HeadingOver: Done. Johnson moved to Thu 1:00 PM. Mike marked out today.');

  const j = cal.items.find((e) => e.id === 'seed1');
  assert.strictEqual(new Date(j.start.dateTime).toISOString(), '2026-12-03T20:00:00.000Z'); // 13:00 MST
  assert.strictEqual((new Date(j.end.dateTime) - new Date(j.start.dateTime)) / 60000, 90);
  const mikes = cal.items.filter((e) => e.summary === 'Mike out');
  assert.strictEqual(mikes.length, 1);
  assert.deepStrictEqual([mikes[0].start.date, mikes[0].end.date], ['2026-11-27', '2026-11-28']);

  const r2 = await send(h, "push johnson to thurs after lunch, mike's sick");
  assert.strictEqual(r2.reply, 'HeadingOver: Done. Johnson moved to Thu 1:00 PM. Mike marked out today.');
  assert.strictEqual(cal.items.filter((e) => e.summary === 'Mike out').length, 1, 'no duplicate Mike out');
  assert.ok(cal.calls.every(([, id]) => id === 'primary'));
  assert.doesNotMatch(r1.reply, /crew texted/i);
});

test('Anthropic request: haiku model, small token cap, thinking off, Denver date + weekday in prompt', async () => {
  const cal = fakeCalendar();
  const ai = fakeAnthropic('{"actions":[]}');
  await send(createHandler({ db: DB.db, anthropic: ai, calendar: cal, now: () => NOW }), 'hello there');
  const a = ai.seen[0];
  assert.strictEqual(a.model, 'claude-haiku-5-5');
  assert.ok(a.max_tokens <= 400);
  assert.deepStrictEqual(a.thinking, { type: 'disabled' });
  assert.match(a.system, /Fri 2026-11-27 22:00, America\/Denver \(UTC-07:00\)/);
  assert.match(a.system, /Thu 2026-12-03/);
});

test('reschedule matches name case-insensitively, only next 14 days, ignores all-day events', async () => {
  const cal = fakeCalendar();
  cal.items.push({ id: 'allday', summary: 'Johnson out', start: { date: '2026-11-30' }, end: { date: '2026-12-01' } });
  const far = tz.denverWallToDate(2026, 12, 20, 9, 0);
  cal.items.push({ id: 'far', summary: 'Johnson · far', start: { dateTime: far.toISOString() }, end: { dateTime: new Date(far.getTime() + 3600000).toISOString() } });
  const reply = JSON.stringify({ actions: [{ intent: 'reschedule', customerName: 'JOHNSON', startTime: '2026-12-03T13:00:00-07:00' }] });
  const h = createHandler({ db: DB.db, anthropic: fakeAnthropic(reply), calendar: cal, now: () => NOW });
  const r = await send(h, 'move johnson');
  assert.strictEqual(r.reply, "HeadingOver: Couldn&apos;t find Johnson in the next 14 days.");
  assert.strictEqual(cal.items.find((e) => e.id === 'far').start.dateTime, far.toISOString(), 'far event untouched');
});

test('book creates "Name · service" event; cancel deletes the match', async () => {
  const cal = fakeCalendar();
  const book = JSON.stringify({ actions: [{ intent: 'book', customerName: 'Smith', serviceType: 'lawn', startTime: '2026-11-28T09:00:00-07:00', durationMinutes: 120 }] });
  let h = createHandler({ db: DB.db, anthropic: fakeAnthropic(book), calendar: cal, now: () => NOW });
  assert.strictEqual((await send(h, 'smith lawn tmrw 9')).reply, 'HeadingOver: Done. Smith booked Sat 9:00 AM.');
  assert.strictEqual(cal.items[0].summary, 'Smith · lawn');
  assert.strictEqual((new Date(cal.items[0].end.dateTime) - new Date(cal.items[0].start.dateTime)) / 60000, 120);
  h = createHandler({ db: DB.db, anthropic: fakeAnthropic('{"actions":[{"intent":"cancel","customerName":"smith"}]}'), calendar: cal, now: () => NOW });
  assert.strictEqual((await send(h, 'cancel smith')).reply, 'HeadingOver: Done. Smith cancelled.');
  assert.strictEqual(cal.items.length, 0);
});

test('Google error becomes a plain reply, not a crash; Anthropic error likewise', async () => {
  const cal = fakeCalendar(); cal.events.list = async () => { throw new Error('boom'); };
  const reply = JSON.stringify({ actions: [{ intent: 'reschedule', customerName: 'Johnson', startTime: '2026-12-03T13:00:00-07:00' }] });
  const r = await send(createHandler({ db: DB.db, anthropic: fakeAnthropic(reply), calendar: cal, now: () => NOW }), 'x');
  assert.strictEqual(r.status, 200);
  assert.match(r.reply, /HeadingOver: Couldn&apos;t update the calendar for Johnson/);
  const badAi = { messages: { create: async () => { throw new Error('529 overloaded'); } } };
  const r2 = await send(createHandler({ db: DB.db, anthropic: badAi, calendar: cal, now: () => NOW }), 'x');
  assert.match(r2.reply, /Sorry, I couldn&apos;t read that/);
});

test('non-allowlisted sender never reaches Anthropic or Google', async () => {
  const cal = fakeCalendar(); const ai = fakeAnthropic(JOHNSON_AND_MIKE);
  const r = await send(createHandler({ db: DB.db, anthropic: ai, calendar: cal, now: () => NOW }), 'push johnson', '+19998887777');
  assert.strictEqual(r.reply, "HeadingOver: This number isn&apos;t set up yet.");
  assert.strictEqual(ai.seen.length, 0); assert.strictEqual(cal.calls.length, 0);
});
