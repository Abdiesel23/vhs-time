// Reviews under the video: the page data carries what the watch page needs to show the form filled in and to know when
// to reload everyone's reviews, for this round's movie and for last round's, which can still be watched (and reviewed).
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { call, addUser, db, tmp } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const media = path.join(tmp, 'media');
fs.writeFileSync(path.join(media, 'heat.mp4'), 'x');
fs.writeFileSync(path.join(media, 'alien.mp4'), 'x');
const heat = Number(
  db
    .prepare("INSERT INTO movies (tmdb_id, title, file, used, prep_status) VALUES (1, 'Heat', 'heat.mp4', 1, 'ready')")
    .run().lastInsertRowid,
);
const alien = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, file, used, prep_status) VALUES (2, 'Alien', 'alien.mp4', 1, 'ready')",
    )
    .run().lastInsertRowid,
);
db.prepare(
  "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('done', 'Crime', ?, ?, datetime('now', '-14 days'))",
).run(ann.id, heat);
db.prepare(
  "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('watching', 'Horror', ?, ?, datetime('now'))",
).run(bo.id, alien);
const pageData = async (who) => (await call(who, 'GET', '/api/state')).body;

test("last round's movie: your own review and when reviews last changed", async () => {
  let s = await pageData(ann);
  assert.equal(s.previous.movie.id, heat);
  assert.equal(s.previous.myReview, null, 'not reviewed yet: an empty form');
  assert.deepEqual(s.previous.stats, { n: 0, changed: null });

  assert.equal((await call(ann, 'PUT', `/api/movies/${heat}/review`, { rating: 4, body: 'Diner scene!' })).status, 200);
  s = await pageData(ann);
  assert.deepEqual(s.previous.myReview, { rating: 4, body: 'Diner scene!' }, 'the form shows your review');
  assert.equal(s.previous.stats.n, 1);
  const first = s.previous.stats.changed;
  assert.ok(first);

  // someone else's review is only theirs, but it changes the count (so the list reloads)
  const forBo = await pageData(bo);
  assert.equal(forBo.previous.myReview, null);
  assert.equal(forBo.previous.stats.n, 1);

  // editing a review keeps the count, but changes when reviews last changed (so the list reloads then too)
  await new Promise((r) => setTimeout(r, 1100)); // the time is kept to the second
  await call(ann, 'PUT', `/api/movies/${heat}/review`, { rating: 5, body: 'Changed my mind.' });
  s = await pageData(ann);
  assert.equal(s.previous.stats.n, 1);
  assert.notEqual(s.previous.stats.changed, first);
});

test("this round's movie: the same, and the score still hidden until you've rated", async () => {
  let s = await pageData(ann);
  assert.equal(s.week.movie.id, alien);
  assert.equal(s.week.myReview, null);
  assert.equal(s.week.stats.changed, null);

  await call(bo, 'PUT', `/api/movies/${alien}/review`, { rating: 2, body: '' });
  s = await pageData(ann);
  assert.equal(s.week.stats.n, 1);
  assert.equal(s.week.stats.avg, null, "Ann hasn't rated: no score for her yet");
  assert.ok(s.week.stats.changed);
});
