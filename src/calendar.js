const { google } = require('googleapis');
const { TZ, denverDateString, addDays, denverWallToDate, formatWhen, formatDay } = require('./tz');

const CAL_ID = () => process.env.GOOGLE_CALENDAR_ID || 'primary';
// "johnson" -> "Johnson", "JOHNSON" -> "Johnson", "McDonald" stays.
const cap = (s) => (s ? s.split(' ').map((w) => (w === w.toUpperCase() ? w.toLowerCase() : w)).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : s);

function hasCredentials() {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);
}

function getCalendarClient() {
  // The redirect URI must match the one that issued the refresh token.
  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI || 'http://localhost:8765/callback'
  );
  oauth2Client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return google.calendar({ version: 'v3', auth: oauth2Client });
}

function eventTimes(startIso, durationMinutes) {
  const start = new Date(startIso);
  const end = new Date(start.getTime() + (durationMinutes || 60) * 60000);
  return {
    start: { dateTime: start.toISOString(), timeZone: TZ },
    end: { dateTime: end.toISOString(), timeZone: TZ },
  };
}

// Next 14 days, timed events only, summary contains the customer name (case-insensitive).
async function findUpcoming(cal, customerName, now) {
  const needle = customerName.toLowerCase();
  const res = await cal.events.list({
    calendarId: CAL_ID(),
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + 14 * 86400000).toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: 250,
  });
  return (res.data.items || []).find(
    (e) => e.status !== 'cancelled' && e.start && e.start.dateTime && (e.summary || '').toLowerCase().includes(needle)
  );
}

async function book(cal, a) {
  const summary = `${a.customerName} · ${a.serviceType || 'Job'}`;
  const res = await cal.events.insert({
    calendarId: CAL_ID(),
    resource: {
      summary,
      description: a.notes || undefined,
      ...eventTimes(a.startTime, a.durationMinutes),
    },
  });
  return { ok: true, eventId: res.data.id, text: `${cap(a.customerName)} booked ${formatWhen(new Date(a.startTime))}` };
}

async function reschedule(cal, a, now) {
  const ev = await findUpcoming(cal, a.customerName, now);
  if (!ev) return { ok: false, text: `Couldn't find ${cap(a.customerName)} in the next 14 days` };
  const duration = (new Date(ev.end.dateTime) - new Date(ev.start.dateTime)) / 60000;
  await cal.events.patch({
    calendarId: CAL_ID(),
    eventId: ev.id,
    resource: eventTimes(a.startTime, duration),
  });
  return { ok: true, eventId: ev.id, text: `${cap(a.customerName)} moved to ${formatWhen(new Date(a.startTime), now)}` };
}

async function cancel(cal, a, now) {
  const ev = await findUpcoming(cal, a.customerName, now);
  if (!ev) return { ok: false, text: `Couldn't find ${cap(a.customerName)} in the next 14 days` };
  await cal.events.delete({ calendarId: CAL_ID(), eventId: ev.id });
  return { ok: true, text: `${cap(a.customerName)} cancelled` };
}

async function crewOut(cal, a, now) {
  const name = cap(a.crewName);
  const day = a.date || denverDateString(now);
  const summary = `${name} out`;
  const dayStart = denverWallToDate(...day.split('-').map(Number), 0, 0);
  const dayEnd = denverWallToDate(...addDays(day, 1).split('-').map(Number), 0, 0);
  const res = await cal.events.list({
    calendarId: CAL_ID(), timeMin: dayStart.toISOString(), timeMax: dayEnd.toISOString(),
    singleEvents: true, maxResults: 100,
  });
  const existing = (res.data.items || []).find(
    (e) => e.status !== 'cancelled' && e.start && e.start.date && (e.summary || '').toLowerCase() === summary.toLowerCase()
  );
  const body = {
    summary,
    description: a.notes || undefined,
    start: { date: day },
    end: { date: addDays(day, 1) },
    transparency: 'transparent',
  };
  let eventId;
  if (existing) {
    await cal.events.patch({ calendarId: CAL_ID(), eventId: existing.id, resource: body });
    eventId = existing.id;
  } else {
    eventId = (await cal.events.insert({ calendarId: CAL_ID(), resource: body })).data.id;
  }
  return { ok: true, eventId, text: `${name} marked out ${formatDay(day, now)}` };
}

// Run actions in order; each yields { ok, text }.
async function runActions(actions, now = new Date(), calClient = null) {
  if (!calClient && !hasCredentials()) return [{ ok: false, text: "Calendar isn't connected yet" }];
  const cal = calClient || getCalendarClient();
  const results = [];
  for (const a of actions) {
    try {
      if (a.intent === 'book') {
        if (!a.customerName || !a.startTime) { results.push({ ok: false, text: 'Need a name and time to book' }); continue; }
        results.push(await book(cal, a));
      } else if (a.intent === 'reschedule') {
        if (!a.customerName || !a.startTime) { results.push({ ok: false, text: 'Need a name and new time to move a job' }); continue; }
        results.push(await reschedule(cal, a, now));
      } else if (a.intent === 'cancel') {
        if (!a.customerName) { results.push({ ok: false, text: 'Need a name to cancel' }); continue; }
        results.push(await cancel(cal, a, now));
      } else if (a.intent === 'crew_out') {
        if (!a.crewName) { results.push({ ok: false, text: 'Who is out?' }); continue; }
        results.push(await crewOut(cal, a, now));
      }
    } catch (err) {
      console.error('Calendar error:', a.intent, err.message);
      results.push({ ok: false, text: `Couldn't update the calendar for ${cap(a.customerName || a.crewName || 'that')}` });
    }
  }
  return results;
}

module.exports = { runActions, getCalendarClient, hasCredentials, findUpcoming };
