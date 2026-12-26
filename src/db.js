'use strict';
// The club's database: one SQLite file (club.db) in the data folder. Creates the tables on first start, and adds the
// columns newer versions need to an existing database (only ever adding, never removing), so updating is automatic.
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { openErrorMessage } = require('./db-errors');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const DB_FILE = path.join(DATA_DIR, 'club.db');

// Opening the database and bringing it up to date. If that fails (a folder the app may not write to, a full disk, a
// damaged file, a share that isn't there), the app stops with a message saying which and what to do, instead of a
// stack trace. It never repairs, deletes or replaces club.db.
let db;
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new Database(DB_FILE);
  setUp(db);
} catch (e) {
  console.error(openErrorMessage(e, { file: DB_FILE, dir: DATA_DIR }));
  process.exit(1);
}

function setUp(db) {
  db.pragma('journal_mode = WAL');
  db.pragma('journal_size_limit = 16777216'); // the -wal file shrinks back to 16 MB at most after a big write
  db.pragma('foreign_keys = ON');

  const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL DEFAULT '!',   -- unused: sign-in goes through the identity provider
  is_admin      INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,   -- in the pick rotation
  turn_order    INTEGER NOT NULL DEFAULT 0,   -- lower = picks sooner
  email         TEXT NOT NULL DEFAULT '',     -- from the identity provider
  oidc_sub      TEXT,                         -- the identity provider's stable id for this person
  onboarded     INTEGER NOT NULL DEFAULT 0,   -- has answered the welcome questions (rotation + reminders)
  notify_email  INTEGER NOT NULL DEFAULT 0,   -- email me when it's my turn
  away          INTEGER NOT NULL DEFAULT 0,   -- taking a break: skipped for picks, no reminders
  away_until    TEXT,                         -- when the break ends by itself (NULL = until they switch it off)
  contact_email TEXT NOT NULL DEFAULT '',     -- where reminders go (starts as the identity provider email)
  created_at    TEXT NOT NULL DEFAULT (${NOW})
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,                -- sha256 of the cookie value
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS movies (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tmdb_id     INTEGER UNIQUE,                 -- The Movie Database id; metadata comes from there
  title       TEXT NOT NULL,
  year        INTEGER,
  description TEXT NOT NULL DEFAULT '',
  file        TEXT UNIQUE,                    -- path relative to the media folder; NULL until you attach one
  poster      TEXT NOT NULL DEFAULT '',       -- image URL
  used        INTEGER NOT NULL DEFAULT 0,     -- 1 once it has been picked
  created_at  TEXT NOT NULL DEFAULT (${NOW})
);

CREATE TABLE IF NOT EXISTS weeks (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  status    TEXT NOT NULL CHECK (status IN ('voting','picking','awaiting','watching','done')),
  genre     TEXT,
  picker_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  stepped_in INTEGER NOT NULL DEFAULT 0,       -- 1 when an admin picked because everyone skipped
  movie_id  INTEGER REFERENCES movies(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  picked_at  TEXT,
  picker_locked INTEGER NOT NULL DEFAULT 0,    -- 1 when an admin handed the pick to someone by hand
  turn_user_id INTEGER,                        -- whose turn the timer below belongs to
  turn_since TEXT,                             -- when that person's turn began (the 48 hours run from here)
  turn_notified_at TEXT,                       -- "it's your turn" reminder sent
  turn_reminded_at TEXT                        -- "time is running out" reminder sent
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS genre_votes (
  week_id INTEGER NOT NULL REFERENCES weeks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  genre   TEXT NOT NULL,
  PRIMARY KEY (week_id, user_id)
);

CREATE TABLE IF NOT EXISTS week_skips (
  week_id INTEGER NOT NULL REFERENCES weeks(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (week_id, user_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  movie_id   INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body       TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (${NOW}),
  PRIMARY KEY (movie_id, user_id)
);

CREATE TABLE IF NOT EXISTS chat (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  week_id    INTEGER NOT NULL REFERENCES weeks(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL DEFAULT 'msg',
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_chat_week ON chat(week_id, id);

-- where each person stopped, so they can pick up on another device
CREATE TABLE IF NOT EXISTS positions (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  movie_id   INTEGER NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  seconds    REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (${NOW}),
  PRIMARY KEY (user_id, movie_id)
);
`);

  // Databases made before sign-in moved to the identity provider: add the new columns, drop old invite data.
  const userCols = db
    .prepare('PRAGMA table_info(users)')
    .all()
    .map((c) => c.name);
  if (!userCols.includes('oidc_sub')) db.exec('ALTER TABLE users ADD COLUMN oidc_sub TEXT');
  if (!userCols.includes('email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  for (const [col, ddl] of [
    ['onboarded', 'INTEGER NOT NULL DEFAULT 0'],
    ['notify_email', 'INTEGER NOT NULL DEFAULT 0'],
    ['contact_email', "TEXT NOT NULL DEFAULT ''"],
    // away mode: on a break (out of the pick rotation, no reminders) until they come back, or until away_until
    ['away', 'INTEGER NOT NULL DEFAULT 0'],
    ['away_until', 'TEXT'],
  ]) {
    if (!userCols.includes(col)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${col} ${ddl}`);
      if (col === 'onboarded') db.exec('UPDATE users SET onboarded = 1'); // people who were already in the club are not asked again
    }
  }
  const weekCols = db
    .prepare('PRAGMA table_info(weeks)')
    .all()
    .map((c) => c.name);
  for (const [col, ddl] of [
    ['picker_locked', 'INTEGER NOT NULL DEFAULT 0'],
    ['turn_user_id', 'INTEGER'],
    ['turn_since', 'TEXT'],
    ['turn_notified_at', 'TEXT'],
    ['turn_reminded_at', 'TEXT'],
    ['watch_night', 'TEXT'],
    ['voting_since', 'TEXT'],
    ['vote_reminded_at', 'TEXT'],
    ['watch_night2', 'TEXT'],
    ['ready_at', 'TEXT'], // when the movie became ready to watch
    ['all_rated_at', 'TEXT'], // when everyone in the pick rotation had rated the movie (the round may end early)
  ] /* the genre vote's own clock (re-runs restart it) */) {
    if (!weekCols.includes(col)) db.exec(`ALTER TABLE weeks ADD COLUMN ${col} ${ddl}`);
  }
  // Automatic video preparation (see transcode.js): NULL status means "attached before this existed, plays as is".
  const movieCols = db
    .prepare('PRAGMA table_info(movies)')
    .all()
    .map((c) => c.name);
  for (const [col, ddl] of [
    ['prep_status', 'TEXT'],
    ['prep_progress', 'REAL NOT NULL DEFAULT 0'],
    ['prep_error', "TEXT NOT NULL DEFAULT ''"],
    ['prep_note', "TEXT NOT NULL DEFAULT ''"],
    ['play_file', 'TEXT'],
    ['subs_file', 'TEXT'],
    ['runtime', 'INTEGER'],
    ['hls_dir', 'TEXT'],
    ['hls_levels', 'TEXT'] /* adaptive streaming: folder (in the converted folder) and its quality levels */,
    [
      'fetched',
      'INTEGER NOT NULL DEFAULT 0',
    ] /* 1 = the app made this file itself (Radarr download or library copy), so it may replace it */,
    [
      'subs_note',
      "TEXT NOT NULL DEFAULT ''",
    ] /* where the subtitles next to the video came from (OpenSubtitles release, or an uploaded file) */,
    ['imdb_id', 'TEXT'] /* IMDb id (tt...): how movies picked through OMDb are known; TMDB picks get it too */,
  ]) {
    if (!movieCols.includes(col)) db.exec(`ALTER TABLE movies ADD COLUMN ${col} ${ddl}`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc_sub ON users(oidc_sub)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_movies_imdb ON movies(imdb_id) WHERE imdb_id IS NOT NULL');
  // Phone and browser notifications: one row per device that turned them on (see push.js)
  db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
  endpoint    TEXT PRIMARY KEY,           -- the browser's push-service address
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  device      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  last_ok_at  TEXT
)`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subs(user_id)');
  // Cast to TV: short-lived passes that let a TV fetch one movie without signing in (see server.js, "Cast to TV")
  db.exec(`CREATE TABLE IF NOT EXISTS cast_passes (
  hash        TEXT PRIMARY KEY,           -- sha256 of the pass; the pass itself is only ever in the link
  user_id     INTEGER NOT NULL,
  movie_id    INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,           -- ms since 1970
  revoked     INTEGER NOT NULL DEFAULT 0,
  ips         TEXT NOT NULL DEFAULT '[]', -- no longer used: places are counted in memory, no addresses are saved
  last_used   INTEGER,
  device      TEXT NOT NULL DEFAULT ''
)`);
  // The direct video address (see src/video-address.js): a pass lets one member's browser fetch one movie's video from
  // that address, which has no sign-in of its own. It lasts only as long as the sign-in it was made from.
  db.exec(`CREATE TABLE IF NOT EXISTS video_passes (
  hash        TEXT PRIMARY KEY,           -- sha256 of the pass; the pass itself is only ever in the video's address
  session     TEXT NOT NULL,              -- the sign-in it belongs to (sessions.token): signing out ends it
  user_id     INTEGER NOT NULL,
  movie_id    INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,           -- ms since 1970
  revoked     INTEGER NOT NULL DEFAULT 0
)`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_video_passes_user ON video_passes(user_id)');
  // Getting a picked movie through Radarr (see fetcher.js): one row per movie
  db.exec(`CREATE TABLE IF NOT EXISTS fetches (
  movie_id    INTEGER PRIMARY KEY,
  status      TEXT NOT NULL,              -- checking | copying | searching | downloading | importing | done | stopped | failed
  radarr_id   INTEGER,
  owned       INTEGER NOT NULL DEFAULT 0, -- 1 = we added it to Radarr (in the VHS Time folder), so we may change or remove it
  stage       INTEGER NOT NULL DEFAULT 1, -- 1 = main quality profile, 2 = fallback profile
  progress    REAL NOT NULL DEFAULT 0,
  size        INTEGER,
  release     TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  error       TEXT NOT NULL DEFAULT '',
  alerted     INTEGER NOT NULL DEFAULT 0,
  started_at  TEXT NOT NULL,
  stage_at    TEXT NOT NULL,
  searched_at TEXT,
  updated_at  TEXT NOT NULL
)`);
  {
    const fetchCols = db
      .prepare('PRAGMA table_info(fetches)')
      .all()
      .map((c) => c.name);
    if (!fetchCols.includes('search_cmd')) db.exec('ALTER TABLE fetches ADD COLUMN search_cmd INTEGER'); // Radarr's id for the last search we asked for
    // a movie from your own Radarr list, switched to the club's profile for this download: what to put back afterwards,
    // as JSON { profileId, monitored }. Cleared once it's put back.
    if (!fetchCols.includes('restore')) db.exec('ALTER TABLE fetches ADD COLUMN restore TEXT');
  }
  // Streaming history for the Streams page (see stream-history.js): data sent per day, kept 30 days
  db.exec(`CREATE TABLE IF NOT EXISTS stream_days (
  day         TEXT PRIMARY KEY,           -- YYYY-MM-DD in the club's time zone
  bytes       INTEGER NOT NULL DEFAULT 0,
  peak_bps    INTEGER NOT NULL DEFAULT 0, -- the day's busiest minute
  peak_at     TEXT
)`);
  // ...and who streamed what in the current round (older rounds are cleared out)
  db.exec(`CREATE TABLE IF NOT EXISTS stream_sessions (
  id          INTEGER PRIMARY KEY,
  stream_key  TEXT NOT NULL,              -- a hash of member, movie and device (or the TV link), to continue a session
  week_id     INTEGER,
  movie_id    INTEGER,
  user_id     INTEGER,
  username    TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'browser', -- browser | tv
  device      TEXT NOT NULL DEFAULT '',
  qualities   TEXT NOT NULL DEFAULT '',
  started_at  TEXT NOT NULL,
  last_at     TEXT NOT NULL,
  bytes       INTEGER NOT NULL DEFAULT 0
)`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_stream_sessions_week ON stream_sessions(week_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_stream_sessions_key ON stream_sessions(stream_key, last_at)');
  db.exec('DROP TABLE IF EXISTS invites');
  db.exec("DELETE FROM settings WHERE key = 'backup.last'"); // left by the old download-style backup (removed in 1.10)
}

module.exports = db;
