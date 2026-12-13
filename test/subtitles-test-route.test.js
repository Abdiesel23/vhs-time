// The Settings page's OpenSubtitles "Test" button, end to end: a key OpenSubtitles turns down is not kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const realFetch = globalThis.fetch;
test.after(() => (globalThis.fetch = realFetch));

test('a key OpenSubtitles turns down is not saved', async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    statusText: '',
    json: async () => ({ message: 'Invalid API key' }),
  });
  const res = await call(ann, 'POST', '/api/admin/subtitles/test', { apiKey: 'typo' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /check the API key/);
  const after = (await call(ann, 'GET', '/api/admin/settings')).body.subtitles;
  assert.equal(after.hasApiKey, false);
});
