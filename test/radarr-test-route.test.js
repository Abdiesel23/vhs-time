// The Settings page's "Test connection" button, end to end: a Radarr address that can't be reached is not kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });

test("an address that can't be reached is not saved", async () => {
  const before = (await call(ann, 'GET', '/api/admin/settings')).body.radarr.url;
  const res = await call(ann, 'POST', '/api/admin/radarr/test', {
    url: 'http://127.0.0.1:1',
    apiKey: 'c'.repeat(32),
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Could not reach Radarr/);
  const after = (await call(ann, 'GET', '/api/admin/settings')).body.radarr;
  assert.equal(after.url, before);
  assert.equal(after.hasApiKey, false);
});
