// A Radarr address that redirects only stops Radarr: the rest of the app keeps working, and the admin status card
// shows what's wrong.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

let proxy;
test.before(async () => {
  proxy = await new Promise((resolve) => {
    const s = http
      .createServer((req, res) => {
        res.writeHead(302, { location: 'https://auth.example.com/flows/sign-in' });
        res.end();
      })
      .listen(0, '127.0.0.1', () => resolve(s));
  });
});
test.after(() => proxy && proxy.close());

test('Radarr shows the problem; the club carries on', async () => {
  process.env.RADARR_URL = `http://127.0.0.1:${proxy.address().port}`;
  process.env.RADARR_API_KEY = 'a'.repeat(32);
  const { call, addUser } = require('./helpers/harness');
  const ann = addUser('Ann', { admin: true });
  const bo = addUser('Bo');

  const t = await call(ann, 'POST', '/api/admin/radarr/test', {});
  assert.equal(t.status, 400);
  assert.match(t.body.error, /sends requests on to https:\/\/auth\.example\.com, so it isn't Radarr's own address/);

  const st = (await call(ann, 'GET', '/api/admin/status')).body;
  assert.equal(st.radarr.last.ok, false);
  assert.equal(st.radarr.last.error, "The address redirects, so it isn't Radarr's own");

  // everything else still works
  assert.equal((await call(bo, 'GET', '/api/state')).status, 200);
  assert.equal((await call(ann, 'POST', '/api/week/start')).status, 200);
  assert.equal((await call(bo, 'GET', '/api/state')).body.week.status, 'voting');
});
