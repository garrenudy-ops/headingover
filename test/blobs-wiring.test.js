// Exercises the REAL @netlify/blobs client (connectLambda + getStore) against a local mock of Netlify's edge blobs API,
// through the real handler. No Netlify account, no network beyond 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createHandler } = require('../netlify/functions/sms');
const { computeSignature } = require('../src/twilio-sig');

process.env.TWILIO_AUTH_TOKEN = 'test_token_not_real';
process.env.ALLOWED_FROM = '+15550001111';
const URL_ = 'https://headingover.com/.netlify/functions/sms';

test('handler persists START/JOIN/STOP through the real blobs client (edge mode)', async (t) => {
  const data = new Map(); const seen = [];
  const server = http.createServer((req, res) => {
    const key = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    seen.push([req.method, req.headers.authorization]);
    if (req.method === 'GET') { if (!data.has(key)) { res.statusCode = 404; return res.end(); } res.setHeader('etag', '"e"'); return res.end(data.get(key)); }
    if (req.method === 'PUT') {
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
        if (req.headers['if-none-match'] === '*' && data.has(key)) { res.statusCode = 412; return res.end(); }
        data.set(key, b); res.setHeader('etag', '"e"'); res.end();
      }); return;
    }
    res.statusCode = 405; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const blobs = Buffer.from(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token: 'fake-blobs-token' })).toString('base64');

  const h = createHandler({}); // production wiring: db comes from blobsStore(event)
  const send = async (from, body) => {
    const p = new URLSearchParams({ From: from, Body: body, MessageSid: 'SMx' });
    const r = await h({ httpMethod: 'POST', blobs, headers: { 'x-twilio-signature': computeSignature(process.env.TWILIO_AUTH_TOKEN, URL_, p), 'x-nf-site-id': 'site-123', 'x-nf-deploy-id': 'dep-1' }, body: p.toString() });
    return [...r.body.matchAll(/<Message>([\s\S]*?)<\/Message>/g)].map((m) => m[1]);
  };
  const start = await send('+15557770001', 'START');
  assert.strictEqual(start.length, 2);
  const code = /JOIN (\d{4}) to/.exec(start[1])[1];
  assert.match(start[0], /^HeadingOver Schedule Alerts: You&apos;re signed up/);
  assert.deepStrictEqual((await send('+15557770002', `JOIN ${code}`)).length, 1);
  assert.deepStrictEqual(await send('+15557770002', 'STOP'), []);
  const keys = [...data.keys()];
  assert.ok(keys.some((k) => k === `/site-123/site:headingover-optin/manager/+15557770001`), keys.join('\n'));
  assert.ok(keys.some((k) => k === `/site-123/site:headingover-optin/code/${code}`));
  assert.ok(keys.some((k) => k.includes('/site:headingover-optin/log/')));
  assert.strictEqual(JSON.parse(data.get('/site-123/site:headingover-optin/crew/+15557770002')).optedIn, false);
  assert.ok(seen.every(([, a]) => a === 'Bearer fake-blobs-token'));
});
