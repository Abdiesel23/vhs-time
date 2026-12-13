'use strict';
// Where movie search and details come from. Three sources, in this order when the admin leaves it on Automatic:
//   1. TMDB   (a free key; the only one that can also browse popular movies in a genre)
//   2. OMDb   (a free key; title search only, 1,000 lookups a day)
//   3. Radarr (no key: Radarr's own movie search, which is TMDB data; title search only, needs Radarr switched on)
// The admin can pin one in Settings > Movie info. If the source in use fails (can't be reached, key refused, busy),
// the next working one answers instead and the admin is told ("fallback"), until the first one works again.
// Keys come from .env (TMDB_API_KEY, OMDB_API_KEY) or Settings, where they are stored encrypted. .env wins.
//
// Search results carry a "ref" that says how to look the movie up again: "tmdb:603" or "imdb:tt0133093".
const { createTmdb, genreByName } = require('./tmdb');
const { createOmdb } = require('./omdb');

class MovieInfoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}
const NOT_SET_UP =
  'Movie search is not set up yet. An admin needs to add a TMDB or OMDb key, or switch on Radarr, in Settings > Movie info.';
const ORDER = ['tmdb', 'omdb', 'radarr'];
const NAMES = { tmdb: 'TMDB', omdb: 'OMDb', radarr: 'Radarr' };
const CHOICES = ['auto', ...ORDER];

/** "tmdb:603" or "imdb:tt0133093" -> { kind, id }; null for anything else. */
function parseRef(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /^tmdb:(\d{1,9})$/.exec(s);
  if (m && Number(m[1]) > 0) return { kind: 'tmdb', id: Number(m[1]) };
  m = /^imdb:(tt\d{5,10})$/.exec(s);
  if (m) return { kind: 'imdb', id: m[1] };
  return null;
}

/** A failure worth trying another source for: unreachable, key refused, rate-limited, server trouble. Not "not found". */
const worthFallingBack = (e) =>
  !e || !e.status || e.status >= 500 || e.status === 401 || e.status === 403 || e.status === 429;

/** Radarr's own movie search (GET /movie/lookup), shaped like the other sources' results. */
function radarrSource(radarr) {
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      throw new MovieInfoError(e.status === 404 ? 404 : e.status === 401 ? 401 : 502, `Radarr: ${e.message}`);
    }
  };
  const shape = (m) => {
    const tmdbId = Number(m.tmdbId) || null;
    const imdbId = /^tt\d{5,10}$/.test(m.imdbId || '') ? m.imdbId : null;
    const poster = (m.images || []).find((i) => i.coverType === 'poster');
    const remote = poster && String(poster.remoteUrl || '');
    const r = m.ratings || {};
    const rating = Number((r.tmdb && r.tmdb.value) || (r.imdb && r.imdb.value) || r.value) || null;
    return {
      ref: tmdbId ? `tmdb:${tmdbId}` : imdbId ? `imdb:${imdbId}` : null,
      tmdbId,
      imdbId,
      title: m.title || m.originalTitle || 'Untitled',
      year: Number(m.year) || null,
      overview: m.overview || '',
      posterUrl: /^https:\/\//i.test(remote) ? remote.replace('/t/p/original/', '/t/p/w342/') : '',
      rating: rating ? Math.round(rating * 10) / 10 : null,
      genreIds: [...new Set((m.genres || []).map((g) => (genreByName(g) || {}).id).filter(Boolean))],
      runtime: Number(m.runtime) || null,
    };
  };
  return {
    async search({ q = '', genreId } = {}) {
      if (!q) return { results: [], page: 1, totalPages: 1, note: 'needsTitle' };
      const list = await wrap(() => radarr.call('GET', '/movie/lookup', { query: { term: q } }));
      let results = (Array.isArray(list) ? list : []).map(shape).filter((x) => x.ref);
      if (genreId) results = results.filter((x) => x.genreIds.includes(genreId));
      return { results: results.slice(0, 40), page: 1, totalPages: 1 };
    },
    async details(ref) {
      const found = await wrap(() => (ref.kind === 'tmdb' ? radarr.lookup(ref.id) : radarr.lookupImdb(ref.id)));
      const m = Array.isArray(found) ? found[0] : found;
      if (!m || !(m.tmdbId || m.imdbId)) throw new MovieInfoError(404, 'Radarr could not find that movie.');
      return shape(m);
    },
  };
}

function createMovieInfo({
  settings,
  getRadarr = () => null,
  fetchFn = fetch,
  tmdbBase,
  omdbBase,
  now = () => Date.now(),
} = {}) {
  const env = (k) => String(process.env[k] || '').trim();
  const tmdbKey = () => env('TMDB_API_KEY') || settings.getSecret('movies.tmdbKey');
  const omdbKey = () => env('OMDB_API_KEY') || settings.getSecret('movies.omdbKey');

  // one client per key, rebuilt when the key changes in Settings
  let t = { key: '', c: null };
  let o = { key: '', c: null };
  const tmdb = () => {
    const k = tmdbKey();
    if (!k) return null;
    if (t.key !== k) t = { key: k, c: createTmdb({ key: k, fetchFn, ...(tmdbBase ? { base: tmdbBase } : {}) }) };
    return t.c;
  };
  const omdb = () => {
    const k = omdbKey();
    if (!k) return null;
    if (o.key !== k) o = { key: k, c: createOmdb({ key: k, fetchFn, ...(omdbBase ? { base: omdbBase } : {}) }) };
    return o.c;
  };
  const radarrOn = () => {
    const r = getRadarr();
    return !!(r && r.enabled());
  };
  const client = (src) =>
    src === 'tmdb'
      ? tmdb()
      : src === 'omdb'
        ? omdb()
        : src === 'radarr' && radarrOn()
          ? radarrSource(getRadarr())
          : null;
  const available = (src) => !!client(src);

  const choice = () => {
    const c = settings.get('movies.source', 'auto');
    return CHOICES.includes(c) ? c : 'auto';
  };
  /** The source searches go to first: the admin's pick if it can work, otherwise the first available in ORDER. */
  const primary = () => {
    const c = choice();
    return c !== 'auto' && available(c) ? c : ORDER.find(available) || null;
  };
  const order = () => {
    const p = primary();
    return p ? [p, ...ORDER.filter((s) => s !== p && available(s))] : [];
  };

  // what the admin sees: is each source working, and is a fallback in effect right now
  const health = {}; // src -> { ok, at, error }
  let fallback = null; // { from, to, reason, at }
  const mark = (src, ok, error = '') => {
    health[src] = { ok, at: new Date(now()).toISOString(), error: ok ? '' : String(error).slice(0, 300) };
  };

  /** Try the sources in turn. "Not found" and bad input end it right there; trouble moves on to the next source. */
  async function attempt(sources, fn) {
    if (!sources.length) throw new MovieInfoError(503, NOT_SET_UP);
    const first = sources[0];
    let lastErr = null;
    // while a fallback is in effect, give the failed source a rest for 2 minutes instead of waiting on it every search
    const resting = fallback && fallback.from === first && sources.length > 1 && now() < fallback.retryAt;
    if (resting) lastErr = new MovieInfoError(502, fallback.reason);
    for (const src of resting ? sources.slice(1) : sources) {
      try {
        const out = await fn(src);
        mark(src, true);
        if (src === first && first === primary())
          fallback = null; // the main source works again
        else if (lastErr)
          fallback = resting
            ? { ...fallback, to: src }
            : {
                from: first,
                to: src,
                reason: lastErr.message,
                at: new Date(now()).toISOString(),
                retryAt: now() + 2 * 60e3,
              };
        return { out, src };
      } catch (e) {
        if (!worthFallingBack(e)) {
          mark(src, true);
          throw e;
        } // it answered: the movie just isn't there
        mark(src, false, e.message);
        lastErr = e;
      }
    }
    throw lastErr;
  }

  async function search(args) {
    const sources = order();
    const { out, src } = await attempt(sources, (s) => client(s).search(args));
    return { ...out, source: NAMES[src], fellBack: src !== sources[0] ? fallback : null };
  }

  /** Full details for a search result's ref, from whichever source can look that kind of id up. */
  async function details(ref) {
    if (!ref) throw new MovieInfoError(400, 'Choose a movie from the search results');
    const can = ref.kind === 'tmdb' ? ['tmdb', 'radarr'] : ['omdb', 'tmdb', 'radarr'];
    const sources = order().filter((s) => can.includes(s));
    if (!sources.length) {
      if (order().length)
        throw new MovieInfoError(
          409,
          'Movie search changed since this page loaded. Search again and pick from the new results.',
        );
      throw new MovieInfoError(503, NOT_SET_UP);
    }
    const { out } = await attempt(sources, (s) =>
      s === 'tmdb'
        ? ref.kind === 'tmdb'
          ? tmdb().details(ref.id)
          : tmdb().findImdb(ref.id)
        : s === 'omdb'
          ? omdb().details(ref.id)
          : client('radarr').details(ref),
    );
    return out;
  }

  function view() {
    const p = primary();
    return {
      choice: choice(),
      provider: p,
      name: NAMES[p] || '',
      available: Object.fromEntries(ORDER.map((s) => [s, available(s)])),
      hasTmdb: !!tmdbKey(),
      tmdbFromEnv: !!env('TMDB_API_KEY'),
      hasOmdb: !!omdbKey(),
      omdbFromEnv: !!env('OMDB_API_KEY'),
      radarrOn: radarrOn(),
      health: { ...health },
      fallback,
    };
  }

  function save(b = {}) {
    for (const [field, clear, secret, envName] of [
      ['tmdbKey', 'clearTmdb', 'movies.tmdbKey', 'TMDB_API_KEY'],
      ['omdbKey', 'clearOmdb', 'movies.omdbKey', 'OMDB_API_KEY'],
    ]) {
      if (env(envName)) continue; // set in .env: the app can't change it
      if (typeof b[field] === 'string' && b[field].trim()) settings.setSecret(secret, b[field].trim().slice(0, 400));
      else if (b[clear] === true) settings.setSecret(secret, '');
    }
    if (CHOICES.includes(b.source) && b.source !== choice()) {
      settings.set('movies.source', b.source);
      fallback = null;
    }
  }

  /** Checks every source that's set up with one cheap lookup (Alien, 1979). The main source's result clears or keeps the fallback note. */
  async function test() {
    const tryIt = async (src, fn) => {
      try {
        await fn();
        mark(src, true);
      } catch (e) {
        mark(src, false, e.message);
      }
    };
    if (tmdb()) await tryIt('tmdb', () => tmdb().ping());
    if (omdb()) await tryIt('omdb', () => omdb().ping());
    if (radarrOn()) await tryIt('radarr', () => client('radarr').details({ kind: 'tmdb', id: 348 }));
    const p = primary();
    if (p && health[p] && health[p].ok) fallback = null;
    return view();
  }

  /**
   * For "Test": save what was typed, test it, and throw away any typed key that was refused, putting the previous one
   * back (each key on its own). The source choice is kept: choosing one never breaks search. refused says which typed
   * keys were thrown away, and whether there was an earlier key to go back to.
   */
  async function tryTyped(b = {}) {
    const keys = [
      ['tmdb', 'tmdbKey', 'movies.tmdbKey', 'TMDB_API_KEY'],
      ['omdb', 'omdbKey', 'movies.omdbKey', 'OMDB_API_KEY'],
    ];
    const before = Object.fromEntries(keys.map(([src, , secret]) => [src, settings.getSecret(secret)]));
    save(b);
    let v = await test();
    const refused = {};
    for (const [src, field, secret, envName] of keys) {
      const typed = typeof b[field] === 'string' && b[field].trim() && !env(envName);
      if (!typed || !health[src] || health[src].ok) continue;
      settings.setSecret(secret, before[src] || '');
      refused[src] = { error: health[src].error, keptPrevious: !!before[src] };
      delete health[src];
    }
    if (Object.keys(refused).length) v = await test(); // how things stand with the keys that are actually saved
    return { ...v, refused };
  }

  return {
    enabled: () => !!primary(),
    provider: primary,
    name: () => NAMES[primary()] || '',
    canBrowse: () => primary() === 'tmdb',
    search,
    details,
    view,
    save,
    test,
    tryTyped,
  };
}

module.exports = { createMovieInfo, parseRef, MovieInfoError, radarrSource, NAMES };
