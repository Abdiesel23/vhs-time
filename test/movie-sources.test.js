// Movie sources: Radarr as a source, the admin's choice, live status, automatic fallback, and the library badge.
process.env.AUTO_CLEANUP = 'false';
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const http = require('http');
const realCreate = http.createServer;
const hits = [];
let tmdbDown = false;

const json = (res, code, o) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(o));
};
// fake TMDB
const tmdbSrv = realCreate((req, res) => {
  const u = new URL(req.url, 'http://x');
  hits.push('tmdb ' + u.pathname);
  if (tmdbDown) {
    req.socket.destroy();
    return;
  } // unreachable
  if (u.pathname === '/movie/348')
    return json(res, 200, {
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
    return json(res, 200, {
      id: 679,
      imdb_id: 'tt0090605',
      title: 'Aliens',
      release_date: '1986-07-18',
      runtime: 137,
      genres: [{ id: 27 }, { id: 28 }],
      overview: 'y',
      vote_average: 7.9,
    });
  if (u.pathname === '/search/movie')
    return json(res, 200, {
      page: 1,
      total_pages: 1,
      results: [
        { id: 348, title: 'Alien', release_date: '1979-05-25', genre_ids: [27, 878] },
        { id: 679, title: 'Aliens', release_date: '1986-07-18', genre_ids: [27, 28] },
      ],
    });
  if (u.pathname === '/discover/movie')
    return json(res, 200, {
      page: 1,
      total_pages: 1,
      results: [{ id: 348, title: 'Alien', release_date: '1979-05-25', genre_ids: [27] }],
    });
  json(res, 404, {});
});
// fake Radarr
const RADARR_LOOKUP = [
  {
    title: 'Alien',
    year: 1979,
    tmdbId: 348,
    imdbId: 'tt0078748',
    runtime: 117,
    overview: 'In space.',
    genres: ['Horror', 'Science Fiction'],
    images: [{ coverType: 'poster', remoteUrl: 'https://image.tmdb.org/t/p/original/alien.jpg' }],
    ratings: { tmdb: { value: 8.14 }, imdb: { value: 8.5 } },
  },
  {
    title: 'Aliens',
    year: 1986,
    tmdbId: 679,
    imdbId: 'tt0090605',
    runtime: 137,
    overview: 'Again.',
    genres: ['Action', 'Horror'],
    images: [],
    ratings: { imdb: { value: 8.4 } },
  },
  {
    title: 'Alien Nation',
    year: 1988,
    tmdbId: 10128,
    imdbId: 'tt0094631',
    runtime: 91,
    overview: 'Cops.',
    genres: ['Crime', 'Science Fiction'],
    images: [],
  },
  { title: 'No ids at all', year: 0, genres: ['Horror'] },
];
const radarrSrv = realCreate((req, res) => {
  const u = new URL(req.url, 'http://x');
  hits.push('radarr ' + u.pathname + u.search);
  if (req.headers['x-api-key'] !== 'abcdefabcdefabcdefabcdef12345678') return json(res, 401, {});
  const p = u.pathname.replace('/api/v3', '');
  if (p === '/movie/lookup') return json(res, 200, RADARR_LOOKUP);
  if (p === '/movie/lookup/tmdb') {
    const m = RADARR_LOOKUP.find((x) => x.tmdbId === Number(u.searchParams.get('tmdbId')));
    return m ? json(res, 200, m) : json(res, 404, { message: 'not found' });
  }
  if (p === '/movie/lookup/imdb') {
    const m = RADARR_LOOKUP.find((x) => x.imdbId === u.searchParams.get('imdbId'));
    return m ? json(res, 200, m) : json(res, 404, { message: 'not found' });
  }
  if (p === '/movie' && req.method === 'GET')
    return json(res, 200, [
      { id: 1, tmdbId: 348, imdbId: 'tt0078748', hasFile: true },
      { id: 2, tmdbId: 679, imdbId: 'tt0090605', hasFile: false },
    ]);
  if (p === '/system/status') return json(res, 200, { version: '5.0.0' });
  if (p === '/rootfolder') return json(res, 200, [{ path: '/vhs', accessible: true, freeSpace: 1e12 }]);
  json(res, 200, []);
});

(async () => {
  await new Promise((r) => tmdbSrv.listen(0, '127.0.0.1', r));
  await new Promise((r) => radarrSrv.listen(0, '127.0.0.1', r));
  process.env.TMDB_BASE_URL = `http://127.0.0.1:${tmdbSrv.address().port}`;
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
  fs.writeFileSync(path.join(lib, 'x.mkv'), 'x');
  process.env.LIBRARY_DIR = lib;
  const { call, addUser, db } = require('./helpers/harness');
  const ann = addUser('Ann', { admin: true });
  const bob = addUser('Bob');
  db.prepare("INSERT INTO weeks (status, genre, picker_id) VALUES ('picking', 'Horror', ?)").run(bob.id);
  const view = async () => (await call(ann, 'GET', '/api/admin/settings')).body.movieInfo;

  // 1. Radarr alone: no keys, Radarr switched on -> Radarr is the source, title search only
  let r = await call(ann, 'PUT', '/api/admin/settings', {
    radarr: {
      enabled: true,
      url: `http://127.0.0.1:${radarrSrv.address().port}`,
      apiKey: 'abcdefabcdefabcdefabcdef12345678',
      profileId: 1,
      rootFolder: '/vhs',
      libraryPath: '/movies',
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let v = await view();
  assert.equal(v.provider, 'radarr');
  assert.deepEqual(v.available, { tmdb: false, omdb: false, radarr: true });
  const st = (await call(bob, 'GET', '/api/state')).body;
  assert.deepEqual(st.search, { enabled: true, name: 'Radarr', browse: false });
  assert.equal((await call(bob, 'GET', '/api/movies/search?q=')).body.note, 'needsTitle');
  r = await call(bob, 'GET', '/api/movies/search?q=alien');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    r.body.results.map((m) => m.title),
    ['Alien', 'Aliens'],
    'Horror only; results without ids are dropped',
  );
  const a = r.body.results[0];
  assert.equal(a.ref, 'tmdb:348');
  assert.equal(a.runtime, 117);
  assert.equal(a.rating, 8.1);
  assert.equal(a.posterUrl, `/img/poster?u=${encodeURIComponent('https://image.tmdb.org/t/p/w342/alien.jpg')}`); // through the app
  assert.equal(a.inLibrary, true, 'Radarr has a file for Alien');
  assert.equal(r.body.results[1].inLibrary, false, 'Aliens is in Radarr without a file');
  assert.equal(r.body.fellBack, null);
  // the health shows it working after the test
  v = (await call(ann, 'POST', '/api/admin/movieinfo/test', {})).body;
  assert.equal(v.health.radarr.ok, true);

  // 2. add a TMDB key: Automatic switches to TMDB (order TMDB > OMDb > Radarr); badge still comes from Radarr
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { tmdbKey: 'k' } });
  v = await view();
  assert.equal(v.provider, 'tmdb');
  assert.equal(v.choice, 'auto');
  r = await call(bob, 'GET', '/api/movies/search?q=alien');
  assert.equal(r.body.source, 'TMDB');
  assert.equal(r.body.results.find((m) => m.tmdbId === 348).inLibrary, true);

  // 3. the admin pins Radarr even though TMDB has a key
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { source: 'radarr' } });
  v = await view();
  assert.equal(v.choice, 'radarr');
  assert.equal(v.provider, 'radarr');
  assert.equal((await call(bob, 'GET', '/api/movies/search?q=alien')).body.source, 'Radarr');
  // ...a pinned source that can't work falls back to Automatic, and says so in the view
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { source: 'omdb' } });
  v = await view();
  assert.equal(v.choice, 'omdb');
  assert.equal(v.provider, 'tmdb');
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { source: 'nonsense' } });
  assert.equal((await view()).choice, 'omdb', 'unknown choices are ignored');
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { source: 'auto' } });

  // 4. TMDB goes down: searches fall back to Radarr, admins are told, members aren't
  tmdbDown = true;
  r = await call(ann, 'GET', '/api/movies/search?q=alien%20movie'); // a new search (TMDB's earlier answers are cached for 10 minutes)
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.source, 'Radarr');
  assert.equal(r.body.fellBack.from, 'tmdb');
  assert.equal(r.body.fellBack.to, 'radarr');
  assert.match(r.body.fellBack.reason, /Couldn't reach TMDB/);
  r = await call(bob, 'GET', '/api/movies/search?q=alienz');
  assert.equal(r.body.fellBack, null, 'members are not shown the fallback note');
  assert.equal(r.body.source, 'Radarr');
  v = await view();
  assert.equal(v.fallback.from, 'tmdb');
  assert.equal(v.health.tmdb.ok, false);
  assert.equal(v.health.radarr.ok, true);
  const s2 = (await call(ann, 'GET', '/api/admin/status')).body.movieInfo;
  assert.equal(s2.fallback.to, 'radarr');
  // empty search while TMDB is down: Radarr can't browse, says so
  assert.equal((await call(bob, 'GET', '/api/movies/search?q=')).body.note, 'needsTitle');
  // picking a TMDB result while TMDB is down: Radarr looks it up
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'tmdb:348' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const alien = db.prepare('SELECT * FROM movies WHERE tmdb_id = 348').get();
  assert.equal(alien.title, 'Alien');
  assert.equal(alien.imdb_id, 'tt0078748');
  assert.equal(alien.runtime, 117);

  // 5. TMDB is back: the next search uses it and the fallback note clears
  tmdbDown = false;
  db.prepare("UPDATE weeks SET status = 'done'").run();
  db.prepare("INSERT INTO weeks (status, genre, picker_id) VALUES ('picking', 'Horror', ?)").run(bob.id);
  // for 2 minutes after a failure TMDB is given a rest (searches don't wait on it), so Radarr still answers
  const before = hits.filter((h) => h.startsWith('tmdb')).length;
  r = await call(ann, 'GET', '/api/movies/search?q=alien%20again');
  assert.equal(r.body.source, 'Radarr');
  assert.ok(r.body.fellBack);
  assert.equal(hits.filter((h) => h.startsWith('tmdb')).length, before, 'TMDB was not waited on');
  // the Test button checks TMDB for real and clears the note; the next search uses TMDB again
  v = (await call(ann, 'POST', '/api/admin/movieinfo/test', {})).body;
  assert.equal(v.fallback, null);
  assert.equal(v.health.tmdb.ok, true);
  r = await call(ann, 'GET', '/api/movies/search?q=alien%20once%20more');
  assert.equal(r.body.source, 'TMDB');
  assert.equal(r.body.fellBack, null);

  // 6. "not found" is not a failure: no fallback for a missing movie
  r = await call(bob, 'POST', '/api/week/pick', { ref: 'tmdb:999999' });
  assert.equal(r.status, 404);
  assert.equal((await view()).fallback, null);

  // 7. everything down: a clear error, not a crash
  tmdbDown = true;
  const port = radarrSrv.address().port;
  radarrSrv.close();
  await new Promise((r2) => setTimeout(r2, 100));
  r = await call(bob, 'GET', '/api/movies/search?q=alien2');
  assert.equal(r.status, 502);
  assert.match(r.body.error, /isn't working right now/, 'members get a plain message');
  r = await call(ann, 'GET', '/api/movies/search?q=alien3');
  assert.equal(r.status, 502);
  assert.match(r.body.error, /Radarr|TMDB/, 'admins get the reason');
  assert.ok(port);

  // 8. the 2-minute rest, with a clock we control: after it, TMDB is tried again and the note clears when it works
  const { createMovieInfo } = require(path.join(__dirname, '..', 'src', 'movieinfo.js'));
  let clock = 1e12;
  let down = true;
  const calls = [];
  const fakeSettings = {
    get: (k, d) => d,
    set() {},
    getSecret: (k) => (k === 'movies.tmdbKey' ? 'k' : ''),
    setSecret() {},
  };
  const fakeFetch = async (u) => {
    calls.push(String(u));
    if (down) throw new Error('offline');
    return { ok: true, status: 200, json: async () => ({ page: 1, total_pages: 1, results: [] }) };
  };
  const fakeRadarr = {
    enabled: () => true,
    call: async () => [],
    lookup: async () => null,
    lookupImdb: async () => null,
  };
  const mi = createMovieInfo({
    settings: fakeSettings,
    getRadarr: () => fakeRadarr,
    fetchFn: fakeFetch,
    now: () => clock,
  });
  let out = await mi.search({ q: 'one' });
  assert.equal(out.source, 'Radarr');
  assert.equal(calls.length, 1);
  clock += 60e3;
  out = await mi.search({ q: 'two' });
  assert.equal(out.source, 'Radarr');
  assert.equal(calls.length, 1, 'resting');
  clock += 61e3;
  down = false;
  out = await mi.search({ q: 'three' });
  assert.equal(out.source, 'TMDB');
  assert.equal(calls.length, 2);
  assert.equal(mi.view().fallback, null);

  console.log('movie source tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
