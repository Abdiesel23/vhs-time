// The basics: signed-in members get their page, strangers and members are kept out of admin routes.
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

(async () => {
  const admin = addUser('Ann', { admin: true });
  const member = addUser('Bob');
  assert.equal((await call(admin, 'GET', '/api/state')).status, 200);
  assert.equal((await call(null, 'GET', '/api/state')).status, 401);
  assert.equal((await call(member, 'GET', '/api/movies')).status, 403);
  // sessions from before 1.2 used the cookie name mc_session, and still work
  assert.equal((await call({ ...member, cookieName: 'mc_session' }, 'GET', '/api/state')).status, 200);
  const settings = (await call(admin, 'GET', '/api/admin/settings')).body;
  for (const k of ['mail', 'timing', 'video', 'radarr', 'subtitles', 'movieInfo', 'backup', 'notifyEvents'])
    assert.ok(k in settings, k);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
