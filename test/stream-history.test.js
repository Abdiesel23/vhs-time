// The Streams page's history: data per day for 30 days and who streamed what this round, saved once a minute so it
// survives restarts, carried on across a restart, and cleaned up (days after 30, sessions after the round).
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { call, addUser, db, tick, ROOT } = require('./helpers/harness');
const { meter, meterResponse } = require(path.join(ROOT, 'src', 'stream-meter.js'));

const minute = () => tick(60_000);
const hour = () => tick(3600_000);
const named = (u, username) => ({ ...u, username });
const ann = named(addUser('Ann', { admin: true }), 'Ann');
const bo = named(addUser('Bo'), 'Bo');
const cy = named(addUser('Cy'), 'Cy');
const di = named(addUser('Di'), 'Di');
// a break that ends in a month (a fixed date would end the break, and fail this test, once it had passed)
const BREAK_ENDS = new Date(Date.now() + 30 * 864e5).toISOString();
db.prepare('UPDATE users SET away = 1, away_until = ? WHERE id = ?').run(BREAK_ENDS, di.id);

const movie = (tmdb, title) =>
  Number(
    db.prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, 1996, 1)').run(tmdb, title)
      .lastInsertRowid,
  );
const alien = movie(1, 'Alien');
const scream = movie(2, 'Scream');
db.prepare(
  "INSERT INTO weeks (status, movie_id, picker_id, picked_at) VALUES ('done', ?, ?, datetime('now', '-20 days'))",
).run(alien, bo.id);
const week1 = Number(
  db
    .prepare(
      "INSERT INTO weeks (status, movie_id, picker_id, picked_at, ready_at) VALUES ('watching', ?, ?, datetime('now', '-3 days'), datetime('now', '-2 days'))",
    )
    .run(scream, cy.id).lastInsertRowid,
);

/** Some video sent to a viewer, the way the stream routes count it. */
function send(u, movieId, title, bytes, { ip = '10.0.0.5', device = 'Safari on iPhone', kind = 'browser', pass } = {}) {
  const req = { ip, get: () => '' };
  const res = { write: () => true, end: () => {} };
  meterResponse(req, res, { userId: u.id, username: u.username, movieId, title, kind, device, quality: '1080p', pass });
  res.write(Buffer.alloc(bytes));
  res.end();
}
const streams = async () => (await call(ann, 'GET', '/api/admin/streams')).body;
const sessions = () => db.prepare('SELECT * FROM stream_sessions ORDER BY id').all();

test('what was streamed is saved once a minute: today, and a session per viewer', async () => {
  send(bo, scream, 'Scream', 3e6);
  send(cy, scream, 'Scream', 1e6, { ip: '10.0.0.6', device: 'Chrome on Windows' });
  await minute();
  const s = sessions();
  assert.equal(s.length, 2);
  assert.deepEqual(
    s.map((x) => [x.username, x.bytes, x.week_id, x.movie_id, x.qualities]),
    [
      ['Bo', 3e6, week1, scream, '1080p'],
      ['Cy', 1e6, week1, scream, '1080p'],
    ],
  );
  for (const x of s) assert.ok(!JSON.stringify(x).includes('10.0.0.'), 'no addresses stored');
  const day = db.prepare('SELECT * FROM stream_days').get();
  assert.equal(day.bytes, 4e6);
  assert.ok(day.peak_bps > 0 && day.peak_at);
});

test('the Streams page: 30 days, the busiest minute, and this round', async () => {
  send(bo, scream, 'Scream', 2e6); // not saved yet: still shows
  const d = await streams();
  assert.equal(d.days.length, 30);
  assert.equal(d.days[29].bytes, 6e6, "today includes what isn't saved yet");
  assert.equal(d.sent30, 6e6);
  assert.ok(d.busiest.bps > 0 && d.busiest.at);
  const r = d.round;
  assert.equal(r.movie.title, 'Scream');
  assert.equal(r.movie.year, 1996);
  assert.ok(r.readyAt && r.endsAt);
  assert.deepEqual(
    r.members.map((m) => [m.username, m.bytes]),
    [
      ['Bo', 5e6],
      ['Cy', 1e6],
    ],
  );
  assert.equal(r.members[0].live, true, 'Bo is streaming right now');
  assert.deepEqual(
    r.notYet.map((u) => u.username),
    ['Ann', 'Di'],
  );
  assert.deepEqual(
    r.notYet.find((u) => u.username === 'Di'),
    {
      username: 'Di',
      away: true,
      awayUntil: BREAK_ENDS,
    },
  );
  assert.deepEqual(r.totals, { members: 4, streamed: 2, watchingNow: 2, bytes: 6e6 });
  assert.equal((await call(bo, 'GET', '/api/admin/streams')).status, 403, 'admins only');
});

test('a restart in the middle of a movie carries on the same session', async () => {
  await minute();
  meter.streams.clear(); // what a restart does to the live view
  send(bo, scream, 'Scream', 1e6);
  await minute();
  const bos = sessions().filter((x) => x.username === 'Bo');
  assert.equal(bos.length, 1, 'one session, not two');
  assert.equal(bos[0].bytes, 6e6);
});

test('coming back after more than 15 minutes is a new session, shown on the same line', async () => {
  db.prepare("UPDATE stream_sessions SET last_at = datetime('now', '-20 minutes') WHERE username = 'Bo'").run();
  meter.streams.clear();
  send(bo, scream, 'Scream', 1e6, { device: 'Safari on iPad', ip: '10.0.0.9' });
  await minute();
  assert.equal(sessions().filter((x) => x.username === 'Bo').length, 2);
  const bo1 = (await streams()).round.members.find((m) => m.username === 'Bo');
  assert.equal(bo1.bytes, 7e6);
  assert.equal(bo1.devices, 2);
  assert.equal(bo1.device, 'Safari on iPad', 'the latest device');
});

test('a TV link has its own line, and other movies are summed up separately', async () => {
  send(ann, scream, 'Scream', 2e6, { kind: 'tv', device: 'Living room', pass: 'abc' });
  send(cy, alien, 'Alien', 5e5, { ip: '10.0.0.6', device: 'Chrome on Windows' });
  await minute();
  const r = (await streams()).round;
  const tv = r.members.find((m) => m.kind === 'tv');
  assert.deepEqual([tv.username, tv.device, tv.bytes], ['Ann', 'Living room', 2e6]);
  assert.ok(!r.notYet.some((u) => u.username === 'Ann'), 'watching on a TV counts');
  assert.deepEqual(
    r.others.map((o) => [o.title, o.streams, o.bytes]),
    [['Alien', 1, 5e5]],
  );
});

test('before the movie is ready, there is no member list yet, but other viewing still shows', async () => {
  db.prepare("UPDATE weeks SET status = 'awaiting' WHERE id = ?").run(week1);
  const r = (await streams()).round;
  assert.equal(r.movie, undefined);
  assert.equal(r.status, 'awaiting');
  assert.deepEqual(r.members, []);
  assert.deepEqual(r.notYet, []);
  assert.ok(
    r.others.some((o) => o.title === 'Scream'),
    "this round's earlier streams are listed under the rest",
  );
  db.prepare("UPDATE weeks SET status = 'watching' WHERE id = ?").run(week1);
});

test('the hourly clean-up: days older than 30, and sessions from earlier rounds', async () => {
  const ago = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  db.prepare('INSERT INTO stream_days (day, bytes) VALUES (?, 1), (?, 2)').run(ago(45), ago(20));
  await hour();
  const daysLeft = db
    .prepare('SELECT day FROM stream_days ORDER BY day')
    .all()
    .map((r) => r.day);
  assert.ok(!daysLeft.includes(ago(45)), 'older than 30 days: gone');
  assert.ok(daysLeft.includes(ago(20)), 'within 30 days: kept');
  assert.equal(sessions().length, 5, 'this round is kept');
  // a new round starts: last round's sessions go at the next clean-up
  db.prepare("UPDATE weeks SET status = 'done' WHERE id = ?").run(week1);
  db.prepare("INSERT INTO weeks (status) VALUES ('voting')").run();
  await hour();
  assert.equal(sessions().length, 0);
  const d = await streams();
  assert.equal(d.round.members.length, 0);
  assert.ok(d.sent30 > 0, 'the 30-day total is not affected by a new round');
});

test('the busiest minute is a minute average, not a burst', async () => {
  db.prepare('DELETE FROM stream_days').run();
  meter.streams.clear();
  send(bo, scream, 'Scream', 60e6); // 60 MB in one go: at most 8 Mbps over a minute
  await minute();
  const d = await streams();
  assert.ok(d.busiest.bps <= 8.5e6, `busiest ${d.busiest.bps}`);
});
