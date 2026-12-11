// The Reviews tab: this round's movie and every finished one, any of them can be rated, everyone else's reviews stay
// hidden until you've rated a movie yourself, and the club's average counts each finished movie once.
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const cy = addUser('Cy');
const movie = (title) =>
  Number(
    db.prepare('INSERT INTO movies (tmdb_id, title, used) VALUES (?, ?, 1)').run(title.length, title).lastInsertRowid,
  );
const week = (status, movieId, daysAgo) =>
  Number(
    db
      .prepare(
        `INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES (?, 'Drama', ?, ?, datetime('now', '-${daysAgo} days'))`,
      )
      .run(status, ann.id, movieId).lastInsertRowid,
  );
const old = movie('Casablanca'); // long gone from the server: no file
const heat = movie('Heat');
const alien = movie('Alien'); // this round's
week('done', old, 60);
week('done', heat, 14);
week('watching', alien, 0);
const review = (who, id, rating, body = '') => call(who, 'PUT', `/api/movies/${id}/review`, { rating, body });

test("this round's movie first, then every finished one; a picked movie that isn't up yet isn't listed", async () => {
  const r = await call(ann, 'GET', '/api/reviews');
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.movies.map((m) => [m.title, m.current]),
    [
      ['Alien', true],
      ['Heat', false],
      ['Casablanca', false],
    ],
  );
  assert.deepEqual(r.body.club, { movies: 2, rated: 0, avg: null });
});

test('any movie can be rated, even one whose file is long gone, and your own review fills the form', async () => {
  assert.equal((await review(ann, old, 5, 'Here’s looking at you.')).status, 200);
  const m = (await call(ann, 'GET', '/api/reviews')).body.movies.find((x) => x.movieId === old);
  assert.deepEqual(m.mine, { rating: 5, body: 'Here’s looking at you.' });
  assert.equal(m.n, 1);
  assert.equal(m.avg, 5);
});

test("everyone else's reviews stay hidden on any movie until you've rated it", async () => {
  await review(bo, heat, 2, 'Too long.');
  // Cy hasn't rated Heat (a finished movie): no reviews, but the score of a finished movie still shows
  let r = await call(cy, 'GET', `/api/movies/${heat}/reviews`);
  assert.equal(r.body.hidden, true);
  assert.equal(r.body.reviews, undefined, 'no reviews sent');
  assert.deepEqual(r.body.stats, { n: 1, avg: 2 });
  await review(cy, heat, 4);
  r = await call(cy, 'GET', `/api/movies/${heat}/reviews`);
  assert.equal(r.body.hidden, false);
  assert.deepEqual(
    r.body.reviews.map((x) => x.username),
    ['Cy', 'Bo'],
  );
});

test("this round's score stays hidden until you've rated it, as on the round page", async () => {
  await review(bo, alien, 3);
  let a = (await call(ann, 'GET', '/api/reviews')).body.movies[0];
  assert.equal(a.n, 1);
  assert.equal(a.avg, null);
  assert.equal((await call(ann, 'GET', `/api/movies/${alien}/reviews`)).body.stats.avg, null);
  await review(ann, alien, 5);
  a = (await call(ann, 'GET', '/api/reviews')).body.movies[0];
  assert.equal(a.avg, 4);
});

test("the club's average: each finished movie once, however many reviews, and not this round's", async () => {
  // Casablanca 5 (1 review), Heat 3 (2 reviews: 2 and 4), Alien not counted
  const { club } = (await call(cy, 'GET', '/api/reviews')).body;
  assert.equal(club.movies, 2);
  assert.equal(club.rated, 2);
  assert.equal(club.avg, 4);
});

test('members only', async () => {
  assert.equal((await call(null, 'GET', '/api/reviews')).status, 401);
});
