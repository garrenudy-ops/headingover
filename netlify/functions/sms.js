const { parseActions } = require('../../src/parser');
const { runActions } = require('../../src/calendar');
const { validSignature } = require('../../src/twilio-sig');
const { OptInDb, blobsStore } = require('../../src/optin');
const M = require('../../src/messages');

const PUBLIC_URL = process.env.SMS_PUBLIC_URL || 'https://headingover.com/.netlify/functions/sms';

const STOP_WORDS = ['STOP', 'STOPALL', 'STOP ALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT'];
const START_WORDS = ['START', 'UNSTOP'];
const JOIN_RE = /^JOIN(?:\s+|(?=\d))(.*)$/;

const escapeXml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function twiml(reply) {
  const list = (Array.isArray(reply) ? reply : [reply]).filter(Boolean);
  const inner = list.map((m) => `<Message>${escapeXml(m)}</Message>`).join('');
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

// opts: { skipSignature, parseActions, runActions, anthropic, calendar, db, now } — overrides are for local tests only.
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
    const sid = params.get('MessageSid') || params.get('SmsSid') || null;
    const keyword = body.toUpperCase().replace(/[.!\s]+$/g, '').replace(/\s+/g, ' ');
    console.log(`SMS from ***${from.slice(-4)} (${body.length} chars)`);

    let dbPromise;
    const getDb = () => (dbPromise = dbPromise || (opts.db ? Promise.resolve(opts.db) : blobsStore(event).then((kv) => new OptInDb(kv))));
    const meta = { body, sid };

    // --- Opt-out: record it, say nothing (Twilio sends the unsubscribe confirmation) ---
    if (STOP_WORDS.includes(keyword)) {
      try { await (await getDb()).optOut(from, meta); } catch (e) { console.error('opt-out record failed:', e.message); }
      return twiml('');
    }

    // --- HELP: any number ---
    if (keyword === 'HELP') {
      try { await (await getDb()).logHelp(from, meta); } catch (e) { console.error('help log failed:', e.message); }
      return twiml(M.HELP);
    }

    // --- START / UNSTOP: any number becomes a manager with a stable 4-digit crew code ---
    if (START_WORDS.includes(keyword)) {
      try {
        const mgr = await (await getDb()).startManager(from, meta);
        return twiml([M.OPT_IN, `${M.forwardLine(mgr.code)}\n${M.forwardLink(mgr.code)}`]);
      } catch (e) {
        console.error('START failed:', e.message);
        return twiml(M.TRY_AGAIN); // never confirm an opt-in we couldn't record
      }
    }

    // --- JOIN <code>: any number opts itself in as crew of that manager ---
    const join = JOIN_RE.exec(keyword);
    if (keyword === 'JOIN' || join) {
      try {
        const r = await (await getDb()).joinCrew(from, join ? join[1].trim() : '', meta);
        return twiml(r.ok ? M.OPT_IN : M.BAD_CODE);
      } catch (e) {
        console.error('JOIN failed:', e.message);
        return twiml(M.TRY_AGAIN);
      }
    }

    // Twilio treats YES like START when someone is re-subscribing; we send nothing.
    if (keyword === 'YES') return twiml('');

    // --- Everything else: calendar commands, ALLOWED_FROM managers only, and only if opted in ---
    const allowed = (process.env.ALLOWED_FROM || '').split(',').map((s) => s.trim()).filter(Boolean);
    const isAllowed = allowed.includes(from);

    let status = null;
    try { status = await (await getDb()).status(from); } catch (e) { console.error('status lookup failed:', e.message); }
    if (status && status.optedOut) return twiml(''); // they opted out: send nothing

    if (!isAllowed) return twiml(M.NOT_SET_UP);
    if (!status) return twiml(M.TRY_AGAIN);
    if (!status.manager || !status.manager.optedIn) return twiml(M.NEED_START);

    if (!body) return twiml(`HeadingOver: Text me a job, like "Johnson lawn Thu 9am".`);

    const now = opts.now ? opts.now() : new Date();
    const parsed = await parse(body, now);
    if (!parsed.ok) return twiml("HeadingOver: Sorry, I couldn't read that. Try again in a minute.");
    if (!parsed.actions.length) return twiml('HeadingOver: Not sure what to do with that. Try "move Johnson to Thu 1pm".');

    const results = await run(parsed.actions, now);
    return twiml(`HeadingOver: ${composeReply(parsed.actions, results)}`.slice(0, 320));
  };
}

exports.handler = createHandler();
exports.createHandler = createHandler;
exports.escapeXml = escapeXml;
