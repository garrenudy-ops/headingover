const crypto = require('crypto');

// Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted(key+value...)))
function computeSignature(authToken, url, params) {
  const keys = [...new Set(params.keys())].sort();
  let data = url;
  for (const k of keys) data += k + params.getAll(k).sort().join('');
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}

function validSignature(authToken, signature, url, params) {
  if (!authToken || !signature) return false;
  const a = Buffer.from(computeSignature(authToken, url, params));
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { computeSignature, validSignature };
