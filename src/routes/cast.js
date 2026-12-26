'use strict';
// Cast to TV (Chromecast and AirPlay).
const db = require('../db');
const crypto = require('crypto');
const { PUBLIC_URL } = require('../config');
const { HttpError, networkTag, now, rateLimit, sha } = require('../web');
const { meterResponse } = require('../stream-meter');

module.exports = function registerCastRoutes(ctx) {
  const {
    adminOnly,
    app,
    auth,
    castPlaces,
    storage,
    convertedPath,
    currentWeek,
    findSubs,
    getMovie,
    isFile,
    isReady,
    mediaPath,
    previousRound,
    publicPoster,
    subsVtt,
    videoAddress,
  } = ctx;

  // A TV can't sign in, so casting hands it a private link instead: /cast/<pass>/... The pass is 256 random
  // bits, plays one movie only, expires after the movie's length plus 3 hours (8 at most), and is stored only as a hash.
  // It switches itself off if it is used from more than CAST_MAX_IPS internet addresses (a TV only ever uses one), and an
  // admin can revoke every pass at once. Only /cast/ is let past a sign-in front door (one proxy rule, see docs/reverse-proxy.md).
  const CAST_MAX_IPS = 2;

  const CAST_PER_MEMBER = 3; // live links per member (a new one ends the oldest)

  /** Movies a member may cast right now: this round's (once it plays) and last round's. */
  function castableMovie(movieId) {
    const w = currentWeek();
    const ids = [];
    if (w && w.status === 'watching' && w.movie_id) ids.push(w.movie_id);
    const prev = previousRound();
    if (prev) ids.push(prev.movie.id);
    if (!ids.includes(Number(movieId))) return null;
    const m = getMovie(movieId);
    return m && isReady(m) ? m : null;
  }

  app.post('/api/cast/:id', auth, rateLimit(30, 60_000), (req, res) => {
    const m = castableMovie(req.params.id);
    if (!m) throw new HttpError(404, 'That movie is not available to cast right now');
    const pass = crypto.randomBytes(32).toString('base64url');
    const hours = Math.min(8, (m.runtime || 150) / 60 + 3);
    const expires = Date.now() + hours * 3600e3;
    db.prepare(
      'INSERT INTO cast_passes(hash, user_id, movie_id, created_at, expires_at, device) VALUES (?,?,?,?,?,?)',
    ).run(sha(pass), req.user.id, m.id, now(), expires, String((req.body || {}).device || '').slice(0, 40));
    // keep at most CAST_PER_MEMBER live passes per member: the oldest go first
    db.prepare(
      `UPDATE cast_passes SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND hash NOT IN
    (SELECT hash FROM cast_passes WHERE user_id = ? AND revoked = 0 ORDER BY expires_at DESC LIMIT ?)`,
    ).run(req.user.id, req.user.id, CAST_PER_MEMBER);
    // with a direct video address, TVs fetch from there too, around Cloudflare (see src/video-address.js)
    const base = `${videoAddress.url() || PUBLIC_URL}/cast/${pass}`;
    const poster = publicPoster(m);
    // TVs (Chromecast and AirPlay alike) always get the single prepared 1080p MP4: it plays most reliably on TV players,
    // and a TV on home Wi-Fi rarely needs to step down in quality.
    res.json({
      pass,
      url: `${base}/video.mp4`,
      type: 'video/mp4',
      hls: false,
      subs: findSubs(m) ? `${base}/subs.vtt` : null,
      title: m.year ? `${m.title} (${m.year})` : m.title,
      poster,
      expiresAt: new Date(expires).toISOString(),
    });
  });

  app.post('/api/cast-stop', auth, (req, res) => {
    const pass = String((req.body || {}).pass || '');
    if (pass)
      db.prepare('UPDATE cast_passes SET revoked = 1 WHERE hash = ? AND user_id = ?').run(sha(pass), req.user.id);
    res.json({ ok: true });
  });

  app.post('/api/admin/cast/revoke-all', auth, adminOnly, (req, res) => {
    const n = db
      .prepare('UPDATE cast_passes SET revoked = 1 WHERE revoked = 0 AND expires_at > ?')
      .run(Date.now()).changes;
    console.log(`${req.user.username} revoked all cast links (${n}).`);
    res.json({ ok: true, revoked: n });
  });

  // what the TV fetches. No login here: the pass is the permission. Anything wrong is just "not found".
  const CAST_CORS = {
    'X-VHS-Cast': '1',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, X-VHS-Cast',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  };

  const castLimit = rateLimit(1500, 60_000);

  app.options('/cast/:pass/:name', (req, res) => {
    res.set(CAST_CORS);
    res.status(204).end();
  });

  app.get(
    '/cast/:pass/:name',
    (req, res, next) => castLimit(req, res, next),
    (req, res) => {
      res.set(CAST_CORS);
      res.set({ 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
      const gone = () => res.status(404).type('text/plain').send('Not found');
      const pass = String(req.params.pass),
        name = String(req.params.name);
      // a TV is only ever given the prepared MP4 and the subtitles, so those are all a link opens
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(pass) || !['video.mp4', 'subs.vtt'].includes(name)) return gone();
      const c = db
        .prepare('SELECT c.*, u.id uid FROM cast_passes c JOIN users u ON u.id = c.user_id WHERE c.hash = ?')
        .get(sha(pass));
      if (!c || c.revoked || c.expires_at < Date.now()) return gone();
      const m = castableMovie(c.movie_id); // the movie still has to be one the club can watch (cleanup ends every pass for it)
      if (!m) return gone();
      // A link works from at most CAST_MAX_IPS places. A place is a home's network (its IPv4 address, or its IPv6 /64:
      // see networkOf), so a TV using both, or changing its IPv6 address, is still one home. Places are counted in
      // memory by a tag, so no address is ever saved; a restart starts the count again.
      const places = castPlaces.get(c.hash) || new Set();
      places.add(networkTag(req));
      castPlaces.set(c.hash, places);
      if (places.size > CAST_MAX_IPS) {
        db.prepare('UPDATE cast_passes SET revoked = 1 WHERE hash = ?').run(c.hash);
        console.warn(
          `A cast link made by member #${c.user_id} was used from ${places.size} places, so it was switched off.`,
        );
        return gone();
      }
      db.prepare('UPDATE cast_passes SET last_used = ? WHERE hash = ?').run(Date.now(), c.hash);
      const noStore = { 'Cache-Control': 'private, no-store' };
      // in video storage: the TV is sent on to R2 with a signed link (the request still comes here first, so a revoked
      // or expired pass stops it as before). Not counted on the Streams page: nothing passes through here to count.
      const stored = name === 'video.mp4' && storage.singleLink(m, Math.round((c.expires_at - Date.now()) / 1000));
      if (stored) return res.set(noStore).redirect(stored); // 302
      if (name.endsWith('.mp4')) {
        const u = db.prepare('SELECT username FROM users WHERE id = ?').get(c.user_id);
        meterResponse(req, res, {
          pass: c.hash,
          userId: c.user_id,
          username: u ? u.username : '?',
          movieId: m.id,
          title: m.title,
          kind: 'tv',
          device: c.device || 'TV',
          quality: 'single file',
        });
      }
      if (name === 'subs.vtt') {
        const vtt = subsVtt(m);
        return vtt ? res.set(noStore).type('text/vtt; charset=utf-8').send(vtt) : gone();
      }
      if (name === 'video.mp4') {
        const abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
        return abs && isFile(abs)
          ? res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: noStore })
          : gone();
      }
      return gone();
    },
  );
};
