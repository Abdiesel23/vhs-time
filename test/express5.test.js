// Express 5 checks that run anywhere (the real-server test runs them against real Express on GitHub).
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness'); // first: it sets up the test settings the app needs
const { httpStatus, err } = require('../src/web');

test('only real HTTP statuses reach res.status (Express 5 throws on anything else)', () => {
  for (const ok of [200, 400, 404, 413, 502, 999]) assert.equal(httpStatus(ok), ok);
  for (const bad of [undefined, null, 0, 99, 1000, 404.5, '404', 'ENOENT', NaN]) assert.equal(httpStatus(bad), 500);
  let sent;
  const res = {
    status(s) {
      if (!Number.isInteger(s) || s < 100 || s > 999) throw new RangeError(`Invalid status code: ${s}`); // as Express 5
      sent = s;
      return this;
    },
    json() {
      return this;
    },
  };
  assert.doesNotThrow(() => err(res, 'ENOENT', 'x'));
  assert.equal(sent, 500);
});

test('a change sent with no body is handled (Express 5 leaves the body undefined)', async () => {
  const u = addUser('NoBody');
  const r = await call(u, 'PUT', '/api/me/prefs');
  assert.ok(r.status < 500, `status ${r.status}: ${JSON.stringify(r.body)}`);
});
