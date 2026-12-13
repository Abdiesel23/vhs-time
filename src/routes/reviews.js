'use strict';
// Ratings, reviews, the Reviews tab and the history of past rounds.
const db = require('../db');
const { HttpError, now } = require('../web');

module.exports = function registerReviewsRoutes(ctx) {
  const { app, auth, broadcastState, currentWeek, getMovie, posterUrl, reviewStats } = ctx;

  app.get('/api/movies/:id/reviews', auth, (req, res) => {
    const m = getMovie(req.params.id);
    if (!m || !m.used) throw new HttpError(404, 'Movie not found');
    const w = currentWeek();
    const isCurrent = w && w.status === 'watching' && w.movie_id === m.id;
    const mine = db.prepare('SELECT 1 FROM reviews WHERE movie_id = ? AND user_id = ?').get(m.id, req.user.id);
    const stats = reviewStats(m.id);
    // no spoilers: everyone else's reviews stay hidden until this member has rated the movie (any movie); the score
    // of this round's movie too, as on the round page
    if (!mine) return res.json({ hidden: true, stats: { n: stats.n, avg: isCurrent ? null : stats.avg } });
    const reviews = db
      .prepare(
        `SELECT r.rating, r.body, r.updated_at, u.username FROM reviews r JOIN users u ON u.id = r.user_id
     WHERE r.movie_id = ? ORDER BY r.updated_at DESC, r.rowid DESC`, // newest first (two in the same millisecond: the one written later)
      )
      .all(m.id);
    res.json({ hidden: false, stats, reviews });
  });

  app.put('/api/movies/:id/review', auth, (req, res) => {
    const m = getMovie(req.params.id);
    if (!m || !m.used) throw new HttpError(404, 'Movie not found');
    const rating = Number((req.body || {}).rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
      throw new HttpError(400, 'Pick a rating from 1 to 5 stars');
    const body = String((req.body || {}).body || '')
      .trim()
      .slice(0, 2000);
    db.prepare(
      `INSERT INTO reviews(movie_id, user_id, rating, body, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(movie_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`,
    ).run(m.id, req.user.id, rating, body, now());
    broadcastState();
    res.json({ ok: true });
  });

  app.get('/api/history', auth, (req, res) => {
    const rows = db
      .prepare(
        `SELECT w.id week_id, w.genre, w.picked_at, m.id movie_id, m.title, m.year, m.runtime, m.description, m.poster, u.username picker,
            (SELECT AVG(rating) FROM reviews r WHERE r.movie_id = m.id) avg,
            (SELECT COUNT(*)    FROM reviews r WHERE r.movie_id = m.id) n,
            (SELECT rating      FROM reviews r WHERE r.movie_id = m.id AND r.user_id = ?) mine
     FROM weeks w JOIN movies m ON m.id = w.movie_id LEFT JOIN users u ON u.id = w.picker_id
     WHERE w.status = 'done' ORDER BY w.id DESC`,
      )
      .all(req.user.id);
    res.json(
      rows.map((r) => ({
        weekId: r.week_id,
        movieId: r.movie_id,
        title: r.title,
        year: r.year,
        runtime: r.runtime || null,
        genre: r.genre,
        description: r.description,
        posterUrl: posterUrl({ id: r.movie_id, poster: r.poster }),
        picker: r.picker,
        pickedAt: r.picked_at,
        avg: r.avg,
        n: r.n,
        mine: r.mine,
      })),
    );
  });

  // The Reviews tab: this round's movie and every finished round's, newest first, with each one's score, your own
  // review (to fill in the form), and the club's average over all finished movies that have been rated.
  app.get('/api/reviews', auth, (req, res) => {
    const cur = currentWeek();
    const curId = cur && cur.status === 'watching' && cur.movie_id ? cur.id : -1;
    const rows = db
      .prepare(
        `SELECT w.id week_id, w.genre, w.picked_at, m.id movie_id, m.title, m.year, m.runtime, m.description, m.poster, u.username picker,
            (SELECT AVG(rating) FROM reviews r WHERE r.movie_id = m.id) avg,
            (SELECT COUNT(*)    FROM reviews r WHERE r.movie_id = m.id) n
     FROM weeks w JOIN movies m ON m.id = w.movie_id LEFT JOIN users u ON u.id = w.picker_id
     WHERE w.status = 'done' OR w.id = ? ORDER BY w.id DESC`,
      )
      .all(curId);
    const mineOf = db.prepare('SELECT rating, body FROM reviews WHERE movie_id = ? AND user_id = ?');
    const movies = rows.map((r) => {
      const current = r.week_id === curId;
      const mine = mineOf.get(r.movie_id, req.user.id) || null;
      return {
        weekId: r.week_id,
        movieId: r.movie_id,
        current,
        title: r.title,
        year: r.year,
        runtime: r.runtime || null,
        genre: r.genre,
        description: r.description,
        posterUrl: posterUrl({ id: r.movie_id, poster: r.poster }),
        picker: r.picker,
        pickedAt: r.picked_at,
        n: r.n,
        avg: current && !mine ? null : r.avg, // this round's score stays hidden until you've rated it
        mine,
      };
    });
    // each finished movie counts once, however many reviews it has
    const scored = movies.filter((m) => !m.current && m.n);
    res.json({
      club: {
        movies: movies.filter((m) => !m.current).length,
        rated: scored.length,
        avg: scored.length ? scored.reduce((sum, m) => sum + m.avg, 0) / scored.length : null,
      },
      movies,
    });
  });
};
