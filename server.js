'use strict';
// Files the app creates are group-writable by default (UMASK 002), so Radarr and the app can both manage the media
// folder when they run as the same group (on Unraid: nobody:users, 99:100). Set before anything touches the disk.
{
  const u = String(process.env.UMASK || '002').trim();
  if (/^[0-7]{3,4}$/.test(u)) process.umask(parseInt(u, 8));
}
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const fs = require('fs');
const db = require('./db');
const { createTmdb, GENRES, genreByName } = require('./tmdb');
const { createOidc } = require('./oidc');
const { createMembers } = require('./members');
const { createSettings } = require('./settings');
const { createNotifier, EMAIL_RE } = require('./notify');
const { createTranscoder } = require('./transcode');
const { createDiscord } = require('./discord');
const { createPush } = require('./push');
const { createSubtitles, osHash, autoPick } = require('./subtitles');
const { createRadarr, radarrHealth } = require('./radarr');
const { createFetcher } = require('./fetcher');
const schedule = require('./schedule');

// ───────────────────────── config ─────────────────────────
const PORT = Number(process.env.PORT) || 3000;
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, 'media'));
const CLUB_NAME = process.env.CLUB_NAME || 'VHS Time';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const COOKIE_SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : PUBLIC_URL.startsWith('https://');
const SESSION_HOURS = Math.max(1, Number(process.env.SESSION_HOURS) || 12); // short on purpose: removing someone in Authentik cuts them off within this window
const INTERVAL_DAYS = Math.max(1, Math.round(Number(process.env.CLUB_INTERVAL_DAYS) || 14)); // a movie every two weeks
const PROVIDER_NAME = process.env.OIDC_PROVIDER_NAME || 'Authentik';
const ADMIN_GROUP = (process.env.OIDC_ADMIN_GROUP || '').trim();
// Suggested watch night: alternates Thursday / Friday at this hour, in the club's time zone.
const CLUB_TZ = schedule.validZone(process.env.CLUB_TIMEZONE || '') ? process.env.CLUB_TIMEZONE : 'UTC';
const WATCH_HOUR = Math.min(23, Math.max(0, Math.round(Number(process.env.WATCH_NIGHT_HOUR ?? 21))));
const STARTED = Date.now();
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.ogv', '.avi', '.ts', '.m2ts', '.mts', '.wmv', '.mpg', '.mpeg', '.flv', '.vob']); // anything ffmpeg can read; it is converted if needed
const REACTIONS = new Set(['😂', '😮', '😢', '👏', '❤️', '🔥', '😱', '🍿']);
const TMDB_KEY = process.env.TMDB_API_KEY || '';
const tmdb = createTmdb({ key: TMDB_KEY, base: process.env.TMDB_BASE_URL || undefined });
if (!tmdb.enabled) console.warn('TMDB_API_KEY is not set. Movie search is disabled until you add one (see README).');

const oidc = createOidc({
  issuer: process.env.OIDC_ISSUER || '',
  clientId: process.env.OIDC_CLIENT_ID || '',
  clientSecret: process.env.OIDC_CLIENT_SECRET || '',
  redirectUri: PUBLIC_URL + '/auth/callback',
  scopes: process.env.OIDC_SCOPES || 'openid profile email',
});
const missing = [['OIDC_ISSUER', process.env.OIDC_ISSUER], ['OIDC_CLIENT_ID', process.env.OIDC_CLIENT_ID], ['OIDC_CLIENT_SECRET', process.env.OIDC_CLIENT_SECRET], ['PUBLIC_URL', PUBLIC_URL], ['OIDC_ADMIN_GROUP', ADMIN_GROUP]]
  .filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.error(`Sign-in goes through ${PROVIDER_NAME}, so these settings are required in your .env file: ${missing.join(', ')}. See the README.`);
  process.exit(1);
}
const memberStore = createMembers(db, { adminGroup: ADMIN_GROUP });
const settings = createSettings(db, { dataDir: DATA_DIR });
const CONVERT_DIR = path.resolve(process.env.CONVERT_DIR || path.join(DATA_DIR, 'converted'));
const transcoder = createTranscoder({
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg', ffprobe: process.env.FFPROBE_PATH || 'ffprobe', outDir: CONVERT_DIR,
  hwaccel: (process.env.FFMPEG_HWACCEL || 'none').toLowerCase(),
  cpuThreads: Number(process.env.FFMPEG_CPU_THREADS) || 6,
  limits: () => videoLimits(),
});
// Size limits for what gets streamed (admin Settings > Video quality). Defaults: 1080p, 6 Mbps.
const ENV_MAX_HEIGHT = process.env.FFMPEG_MAX_HEIGHT === undefined ? 1080 : Number(process.env.FFMPEG_MAX_HEIGHT);
function videoLimits() {
  const v = settings.get('video', {}) || {};
  const maxMbps = v.maxMbps === undefined ? 6 : Number(v.maxMbps);
  const maxHeight = v.maxHeight === undefined ? ENV_MAX_HEIGHT : Number(v.maxHeight);
  return { maxMbps, maxKbps: Math.round(maxMbps * 1000), maxHeight, ladder: v.ladder !== false };
}
const notifier = createNotifier({ settings });
const discord = createDiscord({ settings, clubName: CLUB_NAME });
const subtitles = createSubtitles({ settings }); // OpenSubtitles (see subtitles.js)
// Phone and browser notifications (Web Push). Keys are made on first start and kept in the data folder.
const push = createPush({ db, dataDir: DATA_DIR, subject: PUBLIC_URL });
const pushTo = (userIds, msg) => { push.send(userIds, msg).catch((e) => console.warn(`Notifications failed: ${e.message}`)); };
/** Everyone who isn't on a break (only those with notifications on actually get one). */
const pushMembers = () => db.prepare('SELECT id FROM users WHERE away = 0').all().map((r) => r.id);
const pushAdmins = () => db.prepare('SELECT id FROM users WHERE is_admin = 1').all().map((r) => r.id);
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
const notifyEventsView = () => ({ events: NOTIFY_EVENTS, on: Object.fromEntries(Object.keys(NOTIFY_EVENTS).map((k) => [k, { email: notifyOn(k, 'email'), push: notifyOn(k, 'push') }])) });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
// Radarr (optional, admin Settings > Radarr): your main movie library, mounted read-only, so existing movies can be copied over
const LIBRARY_DIR = path.resolve(process.env.LIBRARY_DIR || '/library');
const radarr = createRadarr({ settings });
const libraryMounted = () => { try { return fs.statSync(LIBRARY_DIR).isDirectory() && fs.readdirSync(LIBRARY_DIR).length > 0; } catch { return false; } };

// ───────────────────────── helpers ─────────────────────────
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const err = (res, status, msg) => res.status(status).json({ error: msg });
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); // async route wrapper
const now = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
  }
  return out;
}

function mediaPath(rel) {
  if (!rel) return null;
  const abs = path.resolve(MEDIA_DIR, rel);
  if (abs !== MEDIA_DIR && !abs.startsWith(MEDIA_DIR + path.sep)) return null;
  return abs;
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

const convertedPath = (name) => (name ? path.join(CONVERT_DIR, path.basename(name)) : null);

/**
 * Subtitle files that sit next to a video and share its name, in the usual naming styles:
 * Movie.srt, Movie.en.srt, Movie.eng.srt, Movie.English.srt, Movie.en.sdh.srt, Movie.en.forced.srt (and .vtt).
 * Best first: plain or English full subtitles, then other full subtitles, then forced-only ones.
 */
function sideSubs(abs) {
  const dir = path.dirname(abs), base = path.basename(abs, path.extname(abs)).toLowerCase();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const ext = path.extname(n).toLowerCase();
    if (ext !== '.srt' && ext !== '.vtt') continue;
    const stem = n.slice(0, n.length - ext.length).toLowerCase();
    if (stem !== base && !stem.startsWith(base + '.')) continue;
    const tags = stem.slice(base.length).split('.').filter(Boolean);
    const english = !tags.length || tags.some((t) => /^(en|eng|english)$/.test(t));
    const forced = tags.includes('forced');
    out.push({ file: path.join(dir, n), rank: (forced ? 20 : 0) + (english ? 0 : 10) + (tags.length ? 1 : 0) + (ext === '.vtt' ? 0 : 0.5) });
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.file);
}

function findSubs(m) {
  const abs = mediaPath(m.file);
  if (!abs) return null;
  const side = sideSubs(abs)[0]; // a file you put next to the movie wins over subtitles inside it
  if (side && isFile(side)) return side;
  const own = convertedPath(m.subs_file); // subtitles pulled out of the video file itself
  return own && isFile(own) ? own : null;
}

const posterUrl = (m) => {
  if (!m.poster) return null;
  return /^https?:\/\//i.test(m.poster) ? m.poster : `/poster/${m.id}`;
};
/** 'ready' also covers files attached before automatic preparation existed. */
const prepView = (m) => ({
  status: !m.file ? 'none' : (m.prep_status || 'ready'), progress: Math.round((m.prep_progress || 0) * 100), error: m.prep_error || '', note: m.prep_note || '',
});
const movieView = (m) => m && ({
  id: m.id, title: m.title, year: m.year, tmdbId: m.tmdb_id, runtime: m.runtime || null,
  description: m.description, posterUrl: posterUrl(m), hasFile: !!m.file, hasSubs: !!findSubs(m),
  prep: prepView(m), hls: hlsView(m),
});
/** Adaptive streaming, when the quality levels were made: the player picks between them (Auto) or the viewer does. */
function hlsView(m) {
  if (!m.hls_dir || (m.prep_status || 'ready') !== 'ready') return null;
  let levels = [];
  try { levels = JSON.parse(m.hls_levels || '[]'); } catch { /* none */ }
  if (!levels.length || !isFile(path.join(CONVERT_DIR, m.hls_dir, 'master.m3u8'))) return null;
  return { url: `/hls/${m.id}/master.m3u8`, levels: levels.map((l) => l.label) };
}

// simple in-memory rate limiter
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = (req.user ? `u${req.user.id}` : clientIp(req)) + '|' + req.path; // per member once signed in, so a shared Wi-Fi isn't one bucket
    const t = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < t) { h = { count: 0, reset: t + windowMs }; hits.set(key, h); }
    if (++h.count > max) return err(res, 429, 'Too many attempts — try again in a few minutes');
    next();
  };
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.reset < t) hits.delete(k); }, 60_000).unref();

// ───────────────────────── sessions ─────────────────────────
const stmtUserByToken = db.prepare(
  'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?'
);
const userFromToken = (token) => (token ? stmtUserByToken.get(sha(token), Date.now()) : undefined);

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, expires_at) VALUES (?,?,?)')
    .run(sha(token), userId, Date.now() + SESSION_HOURS * 3600e3);
  res.cookie('mc_session', token, {
    httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE, maxAge: SESSION_HOURS * 3600e3, path: '/',
  });
}
const purgeSessions = () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
purgeSessions();
setInterval(purgeSessions, 3600_000).unref();

function auth(req, res, next) {
  const token = parseCookies(req.headers.cookie).mc_session;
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

// ───────────────────────── app / sockets ─────────────────────────
const app = express();
// Behind a reverse proxy: TRUST_PROXY=true trusts one hop (e.g. Nginx Proxy Manager); a number trusts that many.
const TRUST_PROXY = /^\d+$/.test(process.env.TRUST_PROXY || '') ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY === 'true' ? 1 : 0;
if (TRUST_PROXY) app.set('trust proxy', TRUST_PROXY);
/**
 * The visitor's real internet address. Through Cloudflare (a tunnel or the orange-cloud proxy), every request reaches
 * the proxy from Cloudflare's side, so we use the address Cloudflare attaches instead. Only when TRUST_PROXY is on,
 * so the header can't be faked on a setup that isn't behind a proxy.
 */
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = String(req.get('cf-connecting-ip') || '').trim();
    if (net.isIP(cf)) return cf;
  }
  return String(req.ip || '').replace(/^::ffff:/, '');
}
const privateIp = (ip) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || /^(::1$|f[cd]|fe80:)/i.test(ip);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      // blob: lets the adaptive player (hls.js) hand the video to the browser; without it nothing plays
      "default-src 'self'; img-src 'self' data: https: http:; media-src 'self' blob:; worker-src 'self' blob:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self' https://www.gstatic.com; connect-src 'self' ws: wss:", // gstatic: Google's Cast button
  });
  next();
});
const jsonSmall = express.json({ limit: '100kb' }), jsonSubs = express.json({ limit: '8mb' }); // subtitle uploads are bigger
app.use((req, res, next) => (/^\/api\/movies\/\d+\/subs\/upload$/.test(req.path) ? jsonSubs : jsonSmall)(req, res, next));

const presence = new Map(); // userId -> Set(socketId)
const parties = new Map();  // weekId -> { playing, position, ts }
const broadcastState = () => io.emit('state:changed');
const broadcastPresence = () => io.emit('presence', [...presence.keys()]);

function partyNow(weekId) {
  const p = parties.get(weekId);
  if (!p) return null;
  return { playing: p.playing, position: p.position + (p.playing ? (Date.now() - p.ts) / 1000 : 0) };
}
function systemChat(weekId, body) {
  const info = db.prepare("INSERT INTO chat(week_id, user_id, kind, body) VALUES (?, NULL, 'system', ?)").run(weekId, body);
  io.to('party:' + weekId).emit('chat:message', { id: info.lastInsertRowid, kind: 'system', body, username: null, created_at: now() });
}

// ───────────────────────── club logic ─────────────────────────
const currentWeek = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const activeUsersOrdered = () =>
  db.prepare('SELECT id, username FROM users WHERE active = 1 AND away = 0 ORDER BY turn_order, id').all();
const GENRE_NAMES = GENRES.map((g) => g.name);
const userBrief = (id) => db.prepare('SELECT id, username FROM users WHERE id = ?').get(id) || null;
const nameOf = (id) => (userBrief(id) || { username: 'Someone' }).username;

/** First active member (by rotation order) who hasn't skipped this round. */
function computePicker(weekId) {
  const skipped = new Set(db.prepare('SELECT user_id FROM week_skips WHERE week_id = ?').all(weekId).map((r) => r.user_id));
  const u = activeUsersOrdered().find((x) => !skipped.has(x.id));
  return u ? u.id : null;
}

function closeVoting(week) {
  const votes = db.prepare('SELECT genre, COUNT(*) n FROM genre_votes WHERE week_id = ? GROUP BY genre').all(week.id);
  let pool;
  if (votes.length) {
    const max = Math.max(...votes.map((v) => v.n));
    pool = votes.filter((v) => v.n === max).map((v) => v.genre);   // ties are broken randomly
  } else {
    pool = GENRE_NAMES;                                            // nobody voted: random genre
  }
  const genre = pool[Math.floor(Math.random() * pool.length)];
  db.prepare("UPDATE weeks SET status = 'picking', genre = ?, picker_id = ?, picker_locked = 0 WHERE id = ?")
    .run(genre, computePicker(week.id), week.id);
  return { genre, byVote: votes.length > 0, tie: pool.length > 1 && votes.length > 0 };
}

/** When the genre vote started: the round's start, or the moment an admin re-ran the vote. */
const votingStart = (w) => Date.parse(w.voting_since || w.created_at);
const voteDeadlineMs = (w) => { const h = notifier.timing().voteHours; return w && h > 0 ? votingStart(w) + h * 3600e3 : null; };

/** Runs every minute: closes the vote when its time is up. */
function checkVoteDeadline() {
  const w = currentWeek();
  if (!w || w.status !== 'voting') return;
  const due = voteDeadlineMs(w);
  if (!due) return; // 0 = no time limit
  if (Date.now() >= due) {
    const r = closeVoting(w);
    const how = r.byVote ? (r.tie ? `there was a tie at the top, settled at random: ${r.genre}` : `${r.genre} had the most votes`) : `nobody voted, so the genre was picked at random: ${r.genre}`;
    console.log(`Voting time ran out; ${how}.`);
    discord.post('voting', { title: `Voting closed: ${r.genre}`, text: `Time ran out on the genre vote; ${how.replace(r.genre, `**${r.genre}**`)}.`, url: PUBLIC_URL });
    reconcile();
    broadcastState();
  }
}

/** The movie is ready to play: rotate the picker to the back of the line and open the watch room. */
function startWatching(w) {
  db.transaction(() => {
    db.prepare("UPDATE weeks SET status = 'watching' WHERE id = ?").run(w.id);
    if (w.picker_id && !w.stepped_in) { // skippers keep their place; picking sends you to the back
      db.prepare('UPDATE users SET turn_order = (SELECT COALESCE(MAX(turn_order),0)+1 FROM users) WHERE id = ?').run(w.picker_id);
    }
  })();
  const m = db.prepare('SELECT title FROM movies WHERE id = ?').get(w.movie_id);
  parties.set(w.id, { playing: false, position: 0, ts: Date.now() });
  systemChat(w.id, `${nameOf(w.picker_id)} picked “${m ? m.title : 'the current round\'s movie'}”. Press play when you're ready!`);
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
  const first = w && w.status === 'watching' ? ensureWatchNight(w) : (w && w.watch_night ? new Date(w.watch_night) : null);
  if (first) out.push({ n: 1, at: first });
  if (w && w.watch_night2) out.push({ n: 2, at: new Date(w.watch_night2) });
  return out.sort((a, b) => a.at - b.at);
}
const describeNights = (nights) => nights.map((x) => schedule.describe(x.at, CLUB_TZ)).join(' and ');

function watchNightIcs(w, n = 1) {
  const start = n === 2 ? w.watch_night2 : w.watch_night;
  const m = db.prepare('SELECT title, year FROM movies WHERE id = ?').get(w.movie_id) || {};
  const title = m.year ? `${m.title} (${m.year})` : (m.title || 'Movie night');
  let host = 'vhstime';
  try { host = new URL(PUBLIC_URL).host; } catch { /* keep default */ }
  return schedule.buildIcs({
    uid: n === 2 ? `round-${w.id}-2@${host}` : `round-${w.id}@${host}`, start: new Date(start), minutes: 150,
    summary: `${CLUB_NAME}: ${title}`,
    description: `Movie night! Watch “${title}” together at ${PUBLIC_URL}. Can't make it? You can watch it solo any time before the round ends.`,
    url: PUBLIC_URL,
  });
}

const fmtEnd = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: CLUB_TZ, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(ms));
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
    title: `${title} is ready to watch`, url: PUBLIC_URL, image: publicPoster(m), ping: true,
    text: `Picked by ${nameOf(w.picker_id)}${m.runtime ? ` · ${fmtRuntime(m.runtime)}` : ''}.${until}` + (when ? `\n${label}: **${when}**. Join the group then, or watch solo whenever suits you.\nAdd to your calendar: ${calLinks(nights).join(' · ')}` : '') + `\nWatch here: ${PUBLIC_URL}`,
  });
  if (notifyOn('ready', 'push')) pushTo(pushMembers(), { title: `${title} is ready to watch`, body: when ? `${label}: ${when}. Or watch solo any time.` : 'Watch with the group or solo, any time.', url: '/', tag: `ready-${w.id}` });
  if (!notifier.emailReady() || !notifyOn('ready', 'email')) return;
  // one email with everything: the suggested night(s), each as a calendar invite to open or save
  const subject = `${CLUB_NAME}: “${title}” is ready to watch`;
  const nightLines = nights.map((x, i) => `${nights.length > 1 ? (i === 0 ? 'First watch night' : 'Second watch night') : 'Suggested watch night'}: ${schedule.describe(x.at, CLUB_TZ)}`).join('\n');
  const text = `“${title}” (${w.genre || 'current round'}${m.runtime ? `, ${fmtRuntime(m.runtime)}` : ''}), picked by ${nameOf(w.picker_id)}, is ready to watch.${until}\n\n`
    + (nights.length ? `${nightLines}\n\nJoin the group then, or watch solo whenever suits you. ${nights.length > 1 ? 'Both nights are attached as calendar invites.' : 'The calendar invite is attached.'}\n\n` : '')
    + `Watch here: ${PUBLIC_URL}`;
  const attachments = nights.map((x, i) => ({ filename: nights.length > 1 ? `watch-night-${i + 1}.ics` : 'watch-night.ics', content: watchNightIcs(w, x.n), contentType: 'text/calendar; charset=utf-8; method=PUBLISH' }));
  for (const u of db.prepare("SELECT username, contact_email FROM users WHERE notify_email = 1 AND away = 0 AND contact_email != ''").all()) {
    notifier.sendEmail(u.contact_email, { subject, text, attachments }).catch((e) => console.warn(`Could not email ${u.username} that the movie is ready: ${e.message}`));
  }
}

/** The picker added (or moved) the second watch night after the movie was already out: a Discord post (no email). */
function tellSecondNight(w) {
  const m = db.prepare('SELECT title, year FROM movies WHERE id = ?').get(w.movie_id);
  if (!m || !w.watch_night2) return;
  const title = m.year ? `${m.title} (${m.year})` : m.title;
  const when = schedule.describe(new Date(w.watch_night2), CLUB_TZ);
  const link = `${PUBLIC_URL}/api/week/watch-night.ics?n=2`;
  discord.post('ready', { title: `Second watch night: ${when}`, url: PUBLIC_URL, text: `${nameOf(w.picker_id)} added another group night for **${title}**: **${when}**.\nAdd it to your calendar: ${link}` });
}
/** Re-evaluates the current week after anything changed (vote, skip, membership...). */
function reconcile() {
  const w = currentWeek();
  if (!w) return;
  if (w.status === 'voting') {
    const active = db.prepare('SELECT COUNT(*) c FROM users WHERE active = 1 AND away = 0').get().c;
    const voted = db.prepare(
      'SELECT COUNT(*) c FROM genre_votes gv JOIN users u ON u.id = gv.user_id WHERE gv.week_id = ? AND u.active = 1 AND u.away = 0'
    ).get(w.id).c;
    if (active > 0 && voted >= active) closeVoting(w);
  } else if (w.status === 'picking' && !w.picker_locked) { // a hand-picked picker (picker_locked) stays until they pick or skip
    const p = computePicker(w.id);
    if (p !== w.picker_id) db.prepare('UPDATE weeks SET picker_id = ? WHERE id = ?').run(p, w.id);
  }
  syncTurn();
}

// ───────────────────────── turn timer + reminders ─────────────────────────
const hoursLeft = (ms) => Math.max(1, Math.round(ms / 3600e3));
const deadlineMs = (w, hours) => (w && w.turn_since && hours > 0 ? Date.parse(w.turn_since) + hours * 3600e3 : null);

function turnMessage(kind, user, w, left) {
  const club = CLUB_NAME;
  const url = PUBLIC_URL;
  const genre = w.genre || 'a';
  const hours = notifier.timing().pickHours;
  const limit = hours > 0 ? ` You have ${hours} hours, then your turn is skipped to the next person (you keep your place).` : '';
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
  discord.post('picked', { title: `${picker ? picker.username : 'Someone'} picked ${m.year ? `${m.title} (${m.year})` : m.title}`, text: `${genre ? `${genre}` : ''}${m.runtime ? ` · ${fmtRuntime(m.runtime)}` : ''}${genre || m.runtime ? '. ' : ''}It'll be ready to watch once the file is loaded.`, url: PUBLIC_URL, image: publicPoster(m) });
  const title = m.year ? `${m.title} (${m.year})` : m.title;
  if (notifyOn('picked', 'push')) pushTo(pushAdmins(), { title: `${picker ? picker.username : 'Someone'} picked ${title}`, body: viaRadarr ? 'Radarr is getting it. You only need to step in if it gets stuck.' : 'The round is waiting for the video file. Please load it.', url: '/', tag: `picked-${movieId}` });
  if (!notifier.emailReady() || !notifyOn('picked', 'email')) return;
  const subject = viaRadarr ? `${CLUB_NAME}: “${title}” was picked, Radarr is getting it` : `${CLUB_NAME}: “${title}” was picked, please load it`;
  const text = viaRadarr
    ? `${picker ? picker.username : 'Someone'} picked “${title}” (${genre || 'current round'}).\n\nRadarr is getting it automatically, and the round opens by itself once the file is in and converted. You only need to step in if it can't find it (you'll get an email), or if you'd rather add the file by hand.\n\n${PUBLIC_URL}`
    : `${picker ? picker.username : 'Someone'} picked “${title}” (${genre || 'current round'}).\n\nThe round is waiting for the video file. Copy it into the media folder, then open the app, choose it from the list and press "Attach & start watching". Everyone else is waiting on you.\n\n${PUBLIC_URL}`;
  for (const a of db.prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != '' ORDER BY away").all()) {
    notifier.sendEmail(a.contact_email, { subject, text }).catch((e) => console.warn(`Could not email ${a.username} about the pick: ${e.message}`));
  }
}

/** A new round opened: everyone with email reminders on is invited to vote on the genre. */
const fmtRuntime = (min) => (min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`);
const publicPoster = (m) => (m && m.poster && /^https:\/\//i.test(m.poster) ? m.poster : null); // Discord can't see posters behind the sign-in gate

function tellVotingOpen(weekId) {
  const voteHours = notifier.timing().voteHours;
  discord.post('voting', { title: 'Genre voting is open', text: `A new round has started. Vote on the genre for the next movie.${voteHours > 0 ? ` Voting closes in ${voteHours} hours.` : ''}\n${PUBLIC_URL}`, url: PUBLIC_URL, ping: true });
  if (notifyOn('voting', 'push')) pushTo(pushMembers(), { title: 'Genre voting is open', body: `A new round has started. Vote on the genre for the next movie.${voteHours > 0 ? ` Voting closes in ${voteHours} hours.` : ''}`, url: '/', tag: `vote-${weekId}` });
  if (!notifier.emailReady() || !notifyOn('voting', 'email')) return;
  const subject = `${CLUB_NAME}: genre voting is open`;
  for (const u of db.prepare("SELECT username, contact_email FROM users WHERE notify_email = 1 AND away = 0 AND contact_email != ''").all()) {
    const text = `Hi ${u.username}, a new round has started. Vote on the genre for the next movie: ${PUBLIC_URL}\n\n${voteHours > 0 ? `Voting closes in ${voteHours} hours, or sooner once everyone in the pick rotation has voted.` : 'Once everyone in the pick rotation has voted,'} The winning genre is locked in and the next person in line picks a movie.`;
    notifier.sendEmail(u.contact_email, { subject, text }).catch((e) => console.warn(`Could not email ${u.username} that voting is open: ${e.message}`));
  }
}

function tell(userId, kind, w, left) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u || u.away) return;
  if (u.notify_email && notifyOn(kind, 'email')) notifier.notifyUser(u, turnMessage(kind, u, w, left)).catch(() => {}); // fire and forget; failures are logged inside
  if (!notifyOn(kind, 'push')) return;
  const hours = notifier.timing().pickHours;
  const genre = w.genre ? `The genre is ${w.genre}.` : '';
  const msg = kind === 'turn' ? { title: "It's your turn to pick a movie", body: `${genre}${hours > 0 ? ` You have ${hours} hours.` : ''} Not up for it? You can skip and keep your place.`.trim() }
    : kind === 'reminder' ? { title: `About ${left} hours left to pick`, body: `It's still your turn to pick. ${genre}`.trim() }
      : { title: 'Your turn was skipped', body: 'The time to pick ran out, so the pick moved on. You keep your place for next time.' };
  pushTo([u.id], { ...msg, url: '/', tag: `turn-${w.id}` });
}

/** Starts (or restarts) the turn timer when the picker changes, and sends the "your turn" message once. */
function syncTurn() {
  const w = currentWeek();
  if (!w) return;
  const who = w.status === 'picking' && w.picker_id ? w.picker_id : null;
  if ((w.turn_user_id || null) !== who) {
    db.prepare('UPDATE weeks SET turn_user_id = ?, turn_since = ?, turn_notified_at = NULL, turn_reminded_at = NULL WHERE id = ?')
      .run(who, who ? now() : null, w.id);
  }
  const w2 = currentWeek();
  if (who && !w2.turn_notified_at) {
    db.prepare('UPDATE weeks SET turn_notified_at = ? WHERE id = ?').run(now(), w2.id);
    tell(who, 'turn', w2);
    const hours = notifier.timing().pickHours;
    discord.post('turn', { title: `${nameOf(who)} is up to pick`, text: `The genre is **${w2.genre}**.${hours > 0 ? ` ${nameOf(who)} has ${hours} hours to choose a movie.` : ''}`, url: PUBLIC_URL });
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
  } else if (remindHoursBefore > 0 && remindHoursBefore < pickHours && !w.turn_reminded_at && Date.now() >= due - remindHoursBefore * 3600e3) {
    db.prepare('UPDATE weeks SET turn_reminded_at = ? WHERE id = ?').run(now(), w.id);
    tell(w.picker_id, 'reminder', w, hoursLeft(due - Date.now()));
  }
}
/** Breaks with an end date finish by themselves. */
function endBreaks() {
  const back = db.prepare("SELECT id, username FROM users WHERE away = 1 AND away_until IS NOT NULL AND away_until <= ?").all(new Date().toISOString());
  if (!back.length) return;
  db.prepare("UPDATE users SET away = 0, away_until = NULL WHERE away = 1 AND away_until IS NOT NULL AND away_until <= ?").run(new Date().toISOString());
  console.log(`Back from a break: ${back.map((u) => u.username).join(', ')}`);
  reconcile(); broadcastState();
}
setInterval(() => {
  try { endBreaks(); } catch (e) { console.error('Break check error:', e.message); }
  try { checkRoundEnd(); } catch (e) { console.error('Round timer error:', e.message); }
  try { checkVoteDeadline(); } catch (e) { console.error('Vote timer error:', e.message); }
  try { checkTurnDeadline(); } catch (e) { console.error('Turn timer error:', e.message); }
}, 60_000).unref();
// Radarr downloads are checked every 15 seconds (searching movies only do real work every few hours; see fetcher.js)
setInterval(() => { fetcher.tick().catch((e) => console.error('Radarr check error:', e.message)); }, 15_000).unref();

/** Last round's movie, while its file is still kept: anyone can still watch it (with its own room and chat). */
function previousRound() {
  const cur = currentWeek();
  if (!cur) return null;
  const w = db.prepare("SELECT * FROM weeks WHERE status = 'done' AND movie_id IS NOT NULL AND id < ? ORDER BY id DESC LIMIT 1").get(cur.status === 'done' ? cur.id + 1 : cur.id);
  if (!w) return null;
  if (cur.status !== 'done' && db.prepare('SELECT COUNT(*) c FROM weeks WHERE id > ? AND id < ?').get(w.id, cur.id).c) return null; // only the round right before this one
  const m = getMovie(w.movie_id);
  if (!m || !m.file || !isFile(mediaPath(m.file) || '')) return null;
  // with the default cleanup it leaves when the current round ends; until a movie is picked that date isn't known yet
  const endsWithRound = AUTO_CLEANUP && KEEP_ROUNDS <= 2;
  const until = endsWithRound && cur.status !== 'done' ? roundEndMs(cur) : null;
  return { weekId: w.id, genre: w.genre, picker: nameOf(w.picker_id), movie: movieView(m), endsWithRound, until: until ? new Date(until).toISOString() : null };
}

function buildState(user) {
  const members = db.prepare('SELECT id, username, is_admin, active, away FROM users ORDER BY turn_order, id').all()
    .map((m) => ({ id: m.id, username: m.username, isAdmin: !!m.is_admin, active: !!m.active, away: !!m.away, online: presence.has(m.id) }));
  const out = {
    previous: previousRound(),
    me: {
      id: user.id, username: user.username, isAdmin: !!user.is_admin,
      onboarded: !!user.onboarded, inRotation: !!user.active, away: !!user.away, awayUntil: user.away ? user.away_until : null,
      notifyEmail: !!user.notify_email, contactEmail: user.contact_email || '',
    },
    notify: { emailReady: notifier.emailReady() },
    club: { discordInvite: discord.invite() },
    members,
    searchEnabled: tmdb.enabled,
    week: null,
  };
  const w = currentWeek();
  if (!w) return out;

  const week = { id: w.id, status: w.status, genre: w.genre, picker: w.picker_id ? userBrief(w.picker_id) : null,
    startedAt: w.created_at, dueAt: roundEndMs(w) ? new Date(roundEndMs(w)).toISOString() : null };

  if (w.status === 'voting') {
    const votes = db.prepare('SELECT genre, COUNT(*) n FROM genre_votes WHERE week_id = ? GROUP BY genre').all(w.id);
    const vmap = new Map(votes.map((v) => [v.genre.toLowerCase(), v.n]));
    const mine = db.prepare('SELECT genre FROM genre_votes WHERE week_id = ? AND user_id = ?').get(w.id, user.id);
    const voters = new Set(db.prepare('SELECT user_id FROM genre_votes WHERE week_id = ?').all(w.id).map((r) => r.user_id));
    week.voting = {
      genres: GENRE_NAMES.map((g) => ({ genre: g, votes: vmap.get(g.toLowerCase()) || 0 })),
      myVote: mine ? mine.genre : null,
      waitingOn: activeUsersOrdered().filter((u) => !voters.has(u.id)).map((u) => u.username),
      deadlineAt: voteDeadlineMs(w) ? new Date(voteDeadlineMs(w)).toISOString() : null,
    };
  }

  if (w.status === 'picking') {
    const skipped = new Set(db.prepare('SELECT user_id FROM week_skips WHERE week_id = ?').all(w.id).map((r) => r.user_id));
    week.picking = {
      queue: activeUsersOrdered().map((u) => ({ id: u.id, username: u.username, skipped: skipped.has(u.id) })),
      allSkipped: !w.picker_id,
      locked: !!w.picker_locked,
    };
    const dl = deadlineMs(w, notifier.timing().pickHours);
    if (w.picker_id && dl) { week.picking.turnSince = w.turn_since; week.picking.deadlineAt = new Date(dl).toISOString(); }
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
        week.myReview = db.prepare('SELECT rating, body FROM reviews WHERE movie_id = ? AND user_id = ?').get(m.id, user.id) || null;
        const st = db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(m.id);
        week.stats = week.myReview ? st : { n: st.n, avg: null }; // no peeking at the score before you've rated
      }
      if (w.status === 'watching' || w.status === 'awaiting') {
        week.watchNights = watchNights(w).map((x) => ({ n: x.n, at: x.at.toISOString(), label: schedule.describe(x.at, CLUB_TZ), past: x.at.getTime() + NIGHT_LENGTH_MS < Date.now() }));
        const win = secondNightWindow(w);
        if (win && (user.id === w.picker_id || user.is_admin)) week.secondNight = { canEdit: true, from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString(), suggest: win.suggest ? new Date(win.suggest).toISOString() : null };
      }
    }
  }
  out.week = week;
  return out;
}

// ───────────────────────── auth routes ─────────────────────────
app.get('/healthz', (req, res) => res.send('ok'));
app.get('/api/config', (req, res) => res.json({ clubName: CLUB_NAME, intervalDays: INTERVAL_DAYS, authName: PROVIDER_NAME, voteHours: notifier.timing().voteHours, keepRounds: AUTO_CLEANUP ? KEEP_ROUNDS : 0 }));

// ── sign-in with the identity provider (Authentik) ──
const pendingLogins = new Map(); // state -> { nonce, verifier, exp }
setInterval(() => { const t = Date.now(); for (const [k, v] of pendingLogins) if (v.exp < t) pendingLogins.delete(k); }, 60_000).unref();

function authPage(res, status, title, message) {
  res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title><link rel="stylesheet" href="/style.css"></head><body><main style="max-width:30rem;margin:12vh auto;padding:0 1rem">
<div class="card"><h2 style="margin-top:0">${escHtml(title)}</h2><p class="muted">${escHtml(message)}</p>
<p><a class="btn primary" href="/auth/login">Try again</a></p></div></main></body></html>`);
}
const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

app.get('/auth/login', rateLimit(120, 15 * 60_000), ah(async (req, res) => {
  try {
    const b = await oidc.begin();
    pendingLogins.set(b.state, { nonce: b.nonce, verifier: b.verifier, exp: Date.now() + 10 * 60_000 });
    res.cookie('mc_oidc', b.state, { httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE, maxAge: 10 * 60_000, path: '/auth' });
    res.redirect(b.url);
  } catch (e) {
    console.error('Sign-in start failed:', e.message);
    authPage(res, 502, `Can't reach ${PROVIDER_NAME}`, e.expose ? e.message : 'Something went wrong starting sign-in.');
  }
}));

app.get('/auth/callback', rateLimit(120, 15 * 60_000), ah(async (req, res) => {
  const { code, state, error, error_description: desc } = req.query;
  const cookieState = parseCookies(req.headers.cookie).mc_oidc;
  res.clearCookie('mc_oidc', { path: '/auth' });
  if (error) return authPage(res, 403, 'Sign-in was not completed', String(desc || error).slice(0, 200));
  const p = typeof state === 'string' ? pendingLogins.get(state) : null;
  if (p) pendingLogins.delete(state);
  if (!code || !p || p.exp < Date.now() || cookieState !== state) {
    return authPage(res, 400, 'That sign-in link expired', 'Start again from the sign-in page. If this keeps happening, check that PUBLIC_URL is the address you open the site at.');
  }
  try {
    const claims = await oidc.finish({ code: String(code), verifier: p.verifier, nonce: p.nonce });
    if (ADMIN_GROUP && !Array.isArray(claims.groups)) console.warn(`The sign-in for ${claims.preferred_username || claims.sub} had no "groups" claim, so they are not an admin. In Authentik, make sure the application's scopes include the "profile" mapping.`);
    const { user, created } = memberStore.signIn(claims);
    createSession(res, user.id);
    if (created) { reconcile(); broadcastState(); }
    res.redirect('/?signed_in=1'); // the app strips this; if it is still there after a failed session check, the cookie did not stick
  } catch (e) {
    console.error('Sign-in failed:', e.message);
    authPage(res, e.status || 502, 'Sign-in failed', e.expose ? e.message : 'Something went wrong. Try again.');
  }
}));

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie).mc_session;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(sha(token));
  res.clearCookie('mc_session', { path: '/' });
  res.json({ ok: true });
});

// ── my settings: pick rotation + reminders ──
app.put('/api/me/prefs', auth, (req, res) => {
  const b = req.body || {};
  const inRotation = b.inRotation === true;
  const contactEmail = String(b.contactEmail || '').trim();
  const notifyEmail = b.notifyEmail === true;
  if (contactEmail && !EMAIL_RE.test(contactEmail)) throw new HttpError(400, 'That email address does not look right');
  if (notifyEmail && !contactEmail) throw new HttpError(400, 'Enter an email address to get email reminders');
  // away mode (optional in the request, so older screens keep working)
  let away = !!req.user.away, awayUntil = req.user.away_until || null;
  if (b.away !== undefined) {
    away = b.away === true;
    awayUntil = null;
    if (away && b.awayUntil) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(b.awayUntil));
      if (!m) throw new HttpError(400, 'Pick a valid date to come back');
      const at = schedule.zonedInstant(+m[1], +m[2], +m[3], 0, 0, CLUB_TZ);
      if (at.getTime() <= Date.now()) throw new HttpError(400, 'The date to come back has to be in the future');
      if (at.getTime() > Date.now() + 366 * 86400e3) throw new HttpError(400, 'Pick a date within the next year, or choose "until I turn it off"');
      awayUntil = at.toISOString();
    }
  }
  db.prepare('UPDATE users SET onboarded = 1, active = ?, notify_email = ?, contact_email = ?, away = ?, away_until = ? WHERE id = ?')
    .run(inRotation ? 1 : 0, notifyEmail ? 1 : 0, contactEmail, away ? 1 : 0, away ? awayUntil : null, req.user.id);
  if (!inRotation || away) db.prepare('UPDATE weeks SET picker_locked = 0 WHERE picker_id = ? AND id = (SELECT MAX(id) FROM weeks)').run(req.user.id);
  ok(res);
});

app.get('/api/me', auth, (req, res) =>
  res.json({ id: req.user.id, username: req.user.username, isAdmin: !!req.user.is_admin }));

app.get('/api/state', auth, (req, res) => res.json(buildState(req.user)));

// ───────────────────────── week flow ─────────────────────────
const ok = (res) => { reconcile(); broadcastState(); res.json({ ok: true }); };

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
    'INSERT INTO genre_votes(week_id, user_id, genre) VALUES (?,?,?) ON CONFLICT(week_id, user_id) DO UPDATE SET genre = excluded.genre'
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
    db.prepare("UPDATE weeks SET status = 'voting', genre = NULL, picker_id = NULL, picker_locked = 0, voting_since = ?, vote_reminded_at = NULL WHERE id = ?").run(now(), w.id);
  })();
  ok(res);
});

app.post('/api/week/skip', auth, (req, res) => {
  const w = currentWeek();
  if (!w || w.status !== 'picking') throw new HttpError(400, 'Not in the picking phase');
  if (!w.picker_id) throw new HttpError(400, 'Nobody is left to skip');
  if (w.picker_id !== req.user.id && !req.user.is_admin) throw new HttpError(403, "It isn't your turn");
  db.prepare('INSERT OR IGNORE INTO week_skips(week_id, user_id) VALUES (?,?)').run(w.id, w.picker_id);
  db.prepare('UPDATE weeks SET picker_locked = 0 WHERE id = ?').run(w.id);
  ok(res);
});

// Admin: hand the pick to a specific member (anyone, even someone out of the rotation). Their 48 hours start now.
app.post('/api/week/set-picker', auth, adminOnly, (req, res) => {
  const w = currentWeek();
  if (!w || w.status !== 'picking') throw new HttpError(400, 'You can change whose turn it is while the club is picking a movie');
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

app.post('/api/week/pick', auth, ah(async (req, res) => {
  const w0 = currentWeek();
  if (!w0 || w0.status !== 'picking') throw new HttpError(400, 'Not in the picking phase');
  if (w0.picker_id !== req.user.id && !req.user.is_admin) throw new HttpError(403, "It isn't your turn");
  const tmdbId = Number((req.body || {}).tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) throw new HttpError(400, 'Choose a movie from the search results');

  const d = await tmdb.details(tmdbId);
  const g = genreByName(w0.genre);
  if (!g || !d.genreIds.includes(g.id)) throw new HttpError(400, `The current round's genre is ${w0.genre}, and TMDB doesn't list “${d.title}” under it`);

  const w = currentWeek(); // re-read: the turn may have changed while we waited on TMDB
  if (!w || w.id !== w0.id || w.status !== 'picking' || w.picker_id !== w0.picker_id) {
    throw new HttpError(409, 'The turn just changed. Refresh and try again');
  }
  let m = db.prepare('SELECT * FROM movies WHERE tmdb_id = ?').get(tmdbId);
  if (m && m.used) throw new HttpError(400, 'The club has already watched that one');

  const steppedIn = w.picker_id ? 0 : 1; // everyone skipped and an admin chose for the club
  const pickerId = w.picker_id || req.user.id;
  db.transaction(() => {
    if (!m) {
      const info = db.prepare('INSERT INTO movies(tmdb_id, title, year, description, poster, runtime) VALUES (?,?,?,?,?,?)')
        .run(d.tmdbId, d.title, d.year, d.overview, d.posterUrl, d.runtime);
      m = { id: info.lastInsertRowid };
    } else if (d.runtime) db.prepare('UPDATE movies SET runtime = ? WHERE id = ?').run(d.runtime, m.id);
    db.prepare('UPDATE movies SET used = 1 WHERE id = ?').run(m.id);
    db.prepare("UPDATE weeks SET status = 'awaiting', movie_id = ?, picker_id = ?, stepped_in = ?, picked_at = ? WHERE id = ?")
      .run(m.id, pickerId, steppedIn, now(), w.id);
  })();
  const auto = radarr.enabled() && radarr.config().autoStart;
  tellAdminsToLoad(m.id, pickerId, w.genre, auto);
  if (auto) fetcher.start(m.id).catch((e) => console.warn(`Radarr: ${e.message}`));
  ok(res);
}));

/**
 * The pick is being changed: stop its conversion and remove what the app made for it, so nothing is left taking up
 * space (cleanup only knows about movies that are still in the list). The video itself is deleted only if the app
 * fetched it (Radarr download or library copy); a file someone put in the media folder by hand is left alone.
 */
function dropPickFiles(m) {
  transcoder.cancel(m.id);
  transcoder.remove(m.play_file); transcoder.remove(m.subs_file); transcoder.remove(m.hls_dir);
  settings.set(`subs.auto.${m.id}`, null);
  const abs = mediaPath(m.file);
  if (!abs || !m.fetched) return;
  try { if (isFile(abs)) fs.unlinkSync(abs); } catch (e) { console.warn(`Could not delete the file of the changed pick “${m.title}”: ${e.code || e.message}`); return; }
  for (const f of sideSubs(abs)) { try { fs.unlinkSync(f); } catch { /* none */ } }
  const dir = path.dirname(abs);
  if (dir !== MEDIA_DIR && dir.startsWith(MEDIA_DIR + path.sep)) { try { fs.rmdirSync(dir); } catch { /* not empty: leave it */ } }
  console.log(`Removed the files of the changed pick “${m.title}”`);
}

app.post('/api/week/unpick', auth, adminOnly, (req, res) => {
  const w = currentWeek();
  if (!w || w.status !== 'awaiting') throw new HttpError(400, 'There is no pick waiting for a file');
  const m = db.prepare('SELECT * FROM movies WHERE id = ?').get(w.movie_id);
  if (m) {
    fetcher.stop(m.id, { forget: true }).catch(() => {}); // cancel a Radarr download or library copy for the old pick
    dropPickFiles(m);
  }
  db.transaction(() => {
    db.prepare("UPDATE weeks SET status = 'picking', movie_id = NULL, picked_at = NULL, stepped_in = 0, watch_night2 = NULL WHERE id = ?").run(w.id);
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
  {
    const m = getMovie(w.movie_id);
    const st = db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(w.movie_id);
    if (m) discord.post('recap', { title: `That's a wrap: ${m.year ? `${m.title} (${m.year})` : m.title}`, image: publicPoster(m), url: PUBLIC_URL,
      text: st.n ? `Average score **${st.avg.toFixed(1)} out of 5** from ${st.n} review${st.n === 1 ? '' : 's'}. Late reviews are always welcome.` : 'No reviews this time. Late reviews are always welcome.' });
  }
  tellVotingOpen(next);
}

// ───────────────────────── reviews ─────────────────────────
app.get('/api/movies/:id/reviews', auth, (req, res) => {
  const m = getMovie(req.params.id);
  if (!m || !m.used) throw new HttpError(404, 'Movie not found');
  const w = currentWeek();
  const isCurrent = w && w.status === 'watching' && w.movie_id === m.id;
  const mine = db.prepare('SELECT 1 FROM reviews WHERE movie_id = ? AND user_id = ?').get(m.id, req.user.id);
  const stats = db.prepare('SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE movie_id = ?').get(m.id);
  if (isCurrent && !mine) return res.json({ hidden: true, stats }); // no spoilers until you've rated
  const reviews = db.prepare(
    `SELECT r.rating, r.body, r.updated_at, u.username FROM reviews r JOIN users u ON u.id = r.user_id
     WHERE r.movie_id = ? ORDER BY r.updated_at DESC`
  ).all(m.id);
  res.json({ hidden: false, stats, reviews });
});

app.put('/api/movies/:id/review', auth, (req, res) => {
  const m = getMovie(req.params.id);
  if (!m || !m.used) throw new HttpError(404, 'Movie not found');
  const rating = Number((req.body || {}).rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, 'Pick a rating from 1 to 5 stars');
  const body = String((req.body || {}).body || '').trim().slice(0, 2000);
  db.prepare(
    `INSERT INTO reviews(movie_id, user_id, rating, body, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(movie_id, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`
  ).run(m.id, req.user.id, rating, body, now());
  broadcastState();
  res.json({ ok: true });
});

app.get('/api/history', auth, (req, res) => {
  const rows = db.prepare(
    `SELECT w.id week_id, w.genre, w.picked_at, m.id movie_id, m.title, m.year, m.runtime, m.description, m.poster, u.username picker,
            (SELECT AVG(rating) FROM reviews r WHERE r.movie_id = m.id) avg,
            (SELECT COUNT(*)    FROM reviews r WHERE r.movie_id = m.id) n,
            (SELECT rating      FROM reviews r WHERE r.movie_id = m.id AND r.user_id = ?) mine
     FROM weeks w JOIN movies m ON m.id = w.movie_id LEFT JOIN users u ON u.id = w.picker_id
     WHERE w.status = 'done' ORDER BY w.id DESC`
  ).all(req.user.id);
  res.json(rows.map((r) => ({
    weekId: r.week_id, movieId: r.movie_id, title: r.title, year: r.year, runtime: r.runtime || null, genre: r.genre,
    description: r.description, posterUrl: posterUrl({ id: r.movie_id, poster: r.poster }),
    picker: r.picker, pickedAt: r.picked_at, avg: r.avg, n: r.n, mine: r.mine,
  })));
});

// ───────────────────────── movie search (TMDB) ─────────────────────────
app.get('/api/tmdb/search', auth, ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const page = Math.max(1, Math.min(Number(req.query.page) || 1, 20));
  const w = currentWeek();
  if (!w || w.status !== 'picking') throw new HttpError(400, 'Searching opens when it is time to pick');
  const r = await tmdb.search({ q, genreId: genreByName(w.genre).id, page });
  const watched = new Set(db.prepare('SELECT tmdb_id FROM movies WHERE tmdb_id IS NOT NULL').all().map((k) => k.tmdb_id));
  res.json({
    page: r.page, totalPages: r.totalPages,
    results: r.results.map(({ genreIds, ...m }) => ({ ...m, state: watched.has(m.tmdbId) ? 'watched' : '' })), // eslint-disable-line no-unused-vars
  });
}));

// ───────────────────────── library (admin) ─────────────────────────
function walk(dir, depth = 0, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 3) walk(p, depth + 1, out); }
    else out.push(path.relative(MEDIA_DIR, p).split(path.sep).join('/'));
  }
  return out;
}

app.get('/api/admin/files', auth, adminOnly, (req, res) => {
  const all = walk(MEDIA_DIR).sort((a, b) => a.localeCompare(b));
  const inLib = new Set(db.prepare('SELECT file FROM movies WHERE file IS NOT NULL').all().map((r) => r.file));
  res.json({ videos: all.filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase())).map((f) => ({ file: f, inLibrary: inLib.has(f) })) });
});

const getMovie = (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(Number(id));

app.get('/api/movies', auth, adminOnly, (req, res) => {
  const rows = db.prepare(
    `SELECT m.*, (SELECT COUNT(*) FROM reviews r WHERE r.movie_id = m.id) reviews
     FROM movies m ORDER BY m.used, m.title COLLATE NOCASE`
  ).all();
  res.json(rows.map((m) => ({
    id: m.id, tmdbId: m.tmdb_id, title: m.title, year: m.year, file: m.file, posterUrl: posterUrl(m),
    used: !!m.used, reviews: m.reviews, fileExists: m.file ? isFile(mediaPath(m.file) || '') : false, prep: prepView(m),
    subs: m.file ? subsInfo(m) : null,
  })));
});

function validFile(file, selfId) {
  const rel = String(file || '').trim().replace(/\\/g, '/');
  const abs = mediaPath(rel);
  if (!rel || !abs || !isFile(abs) || !VIDEO_EXT.has(path.extname(rel).toLowerCase())) {
    throw new HttpError(400, 'Choose a video file from the media folder');
  }
  const dup = db.prepare('SELECT title FROM movies WHERE file = ? AND id IS NOT ?').get(rel, selfId);
  if (dup) throw new HttpError(400, `That file is already attached to “${dup.title}”`);
  return rel;
}

const isReady = (m) => !!m.file && (m.prep_status || 'ready') === 'ready';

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
  pushTimer = setTimeout(() => { pushTimer = null; lastPush = Date.now(); broadcastState(); }, Math.max(0, 1500 - (Date.now() - lastPush)));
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
  db.prepare("UPDATE movies SET prep_status = 'preparing', prep_progress = 0, prep_error = '', prep_note = 'Checking the file…', play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL WHERE id = ?").run(m.id);
  transcoder.remove(old.play); transcoder.remove(old.subs); transcoder.remove(old.hls);
  transcoder.submit(m.id, abs, path.extname(abs), {
    onPlan: (p) => {
      const note = p.shrink ? 'Made smaller for streaming' : { direct: 'Plays as is', remux: 'Repackaged for the browser', audio: 'Sound converted to stereo', video: 'Converted for the browser' }[p.action];
      db.prepare('UPDATE movies SET prep_note = ? WHERE id = ?').run(p.action === 'direct' ? 'Checking the file…' : 'Converting file for stream', m.id);
      broadcastState();
    },
    onProgress: (f) => {
      db.prepare('UPDATE movies SET prep_progress = ? WHERE id = ?').run(f, m.id);
      pushStateSoon();
    },
    onStage: (stage) => {
      if (stage === 'ladder') { db.prepare("UPDATE movies SET prep_note = 'Converting file for stream' WHERE id = ?").run(m.id); pushStateSoon(); }
    },
    onDone: ({ action, shrink, file, subs, hls }) => {
      const note = shrink ? 'Made smaller for streaming' : { direct: 'Plays as is', remux: 'Repackaged for the browser', audio: 'Sound converted to stereo', video: 'Converted for the browser' }[action];
      db.prepare("UPDATE movies SET prep_status = 'ready', prep_progress = 1, prep_error = '', prep_note = ?, play_file = ?, subs_file = ?, hls_dir = ?, hls_levels = ? WHERE id = ?")
        .run(note, file, subs, hls ? hls.dir : null, hls ? JSON.stringify(hls.levels) : null, m.id);
      autoSubs(m.id, fingerprint); // takes a moment; the round doesn't wait for it
      if (file) keepOnlyConverted(getMovie(m.id));
      afterReady(m.id);
    },
    onFail: (message) => {
      db.prepare("UPDATE movies SET prep_status = 'failed', prep_error = ? WHERE id = ?").run(String(message).slice(0, 300), m.id);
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
  const orig = mediaPath(m.file), conv = convertedPath(m.play_file);
  if (!orig || !conv || !isFile(conv)) return;
  const target = path.join(path.dirname(orig), path.basename(orig, path.extname(orig)) + path.extname(conv));
  const tmp = target + '.part';
  try {
    try { fs.renameSync(conv, tmp); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.copyFileSync(conv, tmp); fs.unlinkSync(conv); // the converted folder is on another drive
    }
    if (isFile(orig)) fs.unlinkSync(orig);
    fs.renameSync(tmp, target);
  } catch (e) {
    console.warn(`Could not swap in the converted file for “${m.title}”: ${e.message}. Keeping both.`);
    try { if (isFile(tmp) && !isFile(conv)) fs.renameSync(tmp, conv); } catch { /* leave it */ }
    return;
  }
  const rel = path.relative(MEDIA_DIR, target).split(path.sep).join('/');
  db.prepare('UPDATE movies SET file = ?, play_file = NULL WHERE id = ?').run(rel, m.id);
  console.log(`Kept only the converted file for “${m.title}” (${rel}).`);
}

// ── automatic cleanup: only the current and the previous round's movie keep their files ──
const AUTO_CLEANUP = (process.env.AUTO_CLEANUP || 'true').toLowerCase() !== 'false';
const KEEP_ROUNDS = Math.max(1, Math.round(Number(process.env.KEEP_ROUNDS) || 2));
const cleanupWarned = new Set();
let lastCleanup = null; // { at, removed } for the status card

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
    const keep = new Set(db.prepare('SELECT movie_id FROM weeks ORDER BY id DESC LIMIT ?').all(KEEP_ROUNDS).map((r) => r.movie_id).filter(Boolean));
    for (const m of db.prepare('SELECT * FROM movies WHERE file IS NOT NULL AND used = 1').all()) {
      if (keep.has(m.id)) continue;
      const abs = mediaPath(m.file);
      transcoder.cancel(m.id);
      if (abs && isFile(abs)) {
        try { fs.unlinkSync(abs); } catch (e) {
          if (!cleanupWarned.has(m.id)) { cleanupWarned.add(m.id); console.warn(`Could not delete the old file for “${m.title}” (${e.code || e.message}). The media folder needs to be writable by the app.`); }
          continue; // leave everything as it was; it is retried later
        }
      }
      if (abs) {
        const base = abs.slice(0, abs.length - path.extname(abs).length);
        for (const f of sideSubs(abs)) { try { fs.unlinkSync(f); } catch { /* none */ } }
        const dir = path.dirname(abs);
        if (dir !== MEDIA_DIR && dir.startsWith(MEDIA_DIR + path.sep)) { try { fs.rmdirSync(dir); } catch { /* not empty: leave it */ } }
      }
      transcoder.remove(m.play_file); transcoder.remove(m.subs_file); transcoder.remove(m.hls_dir);
      db.prepare("UPDATE movies SET file = NULL, play_file = NULL, subs_file = NULL, hls_dir = NULL, hls_levels = NULL, prep_status = NULL, prep_progress = 0, prep_error = '', prep_note = '' WHERE id = ?").run(m.id);
      removed.push(m.title);
    }
    // converted files nothing refers to any more (left over from a failed or replaced job)
    const used = new Set();
    for (const r of db.prepare('SELECT play_file, subs_file, hls_dir FROM movies').all()) { for (const k of ['play_file', 'subs_file', 'hls_dir']) if (r[k]) used.add(r[k]); }
    let names = [];
    try { names = fs.readdirSync(CONVERT_DIR); } catch { /* no folder yet */ }
    for (const f of names) {
      if (used.has(f)) continue;
      try { if (Date.now() - fs.statSync(path.join(CONVERT_DIR, f)).mtimeMs > 24 * 3600e3) fs.rmSync(path.join(CONVERT_DIR, f), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch (e) { console.error('Cleanup of old movies failed:', e.message); }
  lastCleanup = { at: new Date().toISOString(), removed };
  if (removed.length) { console.log(`Removed the files of older movies: ${removed.join(', ')}`); broadcastState(); }
  return removed;
}

/** Attach or change a movie's video file, then get it ready to play. */
function attachFile(m, file, { fetched = false } = {}) {
  const rel = validFile(file, m.id);
  db.prepare('UPDATE movies SET file = ?, fetched = ? WHERE id = ?').run(rel, fetched ? 1 : 0, m.id);
  prepareMovie(getMovie(m.id));
}

// ── Subtitles: what a movie has, search OpenSubtitles, download, upload your own, delete ──
const SUB_LANG = /^[a-z]{2}(-[a-z]{2})?$/;
/** Where a movie's subtitles come from: a file next to the video ('file'), the video itself ('embedded'), or none. */
function subsInfo(m) {
  const abs = mediaPath(m.file);
  const side = abs ? sideSubs(abs).filter(isFile) : [];
  const own = convertedPath(m.subs_file);
  const embedded = !!(own && isFile(own));
  const auto = settings.get(`subs.auto.${m.id}`, null);
  return { has: !!(side.length || embedded), source: side.length ? 'file' : embedded ? 'embedded' : null, name: side[0] ? path.basename(side[0]) : null, note: side.length ? (m.subs_note || '') : '', auto: !side.length && !embedded && auto && auto.result !== 'added' ? auto.text : '' };
}
function subsMovie(req) {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Movie not found');
  if (!m.file || !mediaPath(m.file)) throw new HttpError(400, 'Attach a video file to this movie first');
  return m;
}
/** Saves subtitles next to the video (replacing any that are there) as "<video name>.<language>.srt|.vtt". */
function saveSubs(m, buf, { ext = '.srt', lang = 'en', note = '' }) {
  const abs = mediaPath(m.file);
  const dir = path.dirname(abs), base = path.basename(abs, path.extname(abs));
  fs.mkdirSync(dir, { recursive: true }); // the original video may have been deleted after conversion, folder and all
  for (const f of sideSubs(abs)) { try { fs.unlinkSync(f); } catch { /* gone */ } }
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
  const record = (result, text) => settings.set(`subs.auto.${id}`, { at: now(), result, text: String(text).slice(0, 200) });
  try {
    m0 = getMovie(id);
    if (!m0 || !subtitles.autoOn() || !m0.tmdb_id || !m0.file || findSubs(m0)) return;
    const fileName = path.basename(m0.file);
    const pick = autoPick(await subtitles.search({ tmdbId: m0.tmdb_id, lang: 'en', hash, fileName }), fileName);
    if (!pick) { record('none', 'No close enough English match was found automatically'); console.log(`Automatic subtitles for ${m0.title}: no close enough match, skipped`); return; }
    const d = await subtitles.download(pick.fileId);
    const m = getMovie(id);
    if (!m || !m.file || findSubs(m)) return; // someone added subtitles in the meantime
    if (!d.buf.toString('latin1').includes('-->')) throw new Error("the download wasn't a subtitle file");
    saveSubs(m, d.buf, { ext: '.srt', lang: 'en', note: `OpenSubtitles (automatic): ${pick.release}` });
    record('added', pick.reason);
    console.log(`Automatic subtitles for ${m.title}: added ${pick.release} (${pick.reason})`);
  } catch (e) {
    try { record('error', `Couldn't fetch subtitles automatically: ${e.message}`); } catch { /* the note is only for the Library */ }
    console.warn(`Automatic subtitles for ${m0 ? m0.title : `movie ${id}`} failed: ${e.message}`);
  }
}

app.get('/api/movies/:id/subs', auth, adminOnly, (req, res) => {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Movie not found');
  res.json({ ...(m.file ? subsInfo(m) : { has: false, source: null, name: null, note: '' }), canAdd: !!(m.file && mediaPath(m.file)), tmdbId: m.tmdb_id || null, search: subtitles.view() });
});
app.get('/api/movies/:id/subs/search', auth, adminOnly, rateLimit(60, 3600e3), ah(async (req, res) => {
  const m = subsMovie(req);
  if (!m.tmdb_id) throw new HttpError(400, "This movie has no TMDB id, so it can't be looked up");
  const lang = String(req.query.lang || 'en').toLowerCase();
  if (!SUB_LANG.test(lang)) throw new HttpError(400, 'Unknown language');
  const abs = mediaPath(m.file);
  const hash = isFile(abs) ? osHash(abs) : null; // the original video, if it's still there, for exact matches
  try {
    res.json({ results: await subtitles.search({ tmdbId: m.tmdb_id, lang, hash, fileName: path.basename(m.file) }), hashUsed: !!hash, quota: subtitles.view().quota });
  } catch (e) { throw new HttpError(e.status === 400 ? 400 : 502, e.message); }
}));
app.post('/api/movies/:id/subs/download', auth, adminOnly, rateLimit(30, 3600e3), ah(async (req, res) => {
  const m = subsMovie(req);
  const b = req.body || {};
  const fileId = Number(b.fileId);
  const lang = String(b.lang || 'en').toLowerCase();
  if (!Number.isInteger(fileId) || fileId <= 0) throw new HttpError(400, 'Choose subtitles first');
  if (!SUB_LANG.test(lang)) throw new HttpError(400, 'Unknown language');
  let d;
  try { d = await subtitles.download(fileId); } catch (e) { throw new HttpError(e.status === 400 ? 400 : 502, e.message); }
  const text = d.buf.toString('latin1');
  if (!text.includes('-->')) throw new HttpError(502, "That download wasn't a subtitle file");
  const saved = saveSubs(m, d.buf, { ext: '.srt', lang, note: `OpenSubtitles: ${String(b.release || d.fileName || '').slice(0, 200)}` });
  console.log(`${req.user.username} added subtitles to ${m.title} from OpenSubtitles (${path.basename(saved)})`);
  res.json({ ok: true, ...subsInfo(getMovie(m.id)), remaining: d.remaining, resetAt: d.resetAt });
}));
app.post('/api/movies/:id/subs/upload', auth, adminOnly, rateLimit(30, 3600e3), (req, res) => {
  const m = subsMovie(req);
  const b = req.body || {};
  const name = String(b.name || '');
  const ext = path.extname(name).toLowerCase();
  if (ext !== '.srt' && ext !== '.vtt') throw new HttpError(400, 'Choose an .srt or .vtt subtitle file');
  const buf = Buffer.from(String(b.data || ''), 'base64');
  if (!buf.length) throw new HttpError(400, 'That file is empty');
  if (buf.length > 5 * 1024 * 1024) throw new HttpError(400, 'That file is too big for a subtitle file');
  if (!buf.toString('latin1').includes('-->')) throw new HttpError(400, "That doesn't look like a subtitle file (no timings found)");
  const lang = SUB_LANG.test(String(b.lang || '')) ? String(b.lang) : 'en';
  const saved = saveSubs(m, buf, { ext, lang, note: `Uploaded: ${path.basename(name).slice(0, 200)}` });
  console.log(`${req.user.username} uploaded subtitles for ${m.title} (${path.basename(saved)})`);
  res.json({ ok: true, ...subsInfo(getMovie(m.id)) });
});
app.delete('/api/movies/:id/subs', auth, adminOnly, (req, res) => {
  const m = subsMovie(req);
  const abs = mediaPath(m.file);
  for (const f of sideSubs(abs)) { try { fs.unlinkSync(f); } catch { /* gone */ } }
  const own = convertedPath(m.subs_file); // the copy pulled out of the video itself
  if (own) { try { fs.unlinkSync(own); } catch { /* gone */ } }
  db.prepare("UPDATE movies SET subs_file = NULL, subs_note = '' WHERE id = ?").run(m.id);
  console.log(`${req.user.username} deleted the subtitles of ${m.title}`);
  broadcastState();
  res.json({ ok: true, ...subsInfo(getMovie(m.id)) });
});

app.put('/api/movies/:id', auth, adminOnly, (req, res) => {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Movie not found');
  const rel = validFile((req.body || {}).file, m.id);
  if (fetcher.isActive(m.id)) fetcher.stop(m.id).catch(() => {}); // a file added by hand wins over a Radarr download
  attachFile(m, rel);
  ok(res);
});

// ── Radarr ──
const fetcher = createFetcher({
  db, radarr, mediaDir: MEDIA_DIR, libraryDir: LIBRARY_DIR, getMovie,
  attach: (movieId, rel) => attachFile(getMovie(movieId), rel, { fetched: true }),
  onChange: pushStateSoon,
  notifyAdmins: (subject, text) => {
    discord.post('picked', { title: subject, text, url: PUBLIC_URL });
    if (notifyOn('radarr', 'push')) pushTo(pushAdmins(), { title: subject, body: String(text).split('\n')[0].slice(0, 200), url: '/' });
    if (!notifier.emailReady() || !notifyOn('radarr', 'email')) return;
    for (const a of db.prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != ''").all()) {
      notifier.sendEmail(a.contact_email, { subject: `${CLUB_NAME}: ${subject}`, text: `${text}\n\n${PUBLIC_URL}` }).catch((e) => console.warn(`Could not email ${a.username}: ${e.message}`));
    }
  },
});

app.post('/api/movies/:id/fetch', auth, adminOnly, ah(async (req, res) => {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Movie not found');
  if (!radarr.enabled()) throw new HttpError(400, 'Radarr is switched off. Turn it on in Settings > Radarr.');
  if (fetcher.isActive(m.id)) await fetcher.stop(m.id); // "search again" starts over cleanly
  await fetcher.start(m.id);
  ok(res);
}));

app.post('/api/movies/:id/fetch/stop', auth, adminOnly, ah(async (req, res) => {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Movie not found');
  await fetcher.stop(m.id);
  ok(res);
}));

// ── Radarr health: checked every 5 minutes while it's on; new problems are emailed to the admins (and posted to Discord) ──
let radarrProblems = { at: null, list: [] };
const alerted = new Map(); // problem text -> when the admins were last told
const mediaWritable = () => { try { fs.accessSync(MEDIA_DIR, fs.constants.W_OK); return true; } catch { return false; } };
async function checkRadarrHealth() {
  if (!radarr.enabled()) { radarrProblems = { at: null, list: [] }; return radarrProblems; }
  const list = await radarrHealth(radarr, { libraryMounted: libraryMounted(), mediaWritable: mediaWritable() });
  const before = new Set(radarrProblems.list.map((p) => p.text));
  radarrProblems = { at: new Date().toISOString(), list };
  const fresh = list.filter((p) => p.level === 'error' && !before.has(p.text) && Date.now() - (alerted.get(p.text) || 0) > 12 * 3600e3);
  if (fresh.length) {
    for (const p of fresh) { alerted.set(p.text, Date.now()); console.warn(`Radarr problem: ${p.text}`); }
    const text = `VHS Time found a problem that will stop movies from being downloaded:\n\n${fresh.map((p) => `• ${p.text}`).join('\n')}\n\nDetails are in Settings > Radarr. Until it's fixed you can still attach files by hand.`;
    discord.post('picked', { title: 'Radarr needs attention', text, url: PUBLIC_URL });
    if (notifyOn('radarr', 'push')) pushTo(pushAdmins(), { title: 'Radarr needs attention', body: fresh.map((p) => p.text).join(' · ').slice(0, 200), url: '/#/settings', tag: 'radarr' });
    if (notifier.emailReady() && notifyOn('radarr', 'email')) {
      for (const a of db.prepare("SELECT username, contact_email FROM users WHERE is_admin = 1 AND contact_email != ''").all()) {
        notifier.sendEmail(a.contact_email, { subject: `${CLUB_NAME}: Radarr needs attention`, text: `${text}\n\n${PUBLIC_URL}` }).catch((e) => console.warn(`Could not email ${a.username}: ${e.message}`));
      }
    }
  }
  if (list.length !== before.size || fresh.length) pushStateSoon();
  return radarrProblems;
}
setInterval(() => { checkRadarrHealth().catch((e) => console.error('Radarr health check error:', e.message)); }, 5 * 60e3).unref();

app.post('/api/admin/radarr/health', auth, adminOnly, ah(async (req, res) => { res.json(await checkRadarrHealth()); }));

app.post('/api/admin/subtitles/test', auth, adminOnly, rateLimit(20, 3600e3), ah(async (req, res) => {
  if (req.body && typeof req.body === 'object') subtitles.save(req.body);
  try { res.json(await subtitles.test()); } catch (e) { throw new HttpError(400, e.message); }
}));

app.post('/api/admin/radarr/test', auth, adminOnly, ah(async (req, res) => {
  const { url, apiKey } = req.body || {};
  try {
    if (url !== undefined || apiKey) radarr.save({ url, apiKey }); // the address and key typed in the form are kept, so Test works before Save
    const out = { ...(await radarr.test()), library: { path: LIBRARY_DIR, mounted: libraryMounted() } };
    out.health = await radarrHealth(radarr, { libraryMounted: libraryMounted(), mediaWritable: mediaWritable() });
    res.json(out);
  } catch (e) { throw new HttpError(400, e.message); }
}));

/** Check and convert again (for a failed job, or a file that was attached before automatic preparation). */
app.post('/api/movies/:id/prepare', auth, adminOnly, (req, res) => {
  const m = getMovie(req.params.id);
  if (!m || !m.file) throw new HttpError(404, 'That movie has no file attached');
  if (!isFile(mediaPath(m.file) || '')) throw new HttpError(400, 'The video file is missing from the media folder');
  prepareMovie(m);
  ok(res);
});

// ───────────────────────── members (admin) ─────────────────────────
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));

app.patch('/api/members/:id', auth, adminOnly, (req, res) => {
  const u = getUser(req.params.id);
  if (!u) throw new HttpError(404, 'Member not found');
  const { active } = req.body || {};
  if (typeof active === 'boolean') {
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, u.id);
    if (!active) db.prepare('UPDATE weeks SET picker_locked = 0 WHERE picker_id = ? AND id = (SELECT MAX(id) FROM weeks)').run(u.id);
  }
  ok(res);
});

// ── Admin emails to members ──
// Each member gets their own email (nobody sees who else got it). Replies go to the admin who sent it, if they have an
// email address in My settings. Who gets it: members with email reminders on (default), everyone with an email address,
// or members picked by hand. Members on a break are left out unless picked by hand.
const memberEmail = (u) => (u.contact_email || u.email || '').trim();
function emailAudience(audience, ids) {
  const all = db.prepare('SELECT id, username, contact_email, email, notify_email, away FROM users ORDER BY turn_order, id').all();
  const pick = new Set((ids || []).map(Number));
  return all.filter((u) => memberEmail(u) && (audience === 'selected' ? pick.has(u.id)
    : audience === 'all' ? !u.away
    : u.notify_email && !u.away));
}
app.get('/api/admin/email/audience', auth, adminOnly, (req, res) => {
  const list = (a) => emailAudience(a).map((u) => u.id);
  res.json({ ready: notifier.emailReady(), reminders: list('reminders'), all: list('all'),
    members: db.prepare('SELECT id, username, contact_email, email, away FROM users ORDER BY turn_order, id').all().map((u) => ({ id: u.id, username: u.username, hasEmail: !!memberEmail(u), away: !!u.away })) });
});
// ── Phone and browser notifications ──
app.get('/api/push', auth, (req, res) => res.json({ publicKey: push.publicKey(), devices: push.count(req.user.id) }));
app.post('/api/push/subscribe', auth, rateLimit(30, 3600e3), (req, res) => {
  try { push.save(req.user.id, req.body && req.body.subscription, deviceOf(req.get('user-agent'))); }
  catch (e) { throw new HttpError(e.status || 400, e.message); }
  res.json({ ok: true, devices: push.count(req.user.id) });
});
app.post('/api/push/unsubscribe', auth, (req, res) => { push.remove(req.user.id, req.body && req.body.endpoint); res.json({ ok: true, devices: push.count(req.user.id) }); });
app.post('/api/push/test', auth, rateLimit(10, 3600e3), ah(async (req, res) => {
  const r = await push.send([req.user.id], { title: `${CLUB_NAME} notifications are on`, body: "This is a test. You'll be told when voting opens, when it's your turn, and when the movie is ready.", url: '/', tag: 'test', urgency: 'high', ttl: 600 });
  res.json({ ok: true, ...r });
}));

// Admins: send your own notification (like Email members). Only members with notifications on can get one.
const pushPeople = () => db.prepare('SELECT u.id, u.username, u.away, (SELECT COUNT(*) FROM push_subs p WHERE p.user_id = u.id) devices FROM users u ORDER BY u.turn_order, u.id').all();
app.get('/api/admin/push/audience', auth, adminOnly, (req, res) => {
  const rows = pushPeople();
  res.json({ all: rows.filter((u) => u.devices && !u.away).map((u) => u.id), members: rows.map((u) => ({ id: u.id, username: u.username, devices: u.devices, away: !!u.away })) });
});
app.post('/api/admin/push', auth, adminOnly, rateLimit(10, 3600e3), ah(async (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').replace(/\s+/g, ' ').trim();
  const body = String(b.body || '').trim();
  if (!title || title.length > 80) throw new HttpError(400, 'Add a title (up to 80 characters)');
  if (!body || body.length > 300) throw new HttpError(400, 'Add a message (up to 300 characters)');
  if (!['all', 'selected'].includes(b.audience)) throw new HttpError(400, 'Choose who to send it to');
  const pick = new Set((Array.isArray(b.userIds) ? b.userIds : []).map(Number));
  const ids = pushPeople().filter((u) => u.devices && (b.audience === 'all' ? !u.away : pick.has(u.id))).map((u) => u.id);
  if (!ids.length) throw new HttpError(400, b.audience === 'selected' ? 'None of them have notifications turned on' : 'Nobody has notifications turned on yet');
  const r = await push.send(ids, { title, body: `${body}\n— ${req.user.username}`, url: '/', tag: `note-${Date.now()}`, urgency: 'high' });
  console.log(`${req.user.username} sent a notification to ${ids.length} member(s): ${r.sent} delivered, ${r.failed} failed`);
  res.json({ ok: true, members: ids.length, ...r });
}));

app.post('/api/admin/email', auth, adminOnly, rateLimit(10, 3600e3), ah(async (req, res) => {
  if (!notifier.emailReady()) throw new HttpError(400, 'Email is not set up yet (Settings > Email)');
  const { subject, body, audience, userIds } = req.body || {};
  const subj = String(subject || '').trim().slice(0, 150), text = String(body || '').trim().slice(0, 5000);
  if (!subj) throw new HttpError(400, 'Add a subject');
  if (!text) throw new HttpError(400, 'Write a message');
  if (!['reminders', 'all', 'selected'].includes(audience)) throw new HttpError(400, 'Choose who gets it');
  const to = emailAudience(audience, userIds);
  if (!to.length) throw new HttpError(400, 'Nobody to send it to: none of those members have an email address');
  const replyTo = memberEmail(req.user) || undefined;
  const full = `${text}\n\n— ${req.user.username}, ${CLUB_NAME}\n${PUBLIC_URL}`;
  const results = await Promise.allSettled(to.map((u) => notifier.sendEmail(memberEmail(u), { subject: `${CLUB_NAME}: ${subj}`, text: full, replyTo })));
  const failed = results.map((r, i) => (r.status === 'rejected' ? to[i].username : null)).filter(Boolean);
  console.log(`${req.user.username} emailed ${to.length - failed.length} member(s): "${subj}"${failed.length ? ` (failed: ${failed.join(', ')})` : ''}`);
  res.json({ sent: to.length - failed.length, failed });
}));

// Removing a member for good. Their votes, reviews, skips, saved spots, sign-ins and TV links go with them (the database
// cascades those); chat messages stay without a name, and rounds they picked keep the movie. If they still have access
// in Authentik, signing in again makes them a brand-new member, so access should be taken away there too.
app.delete('/api/members/:id', auth, adminOnly, (req, res) => {
  const u = getUser(req.params.id);
  if (!u) throw new HttpError(404, 'Member not found');
  if (u.id === req.user.id) throw new HttpError(400, "You can't remove yourself");
  const w = currentWeek();
  db.transaction(() => {
    if (w && w.picker_id === u.id && w.status === 'picking') db.prepare('UPDATE weeks SET picker_locked = 0, turn_user_id = NULL WHERE id = ?').run(w.id); // the turn moves on
    db.prepare('UPDATE weeks SET turn_user_id = NULL WHERE turn_user_id = ?').run(u.id);
    // spelled out (not only left to the database's cascades), so a database made by an older version is cleaned up the same way
    for (const t of ['push_subs', 'cast_passes', 'genre_votes', 'week_skips', 'reviews', 'positions', 'sessions']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(u.id);
    db.prepare('UPDATE chat SET user_id = NULL WHERE user_id = ?').run(u.id);
    db.prepare('UPDATE weeks SET picker_id = NULL WHERE picker_id = ?').run(u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  })();
  for (const sock of io.sockets.sockets.values()) if (sock.user && sock.user.id === u.id) sock.disconnect(true);
  console.log(`${req.user.username} removed ${u.username} from the club.`);
  reconcile();
  broadcastState();
  ok(res);
});

app.post('/api/members/:id/move', auth, adminOnly, (req, res) => {
  const u = getUser(req.params.id);
  if (!u) throw new HttpError(404, 'Member not found');
  const dir = (req.body || {}).dir === 'up' ? -1 : 1;
  const ids = db.prepare('SELECT id FROM users ORDER BY turn_order, id').all().map((r) => r.id);
  const i = ids.indexOf(u.id), j = i + dir;
  if (j >= 0 && j < ids.length) {
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const upd = db.prepare('UPDATE users SET turn_order = ? WHERE id = ?');
    db.transaction(() => ids.forEach((id, idx) => upd.run(idx + 1, id)))();
  }
  ok(res);
});

// ───────────────────────── admin: email and timing settings ─────────────────────────
function settingsView() {
  const m = notifier.mailConfig();
  return {
    mail: { host: m.host, port: m.port, secure: !!m.secure, user: m.user, from: m.from, fromName: m.fromName, hasPassword: notifier.hasPassword(), fromEnv: notifier.usingEnv },
    timing: notifier.timing(),
    emailReady: notifier.emailReady(),
    discord: discord.view(),
    video: (({ maxMbps, maxHeight, ladder }) => ({ maxMbps, maxHeight, ladder }))(videoLimits()),
    radarr: { ...radarr.view(), library: { path: LIBRARY_DIR, mounted: libraryMounted() }, problems: radarrProblems },
    subtitles: subtitles.view(),
    notifyEvents: notifyEventsView(),
  };
}

app.get('/api/admin/settings', auth, adminOnly, (req, res) => res.json(settingsView()));

app.put('/api/admin/settings', auth, adminOnly, (req, res) => {
  const { mail, timing, password } = req.body || {};
  if (req.body && req.body.discord) { try { discord.save(req.body.discord); } catch (e) { throw new HttpError(400, e.message); } }
  if (req.body && req.body.notifyEvents && typeof req.body.notifyEvents === 'object') {
    const prev = settings.get('notifyEvents', {}) || {};
    const next = {};
    for (const k of Object.keys(NOTIFY_EVENTS)) {
      const v = req.body.notifyEvents[k] || {};
      next[k] = { email: typeof v.email === 'boolean' ? v.email : !(prev[k] && prev[k].email === false), push: typeof v.push === 'boolean' ? v.push : !(prev[k] && prev[k].push === false) };
    }
    settings.set('notifyEvents', next);
  }
  if (req.body && req.body.subtitles && typeof req.body.subtitles === 'object') subtitles.save(req.body.subtitles);
  if (req.body && req.body.radarr) {
    try { radarr.save(req.body.radarr); } catch (e) { throw new HttpError(400, e.message); }
    checkRadarrHealth().catch(() => {}); // re-check right away with the new settings
  }
  if ((mail || password || (req.body && req.body.clearPassword)) && notifier.usingEnv) {
    if (mail || password) throw new HttpError(400, 'Email is set in the .env file (SMTP_HOST and the rest), so it can\'t be changed here. Edit .env and recreate the container.');
  } else if (mail) {
    const host = String(mail.host || '').trim();
    const port = Number(mail.port);
    const user = String(mail.user || '').trim();
    const from = String(mail.from || '').trim();
    if (!host || !/^[A-Za-z0-9.-]+$/.test(host)) throw new HttpError(400, 'Enter the SMTP server address, e.g. smtp.gmail.com');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, 'Port must be a number between 1 and 65535');
    if (from && !EMAIL_RE.test(from)) throw new HttpError(400, 'The "from" address does not look right');
    settings.set('mail', { host, port, secure: mail.secure === true, user, from, fromName: String(mail.fromName || '').trim().slice(0, 60) });
  }
  if (!notifier.usingEnv && typeof password === 'string' && password.length) settings.setSecret('mail.pass', password.replace(/\s+/g, '')); // Google shows app passwords with spaces
  if (!notifier.usingEnv && req.body && req.body.clearPassword === true) settings.setSecret('mail.pass', '');
  if (req.body && req.body.video) {
    const maxMbps = Number(req.body.video.maxMbps), maxHeight = Number(req.body.video.maxHeight);
    if (!Number.isFinite(maxMbps) || maxMbps < 0 || maxMbps > 100 || (maxMbps > 0 && maxMbps < 1)) throw new HttpError(400, 'The bitrate limit must be between 1 and 100 Mbps (or 0 for no limit)');
    if (![0, 480, 720, 1080, 1440, 2160].includes(maxHeight)) throw new HttpError(400, 'Pick a maximum size from the list');
    const prev = settings.get('video', {}) || {};
    settings.set('video', { maxMbps: Math.round(maxMbps * 10) / 10, maxHeight, ladder: typeof req.body.video.ladder === 'boolean' ? req.body.video.ladder : prev.ladder !== false });
  }
  if (timing) {
    const pickHours = Number(timing.pickHours);
    const remind = Number(timing.remindHoursBefore);
    const voteHours = timing.voteHours === undefined ? notifier.timing().voteHours : Number(timing.voteHours);
    if (!Number.isInteger(voteHours) || voteHours < 0 || voteHours > 24 * 14) throw new HttpError(400, 'Time to vote must be 0 (no limit) to 336 hours');
    if (!Number.isInteger(pickHours) || pickHours < 0 || pickHours > 24 * 30) throw new HttpError(400, 'Time to pick must be 0 (no limit) to 720 hours');
    if (!Number.isInteger(remind) || remind < 0 || (pickHours > 0 && remind >= pickHours)) throw new HttpError(400, 'The reminder must come before the deadline (or be 0 for none)');
    settings.set('timing', { voteHours, pickHours, remindHoursBefore: remind });
  }
  res.json(settingsView());
});

app.post('/api/admin/settings/test-email', auth, adminOnly, rateLimit(10, 10 * 60_000), ah(async (req, res) => {
  const to = String((req.body || {}).to || req.user.contact_email || req.user.email || '').trim();
  try {
    await notifier.sendEmail(to, { subject: `${CLUB_NAME}: test email`, text: `This is a test from ${CLUB_NAME}. If you can read this, email reminders are working.` });
    res.json({ ok: true, to });
  } catch (e) { throw new HttpError(400, e.message); }
}));

app.post('/api/admin/settings/test-discord', auth, adminOnly, rateLimit(10, 10 * 60_000), ah(async (req, res) => {
  try { await discord.test(); res.json({ ok: true }); } catch (e) { throw new HttpError(400, e.message); }
}));

// ───────────────────────── watch night calendar file ─────────────────────────
app.get('/api/week/watch-night.ics', auth, (req, res) => {
  const w = currentWeek();
  const n = String(req.query.n) === '2' ? 2 : 1;
  if (!w || w.status !== 'watching' || !(n === 2 ? w.watch_night2 : ensureWatchNight(w))) throw new HttpError(404, 'There is no watch night planned right now');
  res.set('Content-Disposition', `attachment; filename="${CLUB_NAME.replace(/[^A-Za-z0-9]+/g, '-')}-watch-night${n === 2 ? '-2' : ''}.ics"`);
  res.set('Cache-Control', 'no-store');
  res.type('text/calendar; charset=utf-8').send(watchNightIcs(currentWeek(), n));
});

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

app.put('/api/week/second-night', auth, (req, res) => {
  const w = currentWeek();
  if (!w || !['awaiting', 'watching'].includes(w.status)) throw new HttpError(400, 'A movie has to be picked first');
  if (req.user.id !== w.picker_id && !req.user.is_admin) throw new HttpError(403, 'Only the person who picked the movie can set the second watch night');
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
  if (at < win.from || at > win.to) throw new HttpError(400, `Pick a time between ${schedule.describe(new Date(win.from), CLUB_TZ)} and ${schedule.describe(new Date(win.to), CLUB_TZ)} (the second week of the round)`);
  if (win.first && Math.abs(at - win.first) < 864e5) throw new HttpError(400, 'Leave at least a day between the two watch nights');
  const rounded = new Date(Math.round(at / 60e3) * 60e3).toISOString();
  db.prepare('UPDATE weeks SET watch_night2 = ? WHERE id = ?').run(rounded, w.id);
  const w2 = currentWeek();
  if (w2.status === 'watching') { // once the movie is out, people need to hear about it; before that, it goes out with "ready"
    systemChat(w.id, `${nameOf(w.picker_id)} added a second watch night: ${schedule.describe(new Date(rounded), CLUB_TZ)}.`);
    tellSecondNight(w2);
  }
  ok(res);
});

// ───────────────────────── where you stopped (resume on any device) ─────────────────────────
function movieForPosition(req) {
  const m = getMovie(req.params.id);
  if (!m || (!m.used && !req.user.is_admin)) throw new HttpError(404, 'Movie not found');
  return m;
}
app.get('/api/movies/:id/position', auth, (req, res) => {
  const m = movieForPosition(req);
  const r = db.prepare('SELECT seconds, updated_at FROM positions WHERE user_id = ? AND movie_id = ?').get(req.user.id, m.id);
  res.json({ seconds: r ? r.seconds : 0, updatedAt: r ? r.updated_at : null });
});
const savePosition = (req, res) => {
  const m = movieForPosition(req);
  const sec = Number((req.body || {}).seconds);
  if (!Number.isFinite(sec) || sec < 0 || sec > 24 * 3600) throw new HttpError(400, 'Bad position');
  db.prepare(`INSERT INTO positions(user_id, movie_id, seconds, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id, movie_id) DO UPDATE SET seconds = excluded.seconds, updated_at = excluded.updated_at`).run(req.user.id, m.id, Math.floor(sec), now());
  res.json({ ok: true });
};
app.put('/api/movies/:id/position', auth, rateLimit(240, 10 * 60_000), savePosition);
app.post('/api/movies/:id/position', auth, rateLimit(240, 10 * 60_000), savePosition); // navigator.sendBeacon when the tab closes

// ───────────────────────── admin status card ─────────────────────────
const toolCheck = { ffmpeg: null, gpu: null }; // filled in once at startup
function checkTools() {
  const { execFile } = require('child_process');
  execFile(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-version'], { timeout: 15_000 }, (err, out) => {
    toolCheck.ffmpeg = err ? { ok: false, message: 'ffmpeg was not found, so files are played as they are' } : { ok: true, message: String(out).split('\n')[0].slice(0, 80) };
  });
  if (transcoder.hwaccel !== 'nvenc') { toolCheck.gpu = { ok: false, off: true, message: 'Not in use (CPU encoding). Set FFMPEG_HWACCEL=nvenc to use an NVIDIA GPU.' }; return; }
  execFile(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x144:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-'], { timeout: 30_000 }, (err, _o, errOut) => {
    toolCheck.gpu = err ? { ok: false, message: `The NVIDIA encoder is not working, so the CPU is used instead (${String(errOut || err.message).trim().split('\n').pop().slice(0, 140)})` } : { ok: true, message: 'NVIDIA GPU encoding works' };
  });
}
function diskOf(dir) {
  try { const s = fs.statfsSync(dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; }
}
app.get('/api/admin/status', auth, adminOnly, (req, res) => {
  const q = transcoder.status();
  const active = q.activeId ? getMovie(q.activeId) : null;
  res.json({
    disk: { media: diskOf(MEDIA_DIR), data: diskOf(DATA_DIR) },
    conversion: { active: active ? { id: active.id, title: active.title, progress: Math.round((active.prep_progress || 0) * 100), note: active.prep_note } : null, queued: q.queued, hwaccel: transcoder.hwaccel, limits: videoLimits(), ffmpeg: toolCheck.ffmpeg, gpu: toolCheck.gpu,
      failed: db.prepare("SELECT id, title, prep_error FROM movies WHERE prep_status = 'failed'").all().map((m) => ({ id: m.id, title: m.title, error: m.prep_error })) },
    email: { ready: notifier.emailReady(), last: notifier.lastResult() },
    discord: { ready: discord.ready(), last: discord.lastResult() },
    casts: activeCasts(),
    radarr: { on: radarr.enabled(), configured: radarr.configured(), last: radarr.view().last, library: libraryMounted(), problems: radarrProblems },
    cleanup: { enabled: AUTO_CLEANUP, keepRounds: KEEP_ROUNDS, last: lastCleanup },
    tmdb: tmdb.enabled,
    watchNight: { timezone: CLUB_TZ, hour: WATCH_HOUR },
    visitor: (() => { const ip = clientIp(req); return { ip, private: privateIp(ip), viaCloudflare: !!(TRUST_PROXY && net.isIP(String(req.get('cf-connecting-ip') || '').trim())), trustProxy: TRUST_PROXY }; })(),
    uptimeSec: Math.round((Date.now() - STARTED) / 1000),
    version: require('./package.json').version,
  });
});

// ───────────────────────── media streaming ─────────────────────────
function movieForMedia(req) {
  const m = getMovie(req.params.id);
  if (!m) throw new HttpError(404, 'Not found');
  return m;
}

// ───────────────────────── stream meter (admin Streams tab) ─────────────────────────
// Counts every byte of video the server sends, per stream (member + movie + device, or a TV link), in one-second buckets,
// so the admin can see live and recent bandwidth. In memory only: it starts fresh when the app restarts.
const meter = { streams: new Map(), total: [], startedAt: Date.now(), sentTotal: 0, peak: { bps: 0, at: null } };
const SAMPLE_MS = 5000, TOTAL_POINTS = 360, STREAM_POINTS = 120; // 30 min of totals, 10 min per stream
function deviceOf(ua) {
  ua = String(ua || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${br} on ${os}` : os;
}
/** Starts counting what this response sends. info: { userId, username, movieId, title, kind: 'browser' | 'tv', device, quality } */
function meterResponse(req, res, info) {
  const ip = clientIp(req);
  const key = info.kind === 'tv' ? `tv:${info.pass}` : `${info.userId}:${info.movieId}:${ip}:${info.device}`;
  let s = meter.streams.get(key);
  if (!s) {
    s = { key, ...info, ip, since: Date.now(), last: Date.now(), bytes: 0, buckets: new Map(), series: [], quality: info.quality || null };
    delete s.pass;
    meter.streams.set(key, s);
  }
  if (info.quality) s.quality = info.quality;
  const add = (chunk) => {
    if (!chunk) return;
    const n = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length || 0;
    const sec = Math.floor(Date.now() / 1000);
    s.bytes += n; meter.sentTotal += n; s.last = Date.now();
    s.buckets.set(sec, (s.buckets.get(sec) || 0) + n);
  };
  const write = res.write, end = res.end;
  res.write = function (chunk, ...rest) { add(chunk); return write.call(this, chunk, ...rest); };
  res.end = function (chunk, ...rest) { if (chunk && typeof chunk !== 'function') add(chunk); return end.call(this, chunk, ...rest); };
}
/** Average bits per second over the last `secs` seconds. */
function rateOf(s, secs = 10) {
  const now = Math.floor(Date.now() / 1000);
  let sum = 0;
  for (let t = now - secs; t < now; t++) sum += s.buckets.get(t) || 0;
  return (sum * 8) / secs;
}
setInterval(() => {
  const t = Date.now(), nowSec = Math.floor(t / 1000);
  let total = 0;
  for (const [k, s] of meter.streams) {
    for (const sec of s.buckets.keys()) if (sec < nowSec - 120) s.buckets.delete(sec);
    if (t - s.last > 15 * 60e3) { meter.streams.delete(k); continue; } // gone for 15 minutes: forget it
    const bps = rateOf(s);
    total += bps;
    s.series.push([t, Math.round(bps)]);
    if (s.series.length > STREAM_POINTS) s.series.shift();
  }
  meter.total.push([t, Math.round(total)]);
  if (meter.total.length > TOTAL_POINTS) meter.total.shift();
  if (total > meter.peak.bps) meter.peak = { bps: Math.round(total), at: new Date(t).toISOString() };
}, SAMPLE_MS).unref();

app.get('/api/admin/streams', auth, adminOnly, (req, res) => {
  const t = Date.now();
  const streams = [...meter.streams.values()].map((s) => ({
    key: s.key, username: s.username, title: s.title, kind: s.kind, device: s.device, quality: s.quality,
    bps: Math.round(rateOf(s)), avgBps: Math.round((s.bytes * 8) / Math.max(1, (s.last - s.since) / 1000)), bytes: s.bytes,
    since: new Date(s.since).toISOString(), lastSeen: new Date(s.last).toISOString(), active: t - s.last < 90e3, series: s.series,
  })).sort((a, b) => (b.active - a.active) || (b.bps - a.bps));
  // who has the watch page open right now (some may be paused or buffered ahead, so not downloading)
  const viewers = [];
  for (const sock of io.sockets.sockets.values()) {
    if (!sock.data || !sock.data.room) continue;
    const w = db.prepare('SELECT w.id, m.title FROM weeks w LEFT JOIN movies m ON m.id = w.movie_id WHERE w.id = ?').get(Number(sock.data.room.split(':')[1]));
    viewers.push({ username: sock.user.username, title: w ? w.title : '', mode: sock.data.syncing ? 'group' : 'solo', device: deviceOf(sock.handshake && sock.handshake.headers && sock.handshake.headers['user-agent']) });
  }
  res.json({
    now: new Date(t).toISOString(), totalBps: Math.round(streams.reduce((n, s) => n + (s.active ? s.bps : 0), 0)),
    peak: meter.peak, sentTotal: meter.sentTotal, since: new Date(meter.startedAt).toISOString(), series: meter.total, sampleMs: SAMPLE_MS,
    streams, viewers, limits: { maxMbps: videoLimits().maxMbps },
  });
});

app.get('/stream/:id', auth, (req, res) => {
  const m = movieForMedia(req);
  if (!m.used && !req.user.is_admin) throw new HttpError(403, "This one hasn't been picked yet");
  if (m.file && !isReady(m)) throw new HttpError(409, m.prep_status === 'failed' ? `This video could not be prepared: ${m.prep_error}` : 'This video is still being prepared');
  const abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
  if (!abs || !isFile(abs)) throw new HttpError(404, 'The video file is missing from the media folder');
  meterResponse(req, res, { userId: req.user.id, username: req.user.username, movieId: m.id, title: m.title, kind: 'browser', device: deviceOf(req.get('user-agent')), quality: 'single file' });
  res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=3600' } });
});

// adaptive streaming: the master playlist, each level's playlist, and each level's video file (fetched in byte ranges)
const HLS_TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4' };
app.get('/hls/:id/:name', auth, (req, res) => {
  const m = movieForMedia(req);
  if (!m.used && !req.user.is_admin) throw new HttpError(403, "This one hasn't been picked yet");
  const name = String(req.params.name);
  if (!m.hls_dir || !/^[\w-]+\.(m3u8|mp4)$/.test(name)) throw new HttpError(404, 'Not found');
  const abs = path.join(CONVERT_DIR, m.hls_dir, name);
  if (!isFile(abs)) throw new HttpError(404, 'Not found');
  if (name.endsWith('.mp4')) meterResponse(req, res, { userId: req.user.id, username: req.user.username, movieId: m.id, title: m.title, kind: 'browser', device: deviceOf(req.get('user-agent')), quality: name.replace(/^v(\d+)\.mp4$/, '$1p') });
  res.type(HLS_TYPES[path.extname(name)]);
  res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: { 'Cache-Control': name.endsWith('.m3u8') ? 'private, no-cache' : 'private, max-age=3600' } });
});

// the adaptive-streaming player (hls.js), served from the app's own packages
let hlsLib = null;
try { hlsLib = require.resolve('hls.js/dist/hls.min.js'); } catch { /* not installed: the player falls back to one quality */ }
app.get('/vendor/hls.js', (req, res) => {
  if (!hlsLib) throw new HttpError(404, 'hls.js is not installed');
  res.sendFile(hlsLib, { headers: { 'Cache-Control': 'public, max-age=604800' } });
});

app.get('/poster/:id', auth, (req, res) => {
  const m = movieForMedia(req);
  const abs = m.poster && !/^https?:\/\//i.test(m.poster) ? mediaPath(m.poster) : null;
  if (!abs || !isFile(abs)) throw new HttpError(404, 'No poster');
  res.sendFile(abs, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=86400' } });
});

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

app.get('/subs/:id', auth, (req, res) => {
  const m = movieForMedia(req);
  if (!m.used && !req.user.is_admin) throw new HttpError(403, 'Not available yet');
  const vtt = subsVtt(m);
  if (!vtt) throw new HttpError(404, 'No subtitles');
  res.type('text/vtt; charset=utf-8').send(vtt);
});

// ───────────────────────── Cast to TV ─────────────────────────
// A TV can't sign in through Authentik, so casting hands it a private link instead: /cast/<pass>/... The pass is 256 random
// bits, plays one movie only, expires after the movie's length plus 3 hours (8 at most), and is stored only as a hash.
// It switches itself off if it is used from more than CAST_MAX_IPS internet addresses (a TV only ever uses one), and an
// admin can revoke every pass at once. Only /cast/ is let past Authentik (one Nginx Proxy Manager rule, see README).
const CAST_MAX_IPS = 2;
const CAST_PER_MEMBER = 3; // live links per member (a new one ends the oldest)
const castHash = (pass) => crypto.createHash('sha256').update(pass).digest('hex');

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
  const hours = Math.min(8, ((m.runtime || 150) / 60) + 3);
  const expires = Date.now() + hours * 3600e3;
  db.prepare('INSERT INTO cast_passes(hash, user_id, movie_id, created_at, expires_at, device) VALUES (?,?,?,?,?,?)')
    .run(castHash(pass), req.user.id, m.id, now(), expires, String((req.body || {}).device || '').slice(0, 40));
  // keep at most CAST_PER_MEMBER live passes per member: the oldest go first
  db.prepare(`UPDATE cast_passes SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND hash NOT IN
    (SELECT hash FROM cast_passes WHERE user_id = ? AND revoked = 0 ORDER BY expires_at DESC LIMIT ?)`).run(req.user.id, req.user.id, CAST_PER_MEMBER);
  const base = `${PUBLIC_URL}/cast/${pass}`;
  const poster = publicPoster(m);
  // TVs (Chromecast and AirPlay alike) always get the single prepared 1080p MP4: it plays most reliably on TV players,
  // and a TV on home Wi-Fi rarely needs to step down in quality.
  res.json({
    pass, url: `${base}/video.mp4`, type: 'video/mp4', hls: false,
    subs: findSubs(m) ? `${base}/subs.vtt` : null, title: m.year ? `${m.title} (${m.year})` : m.title, poster, expiresAt: new Date(expires).toISOString(),
  });
});

app.post('/api/cast-stop', auth, (req, res) => {
  const pass = String((req.body || {}).pass || '');
  if (pass) db.prepare('UPDATE cast_passes SET revoked = 1 WHERE hash = ? AND user_id = ?').run(castHash(pass), req.user.id);
  res.json({ ok: true });
});

app.post('/api/admin/cast/revoke-all', auth, adminOnly, (req, res) => {
  const n = db.prepare('UPDATE cast_passes SET revoked = 1 WHERE revoked = 0 AND expires_at > ?').run(Date.now()).changes;
  console.log(`${req.user.username} revoked all cast links (${n}).`);
  res.json({ ok: true, revoked: n });
});
const activeCasts = () => db.prepare(`SELECT c.movie_id, c.created_at, c.expires_at, c.ips, c.last_used, u.username, m.title FROM cast_passes c
  JOIN users u ON u.id = c.user_id JOIN movies m ON m.id = c.movie_id WHERE c.revoked = 0 AND c.expires_at > ? ORDER BY c.created_at DESC`).all(Date.now())
  .map((c) => ({ username: c.username, title: c.title, createdAt: c.created_at, expiresAt: new Date(c.expires_at).toISOString(), places: JSON.parse(c.ips).length, inUse: !!c.last_used && Date.now() - c.last_used < 120e3 }));
setInterval(() => { db.prepare('DELETE FROM cast_passes WHERE expires_at < ?').run(Date.now() - 24 * 3600e3); }, 3600e3).unref();

// what the TV fetches. No login here: the pass is the permission. Anything wrong is just "not found".
const CAST_CORS = { 'X-VHS-Cast': '1', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Range, Content-Type', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, X-VHS-Cast', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' };
const castLimit = rateLimit(1500, 60_000);
app.options('/cast/:pass/:name', (req, res) => { res.set(CAST_CORS); res.status(204).end(); });
app.get('/cast/:pass/:name', (req, res, next) => castLimit(req, res, next), (req, res) => {
  res.set(CAST_CORS);
  res.set({ 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const gone = () => res.status(404).type('text/plain').send('Not found');
  const pass = String(req.params.pass), name = String(req.params.name);
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(pass) || !/^[\w-]+\.(m3u8|mp4|vtt)$/.test(name)) return gone();
  const c = db.prepare('SELECT c.*, u.id uid FROM cast_passes c JOIN users u ON u.id = c.user_id WHERE c.hash = ?').get(castHash(pass));
  if (!c || c.revoked || c.expires_at < Date.now()) return gone();
  const m = castableMovie(c.movie_id); // the movie still has to be one the club can watch (cleanup ends every pass for it)
  if (!m) return gone();
  const ips = JSON.parse(c.ips || '[]');
  const ip = clientIp(req);
  if (!ips.includes(ip)) {
    ips.push(ip);
    if (ips.length > CAST_MAX_IPS) {
      db.prepare('UPDATE cast_passes SET revoked = 1, ips = ? WHERE hash = ?').run(JSON.stringify(ips), c.hash);
      console.warn(`A cast link made by member #${c.user_id} was used from ${ips.length} places, so it was switched off.`);
      return gone();
    }
  }
  db.prepare('UPDATE cast_passes SET ips = ?, last_used = ? WHERE hash = ?').run(JSON.stringify(ips), Date.now(), c.hash);
  const noStore = { 'Cache-Control': 'private, no-store' };
  if (name.endsWith('.mp4')) {
    const u = db.prepare('SELECT username FROM users WHERE id = ?').get(c.user_id);
    meterResponse(req, res, { pass: c.hash, userId: c.user_id, username: u ? u.username : '?', movieId: m.id, title: m.title, kind: 'tv', device: c.device || 'TV', quality: name === 'video.mp4' ? 'single file' : name.replace(/^v(\d+)\.mp4$/, '$1p') });
  }
  if (name === 'subs.vtt') {
    const vtt = subsVtt(m);
    return vtt ? res.set(noStore).type('text/vtt; charset=utf-8').send(vtt) : gone();
  }
  if (name === 'video.mp4') {
    const abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
    return abs && isFile(abs) ? res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: noStore }) : gone();
  }
  if (!m.hls_dir) return gone();
  const abs = path.join(CONVERT_DIR, m.hls_dir, name);
  if (!isFile(abs)) return gone();
  res.type(HLS_TYPES[path.extname(name)]);
  res.sendFile(abs, { acceptRanges: true, dotfiles: 'allow', headers: noStore });
});

// ───────────────────────── static + errors ─────────────────────────
// The page is served with its script and stylesheet tagged by content, so after an update every browser and
// installed phone app loads the new version at once instead of a cached copy.
const PUBLIC_DIR = path.join(__dirname, 'public');
const fileTag = (f) => { try { return require('crypto').createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, f))).digest('hex').slice(0, 10); } catch { return String(Date.now()); } };
const INDEX_HTML = (() => {
  try {
    return fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
      .replace('href="/style.css"', `href="/style.css?v=${fileTag('style.css')}"`)
      .replace('src="/app.js"', `src="/app.js?v=${fileTag('app.js')}"`);
  } catch { return null; }
})();
const sendIndex = (req, res, next) => {
  if (!INDEX_HTML) return next();
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(INDEX_HTML);
};
app.get('/', sendIndex);
app.get('/index.html', sendIndex);

app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => {
    if (file.endsWith('sw.js') || file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); // so app updates reach installed phones
    if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json');
  },
}));
app.use('/api', (req, res) => err(res, 404, 'Not found'));
app.use((e, req, res, next) => { // eslint-disable-line no-unused-vars
  if (e instanceof HttpError || (e && e.expose)) return err(res, e.status, e.message);
  if (e && e.status && e.status < 500) return err(res, e.status, 'Bad request');
  console.error(e);
  err(res, 500, 'Something went wrong on the server');
});

// ───────────────────────── realtime ─────────────────────────
io.use((socket, next) => {
  const u = userFromToken(parseCookies(socket.handshake.headers.cookie).mc_session);
  if (!u) return next(new Error('unauthorized'));
  socket.user = u;
  next();
});

function makeLimiter(max, windowMs) {
  let count = 0, reset = Date.now() + windowMs;
  return () => {
    const t = Date.now();
    if (t > reset) { count = 0; reset = t + windowMs; }
    return ++count <= max;
  };
}

/**
 * Two rooms per round: "party:<id>" is everyone on the watch page (chat, who's here) and "sync:<id>" is only the people
 * watching with the group. Playback commands come only from, and go only to, the sync room, so someone watching solo
 * can never move anyone else's player, but can still chat. Only people in the group are listed as watching.
 */
function partyMembers(room) {
  const ids = io.sockets.adapter.rooms.get(room) || new Set();
  const syncRoom = room.replace(/^party:/, 'sync:');
  const seen = new Map();
  for (const sid of ids) {
    const s = io.sockets.sockets.get(sid);
    if (!s) continue;
    if (!s.rooms.has(syncRoom)) continue; // people watching solo aren't listed to anyone
    seen.set(s.user.id, { id: s.user.id, username: s.user.username, solo: false });
  }
  return [...seen.values()];
}
const syncCount = (weekId) => (io.sockets.adapter.rooms.get('sync:' + weekId) || new Set()).size;

io.on('connection', (socket) => {
  const u = socket.user;
  if (!presence.has(u.id)) presence.set(u.id, new Set());
  presence.get(u.id).add(socket.id);
  broadcastPresence();

  let room = null;       // party:<weekId> while on the watch page
  let syncing = false;   // also in sync:<weekId> (watching with the group)
  const limiter = makeLimiter(40, 10_000);
  const weekIdOf = () => Number(room.split(':')[1]);

  /** Freeze the group's clock when the last person watching together leaves, so it resumes where they stopped. */
  function freezeIfEmpty(wid) {
    if (syncCount(wid)) return;
    const p = parties.get(wid), cur = partyNow(wid);
    if (p && cur) { p.playing = false; p.position = cur.position; p.ts = Date.now(); }
  }

  function setSync(on) {
    if (!room || on === syncing) return;
    const wid = weekIdOf();
    syncing = on;
    socket.data.syncing = on;
    if (on) socket.join('sync:' + wid);
    else { socket.leave('sync:' + wid); freezeIfEmpty(wid); }
  }

  function leaveRoom() {
    if (!room) return;
    const r = room, wid = weekIdOf();
    setSync(false);
    room = null;
    socket.data.room = null;
    socket.leave(r);
    freezeIfEmpty(wid);
    io.to(r).emit('party:members', partyMembers(r));
  }

  // party:join([{ solo }], ack): enter the watch page's room, with the group (default) or solo
  socket.on('party:join', (opts, ack) => {
    if (typeof opts === 'function') { ack = opts; opts = {}; }
    const reply = typeof ack === 'function' ? ack : () => {};
    let w = currentWeek();
    const want = opts && Number(opts.weekId);
    if (want && (!w || want !== w.id)) {
      // last round's movie: its own room, so its group, playback and chat never mix with this round's
      const prev = previousRound();
      if (!prev || prev.weekId !== want) return reply({ error: 'That movie is no longer available to watch' });
      w = db.prepare('SELECT * FROM weeks WHERE id = ?').get(want);
    } else if (!w || w.status !== 'watching' || !w.movie_id) return reply({ error: 'Nothing to watch yet' });
    leaveRoom();
    room = 'party:' + w.id;
    socket.data.room = room;
    socket.join(room);
    if (!parties.has(w.id)) parties.set(w.id, { playing: false, position: 0, ts: Date.now() });
    setSync(!(opts && opts.solo));
    const chat = db.prepare(
      `SELECT c.id, c.kind, c.body, c.created_at, u.username FROM chat c LEFT JOIN users u ON u.id = c.user_id
       WHERE c.week_id = ? ORDER BY c.id DESC LIMIT 100`
    ).all(w.id).reverse();
    const members = partyMembers(room);
    socket.to(room).emit('party:members', members);
    reply({ weekId: w.id, state: partyNow(w.id), chat, members });
  });

  // switch between group and solo without leaving the page (chat stays connected)
  socket.on('party:mode', (opts, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (!room) return reply({ error: 'Not in the room' });
    setSync(!!(opts && opts.sync));
    const members = partyMembers(room);
    socket.to(room).emit('party:members', members);
    reply({ state: partyNow(weekIdOf()), members });
  });

  socket.on('party:get', (ack) => {
    if (room && typeof ack === 'function') ack(partyNow(weekIdOf()));
  });

  socket.on('party:leave', leaveRoom);

  socket.on('party:control', (msg) => {
    if (!room || !syncing || !limiter() || !msg) return; // solo viewers never control the group
    const wid = weekIdOf();
    const p = parties.get(wid);
    const t = Number(msg.time);
    if (!p || !Number.isFinite(t) || t < 0) return;
    if (msg.action === 'play') p.playing = true;
    else if (msg.action === 'pause') p.playing = false;
    else if (msg.action !== 'seek') return;
    p.position = t;
    p.ts = Date.now();
    socket.to('sync:' + wid).emit('party:state', { ...partyNow(wid), by: u.username, action: msg.action });
  });

  socket.on('chat:send', (body) => {
    if (!room || !limiter()) return;
    const text = String(body || '').trim().slice(0, 500);
    if (!text) return;
    const info = db.prepare("INSERT INTO chat(week_id, user_id, kind, body) VALUES (?,?,'msg',?)").run(weekIdOf(), u.id, text);
    io.to(room).emit('chat:message', { id: info.lastInsertRowid, kind: 'msg', body: text, username: u.username, created_at: now() });
  });

  socket.on('party:reaction', (emoji) => {
    if (!room || !limiter() || !REACTIONS.has(emoji)) return;
    // reactions belong to a moment in the movie: the group sees each other's; a solo viewer only sees their own
    if (syncing) io.to('sync:' + weekIdOf()).emit('party:reaction', { emoji, username: u.username });
    else socket.emit('party:reaction', { emoji, username: u.username });
  });

  socket.on('disconnect', () => {
    leaveRoom();
    const set = presence.get(u.id);
    if (set) { set.delete(socket.id); if (!set.size) presence.delete(u.id); }
    broadcastPresence();
  });
});

// periodic drift correction for everyone who is watching together
setInterval(() => {
  for (const [weekId, p] of parties) {
    if (p.playing) io.to('sync:' + weekId).emit('party:sync', partyNow(weekId));
  }
}, 5000).unref();

// ───────────────────────── boot ─────────────────────────
server.listen(PORT, () => {
  console.log(`${CLUB_NAME} is running on http://localhost:${PORT}`);
  console.log(`Media folder: ${MEDIA_DIR}`);
  console.log(`Video preparation: ${transcoder.hwaccel === 'nvenc' ? 'NVIDIA GPU (falls back to CPU)' : 'CPU'}`);
  resumePreparation();
  fetcher.resume();
  setTimeout(() => checkRadarrHealth().catch(() => {}), 5000).unref();
  cleanupOldMovies();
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
    for (const m of rows) if (isFile(mediaPath(m.file) || '')) prepareMovie(m);
  } catch (e) { console.error('Could not resume video preparation:', e.message); }
}

function shutdown() {
  io.close();
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
