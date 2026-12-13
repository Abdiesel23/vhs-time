'use strict';
// Subtitles for a movie: search OpenSubtitles, download, upload a file, delete.
const db = require('../db');
const fs = require('fs');
const path = require('path');
const { hasTimings, osHash } = require('../subtitles');
const { HttpError, ah, rateLimit } = require('../web');

module.exports = function registerSubtitlesRoutes(ctx) {
  const {
    adminOnly,
    app,
    auth,
    broadcastState,
    convertedPath,
    getMovie,
    isFile,
    mediaPath,
    saveSubs,
    sideSubs,
    subsInfo,
    subtitles,
  } = ctx;

  const SUB_LANG = /^[a-z]{2}(-[a-z]{2})?$/;

  function subsMovie(req) {
    const m = getMovie(req.params.id);
    if (!m) throw new HttpError(404, 'Movie not found');
    if (!m.file || !mediaPath(m.file)) throw new HttpError(400, 'Attach a video file to this movie first');
    return m;
  }

  app.get('/api/movies/:id/subs', auth, adminOnly, (req, res) => {
    const m = getMovie(req.params.id);
    if (!m) throw new HttpError(404, 'Movie not found');
    res.json({
      ...(m.file ? subsInfo(m) : { has: false, source: null, name: null, note: '' }),
      canAdd: !!(m.file && mediaPath(m.file)),
      tmdbId: m.tmdb_id || null,
      imdbId: m.imdb_id || null,
      search: subtitles.view(),
    });
  });

  app.get(
    '/api/movies/:id/subs/search',
    auth,
    adminOnly,
    rateLimit(60, 3600e3),
    ah(async (req, res) => {
      const m = subsMovie(req);
      if (!m.tmdb_id && !m.imdb_id)
        throw new HttpError(400, "This movie has no TMDB or IMDb id, so it can't be looked up");
      const lang = String(req.query.lang || 'en').toLowerCase();
      if (!SUB_LANG.test(lang)) throw new HttpError(400, 'Unknown language');
      const abs = mediaPath(m.file);
      const hash = isFile(abs) ? osHash(abs) : null; // the original video, if it's still there, for exact matches
      try {
        res.json({
          results: await subtitles.search({
            tmdbId: m.tmdb_id,
            imdbId: m.imdb_id,
            lang,
            hash,
            fileName: path.basename(m.file),
          }),
          hashUsed: !!hash,
          quota: subtitles.view().quota,
        });
      } catch (e) {
        throw new HttpError(e.status === 400 ? 400 : 502, e.message);
      }
    }),
  );

  app.post(
    '/api/movies/:id/subs/download',
    auth,
    adminOnly,
    rateLimit(30, 3600e3),
    ah(async (req, res) => {
      const m = subsMovie(req);
      const b = req.body || {};
      const fileId = Number(b.fileId);
      const lang = String(b.lang || 'en').toLowerCase();
      if (!Number.isInteger(fileId) || fileId <= 0) throw new HttpError(400, 'Choose subtitles first');
      if (!SUB_LANG.test(lang)) throw new HttpError(400, 'Unknown language');
      let d;
      try {
        d = await subtitles.download(fileId);
      } catch (e) {
        throw new HttpError(e.status === 400 ? 400 : 502, e.message);
      }
      if (!hasTimings(d.buf)) throw new HttpError(502, "That download wasn't a subtitle file");
      const saved = saveSubs(m, d.buf, {
        ext: '.srt',
        lang,
        note: `OpenSubtitles: ${String(b.release || d.fileName || '').slice(0, 200)}`,
      });
      console.log(`${req.user.username} added subtitles to ${m.title} from OpenSubtitles (${path.basename(saved)})`);
      res.json({ ok: true, ...subsInfo(getMovie(m.id)), remaining: d.remaining, resetAt: d.resetAt });
    }),
  );

  app.post('/api/movies/:id/subs/upload', auth, adminOnly, rateLimit(30, 3600e3), (req, res) => {
    const m = subsMovie(req);
    const b = req.body || {};
    const name = String(b.name || '');
    const ext = path.extname(name).toLowerCase();
    if (ext !== '.srt' && ext !== '.vtt') throw new HttpError(400, 'Choose an .srt or .vtt subtitle file');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw new HttpError(400, 'That file is empty');
    if (buf.length > 5 * 1024 * 1024) throw new HttpError(400, 'That file is too big for a subtitle file');
    if (!hasTimings(buf)) throw new HttpError(400, "That doesn't look like a subtitle file (no timings found)");
    const lang = SUB_LANG.test(String(b.lang || '')) ? String(b.lang) : 'en';
    const saved = saveSubs(m, buf, { ext, lang, note: `Uploaded: ${path.basename(name).slice(0, 200)}` });
    console.log(`${req.user.username} uploaded subtitles for ${m.title} (${path.basename(saved)})`);
    res.json({ ok: true, ...subsInfo(getMovie(m.id)) });
  });

  app.delete('/api/movies/:id/subs', auth, adminOnly, (req, res) => {
    const m = subsMovie(req);
    const abs = mediaPath(m.file);
    for (const f of sideSubs(abs)) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* gone */
      }
    }
    const own = convertedPath(m.subs_file); // the copy pulled out of the video itself
    if (own) {
      try {
        fs.unlinkSync(own);
      } catch {
        /* gone */
      }
    }
    db.prepare("UPDATE movies SET subs_file = NULL, subs_note = '' WHERE id = ?").run(m.id);
    console.log(`${req.user.username} deleted the subtitles of ${m.title}`);
    broadcastState();
    res.json({ ok: true, ...subsInfo(getMovie(m.id)) });
  });

  app.post(
    '/api/admin/subtitles/test',
    auth,
    adminOnly,
    rateLimit(20, 3600e3),
    ah(async (req, res) => {
      // What was typed is kept when it works, so Test works before Save. If OpenSubtitles turns it down, the key and
      // login that were saved before are put back, so a typo doesn't break automatic subtitles.
      const typed = req.body && typeof req.body === 'object';
      try {
        res.json(typed ? await subtitles.tryTyped(req.body, () => subtitles.test()) : await subtitles.test());
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }),
  );
};
