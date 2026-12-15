// Privacy: visitors' IP addresses are never saved (database, history) or shown (admin pages), and nothing members
// type is kept as they type it. The addresses below are used for TV links and streams, then searched for everywhere.
process.env.AUTO_CLEANUP = 'false';
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = 'x-real-ip';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { call, addUser, db, tick, ROOT } = require('./helpers/harness');

const ADDRS = ['198.51.100.23', '198.51.100.24', '198.51.100.25', '2001:db8::77'];
const ann = { ...addUser('Ann', { admin: true }), username: 'Ann' };
const bo = { ...addUser('Bo'), username: 'Bo' };
fs.writeFileSync(path.join(process.env.MEDIA_DIR, 'scream.mp4'), Buffer.alloc(200_000, 1));
const scream = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, year, used, file, prep_status) VALUES (2, 'Scream', 1996, 1, 'scream.mp4', 'ready')",
    )
    .run().lastInsertRowid,
);
db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(scream);

/** Every value in every table, as one string. */
const everything = () =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n');
const noAddress = (text, where) => {
  for (const a of ADDRS) assert.ok(!text.includes(a), `${where} contains ${a}`);
};

test('a TV link played from three places is switched off, without saving any address', async () => {
  const link = await call(bo, 'POST', `/api/cast/${scream}`, { device: 'Living room' });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const url = `/cast/${link.body.pass}/video.mp4`;
  assert.equal((await call(null, 'GET', url, null, { 'x-real-ip': ADDRS[0] })).status, 200);
  assert.equal((await call(null, 'GET', url, null, { 'x-real-ip': ADDRS[0] })).status, 200, 'same place again');
  assert.equal((await call(null, 'GET', url, null, { 'x-real-ip': ADDRS[1] })).status, 200, 'a second place is fine');
  assert.equal(
    (await call(null, 'GET', url, null, { 'x-real-ip': ADDRS[2] })).status,
    404,
    'a third place switches it off',
  );
  assert.equal((await call(null, 'GET', url, null, { 'x-real-ip': ADDRS[0] })).status, 404, 'and it stays off');
  const row = db.prepare('SELECT * FROM cast_passes').get();
  assert.equal(row.revoked, 1);
  assert.equal(row.ips, '[]');
});

test('streaming, the saved history and every admin page leave no address behind', async () => {
  // video sent to two viewers, counted the way the stream routes count it
  const { meterResponse } = require(path.join(ROOT, 'src', 'stream-meter.js'));
  for (const [u, addr, kind] of [
    [bo, ADDRS[3], 'browser'],
    [ann, ADDRS[0], 'tv'],
  ]) {
    const req = { ip: '203.0.113.5', get: (h) => ({ 'x-real-ip': addr })[h.toLowerCase()] };
    const res = { write: () => true, end: () => {} };
    meterResponse(req, res, {
      userId: u.id,
      username: u.username,
      movieId: scream,
      title: 'Scream',
      kind,
      device: 'Safari on iPhone',
      pass: kind === 'tv' ? 'p1' : undefined,
    });
    res.write(Buffer.alloc(5e5));
  }
  await tick(60_000); // the history is saved
  const sessions = db.prepare('SELECT COUNT(*) c FROM stream_sessions').get().c;
  assert.ok(sessions >= 2, `history saved (${sessions} sessions)`);
  noAddress(everything(), 'the database');
  for (const url of [
    '/api/admin/streams',
    '/api/admin/status',
    '/api/state',
    '/api/admin/push/audience',
    '/api/history',
    '/api/admin/settings',
  ]) {
    const r = await call(ann, 'GET', url, null, { 'x-real-ip': ADDRS[3] });
    assert.equal(r.status, 200, url);
    noAddress(JSON.stringify(r.body), url);
  }
});

test('the page code never keeps what is typed', () => {
  const js = fs
    .readdirSync(path.join(ROOT, 'public', 'js'))
    .map((f) => fs.readFileSync(path.join(ROOT, 'public', 'js', f), 'utf8'))
    .join('\n');
  // the only keyboard handlers: Escape closes a menu, arrow keys resize the player
  const keyHandlers = js.match(/addEventListener\('key(down|up|press)'/g) || [];
  assert.equal(keyHandlers.length, 2);
  assert.ok(
    !/key(down|up|press)[\s\S]{0,400}(localStore|sessionStore|api\()/.test(js),
    'no key handler saves or sends',
  );
  // what is saved in the browser: settings and the player, never text
  const saved = [...js.matchAll(/(?:localStore|sessionStore)\.set\('([\w-]+)'|localStore\.set\((\w+)/g)].map(
    (m) => m[1] || m[2],
  );
  for (const k of saved)
    assert.ok(
      [
        'vhs-signed-out',
        'vhs-left',
        'vhs-push-synced',
        'vhs-push-offered',
        'vhs-watch-mode',
        'vhs-resize-hint',
        'vhs-subs', // subtitles on or off: 'on' / 'off'
        'posKey',
        'k',
      ].includes(k),
      `browser storage: ${k}`,
    );
});

test('posters come through the app, and the page may load nothing from outside', async () => {
  db.prepare("UPDATE movies SET poster = 'https://image.tmdb.org/t/p/w342/scream.jpg' WHERE id = ?").run(scream);
  const st = await call(bo, 'GET', '/api/state');
  const text = JSON.stringify(st.body);
  assert.ok(!text.includes('https://image.tmdb.org'), 'no outside poster address reaches the page');
  assert.ok(text.includes('/img/poster?u='));
  assert.equal(
    (await call(bo, 'GET', `/img/poster?u=${encodeURIComponent('https://evil.example.com/x.jpg')}`)).status,
    404,
  );
  assert.equal(
    (await call(null, 'GET', `/img/poster?u=${encodeURIComponent('https://image.tmdb.org/t/p/x.jpg')}`)).status,
    401,
  );
  const csp = st.headers['Content-Security-Policy'] || st.headers['content-security-policy'];
  assert.match(csp, /img-src 'self' data:;/);
  const pp = st.headers['Permissions-Policy'] || st.headers['permissions-policy'];
  assert.match(pp, /camera=\(\)/);
  assert.match(pp, /geolocation=\(\)/);
});

test('chat older than last round, and spots in movies without files, are deleted', async () => {
  // three more rounds: the oldest one's chat goes, last round's and this round's stay
  const [oldest, last, current] = ['done', 'done', 'voting'].map((status) =>
    Number(db.prepare('INSERT INTO weeks (status) VALUES (?)').run(status).lastInsertRowid),
  );
  for (const w of [oldest, last, current])
    db.prepare(
      "INSERT INTO chat (week_id, user_id, kind, body, created_at) VALUES (?, ?, 'msg', 'hi', datetime('now'))",
    ).run(w, bo.id);
  const fileless = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (9, 'Gone', 1)").run().lastInsertRowid,
  );
  for (const m of [scream, fileless])
    db.prepare("INSERT INTO positions (user_id, movie_id, seconds, updated_at) VALUES (?, ?, 60, datetime('now'))").run(
      bo.id,
      m,
    );
  await tick(3600_000);
  const chatWeeks = db
    .prepare('SELECT DISTINCT week_id FROM chat ORDER BY week_id')
    .all()
    .map((r) => r.week_id);
  assert.deepEqual(chatWeeks, [last, current]);
  const spots = db
    .prepare('SELECT movie_id FROM positions')
    .all()
    .map((r) => r.movie_id);
  assert.deepEqual(spots, [scream], 'the spot in a movie without a file is gone');
});
