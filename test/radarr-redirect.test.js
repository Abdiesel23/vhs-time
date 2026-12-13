// The Radarr API key never follows a redirect: an address that redirects (a proxy's sign-in page, say) is refused with
// a clear message, and the server it points to never sees the key. Real servers and Node's real fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createRadarr } = require('../src/radarr');

const KEY = 'a'.repeat(32);
function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('an address that redirects: refused, and the other server never gets the key', async () => {
  const seenElsewhere = [];
  const other = await listen((req, res) => {
    seenElsewhere.push(req.headers['x-api-key'] || '(no key)');
    res.setHeader('content-type', 'text/html');
    res.end('<html>Sign in</html>');
  });
  const otherAddr = `http://127.0.0.1:${other.address().port}`;
  const proxy = await listen((req, res) => {
    res.writeHead(302, { location: `${otherAddr}/flows/sign-in?next=${encodeURIComponent(req.url)}` });
    res.end();
  });
  const url = `http://127.0.0.1:${proxy.address().port}`;
  const r = createRadarr({
    settings: { get: (_k, d) => d, getSecret: () => '' },
    env: { RADARR_URL: url, RADARR_API_KEY: KEY },
  });
  try {
    await assert.rejects(r.call('GET', '/system/status'), (e) => {
      assert.match(
        e.message,
        new RegExp(
          `sends requests on to ${otherAddr.replace(/[.]/g, '\\.')}, so it isn't Radarr's own address \\(the API key was not sent there\\)`,
        ),
      );
      assert.doesNotMatch(e.message, /flows|sign-in|next=/, 'only where it points, not the details');
      return true;
    });
    assert.deepEqual(seenElsewhere, [], 'the other server was never contacted');
    assert.equal(r.view().last.ok, false);
  } finally {
    proxy.close();
    other.close();
  }
});

test("Radarr's own address answers as before", async () => {
  const radarr = await listen((req, res) => {
    assert.equal(req.headers['x-api-key'], KEY);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ version: '5.14.0' }));
  });
  const url = `http://127.0.0.1:${radarr.address().port}`;
  const r = createRadarr({
    settings: { get: (_k, d) => d, getSecret: () => '' },
    env: { RADARR_URL: url, RADARR_API_KEY: KEY },
  });
  try {
    assert.deepEqual(await r.call('GET', '/system/status'), { version: '5.14.0' });
  } finally {
    radarr.close();
  }
});
