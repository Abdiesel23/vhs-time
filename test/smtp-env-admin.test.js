// The admin Settings page and status card say SMTP isn't working, and why, when an SMTP setting in .env can't be read.
process.env.SMTP_HOST = 'smtp.example.com';
process.env.SMTP_USER = 'club@example.com';
process.env.SMTP_PASSWORD = 'p';
process.env.SMTP_SECURE = 'maybe';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });

test('settings and status both carry the problem', async () => {
  const s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.emailReady, false);
  assert.match(s.mail.problems.join(' '), /SMTP_SECURE is "maybe"/);
  const st = (await call(ann, 'GET', '/api/admin/status')).body;
  assert.equal(st.email.ready, false);
  assert.match(st.email.problems.join(' '), /SMTP_SECURE is "maybe"/);
});
