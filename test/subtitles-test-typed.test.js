// OpenSubtitles "Test" keeps a typed key and login when they work, and puts the saved ones back when they don't, so a
// typo can't quietly break automatic subtitles.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSubtitles } = require('../src/subtitles');

function setup() {
  const store = { 'subs.key': 'goodkey', 'subs.user': 'ann', 'subs.pass': 'goodpass', 'subs.auto': true };
  const settings = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => (store[k] = v),
    getSecret: (k) => store[k] || '',
    setSecret: (k, v) => (store[k] = v),
  };
  const reply = (status, body) => ({ ok: status < 400, status, statusText: '', json: async () => body });
  const fetchFn = async (url, opts) => {
    if (opts.headers['Api-Key'] !== 'goodkey') return reply(401, { message: 'Invalid API key' });
    if (url.endsWith('/login')) {
      const b = JSON.parse(opts.body);
      return b.username === 'ann' && b.password === 'goodpass'
        ? reply(200, { token: 't', base_url: 'api.opensubtitles.com' })
        : reply(401, { message: 'Wrong login' });
    }
    if (url.endsWith('/infos/user')) return reply(200, { data: { remaining_downloads: 20, level: 'Sub leecher' } });
    return reply(200, { data: [] });
  };
  return { store, subs: createSubtitles({ settings, fetchFn, log: { warn() {}, log() {} } }) };
}

test('a mistyped API key: the test fails and the working key stays', async () => {
  const { store, subs } = setup();
  await assert.rejects(
    subs.tryTyped({ apiKey: 'typo' }, () => subs.test()),
    /check the API key/,
  );
  assert.equal(store['subs.key'], 'goodkey');
});

test('a wrong password, with automatic subtitles switched off: everything goes back', async () => {
  const { store, subs } = setup();
  await assert.rejects(subs.tryTyped({ username: 'bo', password: 'nope', auto: false }, () => subs.test()));
  assert.deepEqual([store['subs.user'], store['subs.pass'], store['subs.auto']], ['ann', 'goodpass', true]);
  assert.equal((await subs.test()).signedIn, true, 'the old login still works afterwards');
});

test('values that work are kept', async () => {
  const { store, subs } = setup();
  store['subs.key'] = 'oldkey';
  const out = await subs.tryTyped({ apiKey: 'goodkey', auto: false }, () => subs.test());
  assert.equal(out.remaining, 20);
  assert.equal(store['subs.key'], 'goodkey');
  assert.equal(store['subs.auto'], false);
});
