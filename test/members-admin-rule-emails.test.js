// With ADMIN_EMAILS set as well as the admin group, the Members page says both count, without the addresses.
process.env.ADMIN_EMAILS = 'ann@example.com';
process.env.ALLOWED_EMAILS = 'bo@example.com';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });

test('both rules are reported, and no address is sent', async () => {
  const s = (await call(ann, 'GET', '/api/state')).body;
  assert.deepEqual(s.adminRule, { group: true, emails: true });
  assert.ok(!JSON.stringify(s.adminRule).includes('@'));
});
