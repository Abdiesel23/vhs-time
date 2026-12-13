'use strict';
// Voting, picking, skipping, changing the pick, finishing a round, and the watch nights.
const db = require('../db');
const schedule = require('../schedule');
const fs = require('fs');
const path = require('path');
const { genreByName } = require('../tmdb');
const { parseRef } = require('../movieinfo');
const { CLUB_NAME, CLUB_TZ, MEDIA_DIR } = require('../config');
const { HttpError, ah, now } = require('../web');

module.exports = function registerRoundsRoutes(ctx) {
  const {
    adminOnly,
    app,
    auth,
    closeVoting,
    currentWeek,
    ensureWatchNight,
    fetcher,
    finishRound,
    getMovie,
    getUser,
    isFile,
    mediaPath,
    movieInfo,
    nameOf,
    ok,
    radarr,
    secondNightWindow,
    settings,
    sideSubs,
    systemChat,
    tellAdminsToLoad,
    tellSecondNight,
    tellVotingOpen,
    transcoder,
    unlockPicker,
    watchNightIcs,
  } = ctx;

  app.post('/api/week/start', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (w && w.status !== 'done') throw new HttpError(400, 'A round is already in progress');
    const id = Number(db.prepare("INSERT INTO weeks(status) VALUES ('voting')").run().lastInsertRowid);
    tellVotingOpen(id);
    ok(res);
  });

  app.post('/api/week/vote', auth, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'voting') throw new HttpError(400, 'Voting is not open');
    const g = genreByName((req.body || {}).genre);
    if (!g) throw new HttpError(400, 'Pick one of the listed genres');
    db.prepare(
      'INSERT INTO genre_votes(week_id, user_id, genre) VALUES (?,?,?) ON CONFLICT(week_id, user_id) DO UPDATE SET genre = excluded.genre',
    ).run(w.id, req.user.id, g.name);
    ok(res);
  });

  app.post('/api/week/close-voting', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'voting') throw new HttpError(400, 'Voting is not open');
    closeVoting(w);
    ok(res);
  });

  app.post('/api/week/reopen-voting', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'picking') throw new HttpError(400, 'Can only re-run the vote before a movie is picked');
    db.transaction(() => {
      db.prepare('DELETE FROM genre_votes WHERE week_id = ?').run(w.id);
      db.prepare('DELETE FROM week_skips WHERE week_id = ?').run(w.id);
      db.prepare(
        "UPDATE weeks SET status = 'voting', genre = NULL, picker_id = NULL, picker_locked = 0, voting_since = ?, vote_reminded_at = NULL WHERE id = ?",
      ).run(now(), w.id);
    })();
    tellVotingOpen(w.id, { reset: true }); // everyone's votes were thrown out: tell them to vote again
    ok(res);
  });

  app.post('/api/week/skip', auth, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'picking') throw new HttpError(400, 'Not in the picking phase');
    if (!w.picker_id) throw new HttpError(400, 'Nobody is left to skip');
    if (w.picker_id !== req.user.id && !req.user.is_admin) throw new HttpError(403, "It isn't your turn");
    db.prepare('INSERT OR IGNORE INTO week_skips(week_id, user_id) VALUES (?,?)').run(w.id, w.picker_id);
    unlockPicker(w.id);
    ok(res);
  });

  // Admin: hand the pick to a specific member (anyone, even someone out of the rotation). Their 48 hours start now.
  app.post('/api/week/set-picker', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'picking')
      throw new HttpError(400, 'You can change whose turn it is while the club is picking a movie');
    const target = getUser((req.body || {}).userId);
    if (!target) throw new HttpError(404, 'Member not found');
    if (target.away) throw new HttpError(400, `${target.username} is taking a break right now`);
    if (target.id === w.picker_id) throw new HttpError(400, `It's already ${target.username}'s turn`);
    db.transaction(() => {
      db.prepare('DELETE FROM week_skips WHERE week_id = ? AND user_id = ?').run(w.id, target.id);
      db.prepare('UPDATE weeks SET picker_id = ?, picker_locked = 1 WHERE id = ?').run(target.id, w.id);
      db.prepare('UPDATE weeks SET turn_user_id = NULL WHERE id = ?').run(w.id); // a fresh timer + "your turn" message for the new picker
    })();
    ok(res);
  });

  app.post('/api/week/reset-skips', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'picking') throw new HttpError(400, 'Not in the picking phase');
    db.prepare('DELETE FROM week_skips WHERE week_id = ?').run(w.id);
    ok(res);
  });

  /** Remember a movie's other id (TMDB or IMDb) once it's known, unless another movie already has it. */
  function fillIds(movieId, { tmdbId, imdbId }) {
    try {
      if (tmdbId)
        db.prepare(
          'UPDATE movies SET tmdb_id = ? WHERE id = ? AND tmdb_id IS NULL AND NOT EXISTS (SELECT 1 FROM movies WHERE tmdb_id = ?)',
        ).run(tmdbId, movieId, tmdbId);
      if (imdbId)
        db.prepare(
          'UPDATE movies SET imdb_id = ? WHERE id = ? AND imdb_id IS NULL AND NOT EXISTS (SELECT 1 FROM movies WHERE imdb_id = ?)',
        ).run(imdbId, movieId, imdbId);
    } catch (e) {
      console.warn(`Could not save the movie's ids: ${e.message}`);
    }
  }

  app.post(
    '/api/week/pick',
    auth,
    ah(async (req, res) => {
      const w0 = currentWeek();
      if (!w0 || w0.status !== 'picking') throw new HttpError(400, 'Not in the picking phase');
      if (w0.picker_id !== req.user.id && !req.user.is_admin) throw new HttpError(403, "It isn't your turn");
      const body = req.body || {};
      const ref = parseRef(body.ref);
      if (!ref) throw new HttpError(400, 'Choose a movie from the search results');

      const d = await movieInfo.details(ref);
      const g = genreByName(w0.genre);
      if (!g || !d.genreIds.includes(g.id))
        throw new HttpError(
          400,
          `The current round's genre is ${w0.genre}, and ${movieInfo.name() || 'the movie database'} doesn't list "${d.title}" under it`,
        );

      const w = currentWeek(); // re-read: the turn may have changed while we waited on the movie database
      if (!w || w.id !== w0.id || w.status !== 'picking' || w.picker_id !== w0.picker_id) {
        throw new HttpError(409, 'The turn just changed. Refresh and try again');
      }
      let m =
        (d.tmdbId && db.prepare('SELECT * FROM movies WHERE tmdb_id = ?').get(d.tmdbId)) ||
        (d.imdbId && db.prepare('SELECT * FROM movies WHERE imdb_id = ?').get(d.imdbId)) ||
        null;
      if (m && m.used) throw new HttpError(400, 'The club has already watched that one');

      const steppedIn = w.picker_id ? 0 : 1; // everyone skipped and an admin chose for the club
      const pickerId = w.picker_id || req.user.id;
      db.transaction(() => {
        if (!m) {
          const info = db
            .prepare(
              'INSERT INTO movies(tmdb_id, imdb_id, title, year, description, poster, runtime) VALUES (?,?,?,?,?,?,?)',
            )
            .run(d.tmdbId || null, d.imdbId || null, d.title, d.year, d.overview, d.posterUrl, d.runtime);
          m = { id: info.lastInsertRowid };
        } else {
          if (d.runtime) db.prepare('UPDATE movies SET runtime = ? WHERE id = ?').run(d.runtime, m.id);
          fillIds(m.id, d);
        }
        db.prepare('UPDATE movies SET used = 1 WHERE id = ?').run(m.id);
        db.prepare(
          "UPDATE weeks SET status = 'awaiting', movie_id = ?, picker_id = ?, stepped_in = ?, picked_at = ? WHERE id = ?",
        ).run(m.id, pickerId, steppedIn, now(), w.id);
      })();
      const auto = radarr.enabled() && radarr.config().autoStart;
      tellAdminsToLoad(m.id, pickerId, w.genre, auto);
      if (auto) fetcher.start(m.id).catch((e) => console.warn(`Radarr: ${e.message}`));
      ok(res);
    }),
  );

  /**
   * The pick is being changed: stop its conversion and remove what the app made for it, so nothing is left taking up
   * space (cleanup only knows about movies that are still in the list). The video itself is deleted only if the app
   * fetched it (Radarr download or library copy); a file someone put in the media folder by hand is left alone.
   */
  function dropPickFiles(m) {
    transcoder.cancel(m.id);
    transcoder.remove(m.play_file);
    transcoder.remove(m.subs_file);
    transcoder.remove(m.hls_dir);
    settings.set(`subs.auto.${m.id}`, null);
    const abs = mediaPath(m.file);
    if (!abs || !m.fetched) return;
    try {
      if (isFile(abs)) fs.unlinkSync(abs);
    } catch (e) {
      console.warn(`Could not delete the file of the changed pick "${m.title}": ${e.code || e.message}`);
      return;
    }
    for (const f of sideSubs(abs)) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* none */
      }
    }
    const dir = path.dirname(abs);
    if (dir !== MEDIA_DIR && dir.startsWith(MEDIA_DIR + path.sep)) {
      try {
        fs.rmdirSync(dir);
      } catch {
        /* not empty: leave it */
      }
    }
    console.log(`Removed the files of the changed pick "${m.title}"`);
  }

  app.post('/api/week/unpick', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'awaiting') throw new HttpError(400, 'There is no pick waiting for a file');
    const m = getMovie(w.movie_id);
    if (m) {
      fetcher.stop(m.id, { forget: true }).catch(() => {}); // cancel a Radarr download or library copy for the old pick
      dropPickFiles(m);
    }
    db.transaction(() => {
      db.prepare(
        "UPDATE weeks SET status = 'picking', movie_id = NULL, picked_at = NULL, stepped_in = 0, watch_night2 = NULL WHERE id = ?",
      ).run(w.id);
      if (m) db.prepare('DELETE FROM movies WHERE id = ?').run(m.id);
    })();
    ok(res); // reconcile() hands the turn back to whoever is next in line
  });

  app.post('/api/week/finish', auth, adminOnly, (req, res) => {
    const w = currentWeek();
    if (!w || w.status !== 'watching') throw new HttpError(400, 'There is no movie being watched');
    finishRound(w);
    ok(res);
  });

  app.get('/api/week/watch-night.ics', auth, (req, res) => {
    const w = currentWeek();
    const n = String(req.query.n) === '2' ? 2 : 1;
    if (!w || w.status !== 'watching' || !(n === 2 ? w.watch_night2 : ensureWatchNight(w)))
      throw new HttpError(404, 'There is no watch night planned right now');
    res.set(
      'Content-Disposition',
      `attachment; filename="${CLUB_NAME.replace(/[^A-Za-z0-9]+/g, '-')}-watch-night${n === 2 ? '-2' : ''}.ics"`,
    );
    res.set('Cache-Control', 'no-store');
    res.type('text/calendar; charset=utf-8').send(watchNightIcs(currentWeek(), n));
  });

  app.put('/api/week/second-night', auth, (req, res) => {
    const w = currentWeek();
    if (!w || !['awaiting', 'watching'].includes(w.status)) throw new HttpError(400, 'A movie has to be picked first');
    if (req.user.id !== w.picker_id && !req.user.is_admin)
      throw new HttpError(403, 'Only the person who picked the movie can set the second watch night');
    const raw = (req.body || {}).at;
    if (raw === null || raw === '') {
      db.prepare('UPDATE weeks SET watch_night2 = NULL WHERE id = ?').run(w.id);
      if (w.watch_night2 && w.status === 'watching') systemChat(w.id, 'The second watch night was removed.');
      return ok(res);
    }
    const at = Date.parse(raw);
    const win = secondNightWindow(w);
    if (!Number.isFinite(at)) throw new HttpError(400, 'Choose a date and time');
    if (!win) throw new HttpError(400, 'There is no time left in this round for a second watch night');
    if (at < win.from || at > win.to)
      throw new HttpError(
        400,
        `Pick a time between ${schedule.describe(new Date(win.from), CLUB_TZ)} and ${schedule.describe(new Date(win.to), CLUB_TZ)} (the second week of the round)`,
      );
    if (win.first && Math.abs(at - win.first) < 864e5)
      throw new HttpError(400, 'Leave at least a day between the two watch nights');
    const rounded = new Date(Math.round(at / 60e3) * 60e3).toISOString();
    db.prepare('UPDATE weeks SET watch_night2 = ? WHERE id = ?').run(rounded, w.id);
    const w2 = currentWeek();
    if (w2.status === 'watching') {
      // once the movie is out, people need to hear about it; before that, it goes out with "ready"
      systemChat(
        w.id,
        `${nameOf(w.picker_id)} added a second watch night: ${schedule.describe(new Date(rounded), CLUB_TZ)}.`,
      );
      tellSecondNight(w2);
    }
    ok(res);
  });
};
