'use strict';
// Thin client for OMDb (omdbapi.com): a second source of movie info, for clubs without a TMDB key. A free key allows
// 1,000 requests a day. OMDb can only search by title (no "popular movies in a genre"), and its search results have no
// genre or runtime, so each result's details are looked up too (and remembered for a day).
const { GENRES } = require('./tmdb');

const RENAME = { 'sci-fi': 'Science Fiction', musical: 'Music' }; // OMDb's genre names that differ from the club's
const genreIdsOf = (text) => [
  ...new Set(
    String(text || '')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean)
      .map((g) => {
        const name = RENAME[g.toLowerCase()] || g;
        const hit = GENRES.find((x) => x.name.toLowerCase() === name.toLowerCase());
        return hit ? hit.id : null;
      })
      .filter(Boolean),
  ),
];
const na = (v) => (v && v !== 'N/A' ? String(v) : '');
const IMDB_ID = /^tt\d{5,10}$/;

class OmdbError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

function createOmdb({ key = '', base = 'https://www.omdbapi.com/', fetchFn = fetch, ttlMs = 24 * 3600e3 } = {}) {
  const enabled = !!key;
  const cache = new Map();

  async function get(params, { fresh = false } = {}) {
    if (!enabled)
      throw new OmdbError(
        503,
        'Movie search is not set up yet. An admin needs to add a TMDB or OMDb key in Settings > Movie info.',
      );
    const url = new URL(base);
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const ck = url.search;
    const hit = cache.get(ck);
    if (!fresh && hit && hit.exp > Date.now()) return hit.data;
    url.searchParams.set('apikey', key);

    let res;
    try {
      res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    } catch {
      throw new OmdbError(502, "Couldn't reach OMDb. Check the server's internet connection and try again.");
    }
    const d = await res.json().catch(() => null); // OMDb answers errors (even a bad key) with JSON too
    if (!d) throw new OmdbError(502, `OMDb returned an error (${res.status}).`);
    if (d.Response === 'False') {
      const e = String(d.Error || '');
      if (/api key/i.test(e))
        throw new OmdbError(
          502,
          "OMDb rejected the API key. Check it in Settings > Movie info (or OMDB_API_KEY in .env). New keys only work after you click the link in OMDb's email.",
        );
      if (/limit/i.test(e))
        throw new OmdbError(
          503,
          "OMDb's daily limit for this key has been reached. Try again tomorrow, or add a TMDB key in Settings > Movie info.",
        );
      if (/not found|too many/i.test(e)) return { none: true, tooMany: /too many/i.test(e) }; // not cached: cheap, and rare
      throw new OmdbError(502, `OMDb: ${e || 'unknown error'}`);
    }
    if (cache.size > 1000) cache.delete(cache.keys().next().value);
    cache.set(ck, { data: d, exp: Date.now() + ttlMs });
    return d;
  }

  const fromDetails = (d) => ({
    ref: `imdb:${d.imdbID}`,
    tmdbId: null,
    imdbId: d.imdbID,
    title: na(d.Title) || 'Untitled',
    year: parseInt(d.Year, 10) || null,
    overview: na(d.Plot),
    posterUrl: /^https:\/\//i.test(na(d.Poster)) ? d.Poster : '',
    rating: Number(na(d.imdbRating)) || null,
    genreIds: genreIdsOf(d.Genre),
    runtime: parseInt(na(d.Runtime), 10) || null,
  });

  async function details(imdbId) {
    if (!IMDB_ID.test(String(imdbId || ''))) throw new OmdbError(400, 'Choose a movie from the search results');
    const d = await get({ i: imdbId, plot: 'short' });
    if (d.none || !d.imdbID) throw new OmdbError(404, 'That movie was not found on OMDb.');
    return fromDetails(d);
  }

  /** Title search, filtered to genreId when given. OMDb can't browse without a title, so that returns a note instead. */
  async function search({ q = '', genreId, page = 1 } = {}) {
    const pg = Math.max(1, Math.min(Number(page) || 1, 100));
    if (!q) return { results: [], page: 1, totalPages: 1, note: 'needsTitle' };
    const d = await get({ s: q, type: 'movie', page: pg });
    if (d.none) return { results: [], page: pg, totalPages: pg, note: d.tooMany ? 'tooMany' : '' };
    const ids = (d.Search || []).map((r) => r.imdbID).filter((id) => IMDB_ID.test(String(id || '')));
    const all = await Promise.all(ids.map((id) => details(id).catch(() => null)));
    let results = all.filter(Boolean);
    if (genreId) results = results.filter((r) => r.genreIds.includes(genreId));
    return { results, page: pg, totalPages: Math.min(Math.ceil((Number(d.totalResults) || 0) / 10) || 1, 100) };
  }

  /** A real (uncached) request, to check the key and connection. */
  const ping = () => get({ i: 'tt0078748', plot: 'short' }, { fresh: true });

  return { enabled, search, details, ping };
}

module.exports = { createOmdb, OmdbError, genreIdsOf };
