// Settings > Movie info > Test: a typed key that works is kept; one that's refused is thrown away and the previous key
// stays, each key judged on its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMovieInfo } = require('../src/movieinfo');

const GOOD = { tmdb: 'goodtmdbkey', omdb: 'goodomdb' };
function setup(saved) {
  const store = { ...saved };
  const settings = {
    get: (k, d) => (k in store ? store[k] : d),
    set: (k, v) => (store[k] = v),
    getSecret: (k) => store[k] || '',
    setSecret: (k, v) => (store[k] = v),
  };
  const fetchFn = async (url, opts = {}) => {
    const sent = String(url) + JSON.stringify(opts.headers || {});
    const ok = sent.includes(GOOD.tmdb) || sent.includes(GOOD.omdb);
    const body = String(url).includes('omdb')
      ? ok
        ? { Response: 'True', Title: 'Alien', Year: '1979', imdbID: 'tt0078748' }
        : { Response: 'False', Error: 'Invalid API key!' }
      : { id: 348, title: 'Alien', release_date: '1979-05-25' };
    return {
      ok,
      status: ok ? 200 : 401,
      statusText: ok ? 'OK' : 'Unauthorized',
      headers: { get: () => 'application/json' },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return {
    store,
    mi: createMovieInfo({ settings, fetchFn, tmdbBase: 'https://tmdb.test/3', omdbBase: 'https://omdb.test/' }),
  };
}

test('a refused TMDB key is thrown away and the working one stays', async () => {
  const { store, mi } = setup({ 'movies.tmdbKey': GOOD.tmdb });
  const v = await mi.tryTyped({ tmdbKey: 'typo' });
  assert.equal(store['movies.tmdbKey'], GOOD.tmdb);
  assert.deepEqual(Object.keys(v.refused), ['tmdb']);
  assert.equal(v.refused.tmdb.keptPrevious, true);
  assert.equal(v.health.tmdb.ok, true, 'the card shows the key actually in use, which works');
});

test('each key on its own: a good OMDb key is kept while a bad TMDB key next to it is not', async () => {
  const { store, mi } = setup({});
  const v = await mi.tryTyped({ tmdbKey: 'typo', omdbKey: GOOD.omdb });
  assert.equal(store['movies.tmdbKey'], '');
  assert.equal(store['movies.omdbKey'], GOOD.omdb);
  assert.deepEqual(Object.keys(v.refused), ['tmdb']);
  assert.equal(v.refused.tmdb.keptPrevious, false);
  assert.equal(v.provider, 'omdb', 'search uses the key that works');
});

test('a key that works is kept, and the source choice is saved', async () => {
  const { store, mi } = setup({ 'movies.tmdbKey': 'oldkey' });
  const v = await mi.tryTyped({ tmdbKey: GOOD.tmdb, source: 'tmdb' });
  assert.equal(store['movies.tmdbKey'], GOOD.tmdb);
  assert.equal(store['movies.source'], 'tmdb');
  assert.deepEqual(v.refused, {});
});
