'use strict';
// Thin client for The Movie Database (TMDB) v3. The API key stays on the server; browsers only ever talk to this server.

const GENRES = [
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' },
  { id: 27, name: 'Horror' },
  { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' },
  { id: 10749, name: 'Romance' },
  { id: 878, name: 'Science Fiction' },
  { id: 53, name: 'Thriller' },
  { id: 10752, name: 'War' },
  { id: 37, name: 'Western' },
];
const genreByName = (n) => GENRES.find((g) => g.name.toLowerCase() === String(n || '').toLowerCase());

class TmdbError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

function createTmdb({
  key = '',
  base = 'https://api.themoviedb.org/3',
  imageBase = 'https://image.tmdb.org/t/p/',
  ttlMs = 10 * 60_000,
  fetchFn = fetch,
} = {}) {
  const enabled = !!key;
  const cache = new Map();
  const runtimes = new Map(); // TMDB id -> minutes; search results don't include runtime, so it comes from each movie's details
  const imdbIds = new Map(); // TMDB id -> IMDb id, from the same details (to spot movies picked through OMDb)

  async function get(path, params = {}, { fresh = false } = {}) {
    if (!enabled)
      throw new TmdbError(
        503,
        'Movie search is not set up yet. An admin needs to add a TMDB or OMDb key in Settings > Movie info.',
      );
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const ck = url.pathname + url.search;
    const hit = cache.get(ck);
    if (!fresh && hit && hit.exp > Date.now()) return hit.data;

    const headers = { Accept: 'application/json' };
    if (key.length > 40)
      headers.Authorization = 'Bearer ' + key; // v4 read-access token
    else url.searchParams.set('api_key', key); // v3 API key

    let res;
    try {
      res = await fetchFn(url, { headers, signal: AbortSignal.timeout(8000) });
    } catch {
      throw new TmdbError(502, "Couldn't reach TMDB. Check the server's internet connection and try again.");
    }
    if (res.status === 401)
      throw new TmdbError(
        502,
        'TMDB rejected the API key. Check it in Settings > Movie info (or TMDB_API_KEY in .env).',
      );
    if (res.status === 404) throw new TmdbError(404, 'That movie was not found on TMDB.');
    if (res.status === 429) throw new TmdbError(503, 'TMDB is busy. Try again in a few seconds.');
    if (!res.ok) throw new TmdbError(502, `TMDB returned an error (${res.status}).`);
    const data = await res.json();

    if (cache.size > 500) cache.delete(cache.keys().next().value);
    cache.set(ck, { data, exp: Date.now() + ttlMs });
    return data;
  }

  const posterUrl = (p) => (p ? `${imageBase}w342${p}` : '');
  const yearOf = (d) => (d ? Number(String(d).slice(0, 4)) || null : null);
  const brief = (r) => ({
    ref: `tmdb:${r.id}`,
    tmdbId: r.id,
    imdbId: null,
    title: r.title || r.original_title || 'Untitled',
    year: yearOf(r.release_date),
    overview: r.overview || '',
    posterUrl: posterUrl(r.poster_path),
    rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null,
    genreIds: r.genre_ids || [],
  });

  /** With a query: title search (filtered to genreId when given). Without: popular movies in that genre. */
  async function search({ q = '', genreId, page = 1 } = {}) {
    const pg = Math.max(1, Math.min(Number(page) || 1, 500));
    let d;
    if (q) {
      d = await get('/search/movie', { query: q, page: pg, include_adult: 'false' });
    } else {
      d = await get('/discover/movie', {
        with_genres: genreId,
        sort_by: 'popularity.desc',
        'vote_count.gte': 200,
        include_adult: 'false',
        page: pg,
      });
    }
    let results = (d.results || []).map(brief);
    if (q && genreId) results = results.filter((r) => r.genreIds.includes(genreId));
    await addRuntimes(results);
    return { results, page: d.page || pg, totalPages: Math.min(d.total_pages || 1, 500) };
  }

  async function details(id) {
    const d = await get('/movie/' + encodeURIComponent(id));
    if (d.runtime) runtimes.set(d.id, d.runtime);
    const imdbId = /^tt\d+$/.test(d.imdb_id || '') ? d.imdb_id : null;
    imdbIds.set(d.id, imdbId || ''); // '' = looked up, none on TMDB
    return { ...brief(d), imdbId, genreIds: (d.genres || []).map((g) => g.id), runtime: d.runtime || null };
  }

  /** A movie known only by its IMDb id (picked through OMDb before a TMDB key was added). */
  async function findImdb(imdbId) {
    const d = await get('/find/' + encodeURIComponent(imdbId), { external_source: 'imdb_id' });
    const hit = (d.movie_results || [])[0];
    if (!hit) throw new TmdbError(404, 'That movie was not found on TMDB.');
    return details(hit.id);
  }

  /** Fills in runtime for a page of results (a few at a time, remembered for later). A failed lookup just leaves it blank. */
  async function addRuntimes(results) {
    const todo = results.filter((r) => !imdbIds.has(r.tmdbId)); // every looked-up movie is in imdbIds (runtime may be unknown)
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map((r) => details(r.tmdbId).catch(() => null)));
    }
    for (const r of results) {
      r.runtime = runtimes.get(r.tmdbId) || null;
      r.imdbId = imdbIds.get(r.tmdbId) || null;
    }
    if (runtimes.size > 20000) runtimes.clear();
    if (imdbIds.size > 20000) imdbIds.clear();
  }

  /** A real (uncached) request, to check the key and connection. */
  const ping = () => get('/movie/348', {}, { fresh: true });

  return { enabled, search, details, findImdb, ping };
}

module.exports = { createTmdb, TmdbError, GENRES, genreByName };
