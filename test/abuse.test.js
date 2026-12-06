// Simulated members doing odd or hostile things: wrong turns, bad input, double clicks, removed members, breaks,
// guessing links. Each case checks the app says no cleanly and the round stays in a sensible state.
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const realCreate = http.createServer;

const json = (res, code, o) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(o));
};
const MOVIES = {
  101: {
    id: 101,
    title: 'Scream',
    release_date: '1996-12-20',
    runtime: 111,
    genres: [{ id: 27 }],
    imdb_id: 'tt0117571',
    poster_path: '/scream.jpg',
  },
  102: { id: 102, title: 'Heat', release_date: '1995-12-15', runtime: 170, genres: [{ id: 80 }], imdb_id: 'tt0113277' },
  103: {
    id: 103,
    title: 'Halloween',
    release_date: '1978-10-25',
    runtime: 91,
    genres: [{ id: 27 }],
    imdb_id: 'tt0077651',
  },
};
let slow = 0;
const tmdb = realCreate(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (slow) await new Promise((r) => setTimeout(r, slow));
  const m = /^\/movie\/(\d+)$/.exec(u.pathname);
  if (m) return MOVIES[m[1]] ? json(res, 200, MOVIES[m[1]]) : json(res, 404, { status_message: 'not found' });
  if (u.pathname === '/search/movie' || u.pathname === '/discover/movie')
    return json(res, 200, {
      page: 1,
      total_pages: 1,
      results: Object.values(MOVIES).map((x) => ({ ...x, genre_ids: x.genres.map((g) => g.id) })),
    });
  json(res, 200, {});
});

let h;
const state = async (u) => (await h.call(u, 'GET', '/api/state')).body;
const week = () => h.db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();

test.before(async () => {
  await new Promise((r) => tmdb.listen(0, '127.0.0.1', r));
  process.env.TMDB_BASE_URL = `http://127.0.0.1:${tmdb.address().port}`;
  h = require('./helpers/harness');
});
test.after(() => tmdb.close());

test('setup: a club of four, voting open', async () => {
  h.ann = h.addUser('Ann', { admin: true });
  h.bo = h.addUser('Bo');
  h.cy = h.addUser('Cy');
  h.di = h.addUser('Di');
  h.db.prepare('UPDATE users SET active = 1').run();
  const r = await h.call(h.ann, 'PUT', '/api/admin/settings', { movieInfo: { tmdbKey: 'k' } });
  assert.equal(r.status, 200);
  assert.equal((await h.call(h.ann, 'POST', '/api/week/start')).status, 200);
  assert.equal(week().status, 'voting');
});

test('voting: nonsense, injections and odd types are refused; changing a vote is fine', async () => {
  // (["Horror"] reads as "Horror", which is fine)
  for (const genre of [undefined, '', 'Cooking', "Horror'; DROP TABLE users;--", 42, { name: 'Horror' }]) {
    const r = await h.call(h.bo, 'POST', '/api/week/vote', { genre });
    assert.equal(r.status, 400, `genre ${JSON.stringify(genre)}`);
  }
  assert.equal((await h.call(h.bo, 'POST', '/api/week/vote', { genre: 'Crime' })).status, 200);
  assert.equal((await h.call(h.bo, 'POST', '/api/week/vote', { genre: 'horror' })).status, 200, 'any letter case');
  const votes = h.db.prepare('SELECT genre FROM genre_votes WHERE user_id = ?').all(h.bo.id);
  assert.deepEqual(votes, [{ genre: 'Horror' }], 'one vote per member, the latest');
  assert.equal(h.db.prepare('SELECT COUNT(*) c FROM users').get().c, 4, 'nothing was dropped');
});

test('voting: members can not close it, pick or skip during it', async () => {
  assert.equal((await h.call(h.bo, 'POST', '/api/week/close-voting')).status, 403);
  assert.equal((await h.call(h.bo, 'POST', '/api/week/pick', { ref: 'tmdb:101' })).status, 400);
  assert.equal((await h.call(h.bo, 'POST', '/api/week/skip')).status, 400);
  assert.equal((await h.call(h.bo, 'GET', '/api/movies/search?q=x')).status, 400);
});

test('when everyone in the rotation has voted, voting closes by itself', async () => {
  for (const u of [h.ann, h.cy, h.di]) await h.call(u, 'POST', '/api/week/vote', { genre: 'Horror' });
  const w = week();
  assert.equal(w.status, 'picking');
  assert.equal(w.genre, 'Horror');
  assert.equal(w.picker_id, h.ann.id, 'first in line');
});

test('picking: only the picker (or an admin) can pick or skip', async () => {
  // Ann is up. Bo tries to pick and skip for her.
  assert.equal((await h.call(h.bo, 'POST', '/api/week/pick', { ref: 'tmdb:101' })).status, 403);
  assert.equal((await h.call(h.bo, 'POST', '/api/week/skip')).status, 403);
  assert.equal(week().picker_id, h.ann.id);
});

test('picking: bad references and the wrong genre are refused', async () => {
  for (const ref of [undefined, '', '101', 'tmdb:abc', 'tmdb:-1', 'imdb:nope', 'http://evil/', 'tmdb:101 OR 1=1']) {
    const r = await h.call(h.ann, 'POST', '/api/week/pick', { ref });
    assert.equal(r.status, 400, `ref ${JSON.stringify(ref)}`);
  }
  const r = await h.call(h.ann, 'POST', '/api/week/pick', { ref: 'tmdb:102' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /genre is Horror/);
  const missing = await h.call(h.ann, 'POST', '/api/week/pick', { ref: 'tmdb:999' });
  assert.ok(missing.status >= 400 && missing.status < 600 && missing.body.error, 'an unknown movie is an error');
  assert.equal(week().status, 'picking');
});

test('picking: skip passes the turn on; the skipper keeps their place', async () => {
  assert.equal((await h.call(h.ann, 'POST', '/api/week/skip')).status, 200);
  assert.equal(week().picker_id, h.bo.id);
  assert.equal((await h.call(h.ann, 'POST', '/api/week/skip')).status, 200, 'an admin may skip someone else');
  assert.equal(week().picker_id, h.cy.id);
});

test('picking: a double click picks once, and the second gets a clear answer', async () => {
  slow = 300; // the movie database answers slowly, so both requests are in flight together
  const [a, b] = await Promise.all([
    h.call(h.cy, 'POST', '/api/week/pick', { ref: 'tmdb:101' }),
    h.call(h.cy, 'POST', '/api/week/pick', { ref: 'tmdb:101' }),
  ]);
  slow = 0;
  const codes = [a.status, b.status].sort();
  assert.equal(codes[0], 200);
  assert.equal(codes[1], 409, `second click: ${JSON.stringify(a.status === 200 ? b.body : a.body)}`);
  assert.equal(h.db.prepare('SELECT COUNT(*) c FROM movies WHERE tmdb_id = 101').get().c, 1, 'one movie row');
  const w = week();
  assert.equal(w.status, 'awaiting');
  assert.equal(w.picker_id, h.cy.id);
});

test('reviews: odd ratings and huge text', async () => {
  const mid = week().movie_id;
  for (const rating of [0, 6, 3.5, -1, '5', null, 'NaN', 1e309]) {
    const r = await h.call(h.bo, 'PUT', `/api/movies/${mid}/review`, { rating, body: 'x' });
    if (rating === '5') continue; // a numeric string is accepted
    assert.equal(r.status, 400, `rating ${JSON.stringify(rating)}`);
  }
  const long = 'a'.repeat(50000);
  assert.equal((await h.call(h.bo, 'PUT', `/api/movies/${mid}/review`, { rating: 4, body: long })).status, 200);
  const saved = h.db.prepare('SELECT body FROM reviews WHERE user_id = ? AND movie_id = ?').get(h.bo.id, mid);
  assert.equal(saved.body.length, 2000, 'trimmed');
  for (const id of ['abc', '-1', '99999999999999999999', '1.5']) {
    const r = await h.call(h.bo, 'PUT', `/api/movies/${id}/review`, { rating: 4 });
    assert.equal(r.status, 404, `id ${id}`);
  }
});

test('positions: nonsense numbers are refused', async () => {
  const mid = week().movie_id;
  for (const seconds of [-5, 'abc', 1e12, Infinity]) {
    const r = await h.call(h.bo, 'PUT', `/api/movies/${mid}/position`, { seconds });
    assert.equal(r.status, 400, `seconds ${JSON.stringify(seconds)}`);
  }
  assert.equal((await h.call(h.bo, 'PUT', `/api/movies/${mid}/position`, { seconds: 61.7 })).status, 200);
});

test('files: guessing paths and other movies gets nothing', async () => {
  const mid = week().movie_id;
  for (const name of ['..%2F..%2Fclub.db', '../../club.db', 'master.m3u8', 'v1080.mp4']) {
    const r = await h.call(h.bo, 'GET', `/hls/${mid}/${name}`);
    assert.equal(r.status, 404, name);
  }
  const unpicked = Number(
    h.db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (555, 'Secret', 0)").run().lastInsertRowid,
  );
  assert.equal((await h.call(h.bo, 'GET', `/stream/${unpicked}`)).status, 403);
  assert.equal((await h.call(h.bo, 'GET', `/subs/${unpicked}`)).status, 403);
  assert.equal((await h.call(h.bo, 'GET', `/api/movies/${unpicked}/reviews`)).status, 404);
  assert.equal((await h.call(h.bo, 'GET', `/stream/${mid}`)).status, 404, 'no file yet');
});

test('cast: links for movies that are not playing, and made-up links, get nothing', async () => {
  const mid = week().movie_id;
  assert.equal((await h.call(h.bo, 'POST', `/api/cast/${mid}`)).status, 404, 'not ready yet');
  for (const p of ['x', 'A'.repeat(43), '../../etc', 'A'.repeat(100)]) {
    const r = await h.call(null, 'GET', `/cast/${p}/video.mp4`);
    assert.equal(r.status, 404, p);
  }
});

test('second watch night: only the picker or an admin, and only sensible times', async () => {
  assert.equal((await h.call(h.bo, 'PUT', '/api/week/second-night', { at: new Date().toISOString() })).status, 403);
  for (const at of ['tomorrow', 12345, '2099-01-01T00:00:00Z', '1970-01-01T00:00:00Z']) {
    const r = await h.call(h.cy, 'PUT', '/api/week/second-night', { at });
    assert.equal(r.status, 400, `at ${JSON.stringify(at)}`);
  }
});

test('breaks: bad dates are refused, and a break takes the member out of the pick line', async () => {
  for (const awayUntil of ['2020-01-01', 'next week', '2026-13-40', '2027-02-31', '9999-01-01']) {
    const r = await h.call(h.di, 'PUT', '/api/me/prefs', { inRotation: true, away: true, awayUntil });
    assert.equal(r.status, 400, `awayUntil ${awayUntil}`);
  }
  const r = await h.call(h.di, 'PUT', '/api/me/prefs', { inRotation: true, away: true });
  assert.equal(r.status, 200);
  const s = await state(h.ann);
  assert.equal(s.members.find((m) => m.id === h.di.id).away, true);
  assert.equal((await h.call(h.ann, 'POST', '/api/week/set-picker', { userId: h.di.id })).status, 400);
});

test('settings: a member can not make themselves an admin or edit others', async () => {
  await h.call(h.bo, 'PUT', '/api/me/prefs', { inRotation: true, isAdmin: true, is_admin: 1, id: h.ann.id });
  assert.equal(h.db.prepare('SELECT is_admin FROM users WHERE id = ?').get(h.bo.id).is_admin, 0);
  assert.equal((await h.call(h.bo, 'PATCH', `/api/members/${h.cy.id}`, { active: false })).status, 403);
  assert.equal((await h.call(h.bo, 'DELETE', `/api/members/${h.cy.id}`)).status, 403);
  for (const contactEmail of ['not-an-email', 'a@b', 'x'.repeat(300) + '@example.com', 'a@b.c\nBcc: x@y.z']) {
    const r = await h.call(h.bo, 'PUT', '/api/me/prefs', { inRotation: true, contactEmail });
    assert.equal(r.status, 400, `email ${JSON.stringify(contactEmail)}`);
  }
});

test('notifications: a member can not register a made-up push address', async () => {
  for (const endpoint of [
    'http://127.0.0.1:9/x',
    'https://evil.example.com/x',
    'https://fcm.googleapis.com.evil.com/x',
    'javascript:alert(1)',
  ]) {
    const r = await h.call(h.bo, 'POST', '/api/push/subscribe', {
      subscription: { endpoint, keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } },
    });
    assert.equal(r.status, 400, endpoint);
  }
});

test('requests from another website are blocked', async () => {
  const r = await h.call(h.bo, 'POST', '/api/week/vote', { genre: 'Horror' }, { origin: 'https://evil.example.com' });
  assert.equal(r.status, 403);
});

test('removing the picker mid-pick, and the whole line skipping, leave a round an admin can finish', async () => {
  // back to picking with a fresh round
  h.db.prepare("UPDATE weeks SET status = 'done'").run();
  h.db.prepare("INSERT INTO weeks (status, genre) VALUES ('picking', 'Horror')").run();
  await h.call(h.ann, 'POST', '/api/week/reset-skips');
  await h.call(h.ann, 'POST', '/api/week/skip'); // nudge a reconcile
  await h.call(h.ann, 'POST', '/api/week/reset-skips');
  assert.equal(week().picker_id, h.ann.id);
  await h.call(h.ann, 'POST', '/api/week/skip');
  assert.equal(week().picker_id, h.bo.id);
  // Bo is removed while it's his turn
  assert.equal((await h.call(h.ann, 'DELETE', `/api/members/${h.bo.id}`)).status, 200);
  assert.equal(week().picker_id, h.cy.id, 'the turn moved on');
  // Cy skips: Di is on a break, so nobody is left
  await h.call(h.cy, 'POST', '/api/week/skip');
  const s = await state(h.ann);
  assert.equal(week().picker_id, null);
  assert.equal(s.week.picking.allSkipped, true);
  assert.equal((await h.call(h.cy, 'POST', '/api/week/skip')).status, 400, 'nobody left to skip');
  // a movie that is in the database but was never picked (older versions let admins add movies by hand) is not
  // "already watched", and can still be picked
  h.db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (103, 'Halloween', 0)").run();
  const found = await h.call(h.ann, 'GET', '/api/movies/search?q=hall');
  assert.equal(found.status, 200);
  assert.equal(found.body.results.find((x) => x.tmdbId === 103).state, '', 'not marked as watched');
  assert.equal(found.body.results.find((x) => x.tmdbId === 101).state, 'watched', 'Scream was picked earlier');
  assert.equal(
    found.body.results.find((x) => x.tmdbId === 101).posterUrl,
    `/img/poster?u=${encodeURIComponent('https://image.tmdb.org/t/p/w342/scream.jpg')}`,
    'search posters come through the app',
  );
  assert.equal(
    found.body.results.find((x) => x.tmdbId === 101).posterUrl,
    `/img/poster?u=${encodeURIComponent('https://image.tmdb.org/t/p/w342/scream.jpg')}`,
    'search posters come through the app',
  );
  // an admin steps in and picks for the club
  const r = await h.call(h.ann, 'POST', '/api/week/pick', { ref: 'tmdb:103' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(week().status, 'awaiting');
  assert.equal(week().stepped_in, 1);
  assert.equal(
    h.db.prepare('SELECT COUNT(*) c FROM movies WHERE tmdb_id = 103').get().c,
    1,
    'the existing row was used',
  );
});

test('a removed member is signed out everywhere', async () => {
  const r = await h.call(h.bo, 'GET', '/api/state');
  assert.equal(r.status, 401);
});
