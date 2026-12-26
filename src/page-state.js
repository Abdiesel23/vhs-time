'use strict';
// What each member's page shows (GET /api/state), worked out fresh for every request, and last round's movie while
// it can still be watched.
const schedule = require('./schedule');
const { CLUB_TZ, AUTO_CLEANUP, KEEP_ROUNDS, ADMIN_GROUP, ADMIN_EMAILS } = require('./config');

/** rounds and videos are what rounds.js and videos.js return; presence is who's online (userId -> sockets). */
function createPageState({
  db,
  rounds,
  videos,
  presence,
  notifier,
  discord,
  movieInfo,
  fetcher,
  radarr,
  radarrProblems,
  videoAddress,
  storage,
}) {
  const {
    activeUsersOrdered,
    currentWeek,
    deadlineMs,
    GENRE_NAMES,
    nameOf,
    NIGHT_LENGTH_MS,
    reviewStats,
    earlyEndMs,
    roundEndsAt,
    secondNightWindow,
    skippersOf,
    userBrief,
    voteCounts,
    voteDeadlineMs,
    watchNights,
  } = rounds;
  const { diskFacts, getMovie, movieView } = videos;

  /** Last round's movie, while its file is still kept: anyone can still watch it (with its own room and chat). */
  const lastReviewAt = (movieId) =>
    db.prepare('SELECT MAX(updated_at) t FROM reviews WHERE movie_id = ?').get(movieId).t || null;

  function previousRound() {
    const cur = currentWeek();
    if (!cur) return null;
    const w = db
      .prepare("SELECT * FROM weeks WHERE status = 'done' AND movie_id IS NOT NULL AND id < ? ORDER BY id DESC LIMIT 1")
      .get(cur.status === 'done' ? cur.id + 1 : cur.id);
    if (!w) return null;
    if (cur.status !== 'done' && db.prepare('SELECT COUNT(*) c FROM weeks WHERE id > ? AND id < ?').get(w.id, cur.id).c)
      return null; // only the round right before this one
    const m = getMovie(w.movie_id);
    if (!m || !m.file || !diskFacts(m).fileThere) return null;
    // with the default cleanup it leaves when the current round ends; until a movie is picked that date isn't known yet
    const endsWithRound = AUTO_CLEANUP && KEEP_ROUNDS <= 2;
    const until = endsWithRound && cur.status !== 'done' ? roundEndsAt(cur) : null;
    return {
      weekId: w.id,
      genre: w.genre,
      picker: nameOf(w.picker_id),
      movie: movieView(m),
      endsWithRound,
      until: until ? new Date(until).toISOString() : null,
    };
  }

  function buildState(user) {
    const members = db
      .prepare('SELECT id, username, is_admin, active, away FROM users ORDER BY turn_order, id')
      .all()
      .map((m) => ({
        id: m.id,
        username: m.username,
        isAdmin: !!m.is_admin,
        active: !!m.active,
        away: !!m.away,
        online: presence.has(m.id),
      }));
    const out = {
      previous: previousRound(),
      me: {
        id: user.id,
        username: user.username,
        isAdmin: !!user.is_admin,
        onboarded: !!user.onboarded,
        inRotation: !!user.active,
        away: !!user.away,
        awayUntil: user.away ? user.away_until : null,
        notifyEmail: !!user.notify_email,
        contactEmail: user.contact_email || '',
      },
      notify: { emailReady: notifier.emailReady() },
      club: { discordInvite: discord.invite() },
      members,
      search: { enabled: movieInfo.enabled(), name: movieInfo.name(), browse: movieInfo.canBrowse() },
      // the direct video address ('' for none): the Watch page gets its video there (signed-in members only)
      videoUrl: videoAddress ? videoAddress.url() : '',
      videoStorage: storage ? storage.on() : false, // the player asks where to play from first (src/storage.js)
      week: null,
    };
    // For the Members page: where admin status comes from (whether each rule is in use, never the group or addresses).
    if (user.is_admin) out.adminRule = { group: !!ADMIN_GROUP, emails: ADMIN_EMAILS.length > 0 };
    const w = currentWeek();
    if (!w) return out;

    const week = {
      id: w.id,
      status: w.status,
      genre: w.genre,
      picker: w.picker_id ? userBrief(w.picker_id) : null,
      startedAt: w.created_at,
      dueAt: roundEndsAt(w) ? new Date(roundEndsAt(w)).toISOString() : null, // earlier once everyone has rated
      endsEarly: !!earlyEndMs(w),
    };

    if (w.status === 'voting') {
      const votes = voteCounts(w.id);
      const vmap = new Map(votes.map((v) => [v.genre.toLowerCase(), v.n]));
      const mine = db.prepare('SELECT genre FROM genre_votes WHERE week_id = ? AND user_id = ?').get(w.id, user.id);
      const voters = new Set(
        db
          .prepare('SELECT user_id FROM genre_votes WHERE week_id = ?')
          .all(w.id)
          .map((r) => r.user_id),
      );
      week.voting = {
        genres: GENRE_NAMES.map((g) => ({ genre: g, votes: vmap.get(g.toLowerCase()) || 0 })),
        myVote: mine ? mine.genre : null,
        waitingOn: activeUsersOrdered()
          .filter((u) => !voters.has(u.id))
          .map((u) => u.username),
        deadlineAt: voteDeadlineMs(w) ? new Date(voteDeadlineMs(w)).toISOString() : null,
      };
    }

    if (w.status === 'picking') {
      const skipped = skippersOf(w.id);
      week.picking = {
        queue: activeUsersOrdered().map((u) => ({ id: u.id, username: u.username, skipped: skipped.has(u.id) })),
        allSkipped: !w.picker_id,
        locked: !!w.picker_locked,
      };
      const dl = deadlineMs(w, notifier.timing().pickHours);
      if (w.picker_id && dl) {
        week.picking.turnSince = w.turn_since;
        week.picking.deadlineAt = new Date(dl).toISOString();
      }
    }

    if (w.movie_id) {
      const m = getMovie(w.movie_id);
      if (m) {
        week.movie = movieView(m);
        if (w.status === 'awaiting') {
          const f = fetcher.view(m.id);
          if (f) week.movie.fetch = user.is_admin ? f : { status: f.status, progress: f.progress, active: f.active };
          week.radarrOn = radarr.enabled();
          if (user.is_admin && radarr.enabled() && radarrProblems.list.length)
            week.radarrProblems = radarrProblems.list;
        }
        if (w.status === 'watching') {
          week.myReview =
            db.prepare('SELECT rating, body FROM reviews WHERE movie_id = ? AND user_id = ?').get(m.id, user.id) ||
            null;
          const st = reviewStats(m.id);
          week.stats = week.myReview ? st : { n: st.n, avg: null }; // the score stays hidden until this member has rated
          week.stats.changed = lastReviewAt(m.id); // so the watch page knows when to reload the reviews
        }
        if (w.status === 'watching' || w.status === 'awaiting') {
          week.watchNights = watchNights(w).map((x) => ({
            n: x.n,
            at: x.at.toISOString(),
            label: schedule.describe(x.at, CLUB_TZ),
            past: x.at.getTime() + NIGHT_LENGTH_MS < Date.now(),
          }));
          const win = secondNightWindow(w);
          if (win && (user.id === w.picker_id || user.is_admin))
            week.secondNight = {
              canEdit: true,
              from: new Date(win.from).toISOString(),
              to: new Date(win.to).toISOString(),
              suggest: win.suggest ? new Date(win.suggest).toISOString() : null,
            };
        }
      }
    }
    out.week = week;
    if (out.previous) {
      // reviews for last round's movie can still be written under its video
      const pm = out.previous.movie.id;
      out.previous.myReview =
        db.prepare('SELECT rating, body FROM reviews WHERE movie_id = ? AND user_id = ?').get(pm, user.id) || null;
      out.previous.stats = { n: reviewStats(pm).n, changed: lastReviewAt(pm) };
      // started watching it (a saved spot, even back at the start): the card on the Round page says "Rate it" then
      out.previous.started = !!db
        .prepare('SELECT 1 FROM positions WHERE movie_id = ? AND user_id = ?')
        .get(pm, user.id);
    }
    if (!user.is_admin) {
      // what went wrong while preparing (file paths, ffmpeg messages) is for admins
      for (const mv of [week.movie, out.previous && out.previous.movie])
        if (mv && mv.prep)
          mv.prep = {
            ...mv.prep,
            error: mv.prep.error ? 'The video could not be prepared. An admin has been told.' : '',
            note: '',
          };
    }
    return out;
  }

  return { buildState, previousRound };
}

module.exports = { createPageState };
