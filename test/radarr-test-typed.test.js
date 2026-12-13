// "Test connection" keeps the typed Radarr address and key when they work, and puts the saved ones back when they
// don't, so a typo can't break a working setup.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRadarr } = require('../src/radarr');

const GOOD = 'a'.repeat(32),
  WRONG = 'b'.repeat(32);
function setup() {
  const store = { radarr: { url: 'http://radarr.good:7878', enabled: true }, 'radarr.key': GOOD };
  const settings = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => (store[k] = v),
    getSecret: (k) => store[k] || '',
    setSecret: (k, v) => (store[k] = v),
  };
  // only the good address with the good key answers
  const fetchImpl = async (url, opts) => {
    if (!url.startsWith('http://radarr.good:7878/')) throw new Error('ECONNREFUSED');
    if (opts.headers['X-Api-Key'] !== GOOD) return { ok: false, status: 401, json: async () => ({}) };
    const body = url.includes('/system/status') ? { version: '5.14.0' } : [];
    return { ok: true, status: 200, redirected: false, text: async () => JSON.stringify(body), json: async () => body };
  };
  return { store, r: createRadarr({ settings, env: {}, fetchImpl }) };
}

test('a mistyped address: the test fails and the working address stays', async () => {
  const { store, r } = setup();
  await assert.rejects(
    r.tryTyped({ url: 'http://radarr.typo:7878' }, () => r.test()),
    /Could not reach Radarr/,
  );
  assert.equal(store.radarr.url, 'http://radarr.good:7878');
  assert.equal(store['radarr.key'], GOOD);
  assert.equal(r.view().last, null, 'the status card is not left showing the failed test');
});

test('a wrong key: the test fails and the working key stays', async () => {
  const { store, r } = setup();
  await assert.rejects(
    r.tryTyped({ apiKey: WRONG }, () => r.test()),
    /refused the API key/,
  );
  assert.equal(store['radarr.key'], GOOD);
});

test('values that work are kept', async () => {
  const { store, r } = setup();
  store.radarr.url = 'http://old.example:7878';
  const out = await r.tryTyped({ url: 'http://radarr.good:7878/' }, () => r.test());
  assert.equal(out.version, '5.14.0');
  assert.equal(store.radarr.url, 'http://radarr.good:7878');
});
