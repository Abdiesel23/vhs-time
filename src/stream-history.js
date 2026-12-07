'use strict';
// Streaming history for the admin Streams page, kept in the database so it survives restarts:
//  - data sent per day for the last 30 days, with each day's busiest minute (stream_days)
//  - viewing sessions in the current round: who streamed what, on which device, and how much (stream_sessions)
// The live view (stream-meter.js) stays in memory; this saves what it counted once a minute, and on shut-down.
const crypto = require('crypto');
const { meter, rateOf } = require('./stream-meter');

const DAYS = 30;
const GAP_MS = 15 * 60e3; // a viewer idle this long starts a new session (the live view forgets them at the same point)
const MAX_SESSIONS = 2000; // a safety cap; a round normally has a few dozen
const LIVE_MS = 90e3; // matches "active" on the live view

/**
 * @param {object} o
 * @param {import('better-sqlite3').Database} o.db
 * @param {() => ({ id: number } | undefined)} o.currentWeek the newest round (undefined before the first one)
 * @param {string} o.tz the club's time zone (days start at midnight there)
 */
function createStreamHistory({ db, currentWeek, tz }) {
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayOf = (ms) => dayFmt.format(ms); // YYYY-MM-DD
  let lastFlush = Date.now(),
    lastSent = meter.sentTotal;

  const addDay = db.prepare(`INSERT INTO stream_days (day, bytes, peak_bps, peak_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET bytes = bytes + excluded.bytes,
      peak_at = CASE WHEN excluded.peak_bps > peak_bps THEN excluded.peak_at ELSE peak_at END,
      peak_bps = MAX(peak_bps, excluded.peak_bps)`);
  const openSession = db.prepare(
    'SELECT id, qualities FROM stream_sessions WHERE stream_key = ? AND last_at >= ? ORDER BY id DESC LIMIT 1',
  );
  const newSession = db.prepare(`INSERT INTO stream_sessions
    (stream_key, week_id, movie_id, user_id, username, title, kind, device, qualities, started_at, last_at, bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0)`);
  const addToSession = db.prepare(
    'UPDATE stream_sessions SET bytes = bytes + ?, last_at = ?, qualities = ? WHERE id = ?',
  );

  /** Saves what was sent since the last call: today's total, the busiest minute, and each viewer's session. */
  function flush(at = Date.now()) {
    const sent = meter.sentTotal - lastSent;
    const secs = Math.max(60, (at - lastFlush) / 1000); // at least a minute, also for a save soon after the last one
    lastSent = meter.sentTotal;
    lastFlush = at;
    const w = currentWeek();
    db.transaction(() => {
      // a minute's average, not the meter's few-second rate, so a proxy reading ahead in a burst doesn't count as busy
      if (sent > 0) addDay.run(dayOf(at), sent, Math.round((sent * 8) / secs), new Date(at).toISOString());
      for (const s of meter.streams.values()) {
        const delta = s.bytes - (s.savedBytes || 0);
        if (delta <= 0) continue;
        s.savedBytes = s.bytes;
        if (!s.sessionId) {
          // the same viewer, movie and device (a TV link by its pass), so a session carries on through a restart
          const who = s.kind === 'tv' ? s.key : `${s.userId}:${s.movieId}:${s.device}`;
          s.streamKey = crypto.createHash('sha256').update(who).digest('hex').slice(0, 32);
          // carry on a session that was cut by a restart, if this viewer was streaming in the last 15 minutes
          const open = openSession.get(s.streamKey, new Date(s.since - GAP_MS).toISOString());
          if (open) {
            s.sessionId = open.id;
            s.qualities = new Set(open.qualities ? open.qualities.split(',') : []);
          } else {
            s.sessionId = Number(
              newSession.run(
                s.streamKey,
                w ? w.id : null,
                s.movieId ?? null,
                s.userId ?? null,
                s.username || '',
                s.title || '',
                s.kind || 'browser',
                s.device || '',
                new Date(s.since).toISOString(),
                new Date(s.last).toISOString(),
              ).lastInsertRowid,
            );
            s.qualities = new Set();
          }
        }
        if (s.quality) s.qualities.add(s.quality);
        addToSession.run(delta, new Date(s.last).toISOString(), [...s.qualities].join(','), s.sessionId);
      }
    })();
  }

  /** The hourly clean-up: days older than 30, and sessions from rounds before this one. */
  function prune(at = Date.now()) {
    const oldest = dayOf(at - (DAYS - 1) * 864e5);
    db.prepare('DELETE FROM stream_days WHERE day < ?').run(oldest);
    const w = currentWeek();
    if (w) db.prepare('DELETE FROM stream_sessions WHERE week_id IS NULL OR week_id < ?').run(w.id);
    db.prepare(
      'DELETE FROM stream_sessions WHERE id NOT IN (SELECT id FROM stream_sessions ORDER BY id DESC LIMIT ?)',
    ).run(MAX_SESSIONS);
  }

  /** The last 30 days, oldest first, with today including what hasn't been saved yet. */
  function days(at = Date.now()) {
    const rows = new Map(
      db
        .prepare('SELECT * FROM stream_days WHERE day >= ?')
        .all(dayOf(at - (DAYS - 1) * 864e5))
        .map((r) => [r.day, r]),
    );
    const out = [];
    const seen = new Set();
    // step back an hour at a time rather than a day, so a daylight saving change can't skip or repeat a date
    for (let t = at; out.length < DAYS; t -= 3600e3) {
      const d = dayOf(t);
      if (seen.has(d)) continue;
      seen.add(d);
      const r = rows.get(d);
      out.push({ day: d, bytes: r ? r.bytes : 0, peakBps: r ? r.peak_bps : 0, peakAt: r ? r.peak_at : null });
    }
    out.reverse();
    out[out.length - 1].bytes += meter.sentTotal - lastSent;
    return out;
  }

  /** This round: the current movie's viewers (one row per member, and per TV link), who hasn't streamed it, and the rest. */
  function round(w, at = Date.now()) {
    if (!w) return null;
    const sessions = db.prepare('SELECT * FROM stream_sessions WHERE week_id = ? ORDER BY last_at').all(w.id);
    const live = [...meter.streams.values()].filter((s) => at - s.last < LIVE_MS);
    const movieId = w.status === 'watching' ? w.movie_id : null;
    const rows = new Map();
    for (const s of sessions.filter((x) => x.movie_id === movieId)) {
      const k = `${s.user_id}:${s.kind}`;
      const r = rows.get(k) || {
        userId: s.user_id,
        username: s.username,
        kind: s.kind,
        devices: new Set(),
        seconds: 0,
        bytes: 0,
        lastSeen: s.last_at,
        device: s.device,
      };
      r.devices.add(s.device);
      r.seconds += Math.max(0, (Date.parse(s.last_at) - Date.parse(s.started_at)) / 1000);
      r.bytes += s.bytes;
      if (s.last_at >= r.lastSeen) {
        r.lastSeen = s.last_at;
        r.device = s.device;
      }
      rows.set(k, r);
    }
    // what hasn't been saved yet (up to a minute) is added from the live view, so the page never lags behind
    for (const s of live.filter((x) => x.movieId === movieId)) {
      const k = `${s.userId}:${s.kind}`;
      const r = rows.get(k) || {
        userId: s.userId,
        username: s.username,
        kind: s.kind,
        devices: new Set([s.device]),
        seconds: 0,
        bytes: 0,
        lastSeen: new Date(s.last).toISOString(),
        device: s.device,
      };
      r.bytes += s.bytes - (s.savedBytes || 0);
      r.live = true; // video in the last 90 seconds; the rate can be 0 while the player's buffer is full
      r.liveBps = (r.liveBps || 0) + Math.round(rateOf(s));
      r.device = s.device;
      r.lastSeen = new Date(s.last).toISOString();
      rows.set(k, r);
    }
    const members = [...rows.values()]
      .map((r) => ({ ...r, devices: r.devices.size, seconds: Math.round(r.seconds) }))
      .sort((a, b) => (b.live ? 1 : 0) - (a.live ? 1 : 0) || b.bytes - a.bytes);
    const streamed = new Set(members.map((m) => m.userId));
    const everyone = db.prepare('SELECT id, username, away, away_until FROM users ORDER BY turn_order, id').all();
    const notYet = movieId
      ? everyone
          .filter((u) => !streamed.has(u.id))
          .map((u) => ({ username: u.username, away: !!u.away, awayUntil: u.away ? u.away_until || null : null }))
      : [];
    // anything else streamed this round, e.g. last round's movie from the Library
    const others = new Map();
    for (const s of sessions.filter((x) => x.movie_id !== movieId)) {
      const o = others.get(s.movie_id) || { title: s.title, streams: 0, bytes: 0, live: 0 };
      o.streams += 1;
      o.bytes += s.bytes;
      others.set(s.movie_id, o);
    }
    for (const s of live.filter((x) => x.movieId !== movieId)) {
      const o = others.get(s.movieId) || { title: s.title, streams: 1, bytes: 0, live: 0 };
      o.bytes += s.bytes - (s.savedBytes || 0);
      o.live += 1;
      others.set(s.movieId, o);
    }
    return {
      weekId: w.id,
      status: w.status,
      movieId,
      members,
      notYet,
      others: [...others.values()],
      totals: {
        members: everyone.length,
        streamed: streamed.size,
        watchingNow: new Set(members.filter((m) => m.live).map((m) => m.userId)).size,
        bytes: members.reduce((n, m) => n + m.bytes, 0),
      },
    };
  }

  return { flush, prune, days, round, dayOf };
}

module.exports = { createStreamHistory, DAYS };
