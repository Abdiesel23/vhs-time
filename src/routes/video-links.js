'use strict';
// Where members' players get the video, besides the club's own address: video storage (src/storage.js: signed links to
// Cloudflare R2), and the direct video address (src/video-address.js: passes for members' browsers, and what they open).
const db = require('../db');
const crypto = require('crypto');
const path = require('path');
const { CONVERT_DIR, PUBLIC_URL } = require('../config');
const { HttpError, networkTag, now, rateLimit, sha } = require('../web');
const { deviceOf, meterResponse } = require('../stream-meter');

// A pass works for one member, one movie and one sign-in: signing out (or the sign-in running out, or the member being
// removed) ends it straight away. It lasts 12 hours at most; the Watch page gets a fresh one every time it opens.
const PASS_HOURS = 12;
const PASSES_PER_MEMBER = 8; // live passes per member (phones, laptops, tabs): a new one ends the oldest
// A pass is for one browser, so it's used from one place (a home, or a phone's mobile network). It may move a couple of
// times (a phone leaving the Wi-Fi), but a pass seen from more places than this has been shared, and is switched off.
const MAX_PLACES = 4;

module.exports = function registerVideoLinkRoutes(ctx) {
  const { HLS_TYPES, app, auth, convertedPath, getMovie, isFile, isReady, mediaPath, storage, videoAddress } = ctx;
  const places = new Map(); // pass hash -> network tags, in memory only (no addresses are kept)

  /** The movie a member may stream, as /stream/ allows: one the club picked (admins: any), with its video ready. */
  function streamable(user, movieId) {
    const m = getMovie(movieId);
    if (!m || (!m.used && !user.is_admin) || !m.file || !isReady(m)) return null;
    return m;
  }

  // The Watch page asks where to play from before it starts the video: video storage's signed links (when this movie
  // is in storage), and a pass for the direct video address (when one is set). Neither: { base: null }, and the player
  // uses the club's own address as before. The player tries them in that order, falling back if one doesn't play.
  app.post('/api/video/:id/pass', auth, rateLimit(60, 10 * 60_000), (req, res) => {
    const base = videoAddress.url();
    if (!base && !storage.on()) return res.json({ base: null });
    const m = streamable(req.user, req.params.id);
    if (!m) throw new HttpError(404, 'This video is not ready to play');
    const stored = req.body && req.body.skipStorage ? null : storage.linksFor(m);
    if (!base) return res.json({ base: null, storage: stored });
    const pass = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + PASS_HOURS * 3600e3;
    db.prepare(
      'INSERT INTO video_passes(hash, session, user_id, movie_id, created_at, expires_at) VALUES (?,?,?,?,?,?)',
    ).run(sha(pass), sha(req.token), req.user.id, m.id, now(), expires);
    db.prepare(
      `UPDATE video_passes SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND hash NOT IN
    (SELECT hash FROM video_passes WHERE user_id = ? AND revoked = 0 ORDER BY expires_at DESC LIMIT ?)`,
    ).run(req.user.id, req.user.id, PASSES_PER_MEMBER);
    res.json({ base: `${base}/v/${pass}`, expiresAt: new Date(expires).toISOString(), storage: stored });
  });

  // Video storage's playlists for the quality levels: kept here, and opened with the member's sign-in like the rest of
  // the club, each with its video file's name swapped for a signed link to R2 (made as it's opened, good for 6 hours).
  app.get('/storage/:id/:name', auth, (req, res) => {
    const m = streamable(req.user, req.params.id);
    const text = m && playlistOk(req.params.name) && storage.playlist(m, req.params.name);
    if (!text) throw new HttpError(404, 'Not found');
    res.set('Cache-Control', 'private, no-store');
    res.type(HLS_TYPES['.m3u8']).send(text);
  });
  const playlistOk = (name) => /^(master|v\d+)\.m3u8$/.test(String(name));

  // Only the club's own pages may fetch from the video address (the adaptive player fetches; a plain video doesn't need to).
  const CLUB_ORIGIN = (() => {
    try {
      return new URL(PUBLIC_URL).origin;
    } catch {
      return '*';
    }
  })();
  const CORS = {
    'Access-Control-Allow-Origin': CLUB_ORIGIN,
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    Vary: 'Origin',
  };

  // The Settings check: answers from the video address itself, so a browser can tell the address reaches this app,
  // with no sign-in page in between, and whether Cloudflare is still in the way (its proxy adds CF-Ray).
  app.get('/v/check', (req, res) => {
    res.set({ ...CORS, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    res.json({ vhsVideo: true, throughCloudflare: !!req.get('cf-ray') });
  });

  app.options('/v/:pass/:name', (req, res) => {
    res.set(CORS);
    res.status(204).end();
  });

  const limit = rateLimit(1500, 60_000);
  // What the player opens. No sign-in here: the pass is the permission. Anything wrong is just "not found".
  app.get(
    '/v/:pass/:name',
    (req, res, next) => limit(req, res, next),
    (req, res) => {
      res.set({ ...CORS, 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      const gone = () => res.status(404).type('text/plain').send('Not found');
      const pass = String(req.params.pass),
        name = String(req.params.name);
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(pass) || !/^(video\.mp4|[\w-]+\.(m3u8|mp4))$/.test(name)) return gone();
      const v = db
        .prepare(
          `SELECT p.*, u.username, u.is_admin FROM video_passes p JOIN users u ON u.id = p.user_id
           JOIN sessions s ON s.token = p.session AND s.expires_at > ? WHERE p.hash = ?`,
        )
        .get(Date.now(), sha(pass));
      if (!v || v.revoked || v.expires_at < Date.now()) return gone();
      const m = streamable({ is_admin: v.is_admin }, v.movie_id);
      if (!m) return gone();
      const seen = places.get(v.hash) || new Set();
      seen.add(networkTag(req));
      places.set(v.hash, seen);
      if (seen.size > MAX_PLACES) {
        db.prepare('UPDATE video_passes SET revoked = 1 WHERE hash = ?').run(v.hash);
        console.warn(`A video link of member #${v.user_id} was used from ${seen.size} places, so it was switched off.`);
        return gone();
      }
      const meter = (quality) =>
        meterResponse(req, res, {
          userId: v.user_id,
          username: v.username,
          movieId: m.id,
          title: m.title,
          kind: 'browser',
          device: deviceOf(req.get('user-agent')),
          quality,
        });
      if (name === 'video.mp4') {
        const abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
        if (!abs || !isFile(abs)) return gone();
        meter('single file');
        return res.sendFile(abs, {
          acceptRanges: true,
          dotfiles: 'allow',
          headers: { 'Cache-Control': 'private, max-age=3600' },
        });
      }
      // the quality levels: the same files as /hls/<id>/, side by side under the pass so the playlists' links work
      if (!m.hls_dir) return gone();
      const abs = path.join(CONVERT_DIR, m.hls_dir, name);
      if (!isFile(abs)) return gone();
      if (name.endsWith('.mp4')) meter(name.replace(/^v(\d+)\.mp4$/, '$1p'));
      res.type(HLS_TYPES[path.extname(name)]);
      res.sendFile(abs, {
        acceptRanges: true,
        dotfiles: 'allow',
        headers: { 'Cache-Control': name.endsWith('.m3u8') ? 'private, no-cache' : 'private, max-age=3600' },
      });
    },
  );

  // housekeeping: forget places for passes that are gone
  setInterval(() => {
    for (const hash of places.keys())
      if (!db.prepare('SELECT 1 FROM video_passes WHERE hash = ? AND revoked = 0').get(hash)) places.delete(hash);
  }, 3600e3).unref();
};
