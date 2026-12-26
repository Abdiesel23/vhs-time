'use strict';
// The club, for every member: who's in it (the Round page's "Who's in the club", and the Members page), the genres each
// member likes (what they've voted for), and each member's reviews. Only what the club already shares: names, breaks,
// genre votes from rounds whose vote is over, and reviews. No emails or anything else from sign-in.
//
// No spoilers, as on the Reviews tab: this round's movie doesn't count towards anyone's average (or the club's) until
// you've rated it, and someone's reviews show only for movies you've rated yourself.
const db = require('../db');
const { HttpError } = require('../web');

module.exports = function registerClubRoutes(ctx) {
  const { app, auth, currentWeek, posterUrl } = ctx;

  /** The movie whose score is still hidden from this member (this round's, until they've rated it), or -1. */
  function hiddenMovie(userId) {
    const w = currentWeek();
    if (!w || !w.movie_id) return -1;
    return db.prepare('SELECT 1 FROM reviews WHERE movie_id = ? AND user_id = ?').get(w.movie_id, userId)
      ? -1
      : w.movie_id;
  }

  /** Everyone, in pick order, with their average rating and the genres they like. */
  function members(viewerId) {
    const hide = hiddenMovie(viewerId);
    const users = db.prepare('SELECT id, username, is_admin, away FROM users ORDER BY turn_order, id').all();
    const reviews = new Map(
      db
        .prepare(
          `SELECT user_id id, COUNT(*) n,
             AVG(CASE WHEN movie_id != ? THEN rating END) avg, COUNT(CASE WHEN movie_id != ? THEN 1 END) scored
           FROM reviews WHERE movie_id IN (SELECT movie_id FROM weeks WHERE movie_id IS NOT NULL) GROUP BY user_id`,
        )
        .all(hide, hide)
        .map((r) => [r.id, r]),
    );
    // "Likes": the genres each member has voted for, most voted first (up to 3). A vote that's still open isn't shown,
    // so nobody can see how the current vote is going.
    const likes = new Map();
    for (const v of db
      .prepare(
        `SELECT v.user_id id, v.genre, COUNT(*) n FROM genre_votes v JOIN weeks w ON w.id = v.week_id
         WHERE w.status != 'voting' GROUP BY v.user_id, v.genre ORDER BY n DESC, v.genre`,
      )
      .all()) {
      const l = likes.get(v.id) || [];
      if (l.length < 3) l.push(v.genre);
      likes.set(v.id, l);
    }
    return users.map((u) => {
      const r = reviews.get(u.id) || { n: 0, avg: null, scored: 0 };
      return {
        id: u.id,
        username: u.username,
        isAdmin: !!u.is_admin,
        away: !!u.away,
        likes: likes.get(u.id) || [],
        reviews: r.n,
        avg: r.scored ? r.avg : null,
        scored: r.scored,
      };
    });
  }

  app.get('/api/club', auth, (req, res) => {
    const list = members(req.user.id);
    const hide = hiddenMovie(req.user.id);
    // the club's average: each movie counts once, however many reviews it has
    const movies = db
      .prepare(
        `SELECT m.id, AVG(r.rating) avg FROM weeks w JOIN movies m ON m.id = w.movie_id JOIN reviews r ON r.movie_id = m.id
         WHERE m.id != ? GROUP BY m.id`,
      )
      .all(hide);
    // toughest critic and most generous: among members with at least two scored reviews, and only if they differ
    const critics = list.filter((m) => m.scored >= 2).sort((a, b) => a.avg - b.avg || a.id - b.id);
    const spread = critics.length >= 2 && critics[0].avg < critics.at(-1).avg;
    res.json({
      members: list.map(({ scored, ...m }) => m),
      club: {
        movies: movies.length,
        avg: movies.length ? movies.reduce((n, m) => n + m.avg, 0) / movies.length : null,
      },
      toughest: spread ? { username: critics[0].username, avg: critics[0].avg } : null,
      generous: spread ? { username: critics.at(-1).username, avg: critics.at(-1).avg } : null,
    });
  });

  // One member's reviews (their card, and their reviews page): the ones you can see, newest first.
  app.get('/api/club/:id', auth, (req, res) => {
    const id = Number(req.params.id);
    const m = members(req.user.id).find((x) => x.id === id);
    if (!m) throw new HttpError(404, 'Member not found');
    // only of movies you've rated too (or all of them, on your own card): reviews stay spoiler-free until you've rated
    const all = db
      .prepare(
        `SELECT m.id, m.title, m.year, m.poster, r.rating, r.body FROM reviews r JOIN movies m ON m.id = r.movie_id
         WHERE r.user_id = ? AND m.id IN (SELECT movie_id FROM weeks WHERE movie_id IS NOT NULL)
         ORDER BY r.updated_at DESC, r.rowid DESC`,
      )
      .all(id);
    const mine = new Set(
      db
        .prepare('SELECT movie_id FROM reviews WHERE user_id = ?')
        .all(req.user.id)
        .map((r) => r.movie_id),
    );
    const visible = all.filter((r) => id === req.user.id || mine.has(r.id));
    res.json({
      id: m.id,
      username: m.username,
      reviews: m.reviews,
      reviewList: visible.map((r) => ({
        title: r.title,
        year: r.year,
        posterUrl: posterUrl({ id: r.id, poster: r.poster }),
        rating: r.rating,
        body: r.body,
      })),
      hiddenReviews: all.length - visible.length,
    });
  });
};
