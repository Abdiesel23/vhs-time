'use strict';
// The Library page for admins: movies, attaching files, and starting video preparation.
const db = require('../db');
const fs = require('fs');
const path = require('path');
const { MEDIA_DIR, VIDEO_EXT } = require('../config');
const { HttpError } = require('../web');

module.exports = function registerLibraryRoutes(ctx) {
  const {
    adminOnly,
    app,
    attachFile,
    auth,
    fetcher,
    getMovie,
    isFile,
    mediaPath,
    ok,
    posterUrl,
    prepView,
    prepareMovie,
    subsInfo,
    validFile,
  } = ctx;

  function walk(dir, depth = 0, out = []) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink() && !mediaPath(path.relative(MEDIA_DIR, p))) continue; // a shortcut out of the media folder
      if (e.isDirectory()) {
        if (depth < 3) walk(p, depth + 1, out);
      } else out.push(path.relative(MEDIA_DIR, p).split(path.sep).join('/'));
    }
    return out;
  }

  app.get('/api/admin/files', auth, adminOnly, (req, res) => {
    const all = walk(MEDIA_DIR).sort((a, b) => a.localeCompare(b));
    const inLib = new Set(
      db
        .prepare('SELECT file FROM movies WHERE file IS NOT NULL')
        .all()
        .map((r) => r.file),
    );
    res.json({
      videos: all
        .filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase()))
        .map((f) => ({ file: f, inLibrary: inLib.has(f) })),
    });
  });

  app.get('/api/movies', auth, adminOnly, (req, res) => {
    const rows = db
      .prepare(
        `SELECT m.*, (SELECT COUNT(*) FROM reviews r WHERE r.movie_id = m.id) reviews
     FROM movies m ORDER BY m.used, m.title COLLATE NOCASE`,
      )
      .all();
    res.json(
      rows.map((m) => ({
        id: m.id,
        tmdbId: m.tmdb_id,
        title: m.title,
        year: m.year,
        file: m.file,
        posterUrl: posterUrl(m),
        used: !!m.used,
        reviews: m.reviews,
        fileExists: m.file ? isFile(mediaPath(m.file) || '') : false,
        prep: prepView(m),
        subs: m.file ? subsInfo(m) : null,
      })),
    );
  });

  app.put('/api/movies/:id', auth, adminOnly, (req, res) => {
    const m = getMovie(req.params.id);
    if (!m) throw new HttpError(404, 'Movie not found');
    const rel = validFile((req.body || {}).file, m.id);
    // the file it already has (Save pressed without changing it): nothing to do, so nobody's playback stops. Only a
    // file whose preparation failed is tried again.
    if (rel === m.file && m.prep_status !== 'failed') return ok(res);
    // a file added by hand wins over a Radarr download; Radarr keeps its files, since this one may be among them
    if (fetcher.isActive(m.id)) fetcher.stop(m.id, { keepFiles: true }).catch(() => {});
    attachFile(m, rel);
    ok(res);
  });

  /** Check and convert again (for a failed job, or a file that was attached before automatic preparation). */
  app.post('/api/movies/:id/prepare', auth, adminOnly, (req, res) => {
    const m = getMovie(req.params.id);
    if (!m || !m.file) throw new HttpError(404, 'That movie has no file attached');
    if (!isFile(mediaPath(m.file) || '')) throw new HttpError(400, 'The video file is missing from the media folder');
    prepareMovie(m);
    ok(res);
  });
};
