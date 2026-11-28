// Real end-to-end test against the calendar behind /workspace/ho-secrets/google_token.json.
// Creates a test event, runs the real handler (real Claude + real Calendar), verifies, then DELETES what it created.
const fs = require('fs');
const S = '/workspace/ho-secrets';
const client = JSON.parse(fs.readFileSync(`${S}/google_client.json`)).web;
const token = JSON.parse(fs.readFileSync(`${S}/google_token.json`));
process.env.GOOGLE_CLIENT_ID = client.client_id;
process.env.GOOGLE_CLIENT_SECRET = client.client_secret;
process.env.GOOGLE_REFRESH_TOKEN = token.refresh_token;
process.env.ALLOWED_FROM = '+15550001111';

const { createHandler } = require('../netlify/functions/sms');
const { getCalendarClient } = require('../src/calendar');
const tz = require('../src/tz');

const cal = getCalendarClient();
const created = [];
const send = async (body) => {
  const h = createHandler({ skipSignature: true }); // local-test bypass only
  const p = new URLSearchParams({ From: '+15550001111', To: '+12272399416', Body: body });
  const r = await h({ httpMethod: 'POST', headers: {}, body: p.toString() });
  return r.body.replace(/^.*<Message>/, '').replace(/<\/Message>.*$/, '');
};
const fmt = (e) => `${e.summary} | ${e.start.dateTime || e.start.date} -> ${e.end.dateTime || e.end.date}`;

(async () => {
  const now = new Date();
  const today = tz.denverDateString(now);
  const tomorrow = tz.addDays(today, 1);
  const start = tz.denverWallToDate(...tomorrow.split('-').map(Number), 9, 0);
  const end = new Date(start.getTime() + 90 * 60000);
  const pre = (await cal.events.list({ calendarId: 'primary', timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 14 * 864e5).toISOString(), singleEvents: true, q: 'johnson' })).data.items || [];
  console.log('Pre-existing events matching "johnson" in next 14d:', pre.length);
  const preMike = ((await cal.events.list({ calendarId: 'primary', timeMin: tz.denverWallToDate(...today.split('-').map(Number)).toISOString(), timeMax: tz.denverWallToDate(...tz.addDays(today, 1).split('-').map(Number)).toISOString(), singleEvents: true, q: 'Mike out' })).data.items || []);
  console.log('Pre-existing "Mike out" today:', preMike.length);
  try {
    const ins = await cal.events.insert({ calendarId: 'primary', resource: {
      summary: 'Johnson · lawn', description: 'HeadingOver TEST event - safe to delete',
      start: { dateTime: start.toISOString(), timeZone: tz.TZ }, end: { dateTime: end.toISOString(), timeZone: tz.TZ } } });
    created.push(ins.data.id);
    console.log('CREATED   :', fmt(ins.data));

    const msg = "push johnson to thurs after lunch, mike's sick";
    const reply1 = await send(msg);
    console.log('TEXT      :', msg);
    console.log('REPLY 1   :', reply1);

    const j = (await cal.events.get({ calendarId: 'primary', eventId: ins.data.id })).data;
    console.log('JOHNSON   :', fmt(j));
    const mikes = (await cal.events.list({ calendarId: 'primary', timeMin: tz.denverWallToDate(...today.split('-').map(Number)).toISOString(), timeMax: tz.denverWallToDate(...tomorrow.split('-').map(Number)).toISOString(), singleEvents: true, q: 'Mike out' })).data.items || [];
    for (const m of mikes) if (!preMike.find((x) => x.id === m.id)) created.push(m.id);
    console.log('MIKE OUT  :', mikes.map(fmt));

    const dur = (new Date(j.end.dateTime) - new Date(j.start.dateTime)) / 60000;
    const jp = tz.denverParts(new Date(j.start.dateTime));
    const checks = {
      'Johnson now Thursday 1:00 PM Denver': jp.weekday === 'Thu' && jp.hour === 13 && jp.minute === 0,
      'Johnson duration kept (90 min)': dur === 90,
      'Johnson in the future & same event id': new Date(j.start.dateTime) > now,
      'exactly one all-day "Mike out" today': mikes.filter((m) => m.start.date === today && m.summary === 'Mike out').length === 1,
    };

    const reply2 = await send(msg);
    console.log('REPLY 2 (same text again, idempotency):', reply2);
    const mikes2 = (await cal.events.list({ calendarId: 'primary', timeMin: tz.denverWallToDate(...today.split('-').map(Number)).toISOString(), timeMax: tz.denverWallToDate(...tomorrow.split('-').map(Number)).toISOString(), singleEvents: true, q: 'Mike out' })).data.items || [];
    checks['second run did not duplicate "Mike out"'] = mikes2.length === mikes.length;
    console.log(checks);
    process.exitCode = Object.values(checks).every(Boolean) ? 0 : 1;
  } finally {
    for (const id of new Set(created)) {
      try { await cal.events.delete({ calendarId: 'primary', eventId: id }); console.log('DELETED   :', id.slice(0, 6) + '…'); }
      catch (e) { console.log('DELETE FAILED for', id.slice(0, 6) + '…', e.message); }
    }
  }
})().catch((e) => { console.error('LIVE TEST ERROR:', e.message); process.exitCode = 1; });
