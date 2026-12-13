// Movie info: no key, OMDb only, then TMDB; picks by ref; ids carried across; subtitles and Radarr by IMDb id.
process.env.AUTO_CLEANUP = 'false';
const path = require('path');
const assert = require('node:assert/strict');
const http = require('http');
const realCreate = http.createServer;
const log = [];

// fake OMDb
const OMDB = {
  tt0078748: {
    Title: 'Alien',
    Year: '1979',
    Runtime: '117 min',
    Genre: 'Horror, Sci-Fi',
    Plot: 'A crew meets a creature.',
    Poster: 'https://m.media-amazon.com/images/alien.jpg',
    imdbRating: '8.5',
    imdbID: 'tt0078748',
  },
  tt0090605: {
    Title: 'Aliens',
    Year: '1986',
    Runtime: '137 min',
    Genre: 'Action, Adventure, Sci-Fi',
    Plot: 'Back again.',
    Poster: 'N/A',
    imdbRating: '8.4',
    imdbID: 'tt0090605',
  },
  tt0103644: {
    Title: 'Alien 3',
    Year: '1992',
    Runtime: 'N/A',
    Genre: 'Action, Horror, Sci-Fi',
    Plot: 'N/A',
    Poster: 'https://m.media-amazon.com/images/a3.jpg',
    imdbRating: 'N/A',
    imdbID: 'tt0103644',
  },
};
const omdb = realCreate((req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams;
  log.push('omdb ' + [...q.keys()].join(','));
  const send = (code, o) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (q.get('apikey') !== 'good-omdb') return send(401, { Response: 'False', Error: 'Invalid API key!' });
  if (q.get('i'))
    return OMDB[q.get('i')]
      ? send(200, { ...OMDB[q.get('i')], Response: 'True' })
      : send(200, { Response: 'False', Error: 'Incorrect IMDb ID.' });
  if (q.get('s') === 'a') return send(200, { Response: 'False', Error: 'Too many results.' });
  if (q.get('s') === 'zzz') return send(200, { Response: 'False', Error: 'Movie not found!' });
  if (q.get('s') === 'alien')
    return send(200, {
      Response: 'True',
      totalResults: '23',
      Search: Object.values(OMDB).map((m) => ({
        Title: m.Title,
        Year: m.Year,
        imdbID: m.imdbID,
        Type: 'movie',
        Poster: m.Poster,
      })),
    });
  send(200, { Response: 'False', Error: 'Movie not found!' });
});
// fake TMDB
const tmdbSrv = realCreate((req, res) => {
  const u = new URL(req.url, 'http://x');
  log.push('tmdb ' + u.pathname);
  const send = (code, o) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (u.searchParams.get('api_key') !== 'good-tmdb') return send(401, { status_message: 'Invalid API key' });
  if (u.pathname === '/movie/348')
    return send(200, {
      id: 348,
      imdb_id: 'tt0078748',
      title: 'Alien',
      release_date: '1979-05-25',
      runtime: 117,
      genres: [{ id: 27 }, { id: 878 }],
      overview: 'x',
      poster_path: '/p.jpg',
      vote_average: 8.1,
    });
  if (u.pathname === '/movie/679')
    return send(200, {
      id: 679,
      imdb_id: 'tt0090605',
      title: 'Aliens',
      release_date: '1986-07-18',
      runtime: 137,
      genres: [{ id: 27 }, { id: 28 }],
      overview: 'y',
      poster_path: '/q.jpg',
      vote_average: 7.9,
    });
  if (u.pathname === '/find/tt0103644') return send(200, { movie_results: [{ id: 8077 }] });
  if (u.pathname === '/movie/8077')
    return send(200, {
      id: 8077,
      imdb_id: 'tt0103644',
      title: 'Alien 3',
      release_date: '1992-05-22',
      runtime: 114,
      genres: [{ id: 27 }],
      overview: 'z',
      poster_path: null,
      vote_average: 6.4,
    });
  if (u.pathname === '/discover/movie')
    return send(200, {
      page: 1,
      total_pages: 1,
      results: [{ id: 348, title: 'Alien', release_date: '1979-05-25', genre_ids: [27, 878] }],
    });
  send(404, {});
});

(async () => {
  await new Promise((r) => omdb.listen(0, '127.0.0.1', r));
  await new Promise((r) => tmdbSrv.listen(0, '127.0.0.1', r));
  process.env.OMDB_BASE_URL = `http://127.0.0.1:${omdb.address().port}/`;
  process.env.TMDB_BASE_URL = `http://127.0.0.1:${tmdbSrv.address().port}`;
  const { call, addUser, db } = require('./helpers/harness');
  const ann = addUser('Ann', { admin: true });
  const bob = addUser('Bob');
  const week = (genre) => {
    db.prepare("UPDATE weeks SET status = 'done'").run();
    return Number(
      db.prepare("INSERT INTO weeks (status, genre, picker_id) VALUES ('picking', ?, ?)").run(genre, bob.id)
        .lastInsertRowid,
    );
  };
  week('Horror');

  // 1. no key: the app runs, search is off, admins are told
  let st = (await call(bob, 'GET', '/api/state')).body;
  assert.equal(st.search.enabled, false);
  assert.equal(st.searchEnabled, undefined, 'the old duplicate field is gone');
  let r = await call(bob, 'GET', '/api/movies/search?q=alien');
  assert.equal(r.status, 503);
  assert.match(r.body.error, /not set up yet.*Settings/);
  let s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.movieInfo.provider, null);
  assert.equal((await call(ann, 'GET', '/api/admin/status')).body.movieSearch, false);
  assert.equal(
    (await call(bob, 'PUT', '/api/admin/settings', { movieInfo: { omdbKey: 'x' } })).status,
    403,
    'members cannot set keys',
  );

  // 2. a wrong OMDb key is reported clearly; then the right one
  r = await call(ann, 'POST', '/api/admin/movieinfo/test', { omdbKey: 'bad' });
  assert.match(r.body.refused.omdb.error, /rejected the API key/);
  assert.equal(r.body.refused.omdb.keptPrevious, false);
  assert.equal(r.body.provider, null, 'the refused key was not saved');
  r = await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { omdbKey: 'good-omdb' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call(ann, 'POST', '/api/admin/movieinfo/test', {});
  assert.equal(r.body.health.omdb.ok, true);
  assert.equal(r.body.name, 'OMDb');
  assert.equal(r.body.health.tmdb, undefined);
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'movies.omdbKey'").get();
  assert.ok(stored && !String(stored.value).includes('good-omdb'), 'the key is stored encrypted');
  st = (await call(bob, 'GET', '/api/state')).body;
  assert.deepEqual(st.search, { enabled: true, name: 'OMDb', browse: false });

  // 3. OMDb search: no browsing, too many / none, genre filter, details filled in
  assert.equal((await call(bob, 'GET', '/api/movies/search?q=')).body.note, 'needsTitle');
  assert.equal((await call(bob, 'GET', '/api/movies/search?q=a')).body.note, 'tooMany');
  assert.deepEqual((await call(bob, 'GET', '/api/movies/search?q=zzz')).body.results, []);
  r = await call(bob, 'GET', '/api/movies/search?q=alien');
  assert.equal(r.status, 200);
  assert.equal(r.body.totalPages, 3);
  assert.equal(r.body.source, 'OMDb');
  assert.deepEqual(
    r.body.results.map((m) => m.title),
    ['Alien', 'Alien 3'],
    'only Horror (Sci-Fi maps too, Aliens is not Horror)',
  );
  const a1 = r.body.results[0];
  assert.equal(a1.ref, 'imdb:tt0078748');
  assert.equal(a1.runtime, 117);
  assert.equal(a1.rating, 8.5);
  assert.equal(a1.year, 1979);
  assert.equal(a1.posterUrl, `/img/poster?u=${encodeURIComponent('https://m.media-amazon.com/images/alien.jpg')}`); // OMDb's poster, through the app
  assert.equal(r.body.results[1].runtime, null);
  assert.equal(r.body.results[1].overview, '');
  assert.equal(r.body.results[1].rating, null);

  // 4. pick through OMDb: stored by IMDb id; genre check uses OMDb's genres
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'imdb:tt0090605' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /OMDb doesn't list "Aliens"/);
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'imdb:bogus' });
  assert.equal(r.status, 400);
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'imdb:tt0078748' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const alien = db.prepare("SELECT * FROM movies WHERE imdb_id = 'tt0078748'").get();
  assert.ok(alien);
  assert.equal(alien.tmdb_id, null);
  assert.equal(alien.runtime, 117);
  assert.equal(alien.title, 'Alien');
  week('Horror');
  r = await call(bob, 'GET', '/api/movies/search?q=alien');
  assert.equal(r.body.results.find((m) => m.title === 'Alien').state, 'watched');
  assert.equal(
    (await call(bob, 'POST', '/api/week/pick', { ref: 'imdb:tt0078748' })).body.error,
    'The club has already watched that one',
  );

  // 5. add TMDB: it takes over, can browse, the OMDb pick is recognised by its IMDb id and gets its TMDB id
  r = await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { tmdbKey: 'good-tmdb' } });
  assert.equal(r.status, 200);
  st = (await call(bob, 'GET', '/api/state')).body;
  assert.deepEqual(st.search, { enabled: true, name: 'TMDB', browse: true });
  r = await call(bob, 'GET', '/api/movies/search?q=');
  assert.equal(r.body.results[0].ref, 'tmdb:348');
  assert.equal(r.body.results[0].state, 'watched', 'TMDB result matches the OMDb pick through its IMDb id');
  assert.equal(
    (await call(bob, 'POST', '/api/week/pick', { ref: 'tmdb:348' })).body.error,
    'The club has already watched that one',
  );
  // an IMDb ref while TMDB is in charge (page loaded before the switch): looked up with OMDb, still fine
  // Aliens is Horror on TMDB
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'tmdb:679' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const aliens = db.prepare('SELECT * FROM movies WHERE tmdb_id = 679').get();
  assert.equal(aliens.imdb_id, 'tt0090605', 'TMDB picks remember their IMDb id too');

  // 6. remove the OMDb key: an IMDb ref is then found through TMDB's /find
  r = await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { clearOmdb: true } });
  assert.equal(r.status, 200);
  s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.movieInfo.hasOmdb, false);
  assert.equal(s.movieInfo.hasTmdb, true);
  week('Horror');
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'imdb:tt0103644' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const a3 = db.prepare("SELECT * FROM movies WHERE imdb_id = 'tt0103644'").get();
  assert.equal(a3.tmdb_id, 8077);
  assert.equal(a3.runtime, 114);

  // 7. a key in .env wins and can't be changed or removed from Settings
  process.env.TMDB_API_KEY = 'good-tmdb';
  db.prepare("DELETE FROM settings WHERE key = 'movies.tmdbKey'").run();
  r = await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { tmdbKey: 'other', clearTmdb: true } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'movies.tmdbKey' AND value != ''").get().n, 0);
  s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.movieInfo.tmdbFromEnv, true);
  assert.equal(s.movieInfo.provider, 'tmdb');
  process.env.TMDB_API_KEY = '';

  // 8. the IMDb id column is unique, and old databases get it
  assert.throws(() => db.prepare("INSERT INTO movies (title, imdb_id) VALUES ('dup', 'tt0078748')").run());
  db.prepare("INSERT INTO movies (title) VALUES ('no ids 1')").run();
  db.prepare("INSERT INTO movies (title) VALUES ('no ids 2')").run(); // many NULLs are fine

  // 9. subtitles search by IMDb id when there's no TMDB id
  const { createSubtitles } = require(path.join(__dirname, '..', 'src', 'subtitles.js'));
  const urls = [];
  const fakeSettings = { get: (k, d) => d, set() {}, getSecret: (k) => (k === 'subs.key' ? 'k' : ''), setSecret() {} };
  const subs = createSubtitles({
    settings: fakeSettings,
    fetchFn: async (u) => {
      urls.push(String(u));
      return { ok: true, status: 200, json: async () => ({ data: [] }), headers: { get: () => null } };
    },
    log: { warn() {}, log() {} },
  });
  await subs.search({ tmdbId: null, imdbId: 'tt0078748', lang: 'en' });
  await subs.search({ tmdbId: 348, imdbId: 'tt0078748', lang: 'en' });
  assert.match(urls[0], /subtitles\?imdb_id=78748&languages=en&type=movie$/);
  assert.match(urls[1], /subtitles\?languages=en&tmdb_id=348&type=movie$/);

  // 10. Radarr gets a TMDB id for an OMDb-only pick
  const { createFetcher } = require(path.join(__dirname, '..', 'src', 'fetcher.js'));
  const mid = Number(
    db.prepare("INSERT INTO movies (title, imdb_id, used) VALUES ('Only IMDb', 'tt7777777', 1)").run().lastInsertRowid,
  );
  const asked = [];
  const radarr = {
    enabled: () => true,
    config: () => ({ rootFolder: '/m', profileId: 1 }),
    lookupImdb: async (id) => {
      asked.push(['imdb', id]);
      return { tmdbId: 999001, title: 'Only IMDb' };
    },
    byTmdb: async (id) => {
      asked.push(['byTmdb', id]);
      throw new Error('stop here');
    },
  };
  const f = createFetcher({
    db,
    radarr,
    mediaDir: '/tmp',
    libraryDir: '/tmp',
    getMovie: (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id),
    attach() {},
    log: { warn() {}, log() {} },
  });
  const row = await f.start(mid);
  assert.deepEqual(asked, [
    ['imdb', 'tt7777777'],
    ['byTmdb', 999001],
  ]);
  assert.equal(db.prepare('SELECT tmdb_id FROM movies WHERE id = ?').get(mid).tmdb_id, 999001);
  assert.equal(row.status, 'failed');
  assert.match(row.error, /stop here/);
  const mid2 = Number(
    db.prepare("INSERT INTO movies (title, imdb_id, used) VALUES ('Unknown', 'tt8888888', 1)").run().lastInsertRowid,
  );
  radarr.lookupImdb = async () => null;
  const row2 = await f.start(mid2);
  assert.equal(row2.status, 'failed');
  assert.match(row2.error, /couldn't find IMDb movie tt8888888/);

  console.log('movie info tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
