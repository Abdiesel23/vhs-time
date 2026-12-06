'use strict';
// Movie search (TMDB, OMDb or Radarr, see ../movieinfo.js) and the "In library" badge.
const db = require('../db');
const { genreByName } = require('../tmdb');
const { HttpError, ah, rateLimit } = require('../web');

module.exports = function registerSearchRoutes(ctx) {
  const { app, auth, currentWeek, libraryMounted, movieInfo, posters, radarr } = ctx;

  /**
   * Which movies Radarr already has a file for, so search results can say "In library - ready sooner" (those are
   * copied instead of downloaded). Only when Radarr is on and set up to copy from the library. Radarr's full movie list
   * is fetched at most every 10 minutes in the background; a search never waits on it for more than a moment.
   */
  let libIndex = { at: 0, tmdb: new Set(), imdb: new Set(), loading: null };

  async function libraryIndex() {
    const c = radarr.config();
    if (!radarr.enabled() || !c.useLibrary || !libraryMounted()) return null;
    if (Date.now() - libIndex.at > 10 * 60e3 && !libIndex.loading) {
      libIndex.loading = radarr
        .call('GET', '/movie')
        .then((list) => {
          const have = (Array.isArray(list) ? list : []).filter((m) => m.hasFile);
          libIndex = {
            at: Date.now(),
            tmdb: new Set(have.map((m) => Number(m.tmdbId)).filter(Boolean)),
            imdb: new Set(have.map((m) => m.imdbId).filter(Boolean)),
            loading: null,
          };
        })
        .catch((e) => {
          libIndex.loading = null;
          libIndex.at = Date.now() - 9 * 60e3;
          console.warn(`Radarr movie list: ${e.message}`);
        }); // retry in a minute
    }
    if (!libIndex.at && libIndex.loading)
      await Promise.race([libIndex.loading, new Promise((r) => setTimeout(r, 2500))]);
    return libIndex.at ? libIndex : null;
  }

  app.get(
    '/api/movies/search',
    auth,
    rateLimit(300, 15 * 60_000),
    ah(async (req, res) => {
      const q = String(req.query.q || '')
        .trim()
        .slice(0, 100);
      const page = Math.max(1, Math.min(Number(req.query.page) || 1, 20));
      const w = currentWeek();
      if (!w || w.status !== 'picking') throw new HttpError(400, 'Searching opens when it is time to pick');
      let r;
      try {
        r = await movieInfo.search({ q, genreId: genreByName(w.genre).id, page });
      } catch (e) {
        // the reason can name the server's Radarr address or which key is wrong: that's for admins (Settings shows it)
        if (req.user.is_admin || (e.status && e.status < 500)) throw e;
        throw new HttpError(
          e.status || 502,
          movieInfo.enabled()
            ? "Movie search isn't working right now. Try again in a few minutes; if it keeps happening, let an admin know."
            : 'Movie search is not set up yet. An admin needs to set it up in Settings.',
        );
      }
      const used = db.prepare('SELECT tmdb_id, imdb_id FROM movies WHERE used = 1').all(); // only movies the club picked
      const watched = new Set(
        [
          ...used.map((k) => k.tmdb_id && `tmdb:${k.tmdb_id}`),
          ...used.map((k) => k.imdb_id && `imdb:${k.imdb_id}`),
        ].filter(Boolean),
      );
      const lib = await libraryIndex().catch(() => null);
      res.json({
        page: r.page,
        totalPages: r.totalPages,
        note: r.note || '',
        source: r.source,
        fellBack: req.user.is_admin && r.fellBack ? r.fellBack : null, // admins are told when another source is standing in
        results: r.results.map(({ genreIds, ...m }) => ({
          ...m,
          posterUrl: posters.local(m.posterUrl), // through the app, never straight from the movie database
          state: watched.has(m.ref) || (m.imdbId && watched.has(`imdb:${m.imdbId}`)) ? 'watched' : '',
          inLibrary: !!(lib && ((m.tmdbId && lib.tmdb.has(m.tmdbId)) || (m.imdbId && lib.imdb.has(m.imdbId)))),
        })),
      });
    }),
  );
};
