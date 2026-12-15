'use strict';
// Watching: video, quality levels, posters, subtitles, where you stopped, and the Streams page.
const db = require('../db');
const path = require('path');
const { CONVERT_DIR } = require('../config');
const { HttpError, ah, now, rateLimit } = require('../web');
const { SAMPLE_MS, deviceOf, meter, meterResponse, rateOf } = require('../stream-meter');

module.exports = function registerWatchingRoutes(ctx) {
  const {
    HLS_TYPES,
    adminOnly,
    app,
    auth,
    convertedPath,
    currentWeek,
    getMovie,
    io,
    isFile,
    isReady,
    mediaPath,
    posters,
    roundEndsAt,
    streamHistory,
    subsVtt,
    videoLimits,
  } = ctx;

  function movieForPosition(req) {
    const m = getMovie(req.params.id);
    if (!m || (!m.used && !req.user.is_admin)) throw new HttpError(404, 'Movie not found');
    return m;
  }

  app.get('/api/movies/:id/position', auth, (req, res) => {
    const m = movieForPosition(req);
    const r = db
      .prepare('SELECT seconds, updated_at FROM positions WHERE user_id = ? AND movie_id = ?')
      .get(req.user.id, m.id);
    res.json({ seconds: r ? r.seconds : 0, updatedAt: r ? r.updated_at : null });
  });

  const savePosition = (req, res) => {
    const m = movieForPosition(req);
    const sec = Number((req.body || {}).seconds);
    if (!Number.isFinite(sec) || sec < 0 || sec > 24 * 3600) throw new HttpError(400, 'Bad position');
    db.prepare(
      `INSERT INTO positions(user_id, movie_id, seconds, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id, movie_id) DO UPDATE SET seconds = excluded.seconds, updated_at = excluded.updated_at`,
    ).run(req.user.id, m.id, Math.floor(sec), now());
    res.json({ ok: true });
  };

  app.put('/api/movies/:id/position', auth, rateLimit(240, 10 * 60_000), savePosition);

  app.post('/api/movies/:id/position', auth, rateLimit(240, 10 * 60_000), savePosition); // navigator.sendBeacon when the tab closes

  // the admin Streams tab.
  function movieForMedia(req) {
    const m = getMovie(req.params.id);
    if (!m) throw new HttpError(404, 'Not found');
    return m;
  }

  app.get('/api/admin/streams', auth, adminOnly, (req, res) => {
    const t = Date.now();
    const streams = [...meter.streams.values()]
      .map((s) => ({
        username: s.username,
        title: s.title,
        kind: s.kind,
        device: s.device,
        quality: s.quality,
        bps: Math.round(rateOf(s)),
        avgBps: Math.round((s.bytes * 8) / Math.max(1, (s.last - s.since) / 1000)),
        bytes: s.bytes,
        since: new Date(s.since).toISOString(),
        lastSeen: new Date(s.last).toISOString(),
        active: t - s.last < 90e3,
        series: s.series,
      }))
      .sort((a, b) => b.active - a.active || b.bps - a.bps);
    // who has the watch page open right now (some may be paused or buffered ahead, so not downloading)
    const viewers = [];
    for (const sock of io.sockets.sockets.values()) {
      if (!sock.data || !sock.data.room) continue;
      const w = db
        .prepare('SELECT w.id, m.title FROM weeks w LEFT JOIN movies m ON m.id = w.movie_id WHERE w.id = ?')
        .get(Number(sock.data.room.split(':')[1]));
      viewers.push({
        username: sock.user.username,
        title: w ? w.title : '',
        mode: sock.data.syncing ? 'group' : 'solo',
        device: deviceOf(sock.handshake && sock.handshake.headers && sock.handshake.headers['user-agent']),
      });
    }
    res.json({
      now: new Date(t).toISOString(),
      totalBps: Math.round(streams.reduce((n, s) => n + (s.active ? s.bps : 0), 0)),
      peak: meter.peak,
      sentTotal: meter.sentTotal,
      since: new Date(meter.startedAt).toISOString(),
      series: meter.total,
      sampleMs: SAMPLE_MS,
      streams,
      viewers,
      limits: { maxMbps: videoLimits().maxMbps },
      ...history(),
    });
  });

  /** What the Streams page keeps through restarts: the last 30 days, and this round. */
  function history() {
    const days = streamHistory.days();
    const busiest = days.reduce((b, d) => (d.peakBps > b.bps ? { bps: d.peakBps, at: d.peakAt } : b), {
      bps: 0,
      at: null,
    });
    const w = currentWeek();
    const round = streamHistory.round(w);
    if (round && round.movieId) {
      const m = getMovie(round.movieId);
      round.movie = m ? { id: m.id, title: m.title, year: m.year } : null;
      round.readyAt = w.ready_at || w.picked_at || null;
      const end = roundEndsAt(w);
      round.endsAt = end ? new Date(end).toISOString() : null;
    }
    return { days, sent30: days.reduce((n, d) => n + d.bytes, 0), busiest, round };
  }

  app.get('/stream/:id', auth, (req, res) => {
    const m = movieForMedia(req);
    if (!m.used && !req.user.is_admin) throw new HttpError(403, "This one hasn't been picked yet");
    if (m.file && !isReady(m))
      throw new HttpError(
        409,
        m.prep_status === 'failed'
          ? req.user.is_admin
            ? `This video could not be prepared: ${m.prep_error}`
            : 'This video could not be prepared. An admin has been told.'
          : 'This video is still being prepared',
      );
    const abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
    if (!abs || !isFile(abs)) throw new HttpError(404, 'The video file is missing from the media folder');
    meterResponse(req, res, {
      userId: req.user.id,
      username: req.user.username,
      movieId: m.id,
      title: m.title,
      kind: 'browser',
      device: deviceOf(req.get('user-agent')),
      quality: 'single file',
    });
    res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } });
  });

  app.get('/hls/:id/:name', auth, (req, res) => {
    const m = movieForMedia(req);
    if (!m.used && !req.user.is_admin) throw new HttpError(403, "This one hasn't been picked yet");
    const name = String(req.params.name);
    if (!m.hls_dir || !/^[\w-]+\.(m3u8|mp4)$/.test(name)) throw new HttpError(404, 'Not found');
    const abs = path.join(CONVERT_DIR, m.hls_dir, name);
    if (!isFile(abs)) throw new HttpError(404, 'Not found');
    if (name.endsWith('.mp4'))
      meterResponse(req, res, {
        userId: req.user.id,
        username: req.user.username,
        movieId: m.id,
        title: m.title,
        kind: 'browser',
        device: deviceOf(req.get('user-agent')),
        quality: name.replace(/^v(\d+)\.mp4$/, '$1p'),
      });
    res.type(HLS_TYPES[path.extname(name)]);
    res.sendFile(abs, {
      acceptRanges: true,
      dotfiles: 'allow',
      headers: { 'Cache-Control': name.endsWith('.m3u8') ? 'private, no-cache' : 'private, max-age=3600' },
    });
  });

  // the adaptive-streaming player (hls.js), served from the app's own packages
  const hlsLib = (() => {
    try {
      return require.resolve('hls.js/dist/hls.min.js');
    } catch {
      return null;
    } // not installed: the player uses one quality
  })();

  app.get('/vendor/hls.js', (req, res) => {
    if (!hlsLib) throw new HttpError(404, 'hls.js is not installed');
    res.sendFile(hlsLib, { dotfiles: 'allow', headers: { 'Cache-Control': 'public, max-age=604800' } });
  });

  // A poster that can't be had (not found, too big, the movie database unreachable): the "Movie poster unavailable"
  // picture instead of a broken image. Kept by the browser for an hour only, so the real poster is tried again later.
  const NO_POSTER = path.join(__dirname, '..', '..', 'public', 'icons', 'no-poster.svg');
  const sendNoPoster = (res) =>
    res.set('Cache-Control', 'private, max-age=3600').type('image/svg+xml').sendFile(NO_POSTER, { dotfiles: 'allow' });

  // a poster from the movie database, through the app (see posters.js)
  app.get(
    '/img/poster',
    auth,
    ah(async (req, res) => {
      const u = String(req.query.u || '');
      if (!posters.allowed(u)) throw new HttpError(404, 'No poster'); // not a poster address: the page never asks for one
      let p;
      try {
        p = await posters.get(u);
      } catch {
        return sendNoPoster(res);
      }
      res.set('Cache-Control', 'private, max-age=2592000'); // 30 days: posters don't change
      res.type(p.type).sendFile(p.file, { dotfiles: 'allow' });
    }),
  );

  app.get('/poster/:id', auth, (req, res) => {
    const m = movieForMedia(req);
    if (!m.used && !req.user.is_admin) throw new HttpError(404, 'No poster');
    const abs = m.poster && !/^https?:\/\//i.test(m.poster) ? mediaPath(m.poster) : null;
    if (!abs || !isFile(abs)) return sendNoPoster(res);
    res.sendFile(abs, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } });
  });

  app.get('/subs/:id', auth, (req, res) => {
    const m = movieForMedia(req);
    if (!m.used && !req.user.is_admin) throw new HttpError(403, 'Not available yet');
    const vtt = subsVtt(m);
    if (!vtt) throw new HttpError(404, 'No subtitles');
    res.type('text/vtt; charset=utf-8').send(vtt);
  });
};
