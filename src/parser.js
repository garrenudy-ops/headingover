const Anthropic = require('@anthropic-ai/sdk');
const { TZ, denverParts, offsetString, denverDateString, addDays, parseDenverWall, toDenverISO } = require('./tz');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const INTENTS = ['book', 'reschedule', 'cancel', 'crew_out'];

let client;
function getClient() {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 9000, maxRetries: 1 });
  return client;
}

function buildSystem(now) {
  const p = denverParts(now);
  const today = denverDateString(now);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  const days = [];
  for (let i = 1; i <= 7; i++) {
    const d = addDays(today, i);
    const [y, m, dd] = d.split('-').map(Number);
    days.push(`${new Date(Date.UTC(y, m - 1, dd)).toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${d}`);
  }
  return `You read a home-service crew manager's text and return calendar actions.
Now: ${p.weekday} ${today} ${hh}:${mm}, ${TZ} (UTC${offsetString(now)}). Next days: ${days.join(', ')}.
Return ONLY JSON, even if nothing fits ({"actions":[]}): {"actions":[{"intent":"book"|"reschedule"|"cancel"|"crew_out"|"other","customerName":string|null,"serviceType":string|null,"startTime":"YYYY-MM-DDTHH:mm:00${offsetString(now)}"|null,"durationMinutes":number|null,"crewName":string|null,"date":"YYYY-MM-DD"|null,"notes":string|null}]}
Rules: one text can hold several actions, in order. Weekday names mean the next upcoming one from the list. reschedule: startTime is the NEW time. "after lunch"=13:00, "morning"=09:00, "afternoon"=14:00, "end of day"=16:00 when no clock time is given. crew_out: a crew member is sick or off; set crewName (first name, capitalized) and date (default today); no startTime. customerName is the customer's name as written. date only for crew_out, else null. notes only for extra details like an address or gate code, else null. Use null if unknown. Use "other" if nothing fits.`;
}

function stripFences(s) {
  let t = String(s || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (t[0] !== '{' && t[0] !== '[') {
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) t = t.slice(a, b + 1);
  }
  return t;
}

const str = (v, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function normalize(raw, now) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw && raw.actions) ? raw.actions : [];
  const out = [];
  for (const a of list.slice(0, 6)) {
    if (!a || !INTENTS.includes(a.intent)) continue;
    const act = {
      intent: a.intent,
      customerName: str(a.customerName, 60),
      serviceType: str(a.serviceType, 60),
      crewName: str(a.crewName, 40),
      notes: str(a.notes, 300),
      durationMinutes: Number.isFinite(+a.durationMinutes) && +a.durationMinutes > 0 ? Math.min(+a.durationMinutes, 1440) : null,
      startTime: null,
      date: null,
    };
    // Treat the model's date/time digits as Denver wall time, then re-stamp the correct offset (DST-safe).
    const start = parseDenverWall(a.startTime);
    if (start) act.startTime = toDenverISO(start);
    act.date = /^\d{4}-\d{2}-\d{2}$/.test(a.date || '') ? a.date : denverDateString(now);
    out.push(act);
  }
  return out;
}

async function parseActions(text, now = new Date(), anthropic = null) {
  if (!anthropic && !process.env.ANTHROPIC_API_KEY) return { ok: false, error: 'No Anthropic API key', actions: [] };
  try {
    const msg = await (anthropic || getClient()).messages.create({
      model: MODEL,
      max_tokens: 350,
      thinking: { type: 'disabled' }, // this model thinks by default and would eat the token budget
      system: buildSystem(now),
      messages: [{ role: 'user', content: String(text).slice(0, 600) }],
    });
    const raw = (msg.content || []).map((b) => b.text || '').join('');
    const cleaned = stripFences(raw);
    if (!/[{\[]/.test(cleaned)) return { ok: true, actions: [] }; // model answered in prose: nothing actionable
    const data = JSON.parse(cleaned);
    return { ok: true, actions: normalize(data, now) };
  } catch (err) {
    console.error('Parser error:', err.message);
    return { ok: false, error: err.message, actions: [] };
  }
}

module.exports = { parseActions, stripFences, normalize, buildSystem, MODEL };
