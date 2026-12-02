'use strict';
// Thin client for The Movie Database (TMDB) v3. The API key stays on the server; browsers call our own /api/tmdb routes.

const GENRES = [
  { id: 28, name: 'Action' }, { id: 12, name: 'Adventure' }, { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' }, { id: 80, name: 'Crime' }, { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' }, { id: 10751, name: 'Family' }, { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' }, { id: 27, name: 'Horror' }, { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' }, { id: 10749, name: 'Romance' }, { id: 878, name: 'Science Fiction' },
  { id: 53, name: 'Thriller' }, { id: 10752, name: 'War' }, { id: 37, name: 'Western' },
];
const genreByName = (n) => GENRES.find((g) => g.name.toLowerCase() === String(n || '').toLowerCase());

class TmdbError extends Error {
  constructor(status, message) { super(message); this.status = status; this.expose = true; }
}

function createTmdb({ key = '', base = 'https://api.themoviedb.org/3', imageBase = 'https://image.tmdb.org/t/p/', ttlMs = 10 * 60_000 } = {}) {
  const enabled = !!key;
  const cache = new Map();
  const runtimes = new Map(); // TMDB id -> minutes; search results don't include runtime, so it comes from each movie's details

  async function get(path, params = {}) {
    if (!enabled) throw new TmdbError(503, 'Movie search is not set up yet. The admin needs to add a TMDB_API_KEY.');
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const ck = url.pathname + url.search;
    const hit = cache.get(ck);
    if (hit && hit.exp > Date.now()) return hit.data;

    const headers = { Accept: 'application/json' };
    if (key.length > 40) headers.Authorization = 'Bearer ' + key; // v4 read-access token
    else url.searchParams.set('api_key', key);                    // v3 API key

    let res;
    try { res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) }); }
    catch { throw new TmdbError(502, "Couldn't reach TMDB. Check the server's internet connection and try again."); }
    if (res.status === 401) throw new TmdbError(502, 'TMDB rejected the API key. Check TMDB_API_KEY in your .env file.');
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
    tmdbId: r.id,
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
        with_genres: genreId, sort_by: 'popularity.desc', 'vote_count.gte': 200, include_adult: 'false', page: pg,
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
    return { ...brief(d), genreIds: (d.genres || []).map((g) => g.id), runtime: d.runtime || null };
  }

  /** Fills in runtime for a page of results (a few at a time, remembered for later). A failed lookup just leaves it blank. */
  async function addRuntimes(results) {
    const todo = results.filter((r) => !runtimes.has(r.tmdbId));
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map((r) => details(r.tmdbId).catch(() => null)));
    }
    for (const r of results) r.runtime = runtimes.get(r.tmdbId) || null;
    if (runtimes.size > 20000) runtimes.clear();
  }

  return { enabled, search, details };
}

module.exports = { createTmdb, TmdbError, GENRES, genreByName };
