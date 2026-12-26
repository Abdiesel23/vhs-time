// Who's in the club: everyone can see the members, their picks, review counts and averages; nothing private (emails),
// and no spoilers: this round's movie stays out of averages until you've rated it, and reviews show only for movies
// you've rated. Also the Round page's last-round card knows whether you've started that movie.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const cy = addUser('Cy');
const di = addUser('Di');
db.prepare(
  "UPDATE users SET contact_email = lower(username) || '@private.example', email = lower(username) || '@idp.example'",
).run();
db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(di.id);
db.prepare('UPDATE users SET away = 1 WHERE id = ?').run(cy.id);

const movie = (t, y) =>
  Number(
    db.prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, ?, 1)').run(y * 13, t, y).lastInsertRowid,
  );
const cas = movie('Casablanca', 1942);
const heat = movie('Heat', 1995);
const arrival = movie('Arrival', 2016);
db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('done', 'Romance', ?, ?)").run(bo.id, cas);
db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('done', 'Crime', ?, ?)").run(cy.id, heat);
db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('watching', 'Science Fiction', ?, ?)").run(
  ann.id,
  arrival,
);
const rv = (u, id, r, body = '') => call(u, 'PUT', `/api/movies/${id}/review`, { rating: r, body });

test('setup: reviews', async () => {
  await rv(bo, cas, 5, 'Timeless.');
  await rv(bo, heat, 5);
  await rv(bo, arrival, 1, 'Not for me.'); // this round's movie
  await rv(cy, cas, 3);
  await rv(cy, heat, 2, 'Too long.');
  await rv(ann, cas, 4);
});

test('everyone sees the club in pick order, with likes and averages; no emails', async () => {
  const r = await call(di, 'GET', '/api/club');
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.members.map((m) => m.username),
    ['Ann', 'Bo', 'Cy', 'Di'],
  );
  assert.equal(r.body.members.find((m) => m.username === 'Cy').away, true);
  assert.doesNotMatch(JSON.stringify(r.body), /example|email/i, 'nothing from sign-in or contact settings');
  assert.equal((await call(null, 'GET', '/api/club')).status, 401);
});

test("this round's movie stays out of averages until you've rated it", async () => {
  let r = (await call(di, 'GET', '/api/club')).body;
  assert.equal(r.members.find((m) => m.username === 'Bo').avg, 5, "Bo's 1★ for Arrival doesn't show for Di");
  r = (await call(bo, 'GET', '/api/club')).body; // Bo has rated Arrival
  assert.equal(r.members.find((m) => m.username === 'Bo').avg, 11 / 3);
});

test('club average, toughest critic and most generous', async () => {
  const r = (await call(di, 'GET', '/api/club')).body;
  assert.equal(r.club.movies, 2);
  assert.equal(r.club.avg, (4 + 3.5) / 2, 'each movie counts once');
  assert.deepEqual(r.toughest, { username: 'Cy', avg: 2.5 });
  assert.deepEqual(r.generous, { username: 'Bo', avg: 5 });
});

test("a member's card shows their reviews only for movies you've rated", async () => {
  let card = (await call(di, 'GET', `/api/club/${bo.id}`)).body; // Di has rated nothing
  assert.equal(card.reviewList.length, 0);
  assert.equal(card.hiddenReviews, 3);
  assert.equal(card.reviews, 3, 'the count is always shown');
  await rv(di, cas, 4);
  card = (await call(di, 'GET', `/api/club/${bo.id}`)).body;
  assert.deepEqual(
    card.reviewList.map(({ title, rating, body }) => ({ title, rating, body })),
    [{ title: 'Casablanca', rating: 5, body: 'Timeless.' }],
  );
  assert.equal(card.hiddenReviews, 2);
  const own = (await call(bo, 'GET', `/api/club/${bo.id}`)).body;
  assert.equal(own.reviewList.length, 3, 'all your own on your own card');
  assert.equal((await call(di, 'GET', '/api/club/9999')).status, 404);
});

test("the last-round card knows whether you've started that movie", async () => {
  // a finished round with its movie still up, and a new round after it
  const knives = movie('Knives Out', 2019);
  fs.writeFileSync(path.join(process.env.MEDIA_DIR, 'knives.mp4'), Buffer.alloc(1000));
  db.prepare("UPDATE movies SET file = 'knives.mp4' WHERE id = ?").run(knives);
  db.prepare("UPDATE weeks SET status = 'done' WHERE movie_id = ?").run(arrival);
  db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('done', 'Mystery', ?, ?)").run(
    bo.id,
    knives,
  );
  db.prepare("INSERT INTO weeks (status, created_at) VALUES ('voting', datetime('now'))").run();
  const prev = async (u) => (await call(u, 'GET', '/api/state')).body.previous;
  const p = await prev(cy);
  assert.equal(p.movie.title, 'Knives Out');
  assert.equal(p.started, false);
  db.prepare('INSERT INTO positions (user_id, movie_id, seconds) VALUES (?, ?, 600)').run(cy.id, p.movie.id);
  assert.equal((await prev(cy)).started, true);
});

test("likes: the genres someone voted for, most voted first (3 at most); an open vote isn't shown", async () => {
  const week = (status) => Number(db.prepare('INSERT INTO weeks (status) VALUES (?)').run(status).lastInsertRowid);
  const vote = (w, u, g) =>
    db.prepare('INSERT INTO genre_votes (week_id, user_id, genre) VALUES (?, ?, ?)').run(w, u.id, g);
  for (const g of ['Horror', 'Horror', 'Comedy', 'Drama', 'Western']) vote(week('done'), bo, g);
  vote(week('done'), cy, 'Crime');
  const open = week('voting');
  vote(open, cy, 'Musical'); // this round's vote, still open
  const likes = Object.fromEntries((await call(di, 'GET', '/api/club')).body.members.map((m) => [m.username, m.likes]));
  assert.deepEqual(likes.Bo, ['Horror', 'Comedy', 'Drama']);
  assert.deepEqual(likes.Cy, ['Crime']);
  assert.deepEqual(likes.Di, [], 'no votes: blank');
});
