'use strict';
// Files the app creates are group-writable by default (UMASK 002), so Radarr and the app can both manage the media
// folder when they run as the same group (on Unraid: nobody:users, 99:100). Set before anything touches the disk.
{
  const u = String(process.env.UMASK || '002').trim();
  if (/^[0-7]{3,4}$/.test(u)) process.umask(parseInt(u, 8));
}

// The VHS Time server. The routes are in src/routes/, the other modules in src/. This file, in order:
//   1. Modules
//   2. Configuration (from .env)
//   3. Services
//   4. Notifications: who hears about what
//   5. Helpers
//   6. Sessions and access checks
//   7. Web server, visitor addresses and request checks
//   8. Live updates
//   9. Club rounds: voting, picking and watch nights
//  10. Turn timer, reminders and messages
//  11. Page state
//  12. Round actions
//  13. Watch nights
//  14. Library: movies and files (admin)
//  15. Video preparation
//  16. Automatic cleanup
//  17. Subtitles
//  18. Radarr
//  19. Admin status and backup
//  20. Streaming
//  21. Cast to TV
//  22. Routes
//  23. Pages, static files and errors
//  24. Realtime (Socket.IO)
//  25. Start-up and shut-down

// ───────────────────────── Modules ─────────────────────────
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./src/db');
const { GENRES } = require('./src/tmdb');
const { createMovieInfo } = require('./src/movieinfo');
const { createOidc } = require('./src/oidc');
const { createMembers } = require('./src/members');
const { createSettings } = require('./src/settings');
const { createNotifier } = require('./src/notify');
const { createTranscoder } = require('./src/transcode');
const { createDiscord } = require('./src/discord');
const { createPush } = require('./src/push');
const { createSubtitles, osHash, autoPick } = require('./src/subtitles');
const { createRadarr, radarrHealth } = require('./src/radarr');
const { createFetcher } = require('./src/fetcher');
const schedule = require('./src/schedule');

// ───────────────────────── Configuration (from .env) ─────────────────────────
// See src/config.js.
const {
  PORT,
  MEDIA_DIR,
  CLUB_NAME,
  DATA_DIR,
  PUBLIC_URL,
  COOKIE_SECURE,
  SESSION_HOURS,
  INTERVAL_DAYS,
  ADMIN_GROUP,
  CLUB_TZ,
  WATCH_HOUR,
  VIDEO_EXT,
  CONVERT_DIR,
  ENV_MAX_HEIGHT,
  LIBRARY_DIR,
  TRUST_PROXY,
  AUTO_CLEANUP,
  KEEP_ROUNDS,
} = require('./src/config');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ───────────────────────── Services ─────────────────────────
// One object per outside system or job, each in its own file: sign-in, settings, movie search, video
// conversion, email, Discord, OpenSubtitles, phone notifications and Radarr.
const oidc = createOidc({
  issuer: process.env.OIDC_ISSUER || '',
  clientId: process.env.OIDC_CLIENT_ID || '',
  clientSecret: process.env.OIDC_CLIENT_SECRET || '',
  redirectUri: PUBLIC_URL + '/auth/callback',
  scopes: (process.env.OIDC_SCOPES || '').trim(), // empty: chosen from what the provider offers
});
const memberStore = createMembers(db, { adminGroup: ADMIN_GROUP });
const settings = createSettings(db, { dataDir: DATA_DIR });
// Movie search and details: TMDB, or OMDb without a TMDB key. The keys can be in .env or in Settings > Movie info.
const movieInfo = createMovieInfo({
  settings,
  getRadarr: () => radarr,
  tmdbBase: process.env.TMDB_BASE_URL || undefined,
  omdbBase: process.env.OMDB_BASE_URL || undefined,
});
const transcoder = createTranscoder({
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe',
  outDir: CONVERT_DIR,
  hwaccel: process.env.FFMPEG_HWACCEL || 'none', // none, nvenc (NVIDIA), qsv (Intel Quick Sync) or vaapi (AMD)
  vaDevice: process.env.VAAPI_DEVICE || '/dev/dri/renderD128',
  cpuThreads: Number(process.env.FFMPEG_CPU_THREADS) || 6,
  limits: () => videoLimits(),
});
function videoLimits() {
  const v = settings.get('video', {}) || {};
  const maxMbps = v.maxMbps === undefined ? 6 : Number(v.maxMbps);
  const maxHeight = v.maxHeight === undefined ? ENV_MAX_HEIGHT : Number(v.maxHeight);
  return { maxMbps, maxKbps: Math.round(maxMbps * 1000), maxHeight, ladder: v.ladder !== false };
}
const notifier = createNotifier({ settings, publicUrl: PUBLIC_URL });
const discord = createDiscord({ settings, clubName: CLUB_NAME });
const subtitles = createSubtitles({ settings }); // OpenSubtitles (see subtitles.js)
// Phone and browser notifications (Web Push). Keys are made on first start and kept in the data folder.
const push = createPush({ db, dataDir: DATA_DIR, subject: PUBLIC_URL });
const radarr = createRadarr({ settings });
const libraryMounted = () => {
  try {
    return fs.statSync(LIBRARY_DIR).isDirectory() && fs.readdirSync(LIBRARY_DIR).length > 0;
  } catch {
    return false;
  }
};
if (!movieInfo.enabled())
  console.warn(
    'No movie search yet: add a TMDB or OMDb key (or switch on Radarr) in Settings > Movie info, or set TMDB_API_KEY in .env (see README).',
  );

// ───────────────────────── Notifications: who hears about what ─────────────────────────
// Phone notifications and the per-event switches admins set in Settings > Notifications.
const pushTo = (userIds, msg) => {
  push.send(userIds, msg).catch((e) => console.warn(`Notifications failed: ${e.message}`));
};
/** Everyone who isn't on a break (only those with notifications on actually get one). */
const pushMembers = () =>
  db
    .prepare('SELECT id FROM users WHERE away = 0')
    .all()
    .map((r) => r.id);
const pushAdmins = () =>
  db
    .prepare('SELECT id FROM users WHERE is_admin = 1')
    .all()
    .map((r) => r.id);
// Which events send an email and which send a notification (admin Settings > Notifications). Everything is on unless
// switched off. Members' own choices still apply on top: email only to those with reminders on, push only to
// devices that turned it on. Admin messages (Email/Notify members) and test sends ignore this.
const NOTIFY_EVENTS = {
  voting: { label: 'Genre voting opens', who: 'Members' },
  turn: { label: "It's their turn to pick", who: 'The picker' },
  reminder: { label: 'Reminder before their pick time runs out', who: 'The picker' },
  skipped: { label: 'Their turn was skipped (time ran out)', who: 'The picker' },
  ready: { label: 'The movie is ready to watch', who: 'Members' },
  picked: { label: 'A movie was picked', who: 'Admins' },
  radarr: { label: 'Radarr needs attention', who: 'Admins' },
};
function notifyOn(event, channel) {
  const all = settings.get('notifyEvents', {}) || {};
  return !(all[event] && all[event][channel] === false);
}
const notifyEventsView = () => ({
  events: NOTIFY_EVENTS,
  on: Object.fromEntries(
    Object.keys(NOTIFY_EVENTS).map((k) => [k, { email: notifyOn(k, 'email'), push: notifyOn(k, 'push') }]),
  ),
});

// ───────────────────────── Helpers (paths, movie views) ─────────────────────────
// Paths in the media folder, subtitle files next to a video, and the movie data pages get.
const { HttpError, err, now, sha, parseCookies, fromOurSite } = require('./src/web');

function mediaPath(rel) {
  if (!rel) return null;
  const abs = path.resolve(MEDIA_DIR, rel);
  if (abs !== MEDIA_DIR && !abs.startsWith(MEDIA_DIR + path.sep)) return null;
  return abs;
}
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

const convertedPath = (name) => (name ? path.join(CONVERT_DIR, path.basename(name)) : null);

/**
 * Subtitle files that sit next to a video and share its name, in the usual naming styles:
 * Movie.srt, Movie.en.srt, Movie.eng.srt, Movie.English.srt, Movie.en.sdh.srt, Movie.en.forced.srt (and .vtt).
 * Best first: plain or English full subtitles, then other full subtitles, then forced-only ones.
 */
function sideSubs(abs) {
  const dir = path.dirname(abs),
    base = path.basename(abs, path.extname(abs)).toLowerCase();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const ext = path.extname(n).toLowerCase();
    if (ext !== '.srt' && ext !== '.vtt') continue;
    const stem = n.slice(0, n.length - ext.length).toLowerCase();
    if (stem !== base && !stem.startsWith(base + '.')) continue;
    const tags = stem.slice(base.length).split('.').filter(Boolean);
    const english = !tags.length || tags.some((t) => /^(en|eng|english)$/.test(t));
    const forced = tags.includes('forced');
    out.push({
      file: path.join(dir, n),
      rank: (forced ? 20 : 0) + (english ? 0 : 10) + (tags.length ? 1 : 0) + (ext === '.vtt' ? 0 : 0.5),
    });
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.file);
}

function findSubs(m) {
  const abs = mediaPath(m.file);
  if (!abs) return null;
  const side = sideSubs(abs)[0]; // a subtitle file next to the movie wins over subtitles inside it
  if (side && isFile(side)) return side;
  const own = convertedPath(m.subs_file); // subtitles pulled out of the video file itself
  return own && isFile(own) ? own : null;
}

// Posters go through the app (posters.js), so members' browsers never load them from the movie databases.
const { createPosterCache } = require('./src/posters');
const posters = createPosterCache({ dir: path.join(DATA_DIR, 'posters') });
const posterUrl = (m) => {
  if (!m.poster) return null;
  return /^https?:\/\//i.test(m.poster) ? posters.local(m.poster) : `/poster/${m.id}`;
};
/** 'ready' also covers files attached before automatic preparation existed. */
const prepView = (m) => ({
  status: !m.file ? 'none' : m.prep_status || 'ready',
  progress: Math.round((m.prep_progress || 0) * 100),
  error: m.prep_error || '',
  note: m.prep_note || '',
});
const movieView = (m) =>
  m && {
    id: m.id,
    title: m.title,
    year: m.year,
    tmdbId: m.tmdb_id,
    runtime: m.runtime || null,
    description: m.description,
    posterUrl: posterUrl(m),
    hasFile: !!m.file,
    hasSubs: !!findSubs(m),
    prep: prepView(m),
    hls: hlsView(m),
  };
/** Adaptive streaming, when the quality levels were made: the player picks between them (Auto) or the viewer does. */
function hlsView(m) {
  if (!m.hls_dir || (m.prep_status || 'ready') !== 'ready') return null;
  let levels = [];
  try {
    levels = JSON.parse(m.hls_levels || '[]');
  } catch {
    /* none */
  }
  if (!levels.length || !isFile(path.join(CONVERT_DIR, m.hls_dir, 'master.m3u8'))) return null;
  return { url: `/hls/${m.id}/master.m3u8`, levels: levels.map((l) => l.label) };
}

const ok = (res) => {
  reconcile();
  broadcastState();
  res.json({ ok: true });
};

const getMovie = (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(Number(id));

const isReady = (m) => !!m.file && (m.prep_status || 'ready') === 'ready';

const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));

// ───────────────────────── Sessions and access checks ─────────────────────────
// Signed-in sessions, and the two checks every route uses: auth (signed in) and adminOnly.
const stmtUserByToken = db.prepare(
  'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
);
const userFromToken = (token) => (token ? stmtUserByToken.get(sha(token), Date.now()) : undefined);

const SESSION_COOKIE = 'vhs_session';
// Sessions signed in before 1.2 used the cookie name "mc_session"; it's accepted until those sessions expire.
const sessionToken = (cookieHeader) => {
  const c = parseCookies(cookieHeader);
  return c[SESSION_COOKIE] || c.mc_session;
};

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, expires_at) VALUES (?,?,?)').run(
    sha(token),
    userId,
    Date.now() + SESSION_HOURS * 3600e3,
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    maxAge: SESSION_HOURS * 3600e3,
    path: '/',
  });
}
const purgeSessions = () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
purgeSessions();
setInterval(purgeSessions, 3600_000).unref();

function auth(req, res, next) {
  const token = sessionToken(req.headers.cookie);
  const u = userFromToken(token);
  if (!u) return err(res, 401, 'Not signed in');
  req.user = u;
  req.token = token;
  next();
}
function adminOnly(req, res, next) {
  if (!req.user.is_admin) return err(res, 403, 'Admins only');
  next();
}

// ───────────────────────── Web server and request checks ─────────────────────────
const app = express();
if (TRUST_PROXY) app.set('trust proxy', TRUST_PROXY);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, {
  allowRequest: (req, cb) => cb(null, fromOurSite(req.headers.origin, req.headers.host)),
});

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    // the club's pages never use these, so a page can't even ask for them
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), usb=(), serial=(), bluetooth=(), payment=(), midi=(), ' +
      'magnetometer=(), gyroscope=(), accelerometer=(), display-capture=(), browsing-topics=(), interest-cohort=()',
    'Content-Security-Policy':
      // blob: lets the adaptive player (hls.js) hand the video to the browser; without it nothing plays
      // img-src: posters come through the app too, so nothing outside is loaded
      "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; worker-src 'self' blob:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self' https://www.gstatic.com; connect-src 'self' ws: wss:", // gstatic: Google's Cast button
  });
  next();
});
const jsonSmall = express.json({ limit: '100kb' }),
  jsonSubs = express.json({ limit: '8mb' }); // subtitle uploads are bigger
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || fromOurSite(req.get('origin'), req.get('host'))) return next();
  console.warn(`Blocked a ${req.method} ${req.path} sent from another site (${req.get('origin')})`);
  err(res, 403, 'This request came from another website, so it was blocked');
});
app.use((req, res, next) =>
  (/^\/api\/movies\/\d+\/subs\/upload$/.test(req.path) ? jsonSubs : jsonSmall)(req, res, next),
);

// ───────────────────────── Live updates ─────────────────────────
// Who is online, group-watch clocks, and telling every open page that something changed.
const presence = new Map(); // userId -> Set(socketId)
const parties = new Map(); // weekId -> { playing, position, ts }
const broadcastState = () => io.emit('state:changed');
const broadcastPresence = () => io.emit('presence', [...presence.keys()]);

function partyNow(weekId) {
  const p = parties.get(weekId);
  if (!p) return null;
  return { playing: p.playing, position: p.position + (p.playing ? (Date.now() - p.ts) / 1000 : 0) };
}
function systemChat(weekId, body) {
  const info = db
    .prepare("INSERT INTO chat(week_id, user_id, kind, body) VALUES (?, NULL, 'system', ?)")
    .run(weekId, body);
  io.to('party:' + weekId).emit('chat:message', {
    id: info.lastInsertRowid,
    kind: 'system',
    body,
    username: null,
    created_at: now(),
  });
}

// ───────────────────────── Club rounds: voting, picking and watch nights ─────────────────────────
// The rules of a round: who picks, when voting closes, watch nights, and moving a round along (reconcile).
const currentWeek = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const activeUsersOrdered = () =>
  db.prepare('SELECT id, username FROM users WHERE active = 1 AND away = 0 ORDER BY turn_order, id').all();
const GENRE_NAMES = GENRES.map((g) => g.name);
const userBrief = (id) => db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) || null;
const nameOf = (id) => (userBrief(id) || { username: 'Someone' }).username;

/** First active member (by rotation order) who hasn't skipped this round. */
function computePicker(weekId) {
  const skipped = new Set(
    db
      .prepare('SELECT user_id FROM week_skips WHERE week_id = ?')
      .all(weekId)
      .map((r) => r.user_id),
  );
  const u = activeUsersOrdered().find((x) => !skipped.has(x.id));
  return u ? u.id : null;
}

function closeVoting(week) {
  const votes = db.prepare('SELECT genre, COUNT(*) n FROM genre_votes WHERE week_id = ? GROUP BY genre').all(week.id);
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
  ensureWatchNight(db.prepare('SELECT * FROM weeks WHERE id = ?').get(w.id));
  tellMovieReady(w.id);
}

/** A round lasts INTERVAL_DAYS from the moment its movie is picked; then the next round starts by itself. */
const roundEndMs = (w) => (w && w.picked_at ? Date.parse(w.picked_at) + INTERVAL_DAYS * 864e5 : null);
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
  const m = db.prepare('SELECT title, year FROM movies WHERE id = ?').get(w.movie_id) || {};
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
  const w = db.prepare('SELECT * FROM weeks WHERE id = ?').get(weekId);
  const m = w && db.prepare('SELECT title, year, poster, runtime FROM movies WHERE id = ?').get(w.movie_id);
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
  for (const u of db
    .prepare("SELECT username, contact_email FROM users WHERE notify_email = 1 AND away = 0 AND contact_email != ''")
    .all()) {
    notifier
      .sendEmail(u.contact_email, { subject, text, attachments })
      .catch((e) => console.warn(`Could not email ${u.username} that the movie is ready: ${e.message}`));
  }
}

/** The picker added (or moved) the second watch night after the movie was already out: a Discord post (no email). */
function tellSecondNight(w) {
  const m = db.prepare('SELECT title, year FROM movies WHERE id = ?').get(w.movie_id);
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
  const m = db.prepare('SELECT title, year, poster, runtime FROM movies WHERE id = ?').get(movieId);
  const picker = db.prepare('SELECT username FROM users WHERE id = ?').get(pickerId);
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
  for (const a of db
    .prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != '' ORDER BY away")
    .all()) {
    notifier
      .sendEmail(a.contact_email, { subject, text, kind: 'admin' })
      .catch((e) => console.warn(`Could not email ${a.username} about the pick: ${e.message}`));
  }
}

/** A new round opened: everyone with email reminders on is invited to vote on the genre. */
const fmtRuntime = (min) => (min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`);
const publicPoster = (m) => (m && m.poster && /^https:\/\//i.test(m.poster) ? m.poster : null); // Discord can't see posters behind the sign-in gate

function tellVotingOpen(weekId) {
  const voteHours = notifier.timing().voteHours;
  discord.post('voting', {
    title: 'Genre voting is open',
    text: `A new round has started. Vote on the genre for the next movie.${voteHours > 0 ? ` Voting closes in ${voteHours} hours.` : ''}\n${PUBLIC_URL}`,
    url: PUBLIC_URL,
    ping: true,
  });
  if (notifyOn('voting', 'push'))
    pushTo(pushMembers(), {
      title: 'Genre voting is open',
      body: `A new round has started. Vote on the genre for the next movie.${voteHours > 0 ? ` Voting closes in ${voteHours} hours.` : ''}`,
      url: '/',
      tag: `vote-${weekId}`,
    });
  if (!notifier.emailReady() || !notifyOn('voting', 'email')) return;
  const subject = `${CLUB_NAME}: genre voting is open`;
  for (const u of db
    .prepare("SELECT username, contact_email FROM users WHERE notify_email = 1 AND away = 0 AND contact_email != ''")
    .all()) {
    const text = `Hi ${u.username}, a new round has started. Vote on the genre for the next movie: ${PUBLIC_URL}\n\n${voteHours > 0 ? `Voting closes in ${voteHours} hours, or sooner once everyone in the pick rotation has voted.` : 'Voting closes once everyone in the pick rotation has voted.'} The winning genre is locked in and the next person in line picks a movie.`;
    notifier
      .sendEmail(u.contact_email, { subject, text })
      .catch((e) => console.warn(`Could not email ${u.username} that voting is open: ${e.message}`));
  }
}

function tell(userId, kind, w, left) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || u.away) return;
  if (u.notify_email && notifyOn(kind, 'email')) notifier.notifyUser(u, turnMessage(kind, u, w, left)).catch(() => {}); // fire and forget; failures are logged inside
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
    db.prepare('UPDATE weeks SET picker_locked = 0 WHERE id = ?').run(w.id);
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
setInterval(() => {
  try {
    endBreaks();
  } catch (e) {
    console.error('Break check error:', e.message);
  }
  try {
    checkRoundEnd();
  } catch (e) {
    console.error('Round timer error:', e.message);
  }
  try {
    checkVoteDeadline();
  } catch (e) {
    console.error('Vote timer error:', e.message);
  }
  try {
    checkTurnDeadline();
  } catch (e) {
    console.error('Turn timer error:', e.message);
  }
}, 60_000).unref();
// Radarr downloads are checked every 15 seconds (searching movies only do real work every few hours; see fetcher.js)
setInterval(() => {
  fetcher.tick().catch((e) => console.error('Radarr check error:', e.message));
}, 15_000).unref();

// ───────────────────────── Page state ─────────────────────────
// What each member's page shows (GET /api/state), worked out fresh for every request.
/** Last round's movie, while its file is still kept: anyone can still watch it (with its own room and chat). */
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
  if (!m || !m.file || !isFile(mediaPath(m.file) || '')) return null;
  // with the default cleanup it leaves when the current round ends; until a movie is picked that date isn't known yet
  const endsWithRound = AUTO_CLEANUP && KEEP_ROUNDS <= 2;
  const until = endsWithRound && cur.status !== 'done' ? roundEndMs(cur) : null;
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
    week: null,
  };
  const w = currentWeek();
  if (!w) return out;

  const week = {
    id: w.id,
    status: w.status,
    genre: w.genre,
    picker: w.picker_id ? userBrief(w.picker_id) : null,
    startedAt: w.created_at,
    dueAt: roundEndMs(w) ? new Date(roundEndMs(w)).toISOString() : null,
  };

  if (w.status === 'voting') {
    const votes = db.prepare('SELECT genre, COUNT(*) n FROM genre_votes WHERE week_id = ? GROUP BY genre').all(w.id);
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
    const skipped = new Set(
      db
        .prepare('SELECT user_id FROM week_skips WHERE week_id = ?')
        .all(w.id)
        .map((r) => r.user_id),
    );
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
    const m = db.prepare('SELECT * FROM movies WHERE id = ?').get(w.movie_id);
    if (m) {
      week.movie = movieView(m);
      if (w.status === 'awaiting') {
        const f = fetcher.view(m.id);
        if (f) week.movie.fetch = user.is_admin ? f : { status: f.status, progress: f.progress, active: f.active };
        week.radarrOn = radarr.enabled();
        if (user.is_admin && radarr.enabled() && radarrProblems.list.length) week.radarrProblems = radarrProblems.list;
      }
      if (w.status === 'watching') {
        week.myReview =
          db.prepare('SELECT rating, body FROM reviews WHERE movie_id = ? AND user_id = ?').get(m.id, user.id) || null;
        const st = db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(m.id);
        week.stats = week.myReview ? st : { n: st.n, avg: null }; // the score stays hidden until this member has rated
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

app.get('/api/state', auth, (req, res) => res.json(buildState(req.user)));

// ───────────────────────── Ending a round ─────────────────────────
// The round ends by itself once its time is up; admins can also finish it (src/routes/rounds.js).

/** Runs every minute: when the round's time is up, it wraps and the next genre vote opens. */
function checkRoundEnd() {
  const w = currentWeek();
  if (!w || w.status !== 'watching') return; // a pick still waiting for its file is left for an admin to sort out
  const end = roundEndMs(w);
  if (!end || Date.now() < end) return;
  console.log('The round is over; starting the next one.');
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
    const st = db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(w.movie_id);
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
  const from = Math.max(Date.parse(w.picked_at) + 7 * 864e5, Date.now() + 3600e3);
  const to = end - NIGHT_LENGTH_MS;
  if (from >= to) return null;
  const first = w.watch_night ? Date.parse(w.watch_night) : null;
  const suggest = first && first + 7 * 864e5 >= from && first + 7 * 864e5 <= to ? first + 7 * 864e5 : null; // same time the following week
  return { from, to, first, suggest };
}

// ───────────────────────── Attaching video files ─────────────────────────
// A file in the media folder becomes a movie's video, by an admin's choice or from Radarr.

function validFile(file, selfId) {
  const rel = String(file || '')
    .trim()
    .replace(/\\/g, '/');
  const abs = mediaPath(rel);
  if (!rel || !abs || !isFile(abs) || !VIDEO_EXT.has(path.extname(rel).toLowerCase())) {
    throw new HttpError(400, 'Choose a video file from the media folder');
  }
  const dup = db.prepare('SELECT title FROM movies WHERE file = ? AND id IS NOT ?').get(rel, selfId);
  if (dup) throw new HttpError(400, `That file is already attached to "${dup.title}"`);
  return rel;
}

/** Attach or change a movie's video file, then get it ready to play. */
function attachFile(m, file, { fetched = false } = {}) {
  const rel = validFile(file, m.id);
  db.prepare('UPDATE movies SET file = ?, fetched = ? WHERE id = ?').run(rel, fetched ? 1 : 0, m.id);
  prepareMovie(getMovie(m.id));
}

// ───────────────────────── Video preparation ─────────────────────────
// Converting files a browser can't play (see transcode.js), and what happens once one is ready.
/** Once a movie is playable: if the club is waiting on it, the watch room opens. */
function afterReady(movieId) {
  const w = currentWeek();
  if (w && w.status === 'awaiting' && w.movie_id === movieId) startWatching(w);
  broadcastState();
  cleanupOldMovies(); // the new pick is in place, so the round before the last can go
}

let lastPush = 0;
let pushTimer = null;
/** At most one update every 1.5 s, but the latest one always goes out (so a progress bar never sticks on an old number). */
function pushStateSoon() {
  if (pushTimer) return;
  pushTimer = setTimeout(
    () => {
      pushTimer = null;
      lastPush = Date.now();
      broadcastState();
    },
    Math.max(0, 1500 - (Date.now() - lastPush)),
  );
  if (pushTimer.unref) pushTimer.unref();
}
/**
 * Checks the file and, if a browser could not play it as is, converts it in the background.
 * The movie only counts as loaded (and the watch room only opens) once it is playable.
 */
function prepareMovie(m) {
  const abs = mediaPath(m.file);
  const fingerprint = subtitles.autoOn() ? osHash(abs) : null; // for automatic subtitles: the original may be deleted once converted
  const old = { play: m.play_file, subs: m.subs_file, hls: m.hls_dir };
  db.prepare(
    "UPDATE movies SET prep_status = 'preparing', prep_progress = 0, prep_error = '', prep_note = 'Checking the file...', play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL WHERE id = ?",
  ).run(m.id);
  transcoder.remove(old.play);
  transcoder.remove(old.subs);
  transcoder.remove(old.hls);
  transcoder.submit(m.id, abs, path.extname(abs), {
    onPlan: (p) => {
      db.prepare('UPDATE movies SET prep_note = ? WHERE id = ?').run(
        p.action === 'direct' ? 'Checking the file...' : 'Converting file for stream',
        m.id,
      );
      broadcastState();
    },
    onProgress: (f) => {
      db.prepare('UPDATE movies SET prep_progress = ? WHERE id = ?').run(f, m.id);
      pushStateSoon();
    },
    onStage: (stage) => {
      if (stage === 'ladder') {
        db.prepare("UPDATE movies SET prep_note = 'Converting file for stream' WHERE id = ?").run(m.id);
        pushStateSoon();
      }
    },
    onDone: ({ action, shrink, file, subs, hls }) => {
      const note = shrink
        ? 'Made smaller for streaming'
        : {
            direct: 'Plays as is',
            remux: 'Repackaged for the browser',
            audio: 'Sound converted to stereo',
            video: 'Converted for the browser',
          }[action];
      db.prepare(
        "UPDATE movies SET prep_status = 'ready', prep_progress = 1, prep_error = '', prep_note = ?, play_file = ?, subs_file = ?, hls_dir = ?, hls_levels = ? WHERE id = ?",
      ).run(note, file, subs, hls ? hls.dir : null, hls ? JSON.stringify(hls.levels) : null, m.id);
      autoSubs(m.id, fingerprint); // takes a moment; the round doesn't wait for it
      if (file) keepOnlyConverted(getMovie(m.id));
      afterReady(m.id);
    },
    onFail: (message) => {
      db.prepare("UPDATE movies SET prep_status = 'failed', prep_error = ? WHERE id = ?").run(
        String(message).slice(0, 300),
        m.id,
      );
      broadcastState();
    },
  });
}

/**
 * For files the app got itself (Radarr download or library copy) with "delete the original" on: once converted, the
 * converted file takes the original's place in the media folder (same name, .mp4), so only one copy takes up space.
 * Files an admin added by hand are never touched.
 */
function keepOnlyConverted(m) {
  if (!m || !m.fetched || !m.play_file || !radarr.config().deleteOriginal) return;
  const orig = mediaPath(m.file),
    conv = convertedPath(m.play_file);
  if (!orig || !conv || !isFile(conv)) return;
  const target = path.join(path.dirname(orig), path.basename(orig, path.extname(orig)) + path.extname(conv));
  const tmp = target + '.part';
  try {
    try {
      fs.renameSync(conv, tmp);
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.copyFileSync(conv, tmp);
      fs.unlinkSync(conv); // the converted folder is on another drive
    }
    if (isFile(orig)) fs.unlinkSync(orig);
    fs.renameSync(tmp, target);
  } catch (e) {
    console.warn(`Could not swap in the converted file for "${m.title}": ${e.message}. Keeping both.`);
    try {
      if (isFile(tmp) && !isFile(conv)) fs.renameSync(tmp, conv);
    } catch {
      /* leave it */
    }
    return;
  }
  const rel = path.relative(MEDIA_DIR, target).split(path.sep).join('/');
  db.prepare('UPDATE movies SET file = ?, play_file = NULL WHERE id = ?').run(rel, m.id);
  console.log(`Kept only the converted file for "${m.title}" (${rel}).`);
}

// ───────────────────────── Automatic cleanup ─────────────────────────
// Only the current and the previous round's movie keep their files.
const cleanupWarned = new Set();
const cleanupStatus = { last: null }; // { at, removed } of the last cleanup, for the status card

/**
 * Deletes the video files of older picks (the original in the media folder, any subtitles beside it, and the converted copy).
 * It only ever touches files that were attached to a club movie, never anything else in the media folder.
 * The movie stays in History with its reviews; only the file link is cleared.
 */
function cleanupOldMovies() {
  const removed = [];
  if (!AUTO_CLEANUP) return removed;
  try {
    // the current round and the one before it (by default): a new round that has no pick yet still counts as one,
    // so last round's movie stays until this round ends, and the one before that goes as soon as this round starts
    const keep = new Set(
      db
        .prepare('SELECT movie_id FROM weeks ORDER BY id DESC LIMIT ?')
        .all(KEEP_ROUNDS)
        .map((r) => r.movie_id)
        .filter(Boolean),
    );
    for (const m of db.prepare('SELECT * FROM movies WHERE file IS NOT NULL AND used = 1').all()) {
      if (keep.has(m.id)) continue;
      const abs = mediaPath(m.file);
      transcoder.cancel(m.id);
      if (abs && isFile(abs)) {
        try {
          fs.unlinkSync(abs);
        } catch (e) {
          if (!cleanupWarned.has(m.id)) {
            cleanupWarned.add(m.id);
            console.warn(
              `Could not delete the old file for "${m.title}" (${e.code || e.message}). The media folder needs to be writable by the app.`,
            );
          }
          continue; // leave everything as it was; it is retried later
        }
      }
      if (abs) {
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
      }
      transcoder.remove(m.play_file);
      transcoder.remove(m.subs_file);
      transcoder.remove(m.hls_dir);
      db.prepare(
        "UPDATE movies SET file = NULL, play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL, prep_status = NULL, prep_progress = 0, prep_error = '', prep_note = '' WHERE id = ?",
      ).run(m.id);
      removed.push(m.title);
    }
    // converted files nothing refers to any more (left over from a failed or replaced job)
    const used = new Set();
    for (const r of db.prepare('SELECT play_file, subs_file, hls_dir FROM movies').all()) {
      for (const k of ['play_file', 'subs_file', 'hls_dir']) if (r[k]) used.add(r[k]);
    }
    let names = [];
    try {
      names = fs.readdirSync(CONVERT_DIR);
    } catch {
      /* no folder yet */
    }
    for (const f of names) {
      if (used.has(f)) continue;
      try {
        if (Date.now() - fs.statSync(path.join(CONVERT_DIR, f)).mtimeMs > 24 * 3600e3)
          fs.rmSync(path.join(CONVERT_DIR, f), { recursive: true, force: true });
      } catch {
        /* tried again on the next cleanup */
      }
    }
  } catch (e) {
    console.error('Cleanup of old movies failed:', e.message);
  }
  cleanupStatus.last = { at: new Date().toISOString(), removed };
  if (removed.length) {
    console.log(`Removed the files of older movies: ${removed.join(', ')}`);
    broadcastState();
  }
  return removed;
}

// ───────────────────────── Subtitles ─────────────────────────
// Subtitles: finding the file next to a movie, saving new ones, and fetching one automatically after preparation.
/** Where a movie's subtitles come from: a file next to the video ('file'), the video itself ('embedded'), or none. */
function subsInfo(m) {
  const abs = mediaPath(m.file);
  const side = abs ? sideSubs(abs).filter(isFile) : [];
  const own = convertedPath(m.subs_file);
  const embedded = !!(own && isFile(own));
  const auto = settings.get(`subs.auto.${m.id}`, null);
  return {
    has: !!(side.length || embedded),
    source: side.length ? 'file' : embedded ? 'embedded' : null,
    name: side[0] ? path.basename(side[0]) : null,
    note: side.length ? m.subs_note || '' : '',
    auto: !side.length && !embedded && auto && auto.result !== 'added' ? auto.text : '',
  };
}
/** Saves subtitles next to the video (replacing any that are there) as "<video name>.<language>.srt|.vtt". */
function saveSubs(m, buf, { ext = '.srt', lang = 'en', note = '' }) {
  const abs = mediaPath(m.file);
  const dir = path.dirname(abs),
    base = path.basename(abs, path.extname(abs));
  fs.mkdirSync(dir, { recursive: true }); // the original video may have been deleted after conversion, folder and all
  for (const f of sideSubs(abs)) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* gone */
    }
  }
  const out = path.join(dir, `${base}.${lang}${ext}`);
  fs.writeFileSync(out, buf);
  db.prepare('UPDATE movies SET subs_note = ? WHERE id = ?').run(String(note).slice(0, 300), m.id);
  broadcastState();
  return out;
}
/**
 * After a movie is prepared: if it has no subtitles, fetch the closest English match from OpenSubtitles, but only a
 * safe one (see autoPick in subtitles.js). Nothing found or nothing close enough: it's skipped and the Library says so.
 */
async function autoSubs(id, hash) {
  let m0 = null;
  const record = (result, text) =>
    settings.set(`subs.auto.${id}`, { at: now(), result, text: String(text).slice(0, 200) });
  try {
    m0 = getMovie(id);
    if (!m0 || !subtitles.autoOn() || !(m0.tmdb_id || m0.imdb_id) || !m0.file || findSubs(m0)) return;
    const fileName = path.basename(m0.file);
    const pick = autoPick(
      await subtitles.search({ tmdbId: m0.tmdb_id, imdbId: m0.imdb_id, lang: 'en', hash, fileName }),
      fileName,
    );
    if (!pick) {
      record('none', 'No close enough English match was found automatically');
      console.log(`Automatic subtitles for ${m0.title}: no close enough match, skipped`);
      return;
    }
    const d = await subtitles.download(pick.fileId);
    const m = getMovie(id);
    if (!m || !m.file || findSubs(m)) return; // someone added subtitles in the meantime
    if (!d.buf.toString('latin1').includes('-->')) throw new Error("the download wasn't a subtitle file");
    saveSubs(m, d.buf, { ext: '.srt', lang: 'en', note: `OpenSubtitles (automatic): ${pick.release}` });
    record('added', pick.reason);
    console.log(`Automatic subtitles for ${m.title}: added ${pick.release} (${pick.reason})`);
  } catch (e) {
    try {
      record('error', `Couldn't fetch subtitles automatically: ${e.message}`);
    } catch {
      /* the note is only for the Library */
    }
    console.warn(`Automatic subtitles for ${m0 ? m0.title : `movie ${id}`} failed: ${e.message}`);
  }
}

// ───────────────────────── Radarr ─────────────────────────
// Fetching picked movies (see fetcher.js), and the 5-minute health check that tells admins about problems.
const fetcher = createFetcher({
  db,
  radarr,
  mediaDir: MEDIA_DIR,
  libraryDir: LIBRARY_DIR,
  getMovie,
  attach: (movieId, rel) => attachFile(getMovie(movieId), rel, { fetched: true }),
  onChange: pushStateSoon,
  notifyAdmins: (subject, text) => {
    discord.post('picked', { title: subject, text, url: PUBLIC_URL });
    if (notifyOn('radarr', 'push'))
      pushTo(pushAdmins(), { title: subject, body: String(text).split('\n')[0].slice(0, 200), url: '/' });
    if (!notifier.emailReady() || !notifyOn('radarr', 'email')) return;
    for (const a of db
      .prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != ''")
      .all()) {
      notifier
        .sendEmail(a.contact_email, {
          subject: `${CLUB_NAME}: ${subject}`,
          text: `${text}\n\n${PUBLIC_URL}`,
          kind: 'admin',
        })
        .catch((e) => console.warn(`Could not email ${a.username}: ${e.message}`));
    }
  },
});

const radarrProblems = { at: null, list: [] }; // updated in place by checkRadarrHealth
const alerted = new Map(); // problem text -> when the admins were last told
const mediaWritable = () => {
  try {
    fs.accessSync(MEDIA_DIR, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
};
async function checkRadarrHealth() {
  if (!radarr.enabled()) return Object.assign(radarrProblems, { at: null, list: [] });
  const list = await radarrHealth(radarr, { libraryMounted: libraryMounted(), mediaWritable: mediaWritable() });
  const before = new Set(radarrProblems.list.map((p) => p.text));
  Object.assign(radarrProblems, { at: new Date().toISOString(), list });
  const fresh = list.filter(
    (p) => p.level === 'error' && !before.has(p.text) && Date.now() - (alerted.get(p.text) || 0) > 12 * 3600e3,
  );
  if (fresh.length) {
    for (const p of fresh) {
      alerted.set(p.text, Date.now());
      console.warn(`Radarr problem: ${p.text}`);
    }
    const text = `VHS Time found a problem that will stop movies from being downloaded:\n\n${fresh.map((p) => `• ${p.text}`).join('\n')}\n\nDetails are in Settings > Radarr. Until it's fixed you can still attach files by hand.`;
    discord.post('picked', { title: 'Radarr needs attention', text, url: PUBLIC_URL });
    if (notifyOn('radarr', 'push'))
      pushTo(pushAdmins(), {
        title: 'Radarr needs attention',
        body: fresh
          .map((p) => p.text)
          .join(' · ')
          .slice(0, 200),
        url: '/#/settings',
        tag: 'radarr',
      });
    if (notifier.emailReady() && notifyOn('radarr', 'email')) {
      for (const a of db
        .prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != ''")
        .all()) {
        notifier
          .sendEmail(a.contact_email, {
            subject: `${CLUB_NAME}: Radarr needs attention`,
            text: `${text}\n\n${PUBLIC_URL}`,
            kind: 'admin',
          })
          .catch((e) => console.warn(`Could not email ${a.username}: ${e.message}`));
      }
    }
  }
  if (list.length !== before.size || fresh.length) pushStateSoon();
  return radarrProblems;
}
setInterval(() => {
  checkRadarrHealth().catch((e) => console.error('Radarr health check error:', e.message));
}, 5 * 60e3).unref();

// ───────────────────────── Tool checks (ffmpeg and the GPU) ─────────────────────────
// Checked once at start-up, for the status card.
const toolCheck = { ffmpeg: null, gpu: null }; // filled in once at startup
function checkTools() {
  const { toolEnv } = require('./src/tool-env');
  const execFile = (bin, args, opts, cb) =>
    require('child_process').execFile(bin, args, { ...opts, env: toolEnv() }, cb); // no secrets for ffmpeg
  execFile(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-version'], { timeout: 15_000 }, (err, out) => {
    toolCheck.ffmpeg = err
      ? { ok: false, message: 'ffmpeg was not found, so files are played as they are' }
      : { ok: true, message: String(out).split('\n')[0].slice(0, 80) };
  });
  const hw = transcoder.hwaccel;
  if (hw === 'none') {
    toolCheck.gpu = {
      ok: false,
      off: true,
      message:
        'Not in use (CPU encoding). Set FFMPEG_HWACCEL to nvenc (NVIDIA), qsv (Intel) or vaapi (AMD) to use a GPU.',
    };
    return;
  }
  const ff = process.env.FFMPEG_PATH || 'ffmpeg';
  const lastLine = (err, errOut) =>
    String(errOut || err.message)
      .trim()
      .split('\n')
      .pop()
      .slice(0, 140);
  const testEnc = (pre, vf, enc, cb) =>
    execFile(
      ff,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        ...pre,
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=256x144:d=0.2',
        ...vf,
        '-c:v',
        enc,
        '-f',
        'null',
        '-',
      ],
      { timeout: 30_000 },
      cb,
    );
  if (hw === 'nvenc') {
    testEnc([], [], 'h264_nvenc', (err, _o, errOut) => {
      toolCheck.gpu = err
        ? {
            ok: false,
            message: `The NVIDIA encoder is not working, so the CPU is used instead (${lastLine(err, errOut)})`,
          }
        : { ok: true, message: 'NVIDIA GPU encoding works' };
    });
    return;
  }
  // Intel / AMD: the render device has to be passed into the container (devices: /dev/dri, see the GPU guide)
  const dev = process.env.VAAPI_DEVICE || '/dev/dri/renderD128';
  if (!fs.existsSync(dev)) {
    toolCheck.gpu = {
      ok: false,
      message: `The container can't see ${dev}, so the CPU is used instead. Pass /dev/dri into the container (see docs/gpu.md).`,
    };
    return;
  }
  const va = ['-init_hw_device', `vaapi=va:${dev}`];
  testEnc([...va, '-filter_hw_device', 'va'], ['-vf', 'format=nv12,hwupload'], 'h264_vaapi', (vaErr, _o, vaOut) => {
    if (hw === 'vaapi') {
      toolCheck.gpu = vaErr
        ? {
            ok: false,
            message: `GPU encoding (VAAPI) is not working, so the CPU is used instead (${lastLine(vaErr, vaOut)})`,
          }
        : { ok: true, message: 'GPU encoding (VAAPI) works' };
      return;
    }
    testEnc(
      [...va, '-init_hw_device', 'qsv=qs@va', '-filter_hw_device', 'qs'],
      ['-vf', 'format=nv12,hwupload=extra_hw_frames=64'],
      'h264_qsv',
      (qsErr, _o2, qsOut) => {
        toolCheck.gpu = !qsErr
          ? { ok: true, message: 'Intel Quick Sync encoding works' }
          : !vaErr
            ? {
                ok: true,
                message: `Quick Sync isn't available (${lastLine(qsErr, qsOut)}), so the Intel GPU is used through VAAPI`,
              }
            : {
                ok: false,
                message: `Intel GPU encoding is not working, so the CPU is used instead (${lastLine(qsErr, qsOut)})`,
              };
      },
    );
  });
}

// ───────────────────────── Streaming helpers ─────────────────────────
// Used by the watching and cast routes.

// adaptive streaming: the master playlist, each level's playlist, and each level's video file (fetched in byte ranges)
const HLS_TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4' };

/** The movie's subtitles as WebVTT text, or null. */
function subsVtt(m) {
  const f = findSubs(m);
  if (!f) return null;
  const buf = fs.readFileSync(f);
  if (f.toLowerCase().endsWith('.vtt')) return buf.toString('utf8');
  // many .srt files are saved in Windows encoding rather than UTF-8: fall back so accents don't turn into junk
  let text = buf.toString('utf8');
  if (text.includes('\ufffd')) text = new TextDecoder('windows-1252').decode(buf);
  const srt = text.replace(/^\ufeff/, '').replace(/\r+/g, '');
  return 'WEBVTT\n\n' + srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

// ───────────────────────── Cast links ─────────────────────────
// The live cast links (for the status card), and clearing out expired ones. The routes are in src/routes/cast.js.

// Where each live link has been played from, as tags (see addressTag in web.js), in memory only.
const castPlaces = new Map();
// Older versions saved the addresses themselves: wipe them.
db.prepare("UPDATE cast_passes SET ips = '[]' WHERE ips != '[]'").run();
const activeCasts = () =>
  db
    .prepare(
      `SELECT c.hash, c.movie_id, c.created_at, c.expires_at, c.last_used, u.username, m.title FROM cast_passes c
  JOIN users u ON u.id = c.user_id JOIN movies m ON m.id = c.movie_id WHERE c.revoked = 0 AND c.expires_at > ? ORDER BY c.created_at DESC`,
    )
    .all(Date.now())
    .map((c) => ({
      username: c.username,
      title: c.title,
      createdAt: c.created_at,
      expiresAt: new Date(c.expires_at).toISOString(),
      places: (castPlaces.get(c.hash) || new Set()).size,
      inUse: !!c.last_used && Date.now() - c.last_used < 120e3,
    }));
setInterval(() => {
  db.prepare('DELETE FROM cast_passes WHERE expires_at < ?').run(Date.now() - 24 * 3600e3);
  for (const hash of castPlaces.keys())
    if (!db.prepare('SELECT 1 FROM cast_passes WHERE hash = ? AND revoked = 0').get(hash)) castPlaces.delete(hash);
}, 3600e3).unref();

// ───────────────────────── Streaming history ─────────────────────────
// What the Streams page keeps through restarts: data per day for 30 days, and who streamed what this round.
const { createStreamHistory } = require('./src/stream-history');
const streamHistory = createStreamHistory({ db, currentWeek, tz: CLUB_TZ });
const historyJob = (name, fn) => () => {
  try {
    fn();
  } catch (e) {
    console.error(`Streaming history (${name}):`, e.message);
  }
};
setInterval(
  historyJob('save', () => streamHistory.flush()),
  60e3,
).unref();
setInterval(
  historyJob('clean-up', () => streamHistory.prune()),
  3600e3,
).unref();

// ───────────────────────── Keeping less ─────────────────────────
// Chat is only shown in the current and last round's rooms, and a saved spot only matters while the movie can be
// played, so older chat and the spots in movies whose files are gone are deleted (hourly, and when a round ends).
function pruneViewingData() {
  const keep = db
    .prepare('SELECT id FROM weeks ORDER BY id DESC LIMIT 2')
    .all()
    .map((w) => w.id);
  if (keep.length) db.prepare(`DELETE FROM chat WHERE week_id NOT IN (${keep.map(() => '?').join(',')})`).run(...keep);
  db.prepare('DELETE FROM positions WHERE movie_id NOT IN (SELECT id FROM movies WHERE file IS NOT NULL)').run();
}
setInterval(
  historyJob('clean-up', () => {
    pruneViewingData();
    posters.prune();
  }),
  3600e3,
).unref();

// ───────────────────────── Removing a member ─────────────────────────
/**
 * Takes a member out of the club, whether an admin removes them or they leave: their reviews, votes, devices, saved
 * spots, viewing history and sessions go, their chat stays without their name, and the turn moves on if it was theirs.
 */
function removeMember(u) {
  const w = currentWeek();
  db.transaction(() => {
    if (w && w.picker_id === u.id && w.status === 'picking')
      db.prepare('UPDATE weeks SET picker_locked = 0, turn_user_id = NULL WHERE id = ?').run(w.id); // the turn moves on
    db.prepare('UPDATE weeks SET turn_user_id = NULL WHERE turn_user_id = ?').run(u.id);
    // explicit deletes: databases created before the foreign-key cascades existed don't have them
    for (const t of ['push_subs', 'cast_passes', 'genre_votes', 'week_skips', 'reviews', 'positions', 'sessions'])
      db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(u.id);
    db.prepare('DELETE FROM stream_sessions WHERE user_id = ?').run(u.id);
    db.prepare('UPDATE chat SET user_id = NULL WHERE user_id = ?').run(u.id);
    db.prepare('UPDATE weeks SET picker_id = NULL WHERE picker_id = ?').run(u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  })();
  for (const sock of io.sockets.sockets.values()) if (sock.user && sock.user.id === u.id) sock.disconnect(true);
  reconcile();
  broadcastState();
}

// ───────────────────────── Routes ─────────────────────────
// Each file in src/routes adds the routes for one part of the app. They get what they need from this context.
const ctx = {
  activeCasts,
  removeMember,
  posters,
  castPlaces,
  roundEndMs,
  streamHistory,
  adminOnly,
  app,
  attachFile,
  auth,
  broadcastState,
  checkRadarrHealth,
  cleanupStatus,
  closeVoting,
  convertedPath,
  createSession,
  currentWeek,
  discord,
  ensureWatchNight,
  fetcher,
  findSubs,
  finishRound,
  getMovie,
  getUser,
  HLS_TYPES,
  io,
  isFile,
  isReady,
  libraryMounted,
  mediaPath,
  mediaWritable,
  memberStore,
  movieInfo,
  nameOf,
  notifier,
  NOTIFY_EVENTS,
  notifyEventsView,
  oidc,
  ok,
  posterUrl,
  prepareMovie,
  prepView,
  previousRound,
  publicPoster,
  push,
  radarr,
  radarrProblems,
  reconcile,
  saveSubs,
  secondNightWindow,
  SESSION_COOKIE,
  sessionToken,
  settings,
  sideSubs,
  subsInfo,
  subsVtt,
  subtitles,
  systemChat,
  tellAdminsToLoad,
  tellSecondNight,
  tellVotingOpen,
  toolCheck,
  transcoder,
  validFile,
  videoLimits,
  watchNightIcs,
};
require('./src/routes/public')(ctx);
require('./src/routes/sign-in')(ctx);
require('./src/routes/me')(ctx);
require('./src/routes/rounds')(ctx);
require('./src/routes/reviews')(ctx);
require('./src/routes/search')(ctx);
require('./src/routes/library')(ctx);
require('./src/routes/subtitles')(ctx);
require('./src/routes/radarr')(ctx);
require('./src/routes/members')(ctx);
require('./src/routes/messages')(ctx);
require('./src/routes/admin')(ctx);
require('./src/routes/watching')(ctx);
require('./src/routes/cast')(ctx);

// ───────────────────────── Pages, static files and errors ─────────────────────────
// Must stay after every route: unknown /api paths get a 404, and errors become a JSON message.
// The page is served with its script and stylesheet tagged by content, so after an update every browser and
// installed phone app loads the new version at once instead of a cached copy.
const PUBLIC_DIR = path.join(__dirname, 'public');
const fileTag = (f) => {
  try {
    return crypto
      .createHash('sha1')
      .update(fs.readFileSync(path.join(PUBLIC_DIR, f)))
      .digest('hex')
      .slice(0, 10);
  } catch {
    return String(Date.now());
  }
};
// One tag for all the page's modules, so a changed module also changes main.js's address (browsers revalidate the rest).
const scriptsTag = () => {
  const h = crypto.createHash('sha1');
  try {
    for (const f of fs.readdirSync(path.join(PUBLIC_DIR, 'js')).sort())
      h.update(fs.readFileSync(path.join(PUBLIC_DIR, 'js', f)));
  } catch {
    return String(Date.now());
  }
  return h.digest('hex').slice(0, 10);
};
const INDEX_HTML = (() => {
  try {
    return fs
      .readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
      .replace('href="/style.css"', `href="/style.css?v=${fileTag('style.css')}"`)
      .replace('src="/js/main.js"', `src="/js/main.js?v=${scriptsTag()}"`);
  } catch {
    return null;
  }
})();
const sendIndex = (req, res, next) => {
  if (!INDEX_HTML) return next();
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(INDEX_HTML);
};
app.get('/', sendIndex);
app.get('/index.html', sendIndex);

app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, file) => {
      // so app updates reach installed phones: the page, its modules and the service worker are always revalidated
      if (file.endsWith('sw.js') || file.endsWith('.html') || file.includes(`${path.sep}js${path.sep}`))
        res.setHeader('Cache-Control', 'no-cache');
      if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json');
      // the bundled font files never change, so browsers keep them for 30 days instead of asking every visit
      if (file.endsWith('.woff')) res.setHeader('Cache-Control', 'private, max-age=2592000');
    },
  }),
);
app.use('/api', (req, res) => err(res, 404, 'Not found'));
app.use((e, req, res, next) => {
  if (e instanceof HttpError || (e && e.expose)) return err(res, e.status, e.message);
  if (e && e.status && e.status < 500) return err(res, e.status, 'Bad request');
  console.error(e);
  err(res, 500, 'Something went wrong on the server');
});

// ───────────────────────── Realtime (Socket.IO) ─────────────────────────
// See src/realtime.js.
require('./src/realtime')({
  broadcastPresence,
  currentWeek,
  io,
  now,
  parties,
  partyNow,
  presence,
  previousRound,
  sessionToken,
  userFromToken,
});

// ───────────────────────── Start-up and shut-down ─────────────────────────
server.listen(PORT, () => {
  console.log(`${CLUB_NAME} is running on http://localhost:${PORT}`);
  console.log(`Media folder: ${MEDIA_DIR}`);
  console.log(
    `Video preparation: ${{ nvenc: 'NVIDIA GPU', qsv: 'Intel GPU (Quick Sync)', vaapi: 'GPU through VAAPI (AMD/Intel)' }[transcoder.hwaccel] || 'CPU'}${transcoder.hwaccel !== 'none' ? ' (falls back to the CPU)' : ''}`,
  );
  resumePreparation();
  fetcher.resume();
  setTimeout(() => checkRadarrHealth().catch(() => {}), 5000).unref();
  cleanupOldMovies();
  historyJob('clean-up', () => {
    streamHistory.prune();
    pruneViewingData();
    posters.prune();
  })();
  checkTools();
  setInterval(cleanupOldMovies, 6 * 3600e3).unref();
});

/** After a restart: finish any interrupted jobs, and check this round's movie if it predates automatic preparation. */
function resumePreparation() {
  try {
    const rows = db.prepare("SELECT * FROM movies WHERE file IS NOT NULL AND prep_status = 'preparing'").all();
    const w = currentWeek();
    const cur = w && w.movie_id ? getMovie(w.movie_id) : null;
    if (cur && cur.file && !cur.prep_status && !rows.some((r) => r.id === cur.id)) rows.push(cur);
    for (const m of rows) {
      if (isFile(mediaPath(m.file) || '')) prepareMovie(m);
      else if (m.prep_status === 'preparing')
        // the file went missing while the app was off: say so, instead of "Checking the file..." forever
        db.prepare("UPDATE movies SET prep_status = 'failed', prep_error = ? WHERE id = ?").run(
          'The video file is no longer in the media folder. Attach it again.',
          m.id,
        );
    }
  } catch (e) {
    console.error('Could not resume video preparation:', e.message);
  }
}

function shutdown() {
  historyJob('save', () => streamHistory.flush())(); // the last minute's viewing, before the database closes
  io.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
