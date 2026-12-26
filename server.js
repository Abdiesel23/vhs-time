'use strict';
// Files the app creates are group-writable by default (UMASK 002), so Radarr and the app can both manage the media
// folder when they run as the same group (on Unraid: nobody:users, 99:100). Set before anything touches the disk.
{
  const u = String(process.env.UMASK || '002').trim();
  if (/^[0-7]{3,4}$/.test(u)) process.umask(parseInt(u, 8));
}

// The VHS Time server: start-up and wiring. The club's rules are in src/rounds.js, a movie's file in src/videos.js,
// what each page shows in src/page-state.js, the routes in src/routes/, and the other modules in src/.
// This file, in order:
//   1. Modules
//   2. Configuration (from .env)
//   3. Services
//   4. Notifications: who hears about what
//   5. Movie files (videos.js)
//   6. Sessions and access checks
//   7. Web server and request checks
//   8. Live updates
//   9. Club rounds (rounds.js)
//  10. Club clocks
//  11. Radarr
//  12. Page state (page-state.js)
//  13. Tool checks (ffmpeg and the GPU)
//  14. Cast links
//  15. Streaming history
//  16. Keeping less
//  17. Removing a member
//  18. Routes
//  19. Pages, static files and errors
//  20. Realtime (Socket.IO)
//  21. Start-up and shut-down

// ───────────────────────── Modules ─────────────────────────
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('./src/db');
const { createMovieInfo } = require('./src/movieinfo');
const { createOidc } = require('./src/oidc');
const { createMembers, unlinkedMembers } = require('./src/members');
const { createSettings, SettingsKeyError, lockedSecretsAdvice } = require('./src/settings');
const { createNotifier } = require('./src/notify');
const { createTranscoder } = require('./src/transcode');
const { createDiscord } = require('./src/discord');
const { createPush } = require('./src/push');
const { createSubtitles } = require('./src/subtitles');
const { createAlertGate, createRadarr, radarrHealth } = require('./src/radarr');
const { createFetcher } = require('./src/fetcher');
const { createBackups } = require('./src/backup');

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
  ADMIN_GROUP,
  ADMIN_EMAILS,
  ALLOWED_EMAILS,
  PROVIDER_NAME,
  CLUB_TZ,
  CONVERT_DIR,
  ENV_MAX_HEIGHT,
  LIBRARY_DIR,
  TRUST_PROXY,
  BACKUP_DIR,
  BACKUP_MAX_COUNT,
  BACKUP_MAX_TOTAL_MB,
  BACKUP_EMAIL_ADMINS,
  APP_VERSION,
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
const memberStore = createMembers(db, {
  adminGroup: ADMIN_GROUP,
  adminEmails: ADMIN_EMAILS,
  allowedEmails: ALLOWED_EMAILS,
  providerName: PROVIDER_NAME,
});
{
  // Members from before sign-in went through the provider who haven't signed in through it since can't sign in any more.
  const unlinked = unlinkedMembers(db);
  if (unlinked.length)
    console.warn(
      `${unlinked.length} member${unlinked.length === 1 ? ' has' : 's have'} never signed in through ${PROVIDER_NAME} and can't sign in any more: ${unlinked.join(', ')}. If they sign in, they'll join as new members. To tidy up, remove ${unlinked.length === 1 ? 'them' : 'these'} on the Members page.`,
    );
}
let settings;
try {
  settings = createSettings(db, { dataDir: DATA_DIR });
} catch (e) {
  if (!(e instanceof SettingsKeyError)) throw e;
  console.error(e.message);
  process.exit(1);
}
{
  const locked = settings.lockedSecrets();
  if (locked.length)
    console.warn(`Saved settings that can't be unlocked: ${locked.join(', ')}. ${lockedSecretsAdvice}`);
}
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
// The direct video address (Settings > Video address, or VIDEO_URL): video straight from this server, around Cloudflare.
const videoAddress = require('./src/video-address').createVideoAddress({
  settings,
  envUrl: process.env.VIDEO_URL,
  publicUrl: PUBLIC_URL,
});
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
/** Who gets an email: 'members' with reminders on and not on a break, or every 'admins' with an address (admins on a
 * break last; a break doesn't stop admin emails). */
const emailList = (who) =>
  db
    .prepare(
      who === 'admins'
        ? "SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != '' ORDER BY away"
        : "SELECT username, contact_email FROM users WHERE notify_email = 1 AND away = 0 AND contact_email != ''",
    )
    .all();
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

// ───────────────────────── Movie files ─────────────────────────
// Paths, how pages see a movie, attaching files, preparation, subtitles and cleanup: see videos.js.
const { HttpError, err, now, sha, parseCookies, fromOurSite } = require('./src/web');
// Posters go through the app (posters.js), so members' browsers never load them from the movie databases.
const { createPosterCache } = require('./src/posters');
const posters = createPosterCache({ dir: path.join(DATA_DIR, 'posters') });
// Every admin hears about each backup, saved or failed, unless BACKUP_EMAIL_ADMINS=no
function emailBackupResult(r) {
  if (!BACKUP_EMAIL_ADMINS || !notifier.emailReady()) return;
  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const by = r.by === 'the backup schedule' ? 'the backup schedule' : `${r.by}, from Settings`;
  let subject, lines;
  if (r.ok) {
    const all = backups.list();
    subject = `${CLUB_NAME}: backup saved`;
    lines = [
      'A backup of the club was saved on the server.',
      '',
      `Backup: ${r.backup.name} (${size(r.backup.bytes)})`,
      `Started by: ${by}`,
      ...(r.removed.length
        ? [`Removed to stay within the limits: ${r.removed.length} older backup${r.removed.length === 1 ? '' : 's'}`]
        : []),
      ...(r.tooBig
        ? [
            "Note: this backup is bigger than BACKUP_MAX_TOTAL_MB on its own, so it's the only one kept. Raise the limit to keep older ones.",
          ]
        : []),
      `Backups on the server now: ${all.length}, ${size(all.reduce((s, b) => s + b.bytes, 0))} in all`,
    ];
  } else {
    subject = `${CLUB_NAME}: backup FAILED`;
    lines = [
      'A backup of the club was attempted, but it failed. Nothing was saved.',
      '',
      `Why: ${r.error}`,
      `Started by: ${by}`,
    ];
  }
  lines.push('', `Settings: ${PUBLIC_URL}/#/settings`);
  for (const a of emailList('admins'))
    notifier
      .sendEmail(a.contact_email, { subject, text: lines.join('\n'), kind: 'backup' })
      .catch((e) => console.warn(`Could not email ${a.username} about the backup: ${e.message}`));
}
// Settings > Backups: copies saved on the server, in BACKUP_PATH (backup.js)
const backups = createBackups({
  db,
  dataDir: DATA_DIR,
  backupDir: BACKUP_DIR,
  maxCount: BACKUP_MAX_COUNT,
  maxBytes: BACKUP_MAX_TOTAL_MB && BACKUP_MAX_TOTAL_MB * 1024 * 1024,
  version: APP_VERSION,
  avoid: [CONVERT_DIR, MEDIA_DIR],
  settings,
  tz: CLUB_TZ,
  onResult: emailBackupResult,
});
setInterval(() => backups.runScheduled(), 20_000).unref(); // Settings > Backups > Schedule (a cron line)
const { createVideos } = require('./src/videos');
const videos = createVideos({
  db,
  settings,
  transcoder,
  subtitles,
  radarr,
  posters,
  broadcastState: () => broadcastState(),
  pushStateSoon: () => pushStateSoon(),
  onPlayable: (movieId) => {
    moviePlayable(movieId);
    storage.sync().catch(() => {}); // copy it to video storage now rather than at the next minute
  },
  currentWeek: () => currentWeek(),
});
const {
  attachFile,
  cleanupOldMovies,
  cleanupStatus,
  convertedPath,
  findSubs,
  getMovie,
  HLS_TYPES,
  isFile,
  isReady,
  mediaPath,
  posterUrl,
  prepareMovie,
  prepView,
  resumePreparation,
  saveSubs,
  sideSubs,
  subsInfo,
  subsVtt,
  validFile,
} = videos;
// Video storage (Settings > Video storage): prepared videos copied to Cloudflare R2, and played from there.
const storage = require('./src/storage').createStorage({
  db,
  settings,
  keepRounds: require('./src/config').KEEP_ROUNDS,
  getMovie,
  convertedPath,
  mediaPath,
  isFile,
  isReady,
  CONVERT_DIR,
});

const ok = (res) => {
  reconcile();
  broadcastState();
  res.json({ ok: true });
};

const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));

// ───────────────────────── Sessions and access checks ─────────────────────────
// Signed-in sessions, and the two checks every route uses: auth (signed in) and adminOnly.
const stmtUserByToken = db.prepare(
  'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
);
const userFromToken = (token) => (token ? stmtUserByToken.get(sha(token), Date.now()) : undefined);

// Over HTTPS the sign-in cookie is "__Host-vhs_session": browsers only accept a cookie with that prefix from this exact
// site, never from another site on the same domain (a subdomain), so nobody can plant one. "vhs_session" (the name
// before 1.18, and the name over plain http, where the prefix can't be used) is read when there's no __Host- one, so
// members signed in before the change stay signed in until their session ends anyway.
const SESSION_COOKIE = COOKIE_SECURE ? '__Host-vhs_session' : 'vhs_session';
const OLD_SESSION_COOKIE = 'vhs_session';
const sessionToken = (cookieHeader) => {
  const c = parseCookies(cookieHeader);
  return c[SESSION_COOKIE] || c[OLD_SESSION_COOKIE];
};
// Removing the cookie needs the same settings it was made with (a __Host- one is only removed with Secure and Path=/).
const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE, path: '/' };
function clearSessionCookies(res) {
  res.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
  if (OLD_SESSION_COOKIE !== SESSION_COOKIE) res.clearCookie(OLD_SESSION_COOKIE, { path: '/' });
}

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, expires_at) VALUES (?,?,?)').run(
    sha(token),
    userId,
    Date.now() + SESSION_HOURS * 3600e3,
  );
  if (OLD_SESSION_COOKIE !== SESSION_COOKIE) res.clearCookie(OLD_SESSION_COOKIE, { path: '/' }); // replaced by the new one
  res.cookie(SESSION_COOKIE, token, { ...COOKIE_OPTS, maxAge: SESSION_HOURS * 3600e3 });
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
// The video address serves the video and TV links only: every other page answers "not found" there, so the club's
// pages are never reachable around the club's own front door (sign-in, Cloudflare).
app.use((req, res, next) => {
  const vh = videoAddress.host();
  if (!vh || String(req.headers.host || '').toLowerCase() !== vh) return next();
  if (/^\/(v|cast)\//.test(req.path)) return next();
  res.status(404).type('text/plain').send('Not found');
});
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, {
  allowRequest: (req, cb) => cb(null, fromOurSite(req.headers.origin, req.headers.host)),
});

// Live connections (Socket.IO) may only go to this site. 'self' covers that in current browsers; the club's own wss://
// (or ws://) address is named too, for older ones.
const WS_ORIGIN = (() => {
  try {
    const u = new URL(PUBLIC_URL);
    return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`;
  } catch {
    return '';
  }
})();
app.use((req, res, next) => {
  // the direct video address and video storage (R2), when set: the player loads video from there
  const video = [videoAddress.url(), storage.origin()].filter(Boolean).join(' ');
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
      `default-src 'self'; img-src 'self' data:; media-src 'self' blob:${video ? ' ' + video : ''}; worker-src 'self' blob:; ` +
      "style-src 'self' 'unsafe-inline'; script-src 'self' https://www.gstatic.com; " + // gstatic: Google's Cast button
      `connect-src 'self'${WS_ORIGIN ? ' ' + WS_ORIGIN : ''}${video ? ' ' + video : ''}; form-action 'self'; base-uri 'self'; frame-ancestors 'none'`,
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
// The one big upload (subtitles, admins only) is only read once the sender is known to be a signed-in admin, so nobody
// else can make the server read 8 MB. (The route checks again, as every route does.)
app.use((req, res, next) => {
  if (!/^\/api\/movies\/\d+\/subs\/upload$/.test(req.path)) return jsonSmall(req, res, next);
  const u = userFromToken(sessionToken(req.headers.cookie));
  if (!u) return err(res, 401, 'Not signed in');
  if (!u.is_admin) return err(res, 403, 'Admins only');
  jsonSubs(req, res, next);
});

// ───────────────────────── Live updates ─────────────────────────
// Who is online, group-watch clocks, and telling every open page that something changed.
const presence = new Map(); // userId -> Set(socketId)
const parties = new Map(); // weekId -> { playing, position, ts }
const broadcastState = () => {
  videos.forgetDiskFacts(); // something changed: pages get fresh answers from the disk
  io.emit('state:changed');
};
const broadcastPresence = () => io.emit('presence', [...presence.keys()]);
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

// ───────────────────────── Club rounds ─────────────────────────
// Voting, picking, the turn timer, watch nights, ending a round and the messages they send: see rounds.js.
const { createRounds } = require('./src/rounds');
const rounds = createRounds({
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
  movieBrief: videos.movieBrief,
  emailList,
});
const {
  checkRoundEnd,
  checkTurnDeadline,
  checkVoteDeadline,
  closeVoting,
  currentWeek,
  endBreaks,
  ensureWatchNight,
  finishRound,
  moviePlayable,
  nameOf,
  publicPoster,
  reconcile,
  roundEndsAt,
  secondNightWindow,
  tellAdminsToLoad,
  tellSecondNight,
  tellVotingOpen,
  watchNightIcs,
  getWeek,
  reviewStats,
  unlockIfPicker,
  unlockPicker,
} = rounds;

// ───────────────────────── Club clocks ─────────────────────────
// Once a minute: breaks that end by themselves, the round timer, the vote timer and the turn timer. Every 15 seconds:
// Radarr downloads.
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
  // Admins only (email and phone), never the club's Discord channel: these can hold server addresses, folder paths and
  // the names of download tools, and tell admins what to do.
  notifyAdmins: (subject, text) => {
    if (notifyOn('radarr', 'push'))
      pushTo(pushAdmins(), { title: subject, body: String(text).split('\n')[0].slice(0, 200), url: '/' });
    if (!notifier.emailReady() || !notifyOn('radarr', 'email')) return;
    for (const a of emailList('admins')) {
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
const radarrAlerts = createAlertGate({ after: 3, quietHours: 12 }); // told after 3 checks in a row (about 15 minutes)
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
  for (const p of list) if (!before.has(p.text)) console.warn(`Radarr problem: ${p.text}`); // logged straight away
  const fresh = radarrAlerts.check(list); // but admins are told only if it lasts (a nightly restart doesn't)
  if (fresh.length) {
    const text = `VHS Time found a problem that will stop movies from being downloaded:\n\n${fresh.map((p) => `• ${p.text}`).join('\n')}\n\nDetails are in Settings > Radarr. Until it's fixed you can still attach files by hand.`;
    // to admins only, never the club's Discord channel (see notifyAdmins above)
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
      for (const a of emailList('admins')) {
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

// ───────────────────────── Page state ─────────────────────────
// What each member's page shows: see page-state.js.
const { createPageState } = require('./src/page-state');
const { buildState, previousRound } = createPageState({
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
  storage,
  videoAddress,
});
app.get('/api/state', auth, (req, res) => res.json(buildState(req.user)));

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

// ───────────────────────── Cast links ─────────────────────────
// The live cast links (for the status card), and clearing out expired ones. The routes are in src/routes/cast.js.

// Where each live link has been played from, as tags (see networkTag in web.js), in memory only.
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
  db.prepare('DELETE FROM video_passes WHERE expires_at < ? OR session NOT IN (SELECT token FROM sessions)').run(
    Date.now(),
  );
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
  // the automatic-subtitles note kept per movie ("subs.auto.<id>"; "subs.auto" itself is the on/off switch)
  db.prepare(
    "DELETE FROM settings WHERE key LIKE 'subs.auto.%' AND CAST(substr(key, 11) AS INTEGER) NOT IN (SELECT id FROM movies WHERE file IS NOT NULL)",
  ).run();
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
    for (const t of [
      'push_subs',
      'cast_passes',
      'video_passes',
      'genre_votes',
      'week_skips',
      'reviews',
      'positions',
      'sessions',
    ])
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
  videoAddress,
  storage,
  backups,
  reviewStats,
  unlockIfPicker,
  unlockPicker,
  activeCasts,
  removeMember,
  posters,
  castPlaces,
  roundEndsAt,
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
  clearSessionCookies,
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
require('./src/routes/club')(ctx);
require('./src/routes/messages')(ctx);
require('./src/routes/admin')(ctx);
require('./src/routes/watching')(ctx);
require('./src/routes/cast')(ctx);
require('./src/routes/video-links')(ctx);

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
// One tag for all the page's modules, worked out at start from their names and contents. The page loads main.js from
// /js/<tag>/, and the modules load each other by relative names (./home.js), so every module's address carries the
// tag. After an update the tag changes and every module has a new address: no cache (the browser's, Cloudflare's, an
// installed phone app's) can hand out an old module next to new ones, which stops the page. An address with the
// current tag never changes its contents, so it may be kept for a year without asking again.
const JS_DIR = path.join(PUBLIC_DIR, 'js');
const scriptsTag = () => {
  const h = crypto.createHash('sha1');
  try {
    for (const f of fs.readdirSync(JS_DIR).sort()) h.update(f).update(fs.readFileSync(path.join(JS_DIR, f)));
  } catch {
    return String(Date.now());
  }
  return h.digest('hex').slice(0, 10);
};
const SCRIPTS_TAG = scriptsTag();
const INDEX_HTML = (() => {
  try {
    return fs
      .readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
      .replace('href="/style.css"', `href="/style.css?v=${fileTag('style.css')}"`)
      .replace('src="/js/main.js"', `src="/js/${SCRIPTS_TAG}/main.js"`);
  } catch {
    return null;
  }
})();
const sendIndex = (req, res, next) => {
  if (!INDEX_HTML) return next();
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(INDEX_HTML);
};
// The modules under their tag. An older tag (a page opened before an update, still loading) gets the current files,
// to be checked again next time, so that page still gets one matching set.
app.get('/js/:tag/:name', (req, res, next) => {
  const { tag, name } = req.params;
  if (!/^[0-9a-z]{1,40}$/.test(tag) || !/^[a-z0-9-]+\.js$/.test(name)) return next();
  const file = path.join(JS_DIR, name);
  if (!fs.existsSync(file)) return next();
  res.set('Cache-Control', tag === SCRIPTS_TAG ? 'public, max-age=31536000, immutable' : 'no-cache');
  res.sendFile(file, { cacheControl: false });
});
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
  getWeek,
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
  backups.sweepUnfinished(); // a backup cut off by a restart
  historyJob('clean-up', () => {
    streamHistory.prune();
    pruneViewingData();
    posters.prune();
  })();
  checkTools();
  setInterval(cleanupOldMovies, 6 * 3600e3).unref();
});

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
