// A round lasts CLUB_INTERVAL_DAYS (14) from when its movie is ready to watch, not from the pick, so a slow download
// never eats into the watching time. While the movie is on its way the round has no end date yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db, tick } = require('./helpers/harness');

const admin = addUser('Ann', { admin: true });
const DAY = 864e5;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const movie = Number(
  db.prepare("INSERT INTO movies (tmdb_id, title, year, used) VALUES (603, 'The Matrix', 1999, 1)").run()
    .lastInsertRowid,
);
const round = (fields) => {
  db.prepare("UPDATE weeks SET status = 'done'").run();
  const cols = Object.keys(fields);
  return Number(
    db
      .prepare(`INSERT INTO weeks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      .run(...Object.values(fields)).lastInsertRowid,
  );
};
const week = (id) => db.prepare('SELECT * FROM weeks WHERE id = ?').get(id);
const state = async () => (await call(admin, 'GET', '/api/state')).body.week;

test('waiting for the file: no end date, and the page says the clock starts once it is ready', async () => {
  round({ status: 'awaiting', genre: 'Action', picker_id: admin.id, movie_id: movie, picked_at: ago(20 * DAY) });
  const w = await state();
  assert.equal(w.status, 'awaiting');
  assert.equal(w.dueAt, null);
  await tick(60_000); // a minute passes: the round clock runs
  assert.equal((await state()).status, 'awaiting', 'never ended while waiting, however long');
});

test('picked 12 days ago but ready only now: the full 14 days to watch', async () => {
  const id = round({
    status: 'watching',
    genre: 'Action',
    picker_id: admin.id,
    movie_id: movie,
    picked_at: ago(12 * DAY),
    ready_at: ago(60e3),
  });
  const due = Date.parse((await state()).dueAt);
  assert.ok(Math.abs(due - (Date.now() - 60e3 + 14 * DAY)) < 5e3, 'ends 14 days after it was ready');
  await tick(60_000); // a minute passes: the round clock runs
  assert.equal(week(id).status, 'watching', 'not ended at day 14 from the pick');
});

test('picked over 14 days ago, ready just now: the round does not end the minute it is ready', async () => {
  const id = round({
    status: 'watching',
    genre: 'Action',
    picker_id: admin.id,
    movie_id: movie,
    picked_at: ago(15 * DAY),
    ready_at: ago(60e3),
  });
  await tick(60_000); // a minute passes: the round clock runs
  assert.equal(week(id).status, 'watching');
});

test('14 days after it was ready, the round wraps and the next vote opens', async () => {
  const id = round({
    status: 'watching',
    genre: 'Action',
    picker_id: admin.id,
    movie_id: movie,
    picked_at: ago(14 * DAY + 3 * 3600e3),
    ready_at: ago(14 * DAY + 60e3),
  });
  await tick(60_000); // a minute passes: the round clock runs
  assert.equal(week(id).status, 'done');
  assert.equal((await state()).status, 'voting');
});
