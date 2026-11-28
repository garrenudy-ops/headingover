const { parseActions } = require('../../src/parser');
const { runActions } = require('../../src/calendar');
const { validSignature } = require('../../src/twilio-sig');

const PUBLIC_URL = process.env.SMS_PUBLIC_URL || 'https://headingover.com/.netlify/functions/sms';

const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT'];
const START_WORDS = ['START', 'UNSTOP', 'YES'];
const HELP_TEXT = 'HeadingOver: text a job like "push Johnson to Thu 1pm" and it lands on your Google Calendar. Help: hello@headingover.com. Msg & data rates may apply. Reply STOP to opt out.';

const escapeXml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function twiml(reply) {
  const inner = reply ? `<Message>${escapeXml(reply)}</Message>` : '';
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/xml' },
    body: `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`,
  };
}

function header(event, name) {
  const h = event.headers || {};
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
}

function composeReply(actions, results) {
  if (!results.length) return null;
  const allOk = results.every((r) => r.ok);
  const body = results.map((r) => `${r.text}.`).join(' ');
  return (allOk ? `Done. ${body}` : body).slice(0, 320);
}

// opts: { skipSignature, parseActions, runActions, anthropic, calendar, now } — overrides are for local tests only.
function createHandler(opts = {}) {
  const parse = opts.parseActions || ((t, n) => parseActions(t, n, opts.anthropic));
  const run = opts.runActions || ((a, n) => runActions(a, n, opts.calendar));

  return async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };

    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf-8') : event.body || '';
    const params = new URLSearchParams(raw);

    if (!opts.skipSignature) {
      const ok = validSignature(process.env.TWILIO_AUTH_TOKEN, header(event, 'X-Twilio-Signature'), PUBLIC_URL, params);
      if (!ok) {
        console.warn('Rejected request: bad Twilio signature');
        return { statusCode: 403, body: 'Forbidden' };
      }
    }

    const from = (params.get('From') || '').trim();
    const body = (params.get('Body') || '').trim();
    const keyword = body.toUpperCase().replace(/[.!\s]+$/g, '').replace(/\s+/g, ' ');
    console.log(`SMS from ***${from.slice(-4)} (${body.length} chars)`);

    if (STOP_WORDS.includes(keyword) || START_WORDS.includes(keyword)) return twiml(''); // Twilio handles these itself
    if (keyword === 'HELP' || keyword === 'INFO') return twiml(HELP_TEXT);

    const allowed = (process.env.ALLOWED_FROM || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(from)) return twiml("This number isn't set up yet.");

    if (!body) return twiml('Text me a job, like "Johnson lawn Thu 9am".');

    const now = opts.now ? opts.now() : new Date();
    const parsed = await parse(body, now);
    if (!parsed.ok) return twiml("Sorry, I couldn't read that. Try again in a minute.");
    if (!parsed.actions.length) return twiml('Not sure what to do with that. Try "move Johnson to Thu 1pm".');

    const results = await run(parsed.actions, now);
    return twiml(composeReply(parsed.actions, results));
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
exports.escapeXml = escapeXml;
