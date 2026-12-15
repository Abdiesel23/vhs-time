'use strict';
// The club's rounds: who picks, when voting closes, the turn timer, watch nights, opening the watch room, ending a
// round, and the email / phone notification / Discord messages each of those sends.
const { GENRES } = require('./tmdb');
const schedule = require('./schedule');
const { CLUB_NAME, PUBLIC_URL, INTERVAL_DAYS, CLUB_TZ, WATCH_HOUR } = require('./config');
const { now } = require('./web');

/**
 * What a round needs from the rest of the app: the database and settings-based services, the group-watch rooms
 * (parties, systemChat), telling open pages something changed (broadcastState), who hears about what (notifyOn,
 * pushTo, pushMembers, pushAdmins), and from the movie files side getMovie and cleanupOldMovies (videos.js), plus
 * pruneViewingData for when a round ends.
 */
function createRounds({
  db,
  notifier,
  discord,
  parties,
  systemChat,
  broadcastState,
  notifyOn,
  pushTo,
  pushMembers,
  pushAdmins,
  getMovie,
  cleanupOldMovies,
  pruneViewingData,
  getUser,
  movieBrief,
  emailList,
}) {
  // ───────────────────────── Voting, picking and watch nights ─────────────────────────
  const currentWeek = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
  const getWeek = (id) => db.prepare('SELECT * FROM weeks WHERE id = ?').get(id);
  /** Who skipped their turn this round (user ids). */
  const skippersOf = (weekId) =>
    new Set(
      db
        .prepare('SELECT user_id FROM week_skips WHERE week_id = ?')
        .all(weekId)
        .map((r) => r.user_id),
    );
  /** Votes per genre this round: [{ genre, n }]. */
  const voteCounts = (weekId) =>
    db.prepare('SELECT genre, COUNT(*) n FROM genre_votes WHERE week_id = ? GROUP BY genre').all(weekId);
  /** A movie's average score and how many reviews it has: { avg, n }. */
  const reviewStats = (movieId) =>
    db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(movieId);
  /** Stop holding the turn for a hand-picked picker: the round's turn goes back to the usual order. */
  const unlockPicker = (weekId) => db.prepare('UPDATE weeks SET picker_locked = 0 WHERE id = ?').run(weekId);
  /** The same, but only if this member is the current round's picker (they left the rotation or went on a break). */
  const unlockIfPicker = (userId) =>
    db
      .prepare('UPDATE weeks SET picker_locked = 0 WHERE picker_id = ? AND id = (SELECT MAX(id) FROM weeks)')
      .run(userId);
  const activeUsersOrdered = () =>
    db.prepare('SELECT id, username FROM users WHERE active = 1 AND away = 0 ORDER BY turn_order, id').all();
  const GENRE_NAMES = GENRES.map((g) => g.name);
  const userBrief = (id) => db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) || null;
  const nameOf = (id) => (userBrief(id) || { username: 'Someone' }).username;

  /** First active member (by rotation order) who hasn't skipped this round. */
  function computePicker(weekId) {
    const skipped = skippersOf(weekId);
    const u = activeUsersOrdered().find((x) => !skipped.has(x.id));
    return u ? u.id : null;
  }

  function closeVoting(week) {
    const votes = voteCounts(week.id);
    let pool;
    if (votes.length) {
      const max = Math.max(...votes.map((v) => v.n));
      pool = votes.filter((v) => v.n === max).map((v) => v.genre); // ties are broken randomly
    } else {
      pool = GENRE_NAMES; // nobody voted: random genre
    }
    const genre = pool[Math.floor(Math.random() * pool.length)];
    db.prepare("UPDATE weeks SET status = 'picking', genre = ?, picker_id = ?, picker_locked = 0 WHERE id = ?").run(
      genre,
      computePicker(week.id),
      week.id,
    );
    return { genre, byVote: votes.length > 0, tie: pool.length > 1 && votes.length > 0 };
  }

  /** When the genre vote started: the round's start, or the moment an admin re-ran the vote. */
  const votingStart = (w) => Date.parse(w.voting_since || w.created_at);
  const voteDeadlineMs = (w) => {
    const h = notifier.timing().voteHours;
    return w && h > 0 ? votingStart(w) + h * 3600e3 : null;
  };

  /** Runs every minute: closes the vote when its time is up. */
  function checkVoteDeadline() {
    const w = currentWeek();
    if (!w || w.status !== 'voting') return;
    const due = voteDeadlineMs(w);
    if (!due) return; // 0 = no time limit
    if (Date.now() >= due) {
      const r = closeVoting(w);
      const how = r.byVote
        ? r.tie
          ? `there was a tie at the top, settled at random: ${r.genre}`
          : `${r.genre} had the most votes`
        : `nobody voted, so the genre was picked at random: ${r.genre}`;
      console.log(`Voting time ran out; ${how}.`);
      discord.post('voting', {
        title: `Voting closed: ${r.genre}`,
        text: `Time ran out on the genre vote; ${how.replace(r.genre, `**${r.genre}**`)}.`,
        url: PUBLIC_URL,
      });
      reconcile();
      broadcastState();
    }
  }

  /** The movie is ready to play: rotate the picker to the back of the line and open the watch room. */
  function startWatching(w) {
    db.transaction(() => {
      db.prepare("UPDATE weeks SET status = 'watching', ready_at = ? WHERE id = ?").run(now(), w.id);
      if (w.picker_id && !w.stepped_in) {
        // skippers keep their place; the picker goes to the back
        db.prepare('UPDATE users SET turn_order = (SELECT COALESCE(MAX(turn_order),0)+1 FROM users) WHERE id = ?').run(
          w.picker_id,
        );
      }
    })();
    const m = db.prepare('SELECT title FROM movies WHERE id = ?').get(w.movie_id);
    parties.set(w.id, { playing: false, position: 0, ts: Date.now() });
    systemChat(
      w.id,
      `${nameOf(w.picker_id)} picked "${m ? m.title : "the current round's movie"}". Press play when you're ready!`,
    );
    ensureWatchNight(getWeek(w.id));
    tellMovieReady(w.id);
  }

  /** A movie became playable: if the club is waiting on it, the watch room opens. */
  function moviePlayable(movieId) {
    const w = currentWeek();
    if (w && w.status === 'awaiting' && w.movie_id === movieId) startWatching(w);
  }

  /**
   * A round lasts INTERVAL_DAYS from the moment its movie is ready to watch (not when it was picked: a long download
   * would eat into the watching time), then the next round starts by itself. While the movie is still on its way the
   * end isn't known yet (null). Rounds from before ready_at was kept count from the pick.
   */
  const readyMs = (w) =>
    w && w.ready_at
      ? Date.parse(w.ready_at)
      : w && w.status !== 'awaiting' && w.picked_at
        ? Date.parse(w.picked_at)
        : null;
  const roundEndMs = (w) => (readyMs(w) ? readyMs(w) + INTERVAL_DAYS * 864e5 : null);
  const NIGHT_LENGTH_MS = 3 * 3600e3; // a watch night has to start at least this long before the round ends

  /** Rounds alternate: Thursday, then Friday, then Thursday... at WATCH_HOUR, at least 12 hours after the movie is ready. */
  function ensureWatchNight(w) {
    if (!w || !w.movie_id) return null;
    if (w.watch_night) return new Date(w.watch_night);
    const earlier = db.prepare('SELECT COUNT(*) c FROM weeks WHERE id < ? AND watch_night IS NOT NULL').get(w.id).c;
    const at = schedule.nextNight(Date.now() + 12 * 3600e3, earlier % 2 === 0 ? 4 : 5, WATCH_HOUR, CLUB_TZ);
    if (!at) return null;
    const end = roundEndMs(w);
    if (end && at.getTime() > end - NIGHT_LENGTH_MS) return null; // the movie arrived too late in the round for a group night
    if (w.watch_night2 && Math.abs(at.getTime() - Date.parse(w.watch_night2)) < 864e5) return null; // the picker's night already covers it
    db.prepare('UPDATE weeks SET watch_night = ? WHERE id = ?').run(at.toISOString(), w.id);
    return at;
  }

  /** The round's watch nights: the automatic one, plus the optional second one the picker chose. */
  function watchNights(w) {
    const out = [];
    const first =
      w && w.status === 'watching' ? ensureWatchNight(w) : w && w.watch_night ? new Date(w.watch_night) : null;
    if (first) out.push({ n: 1, at: first });
    if (w && w.watch_night2) out.push({ n: 2, at: new Date(w.watch_night2) });
    return out.sort((a, b) => a.at - b.at);
  }
  const describeNights = (nights) => nights.map((x) => schedule.describe(x.at, CLUB_TZ)).join(' and ');

  function watchNightIcs(w, n = 1) {
    const start = n === 2 ? w.watch_night2 : w.watch_night;
    const m = movieBrief(w.movie_id) || {};
    const title = m.year ? `${m.title} (${m.year})` : m.title || 'Movie night';
    let host = 'vhstime';
    try {
      host = new URL(PUBLIC_URL).host;
    } catch {
      /* keep default */
    }
    return schedule.buildIcs({
      uid: n === 2 ? `round-${w.id}-2@${host}` : `round-${w.id}@${host}`,
      start: new Date(start),
      minutes: 150,
      summary: `${CLUB_NAME}: ${title}`,
      description: `Movie night! Watch "${title}" together at ${PUBLIC_URL}. Can't make it? You can watch it solo any time before the round ends.`,
      url: PUBLIC_URL,
    });
  }

  const fmtEnd = (ms) =>
    new Intl.DateTimeFormat('en-US', { timeZone: CLUB_TZ, weekday: 'long', month: 'long', day: 'numeric' }).format(
      new Date(ms),
    );
  const calLinks = (nights) => nights.map((x) => `${PUBLIC_URL}/api/week/watch-night.ics${x.n === 2 ? '?n=2' : ''}`);

  /** The movie is playable: email everyone who wants reminders, with the suggested night(s) as calendar invites. */
  function tellMovieReady(weekId) {
    const w = getWeek(weekId);
    const m = w && movieBrief(w.movie_id);
    if (!m) return;
    const title = m.year ? `${m.title} (${m.year})` : m.title;
    const nights = watchNights(w);
    const when = describeNights(nights);
    const end = roundEndMs(w);
    const until = end ? ` You have until ${fmtEnd(end)} to watch it.` : '';
    const label = nights.length > 1 ? 'Suggested watch nights' : 'Suggested watch night';
    discord.post('ready', {
      title: `${title} is ready to watch`,
      url: PUBLIC_URL,
      image: publicPoster(m),
      ping: true,
      text:
        `Picked by ${nameOf(w.picker_id)}${m.runtime ? ` · ${fmtRuntime(m.runtime)}` : ''}.${until}` +
        (when
          ? `\n${label}: **${when}**. Join the group then, or watch solo whenever suits you.\nAdd to your calendar: ${calLinks(nights).join(' · ')}`
          : '') +
        `\nWatch here: ${PUBLIC_URL}`,
    });
    if (notifyOn('ready', 'push'))
      pushTo(pushMembers(), {
        title: `${title} is ready to watch`,
        body: when ? `${label}: ${when}. Or watch solo any time.` : 'Watch with the group or solo, any time.',
        url: '/',
        tag: `ready-${w.id}`,
      });
    if (!notifier.emailReady() || !notifyOn('ready', 'email')) return;
    // one email with everything: the suggested night(s), each as a calendar invite to open or save
    const subject = `${CLUB_NAME}: "${title}" is ready to watch`;
    const nightLines = nights
      .map(
        (x, i) =>
          `${nights.length > 1 ? (i === 0 ? 'First watch night' : 'Second watch night') : 'Suggested watch night'}: ${schedule.describe(x.at, CLUB_TZ)}`,
      )
      .join('\n');
    const text =
      `"${title}" (${w.genre || 'current round'}${m.runtime ? `, ${fmtRuntime(m.runtime)}` : ''}), picked by ${nameOf(w.picker_id)}, is ready to watch.${until}\n\n` +
      (nights.length
        ? `${nightLines}\n\nJoin the group then, or watch solo whenever suits you. ${nights.length > 1 ? 'Both nights are attached as calendar invites.' : 'The calendar invite is attached.'}\n\n`
        : '') +
      `Watch here: ${PUBLIC_URL}`;
    const attachments = nights.map((x, i) => ({
      filename: nights.length > 1 ? `watch-night-${i + 1}.ics` : 'watch-night.ics',
      content: watchNightIcs(w, x.n),
      contentType: 'text/calendar; charset=utf-8; method=PUBLISH',
    }));
    for (const u of emailList('members')) {
      notifier
        .sendEmail(u.contact_email, { subject, text, attachments })
        .catch((e) => console.warn(`Could not email ${u.username} that the movie is ready: ${e.message}`));
    }
  }

  /** The picker added (or moved) the second watch night after the movie was already out: a Discord post (no email). */
  function tellSecondNight(w) {
    const m = movieBrief(w.movie_id);
    if (!m || !w.watch_night2) return;
    const title = m.year ? `${m.title} (${m.year})` : m.title;
    const when = schedule.describe(new Date(w.watch_night2), CLUB_TZ);
    const link = `${PUBLIC_URL}/api/week/watch-night.ics?n=2`;
    discord.post('ready', {
      title: `Second watch night: ${when}`,
      url: PUBLIC_URL,
      text: `${nameOf(w.picker_id)} added another group night for **${title}**: **${when}**.\nAdd it to your calendar: ${link}`,
    });
  }
  /** Re-evaluates the current week after anything changed (vote, skip, membership...). */
  function reconcile() {
    const w = currentWeek();
    if (!w) return;
    if (w.status === 'voting') {
      const active = db.prepare('SELECT COUNT(*) c FROM users WHERE active = 1 AND away = 0').get().c;
      const voted = db
        .prepare(
          'SELECT COUNT(*) c FROM genre_votes gv JOIN users u ON u.id = gv.user_id WHERE gv.week_id = ? AND u.active = 1 AND u.away = 0',
        )
        .get(w.id).c;
      if (active > 0 && voted >= active) closeVoting(w);
    } else if (w.status === 'picking' && !w.picker_locked) {
      // a hand-picked picker (picker_locked) stays until they pick or skip
      const p = computePicker(w.id);
      if (p !== w.picker_id) db.prepare('UPDATE weeks SET picker_id = ? WHERE id = ?').run(p, w.id);
    }
    syncTurn();
  }

  // ───────────────────────── Turn timer, reminders and messages ─────────────────────────
  // Deadlines, reminders and the email / push / Discord messages, plus the once-a-minute clock.
  const hoursLeft = (ms) => Math.max(1, Math.round(ms / 3600e3));
  const deadlineMs = (w, hours) => (w && w.turn_since && hours > 0 ? Date.parse(w.turn_since) + hours * 3600e3 : null);

  function turnMessage(kind, user, w, left) {
    const club = CLUB_NAME;
    const url = PUBLIC_URL;
    const genre = w.genre || 'a';
    const hours = notifier.timing().pickHours;
    const limit =
      hours > 0 ? ` You have ${hours} hours, then your turn is skipped to the next person (you keep your place).` : '';
    if (kind === 'turn') {
      return {
        subject: `${club}: it's your turn to pick a movie`,
        text: `Hi ${user.username}, it's your turn to pick the current round's movie. The genre is ${genre}.${limit}\n\nPick here: ${url}\n\nNot up for it? Open the link and press Skip. You keep your place for next time.`,
      };
    }
    if (kind === 'reminder') {
      return {
        subject: `${club}: about ${left} hours left to pick a movie`,
        text: `Hi ${user.username}, a reminder that it's still your turn to pick (genre: ${genre}). About ${left} hours are left before your turn is skipped.\n\nPick here: ${url}`,
      };
    }
    return {
      subject: `${club}: your turn was skipped`,
      text: `Hi ${user.username}, the time to pick ran out, so the pick moved on to the next person. You keep your place in line for next time.\n\n${url}`,
    };
  }

  /** A pick was made: email every admin so someone loads the video file. Fire and forget; failures are only logged. */
  function tellAdminsToLoad(movieId, pickerId, genre, viaRadarr = false) {
    const m = movieBrief(movieId);
    const picker = userBrief(pickerId);
    if (!m) return;
    discord.post('picked', {
      title: `${picker ? picker.username : 'Someone'} picked ${m.year ? `${m.title} (${m.year})` : m.title}`,
      text: `${genre ? `${genre}` : ''}${m.runtime ? ` · ${fmtRuntime(m.runtime)}` : ''}${genre || m.runtime ? '. ' : ''}It'll be ready to watch once the file is loaded.`,
      url: PUBLIC_URL,
      image: publicPoster(m),
    });
    const title = m.year ? `${m.title} (${m.year})` : m.title;
    if (notifyOn('picked', 'push'))
      pushTo(pushAdmins(), {
        title: `${picker ? picker.username : 'Someone'} picked ${title}`,
        body: viaRadarr
          ? 'Radarr is getting it. You only need to step in if it gets stuck.'
          : 'The round is waiting for the video file. Please load it.',
        url: '/',
        tag: `picked-${movieId}`,
      });
    if (!notifier.emailReady() || !notifyOn('picked', 'email')) return;
    const subject = viaRadarr
      ? `${CLUB_NAME}: "${title}" was picked, Radarr is getting it`
      : `${CLUB_NAME}: "${title}" was picked, please load it`;
    const text = viaRadarr
      ? `${picker ? picker.username : 'Someone'} picked "${title}" (${genre || 'current round'}).\n\nRadarr is getting it automatically, and the round opens by itself once the file is in and converted. You only need to step in if it can't find it (you'll get an email), or if you'd rather add the file by hand.\n\n${PUBLIC_URL}`
      : `${picker ? picker.username : 'Someone'} picked "${title}" (${genre || 'current round'}).\n\nThe round is waiting for the video file. Copy it into the media folder, then open the app, choose it from the list and press "Attach & start watching". Everyone else is waiting on you.\n\n${PUBLIC_URL}`;
    for (const a of emailList('admins')) {
      notifier
        .sendEmail(a.contact_email, { subject, text, kind: 'admin' })
        .catch((e) => console.warn(`Could not email ${a.username} about the pick: ${e.message}`));
    }
  }

  const fmtRuntime = (min) =>
    min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`;
  const publicPoster = (m) => (m && m.poster && /^https:\/\//i.test(m.poster) ? m.poster : null); // Discord can't see posters behind the sign-in gate

  /** Voting opened: a new round, or an admin re-ran the vote ("reset": everyone's earlier votes were thrown out). */
  function tellVotingOpen(weekId, { reset = false } = {}) {
    const voteHours = notifier.timing().voteHours;
    const title = reset ? 'Genre reset, vote again' : 'Genre voting is open';
    const lead = reset
      ? 'The genre was reset, so earlier votes no longer count. Vote again on the genre for the next movie.'
      : 'A new round has started. Vote on the genre for the next movie.';
    const closes = voteHours > 0 ? ` Voting closes in ${voteHours} hours.` : '';
    discord.post('voting', { title, text: `${lead}${closes}\n${PUBLIC_URL}`, url: PUBLIC_URL, ping: true });
    if (notifyOn('voting', 'push'))
      pushTo(pushMembers(), { title, body: `${lead}${closes}`, url: '/', tag: `vote-${weekId}` });
    if (!notifier.emailReady() || !notifyOn('voting', 'email')) return;
    const subject = `${CLUB_NAME}: ${reset ? 'genre reset, vote again' : 'genre voting is open'}`;
    for (const u of emailList('members')) {
      const opening = reset
        ? `Hi ${u.username}, the genre was reset, so earlier votes no longer count. Vote again on the genre for the next movie: ${PUBLIC_URL}`
        : `Hi ${u.username}, a new round has started. Vote on the genre for the next movie: ${PUBLIC_URL}`;
      const text = `${opening}\n\n${voteHours > 0 ? `Voting closes in ${voteHours} hours, or sooner once everyone in the pick rotation has voted.` : 'Voting closes once everyone in the pick rotation has voted.'} The winning genre is locked in and the next person in line picks a movie.`;
      notifier
        .sendEmail(u.contact_email, { subject, text })
        .catch((e) => console.warn(`Could not email ${u.username} that voting is open: ${e.message}`));
    }
  }

  function tell(userId, kind, w, left) {
    const u = getUser(userId);
    if (!u || u.away) return;
    if (u.notify_email && notifyOn(kind, 'email'))
      notifier.notifyUser(u, turnMessage(kind, u, w, left)).catch(() => {}); // fire and forget; failures are logged inside
    if (!notifyOn(kind, 'push')) return;
    const hours = notifier.timing().pickHours;
    const genre = w.genre ? `The genre is ${w.genre}.` : '';
    const msg =
      kind === 'turn'
        ? {
            title: "It's your turn to pick a movie",
            body: `${genre}${hours > 0 ? ` You have ${hours} hours.` : ''} Not up for it? You can skip and keep your place.`.trim(),
          }
        : kind === 'reminder'
          ? { title: `About ${left} hours left to pick`, body: `It's still your turn to pick. ${genre}`.trim() }
          : {
              title: 'Your turn was skipped',
              body: 'The time to pick ran out, so the pick moved on. You keep your place for next time.',
            };
    pushTo([u.id], { ...msg, url: '/', tag: `turn-${w.id}` });
  }

  /** Starts (or restarts) the turn timer when the picker changes, and sends the "your turn" message once. */
  function syncTurn() {
    const w = currentWeek();
    if (!w) return;
    const who = w.status === 'picking' && w.picker_id ? w.picker_id : null;
    if ((w.turn_user_id || null) !== who) {
      db.prepare(
        'UPDATE weeks SET turn_user_id = ?, turn_since = ?, turn_notified_at = NULL, turn_reminded_at = NULL WHERE id = ?',
      ).run(who, who ? now() : null, w.id);
    }
    const w2 = currentWeek();
    if (who && !w2.turn_notified_at) {
      db.prepare('UPDATE weeks SET turn_notified_at = ? WHERE id = ?').run(now(), w2.id);
      tell(who, 'turn', w2);
      const hours = notifier.timing().pickHours;
      discord.post('turn', {
        title: `${nameOf(who)} is up to pick`,
        text: `The genre is **${w2.genre}**.${hours > 0 ? ` ${nameOf(who)} has ${hours} hours to choose a movie.` : ''}`,
        url: PUBLIC_URL,
      });
    }
  }

  /** Runs every minute: sends the "time is running out" reminder, and skips whoever ran out of time. */
  function checkTurnDeadline() {
    const w = currentWeek();
    if (!w || w.status !== 'picking' || !w.picker_id || !w.turn_since || w.turn_user_id !== w.picker_id) return;
    const { pickHours, remindHoursBefore } = notifier.timing();
    const due = deadlineMs(w, pickHours);
    if (!due) return; // 0 = no time limit
    if (Date.now() >= due) {
      db.prepare('INSERT OR IGNORE INTO week_skips(week_id, user_id) VALUES (?,?)').run(w.id, w.picker_id);
      unlockPicker(w.id);
      console.log(`${nameOf(w.picker_id)} ran out of time to pick; skipping to the next person.`);
      tell(w.picker_id, 'skipped', w);
      reconcile();
      broadcastState();
    } else if (
      remindHoursBefore > 0 &&
      remindHoursBefore < pickHours &&
      !w.turn_reminded_at &&
      Date.now() >= due - remindHoursBefore * 3600e3
    ) {
      db.prepare('UPDATE weeks SET turn_reminded_at = ? WHERE id = ?').run(now(), w.id);
      tell(w.picker_id, 'reminder', w, hoursLeft(due - Date.now()));
    }
  }
  /** Breaks with an end date finish by themselves. */
  function endBreaks() {
    const back = db
      .prepare('SELECT id, username FROM users WHERE away = 1 AND away_until IS NOT NULL AND away_until <= ?')
      .all(new Date().toISOString());
    if (!back.length) return;
    db.prepare(
      'UPDATE users SET away = 0, away_until = NULL WHERE away = 1 AND away_until IS NOT NULL AND away_until <= ?',
    ).run(new Date().toISOString());
    console.log(`Back from a break: ${back.map((u) => u.username).join(', ')}`);
    reconcile();
    broadcastState();
  }

  // ───────────────────────── Ending a round ─────────────────────────
  // The round ends by itself once its time is up; admins can also finish it (src/routes/rounds.js).

  // ── Ending early: once everyone in the pick rotation has rated the movie, the round ends 24 hours after the last
  // rating, so nobody waits out the rest of the two weeks. It only ever brings the end forward: if the round would end
  // within those 24 hours anyway, nothing changes. Someone joining the rotation (a new member, or back from a break)
  // puts it back to the usual end until they rate too. While a second watch night is still ahead it doesn't apply;
  // after that night, a rating saved (or changed) after it began starts the 24 hours. Admins can switch it off.
  const EARLY_END_AFTER_MS = 24 * 3600e3;
  const rotationIds = () =>
    db
      .prepare('SELECT id FROM users WHERE active = 1 AND away = 0')
      .all()
      .map((u) => u.id);
  /** Whether everyone in the rotation has rated the round's movie, and when the last of their ratings was saved. */
  function ratedByAll(w) {
    const ids = rotationIds();
    if (!w || !w.movie_id || !ids.length) return { all: false, lastMs: null };
    const rows = db
      .prepare(
        `SELECT r.updated_at FROM reviews r JOIN users u ON u.id = r.user_id
         WHERE r.movie_id = ? AND u.active = 1 AND u.away = 0`,
      )
      .all(w.movie_id);
    const lastMs = rows.reduce((max, r) => Math.max(max, Date.parse(r.updated_at) || 0), 0) || null;
    return { all: rows.length === ids.length, lastMs };
  }
  /** Keeps all_rated_at: set when the rotation's last rating comes in, cleared when someone joins who hasn't rated. */
  function trackRatings(w) {
    if (!w || w.status !== 'watching') return w;
    const { all } = ratedByAll(w);
    if (all && !w.all_rated_at) db.prepare('UPDATE weeks SET all_rated_at = ? WHERE id = ?').run(now(), w.id);
    else if (!all && w.all_rated_at) db.prepare('UPDATE weeks SET all_rated_at = NULL WHERE id = ?').run(w.id);
    else return w;
    return getWeek(w.id);
  }
  /** When the round ends early (ms), or null if it doesn't: see above. */
  function earlyEndMs(w) {
    if (!w || w.status !== 'watching' || !w.all_rated_at || notifier.timing().endEarly === false) return null;
    const end = roundEndMs(w);
    const { all, lastMs } = ratedByAll(w);
    if (!end || !all || !lastMs) return null;
    const night2 = w.watch_night2 ? Date.parse(w.watch_night2) : null;
    if (night2 && (Date.now() < night2 || lastMs < night2)) return null; // the second night is ahead, or nobody rated since
    const at = Math.max(Date.parse(w.all_rated_at), lastMs) + EARLY_END_AFTER_MS;
    return at < end ? at : null; // only ever earlier
  }
  /** When the round ends: its usual end, or earlier once everyone has rated (ms; null while the movie isn't ready). */
  const roundEndsAt = (w) => earlyEndMs(w) || roundEndMs(w);

  /** Runs every minute: when the round's time is up, it wraps and the next genre vote opens. */
  function checkRoundEnd() {
    const before = currentWeek();
    if (!before || before.status !== 'watching') return; // a pick still waiting for its file is left for an admin to sort out
    const w = trackRatings(before);
    if (w !== before) broadcastState(); // pages show (or stop showing) the early end
    const end = roundEndMs(w);
    const early = earlyEndMs(w);
    if (early && Date.now() >= early && !(end && Date.now() >= end)) {
      const p = parties.get(w.id);
      if (p && p.playing) return; // never in the middle of a group watching: once they stop
      const m = getMovie(w.movie_id);
      console.log(`Everyone has rated ${m ? m.title : 'the movie'}; ending the round early and starting the next one.`);
    } else {
      if (!end || Date.now() < end) return;
      console.log('The round is over; starting the next one.');
    }
    finishRound(w);
    reconcile();
    broadcastState();
  }

  function finishRound(w) {
    let next;
    db.transaction(() => {
      db.prepare("UPDATE weeks SET status = 'done' WHERE id = ?").run(w.id);
      next = Number(db.prepare("INSERT INTO weeks(status) VALUES ('voting')").run().lastInsertRowid);
    })();
    parties.delete(w.id); // if people keep watching it as last round's movie, they start a fresh room
    cleanupOldMovies();
    pruneViewingData(); // the round before last: its chat, and spots in movies that were just deleted
    {
      const m = getMovie(w.movie_id);
      const st = reviewStats(w.movie_id);
      if (m)
        discord.post('recap', {
          title: `That's a wrap: ${m.year ? `${m.title} (${m.year})` : m.title}`,
          image: publicPoster(m),
          url: PUBLIC_URL,
          text: st.n
            ? `Average score **${st.avg.toFixed(1)} out of 5** from ${st.n} review${st.n === 1 ? '' : 's'}. Late reviews are always welcome.`
            : 'No reviews this time. Late reviews are always welcome.',
        });
    }
    tellVotingOpen(next);
  }

  // ───────────────────────── Watch nights ─────────────────────────
  // When the optional second watch night may go (the routes are in src/routes/rounds.js).

  /** When the second watch night may go: the round's second week, a day clear of the first night, and done before the round ends. */
  function secondNightWindow(w) {
    const end = roundEndMs(w);
    if (!w || !end || !['awaiting', 'watching'].includes(w.status)) return null;
    const from = Math.max(readyMs(w) + 7 * 864e5, Date.now() + 3600e3); // the round's second week
    const to = end - NIGHT_LENGTH_MS;
    if (from >= to) return null;
    const first = w.watch_night ? Date.parse(w.watch_night) : null;
    const suggest = first && first + 7 * 864e5 >= from && first + 7 * 864e5 <= to ? first + 7 * 864e5 : null; // same time the following week
    return { from, to, first, suggest };
  }

  return {
    activeUsersOrdered,
    getWeek,
    reviewStats,
    skippersOf,
    unlockIfPicker,
    unlockPicker,
    voteCounts,
    checkRoundEnd,
    earlyEndMs,
    roundEndsAt,
    trackRatings,
    checkTurnDeadline,
    checkVoteDeadline,
    closeVoting,
    currentWeek,
    deadlineMs,
    endBreaks,
    ensureWatchNight,
    finishRound,
    GENRE_NAMES,
    moviePlayable,
    NIGHT_LENGTH_MS,
    nameOf,
    publicPoster,
    reconcile,
    roundEndMs,
    secondNightWindow,
    tellAdminsToLoad,
    tellSecondNight,
    tellVotingOpen,
    userBrief,
    voteDeadlineMs,
    watchNightIcs,
    watchNights,
  };
}

module.exports = { createRounds };
