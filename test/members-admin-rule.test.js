// The Members page says where admin status comes from (the provider's admin group, ADMIN_EMAILS or both). Only admins
// are told, and only whether each rule is in use: never the group's name or the addresses.
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');

test('admins are told the rule in use: here the admin group', async () => {
  const s = (await call(ann, 'GET', '/api/state')).body;
  assert.deepEqual(s.adminRule, { group: true, emails: false });
  assert.ok(!JSON.stringify(s.adminRule).includes('admins'), "not the group's name");
});

test('members who are not admins are not told', async () => {
  const s = (await call(bo, 'GET', '/api/state')).body;
  assert.equal(s.adminRule, undefined);
});
