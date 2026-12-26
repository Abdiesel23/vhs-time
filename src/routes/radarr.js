'use strict';
// Getting a picked movie through Radarr, and testing the connection.
const { radarrHealth } = require('../radarr');
const { LIBRARY_DIR } = require('../config');
const { HttpError, ah } = require('../web');

module.exports = function registerRadarrRoutes(ctx) {
  const { adminOnly, app, auth, checkRadarrHealth, fetcher, getMovie, libraryMounted, mediaWritable, ok, radarr } = ctx;

  app.post(
    '/api/movies/:id/fetch',
    auth,
    adminOnly,
    ah(async (req, res) => {
      const m = getMovie(req.params.id);
      if (!m) throw new HttpError(404, 'Movie not found');
      if (!radarr.enabled()) throw new HttpError(400, 'Radarr is switched off. Turn it on in Settings > Radarr.');
      if (fetcher.isActive(m.id)) await fetcher.stop(m.id); // "search again" starts over cleanly
      await fetcher.start(m.id);
      res.json({ ok: true, fetch: fetcher.view(m.id) }); // so the page can say straight away if it failed
    }),
  );

  app.post(
    '/api/movies/:id/fetch/stop',
    auth,
    adminOnly,
    ah(async (req, res) => {
      const m = getMovie(req.params.id);
      if (!m) throw new HttpError(404, 'Movie not found');
      await fetcher.stop(m.id);
      ok(res);
    }),
  );

  app.post(
    '/api/admin/radarr/health',
    auth,
    adminOnly,
    ah(async (req, res) => {
      res.json(await checkRadarrHealth());
    }),
  );

  app.post(
    '/api/admin/radarr/test',
    auth,
    adminOnly,
    ah(async (req, res) => {
      const { url, apiKey } = req.body || {};
      try {
        // The address and key typed in the form are kept when they work, so Test works before Save. If Radarr can't be
        // reached with them, the ones that were saved before are put back, so a typo doesn't break a working setup.
        const tested =
          url !== undefined || apiKey
            ? await radarr.tryTyped({ url, apiKey }, () => radarr.test())
            : await radarr.test();
        const out = { ...tested, library: { path: LIBRARY_DIR, mounted: libraryMounted() } };
        out.health = await radarrHealth(radarr, { libraryMounted: libraryMounted(), mediaWritable: mediaWritable() });
        res.json(out);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }),
  );
};
