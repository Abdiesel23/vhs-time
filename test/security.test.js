// Members can't reach admin routes or see secrets; other sites can't act for a signed-in member.
process.env.AUTO_CLEANUP = 'false';
const assert = require('node:assert/strict');
const { call, addUser, db, routes } = require('./helpers/harness');
(async () => {
  const ann = addUser('Ann', { admin: true });
  const bob = addUser('Bob');
  // 1. every admin route answers a member with 403 and a stranger with 401 (read from what the app registered, so new
  //    routes are covered too), and every other route needs sign-in unless it's on the short public list
  const named = (r, n) => r.fns.some((f) => f.name === n);
  const real = routes.filter((r) => r.method !== 'USE' && r.method !== 'OPTIONS' && r.path);
  const adminRoutes = real.filter((r) => named(r, 'adminOnly'));
  assert.ok(adminRoutes.length > 35, `found ${adminRoutes.length} admin routes`);
  for (const r of adminRoutes) {
    const url = r.path.replace(/:\w+/g, '1');
    assert.equal(
      (await call(bob, r.method, url, {})).status,
      403,
      `${r.method} ${r.path} gave a member the wrong answer`,
    );
    assert.equal(
      (await call(null, r.method, url, {})).status,
      401,
      `${r.method} ${r.path} gave a stranger the wrong answer`,
    );
  }
  const PUBLIC = [
    '/healthz',
    '/api/config',
    '/auth/login',
    '/auth/callback',
    '/api/logout',
    '/vendor/hls.js',
    '/cast/:pass/:name',
    '/v/:pass/:name', // the direct video address: the pass is the permission (see video-address.test.js)
    '/v/check', // the Settings check for that address: answers only that it's this app
    '/',
    '/index.html',
    '/js/:tag/:name', // the page's own scripts, public like every other static file (no member data)
  ];
  for (const r of real)
    if (!named(r, 'auth') && !PUBLIC.includes(r.path)) assert.fail(`${r.method} ${r.path} has no sign-in check`);

  // 2. secrets are never sent back, even to admins
  await call(ann, 'PUT', '/api/admin/settings', {
    movieInfo: { omdbKey: 'OMDB-SECRET-123', tmdbKey: 'TMDB-SECRET-456' },
    subtitles: { apiKey: 'OS-KEY-789', username: 'osuser', password: 'OS-PASS-000' },
    mail: { host: 'smtp.example.com', port: 587, secure: false, user: 'me@example.com', from: '', fromName: '' },
    password: 'SMTP-PASS-111',
  });
  const view =
    JSON.stringify((await call(ann, 'GET', '/api/admin/settings')).body) +
    JSON.stringify((await call(ann, 'GET', '/api/admin/status')).body);
  for (const secret of ['OMDB-SECRET-123', 'TMDB-SECRET-456', 'OS-KEY-789', 'OS-PASS-000', 'SMTP-PASS-111'])
    assert.ok(!view.includes(secret), `${secret} leaked`);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM settings').all()).includes('SMTP-PASS-111'), 'stored encrypted');

  // 3. what a member's page state holds
  db.prepare(
    "INSERT INTO movies (id, title, used, file, prep_status, prep_error, prep_note) VALUES (50, 'Heat', 1, 'Heat (1995)/Heat.mkv', 'failed', 'ffmpeg failed on /media/Heat (1995)/Heat.mkv', 'Converted on the CPU: /dev/dri missing')",
  ).run();
  db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('awaiting', 'Crime', ?, 50)").run(bob.id);
  db.prepare("UPDATE users SET contact_email = 'bob@private.example', email = 'bob@idp.example' WHERE id = ?").run(
    bob.id,
  );
  db.prepare("UPDATE users SET contact_email = 'ann@private.example' WHERE id = ?").run(ann.id);
  const st = (await call(bob, 'GET', '/api/state')).body;
  const sj = JSON.stringify(st);
  assert.ok(!sj.includes('ann@private.example'), "other members' emails aren't shared");
  assert.ok(!sj.includes('/media/') && !sj.includes('/dev/dri'), 'no server paths or errors');
  assert.equal(st.week.movie.prep.error, 'The video could not be prepared. An admin has been told.');
  assert.equal(st.week.radarrProblems, undefined);
  assert.ok(
    JSON.stringify((await call(ann, 'GET', '/api/state')).body).includes('/media/Heat'),
    'admins still see the details',
  );
  const sr = await call(bob, 'GET', '/stream/50');
  assert.equal(sr.status, 409);
  assert.ok(!sr.body.error.includes('/media/'), 'stream error hides the path from members');

  // 4. movie search errors don't show members server details
  db.prepare("UPDATE weeks SET status = 'picking', movie_id = NULL WHERE movie_id = 50").run();
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { clearTmdb: true, clearOmdb: true } });
  await call(ann, 'PUT', '/api/admin/settings', {
    radarr: {
      enabled: true,
      url: 'http://10.9.8.7:7878',
      apiKey: 'abcdefabcdefabcdefabcdef12345678',
      profileId: 1,
      rootFolder: '/vhs',
    },
  });
  const memberErr = (await call(bob, 'GET', '/api/movies/search?q=alien')).body.error;
  const adminErr = (await call(ann, 'GET', '/api/movies/search?q=alien2')).body.error;
  assert.ok(!memberErr.includes('10.9.8.7'), `member sees: ${memberErr}`);
  assert.ok(adminErr.includes('10.9.8.7'), 'the admin sees the real reason');

  // 5. other websites can't act for a signed-in member (cross-site request forgery)
  const evil = { origin: 'https://evil.example' };
  assert.equal((await call(ann, 'POST', '/api/week/finish', {}, evil)).status, 403);
  assert.equal((await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { source: 'omdb' } }, evil)).status, 403);
  assert.equal((await call(bob, 'POST', '/api/week/vote', { genre: 'Drama' }, { origin: 'null' })).status, 403);
  assert.equal(
    (await call(bob, 'POST', '/api/week/vote', { genre: 'Drama' }, { origin: 'https://sub.movies.example.com' }))
      .status,
    403,
    'not even a subdomain',
  );
  assert.notEqual(
    (await call(bob, 'PUT', '/api/me/prefs', { inRotation: true }, { origin: 'https://movies.example.com' })).status,
    403,
    'our own pages work',
  );
  assert.notEqual(
    (await call(bob, 'PUT', '/api/me/prefs', { inRotation: true })).status,
    403,
    'no Origin (not from a browser page) works',
  );
  assert.equal(
    (await call(bob, 'GET', '/api/state', null, evil)).status,
    200,
    "reading is unaffected (other sites can't read the answer anyway)",
  );

  // 6. member-only checks on shared routes
  db.prepare("INSERT INTO movies (id, title, used) VALUES (60, 'Unpicked', 0)").run();
  assert.equal((await call(bob, 'GET', '/stream/60')).status, 403);
  assert.equal((await call(bob, 'GET', '/poster/60')).status, 404);
  assert.equal((await call(bob, 'PUT', '/api/week/second-night', { at: null })).status, 400);
  console.log('security tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
