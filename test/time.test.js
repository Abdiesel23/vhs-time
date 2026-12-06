// Things that happen with the passing of time, run on demand through the server's own once-a-minute job:
// rounds ending, breaks ending, the vote closing, the pick reminder, and turns timing out.
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db, tick } = require('./helpers/harness');

const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const week = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const minute = () => tick(60_000);

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const cy = addUser('Cy');
db.prepare('UPDATE users SET active = 1').run();

test('the round ends by itself after its days are up, and voting opens', async () => {
  const mid = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (1, 'Jaws', 1)").run().lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('watching', 'Horror', ?, ?, ?)",
  ).run(bo.id, mid, hoursAgo(14 * 24 + 1));
  await minute();
  const done = db.prepare('SELECT status FROM weeks WHERE movie_id = ?').get(mid);
  assert.equal(done.status, 'done');
  assert.equal(week().status, 'voting', 'a new round started');
});

test('a round that is not over yet is left alone', async () => {
  const before = week().id;
  await minute();
  assert.equal(week().id, before);
  assert.equal(week().status, 'voting');
});

test('a break with an end date ends by itself', async () => {
  db.prepare('UPDATE users SET away = 1, away_until = ? WHERE id = ?').run(hoursAgo(1), cy.id);
  await minute();
  const u = db.prepare('SELECT away, away_until FROM users WHERE id = ?').get(cy.id);
  assert.deepEqual(u, { away: 0, away_until: null });
});

test('a break with no end date stays', async () => {
  db.prepare('UPDATE users SET away = 1, away_until = NULL WHERE id = ?').run(cy.id);
  await minute();
  assert.equal(db.prepare('SELECT away FROM users WHERE id = ?').get(cy.id).away, 1);
  db.prepare('UPDATE users SET away = 0 WHERE id = ?').run(cy.id);
});

test('the vote closes when its time runs out, with the most-voted genre', async () => {
  await call(bo, 'POST', '/api/week/vote', { genre: 'Comedy' });
  assert.equal(week().status, 'voting', 'not everyone has voted');
  db.prepare('UPDATE weeks SET voting_since = ? WHERE id = ?').run(hoursAgo(49), week().id);
  await minute();
  const w = week();
  assert.equal(w.status, 'picking');
  assert.equal(w.genre, 'Comedy');
  assert.equal(w.picker_id, ann.id, 'first in line');
  assert.ok(w.turn_since, 'the turn timer started');
});

test('the picker gets one reminder before their time runs out', async () => {
  db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(25), week().id);
  await minute();
  const w = week();
  assert.ok(w.turn_reminded_at, 'reminded');
  assert.equal(w.picker_id, ann.id, 'still their turn');
  const at = w.turn_reminded_at;
  await minute();
  assert.equal(week().turn_reminded_at, at, 'only once');
});

test('when the time runs out the turn passes on, and the skipped member keeps their place', async () => {
  db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(49), week().id);
  await minute();
  const w = week();
  assert.equal(w.picker_id, bo.id);
  assert.ok(db.prepare('SELECT 1 FROM week_skips WHERE week_id = ? AND user_id = ?').get(w.id, ann.id));
  assert.ok(Date.parse(w.turn_since) > Date.now() - 60e3, "Bo's own timer starts now");
  const order = db
    .prepare('SELECT id FROM users ORDER BY turn_order, id')
    .all()
    .map((r) => r.id);
  assert.deepEqual(order, [ann.id, bo.id, cy.id], 'nobody moved in the line');
});

test('when the last person runs out of time, the round waits for an admin without errors', async () => {
  for (let i = 0; i < 2; i++) {
    db.prepare('UPDATE weeks SET turn_since = ? WHERE id = ?').run(hoursAgo(49), week().id);
    await minute();
  }
  const w = week();
  assert.equal(w.picker_id, null);
  assert.equal(w.status, 'picking');
  await minute(); // nothing to time out any more
  const s = (await call(ann, 'GET', '/api/state')).body;
  assert.equal(s.week.picking.allSkipped, true);
  assert.equal(s.week.picking.deadlineAt, undefined);
});

test('a pick still waiting for its file is never ended by the clock', async () => {
  const mid = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (2, 'Alien', 1)").run().lastInsertRowid,
  );
  db.prepare("UPDATE weeks SET status = 'awaiting', movie_id = ?, picked_at = ? WHERE id = ?").run(
    mid,
    hoursAgo(30 * 24),
    week().id,
  );
  await minute();
  assert.equal(week().status, 'awaiting', 'left for an admin');
});
