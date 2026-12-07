// Radarr's connection is only called good once its reply really is Radarr's data. An address that goes through a
// proxy or sign-in page answers "200 OK" with a web page; that used to show as connected, with a cryptic
// "Unexpected token <" error.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRadarr, RadarrError } = require('../src/radarr');

const settings = { get: (_k, d) => d, getSecret: () => '' };
const env = { RADARR_URL: 'http://radarr.example', RADARR_API_KEY: 'key' };
const reply = (status, body, extra = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  redirected: false,
  text: async () => body,
  json: async () => JSON.parse(body),
  ...extra,
});
const radarrWith = (res) => createRadarr({ settings, env, fetchImpl: async () => res });

test("Radarr's own data: the connection is good", async () => {
  const r = radarrWith(reply(200, JSON.stringify({ version: '5.14.0' })));
  assert.deepEqual(await r.call('GET', '/system/status'), { version: '5.14.0' });
  assert.equal(r.view().last.ok, true);
});

test('a web page instead of Radarr: a clear error, and the status says so', async () => {
  const page = '<!DOCTYPE html><html><body>Sign in</body></html>';
  const r = radarrWith(reply(200, page, { redirected: true }));
  await assert.rejects(r.call('GET', '/system/status'), (e) => {
    assert.ok(e instanceof RadarrError);
    assert.match(
      e.message,
      /answered, but not the way Radarr does \(it sent us to another page, perhaps a sign-in page\)/,
    );
    assert.match(e.message, /not one that goes through Authentik/);
    assert.doesNotMatch(e.message, /Unexpected token/);
    return true;
  });
  assert.equal(r.view().last.ok, false);
  assert.equal(r.view().last.error, "The address answered, but it isn't Radarr");
});

test('an empty or "no content" reply is still fine', async () => {
  assert.equal(await radarrWith(reply(204, '')).call('DELETE', '/queue/1'), null);
  assert.equal(await radarrWith(reply(200, '')).call('PUT', '/movie/1'), null);
});
