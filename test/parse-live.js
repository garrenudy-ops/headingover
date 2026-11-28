// Live parser check (uses ANTHROPIC_API_KEY, no calendar). Run: node test/parse-live.js
const { parseActions } = require('../src/parser');
(async () => {
  for (const t of ['push johnson to thurs after lunch, mike\'s sick', 'Smith lawn tomorrow 9am 2 hrs', 'cancel the davis job', 'tell me a joke']) {
    const r = await parseActions(t);
    console.log(JSON.stringify(t), '->', JSON.stringify(r.ok ? r.actions : r.error));
  }
})();
