// Once everyone in the pick rotation has rated the movie, the round ends 24 hours after the last rating. It only ever
// brings the end forward; someone joining puts the usual end back until they rate; a second watch night still ahead
// keeps the usual end; it never ends in the middle of a group watching; admins can switch it off.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const h = require('./helpers/harness');
const { call, addUser, db, tick, ROOT } = h;

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const cy = addUser('Cy');
let movieNo = 0;

/** A fresh round being watched, ready `readyAgo` ms ago, with its own movie. */
function watching({ readyAgo = 2 * DAY, night2 = null } = {}) {
  db.prepare("UPDATE weeks SET status = 'done' WHERE status != 'done'").run();
  for (const u of [ann, bo, cy])
    db.prepare('UPDATE users SET active = 1, away = 0, away_until = NULL WHERE id = ?').run(u.id);
  const movie = Number(
    db
      .prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, 2000, 1)')
      .run(9000 + ++movieNo, `Movie ${movieNo}`).lastInsertRowid,
  );
  const id = Number(
    db
      .prepare(
        `INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at, ready_at, watch_night2)
         VALUES ('watching', 'Drama', ?, ?, ?, ?, ?)`,
      )
      .run(ann.id, movie, ago(readyAgo + HOUR), ago(readyAgo), night2).lastInsertRowid,
  );
  return { id, movie };
}
const week = (id) => db.prepare('SELECT * FROM weeks WHERE id = ?').get(id);
async function rate(user, r, whenAgo = 0) {
  const res = await call(user, 'PUT', `/api/movies/${r.movie}/review`, { rating: 4, body: 'Good.' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  if (whenAgo)
    db.prepare('UPDATE reviews SET updated_at = ? WHERE movie_id = ? AND user_id = ?').run(
      ago(whenAgo),
      r.movie,
      user.id,
    );
}
/** As if everyone finished rating `whenAgo` ms ago (ratings and the moment the app saw it). */
function backdate(r, whenAgo) {
  db.prepare('UPDATE reviews SET updated_at = ? WHERE movie_id = ?').run(ago(whenAgo), r.movie);
  db.prepare('UPDATE weeks SET all_rated_at = ? WHERE id = ? AND all_rated_at IS NOT NULL').run(ago(whenAgo), r.id);
}
const page = async () => (await call(ann, 'GET', '/api/state')).body.week;
const near = (iso, ms, what) => assert.ok(Math.abs(Date.parse(iso) - ms) < 2 * 60e3, `${what}: ${iso}`);
const normalEnd = (r) => Date.parse(week(r.id).ready_at) + 14 * DAY;

test('not everyone has rated: the usual end', async () => {
  const r = watching();
  await rate(ann, r);
  await rate(bo, r);
  await tick(60_000);
  const w = await page();
  assert.equal(w.endsEarly, false);
  near(w.dueAt, normalEnd(r), 'usual end');
  assert.equal(week(r.id).all_rated_at, null);
});

test('everyone has rated: the round ends 24 hours after the last rating, not before', async () => {
  const r = watching();
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  let w = await page();
  assert.equal(w.endsEarly, true);
  near(w.dueAt, Date.now() + DAY, '24 hours after the last rating');
  backdate(r, 23 * HOUR);
  await tick(60_000);
  assert.equal(week(r.id).status, 'watching', 'still on after 23 hours');
  backdate(r, 25 * HOUR);
  await tick(60_000);
  assert.equal(week(r.id).status, 'done', 'over after 24 hours');
  w = await page();
  assert.equal(w.status, 'voting', 'and the next vote is open');
});

test('only ever earlier: when the round ends within 24 hours anyway, nothing changes', async () => {
  const r = watching({ readyAgo: 13.5 * DAY });
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  const w = await page();
  assert.equal(w.endsEarly, false);
  near(w.dueAt, normalEnd(r), 'usual end');
});

test('someone joins after everyone rated: back to the usual end, until they rate too', async () => {
  const r = watching();
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  backdate(r, 23.9 * HOUR);
  const dee = addUser('Dee'); // a new member: in the rotation from now on
  await tick(60_000);
  let w = await page();
  assert.equal(week(r.id).status, 'watching');
  assert.equal(w.endsEarly, false);
  near(w.dueAt, normalEnd(r), 'usual end again');
  backdate(r, 30 * HOUR); // the others' ratings are old by now
  await tick(60_000);
  assert.equal(week(r.id).status, 'watching', 'still waiting for the new member');
  await rate(dee, r);
  await tick(60_000);
  w = await page();
  assert.equal(w.endsEarly, true);
  near(w.dueAt, Date.now() + DAY, '24 hours after the new member rated');
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(dee.id);
});

test('someone back from a break counts again: the usual end until they rate', async () => {
  const r = watching();
  db.prepare('UPDATE users SET away = 1 WHERE id = ?').run(cy.id);
  await rate(ann, r);
  await rate(bo, r);
  await tick(60_000);
  assert.equal((await page()).endsEarly, true, 'a member on a break is not waited for');
  db.prepare('UPDATE users SET away = 0 WHERE id = ?').run(cy.id);
  await tick(60_000);
  assert.equal((await page()).endsEarly, false);
  assert.equal(week(r.id).all_rated_at, null);
});

test('the last one left without rating is removed: 24 hours from then, not at once', async () => {
  const r = watching();
  for (const u of [ann, bo, cy]) await rate(u, r, 3 * DAY);
  const temp = addUser('Temp'); // joined, never rated
  await tick(60_000);
  assert.equal((await call(ann, 'DELETE', `/api/members/${temp.id}`)).status, 200);
  await tick(60_000);
  const w = await page();
  assert.equal(week(r.id).status, 'watching', 'not ended at once');
  assert.equal(w.endsEarly, true);
  near(w.dueAt, Date.now() + DAY, '24 hours from when everyone left had rated');
});

test('a second watch night still ahead: the usual end, however long ago everyone rated', async () => {
  const r = watching({ night2: new Date(Date.now() + 2 * DAY).toISOString() });
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  backdate(r, 3 * DAY);
  await tick(60_000);
  const w = await page();
  assert.equal(week(r.id).status, 'watching');
  assert.equal(w.endsEarly, false);
  near(w.dueAt, normalEnd(r), 'usual end');
});

test('after the second watch night: only a rating saved after it starts the 24 hours', async () => {
  const r = watching({ readyAgo: 9 * DAY, night2: ago(30 * HOUR) });
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  backdate(r, 3 * DAY); // everyone rated before the night
  await tick(60_000);
  assert.equal(week(r.id).status, 'watching', 'not ended right after the night');
  assert.equal((await page()).endsEarly, false);
  await rate(bo, r); // Bo changes their review after the night
  await tick(60_000);
  const w = await page();
  assert.equal(w.endsEarly, true);
  near(w.dueAt, Date.now() + DAY, '24 hours after that rating');
});

test('switched off in Settings: the usual end', async () => {
  const s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.timing.endEarly, true, 'on by default');
  const off = await call(ann, 'PUT', '/api/admin/settings', { timing: { ...s.timing, endEarly: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const r = watching();
  for (const u of [ann, bo, cy]) await rate(u, r);
  await tick(60_000);
  backdate(r, 3 * DAY);
  await tick(60_000);
  assert.equal(week(r.id).status, 'watching');
  assert.equal((await page()).endsEarly, false);
  const again = await call(ann, 'PUT', '/api/admin/settings', { timing: { ...s.timing, endEarly: true } });
  assert.equal(again.status, 200);
  assert.equal((await call(ann, 'GET', '/api/admin/settings')).body.timing.endEarly, true);
});

test('never in the middle of a group watching: it waits until they stop', () => {
  // the round clock on its own, with a group playing the movie
  const { createRounds } = require(path.join(ROOT, 'src', 'rounds.js'));
  const parties = new Map();
  const finished = [];
  const real = {
    db,
    parties,
    notifier: {
      timing: () => ({ voteHours: 48, pickHours: 48, remindHoursBefore: 24, endEarly: true }),
      emailReady: () => false,
    },
    discord: { post() {} },
    getMovie: (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id),
    movieBrief: (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id),
    emailList: () => [],
    cleanupOldMovies: () => finished.push('cleanup'),
  };
  const deps = new Proxy(real, { get: (t, k) => (k in t ? t[k] : () => undefined) });
  const rounds = createRounds(deps);
  const r = watching();
  for (const u of [ann, bo, cy])
    db.prepare("INSERT INTO reviews (movie_id, user_id, rating, body, updated_at) VALUES (?, ?, 4, '', ?)").run(
      r.movie,
      u.id,
      ago(25 * HOUR),
    );
  db.prepare('UPDATE weeks SET all_rated_at = ? WHERE id = ?').run(ago(25 * HOUR), r.id);
  parties.set(r.id, { playing: true, position: 100, ts: Date.now() });
  rounds.checkRoundEnd();
  assert.equal(week(r.id).status, 'watching', 'waits while the group plays');
  parties.get(r.id).playing = false;
  rounds.checkRoundEnd();
  assert.equal(week(r.id).status, 'done', 'ends once they stop');
  assert.deepEqual(finished, ['cleanup']);
});
