'use strict';
// Video storage on Cloudflare R2 (Settings > Video storage): the club's prepared videos are copied to a private R2
// bucket, and members' players download them from there with signed links (good for a few hours), so movie night
// doesn't use the home connection, and no video goes through Cloudflare's proxy (which its terms don't allow).
//
// It keeps itself in step with the club: every minute it makes sure the movies the club can watch (this round's and
// the last, like cleanup) are in the bucket, uploads any that aren't, and deletes what's no longer needed (an older
// round, a movie prepared again, or storage switched off). Only the videos go up; the small playlists for the quality
// levels stay on the server, which writes the signed links into them as they're opened.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createR2, endpointOf } = require('./r2');

const LINK_HOURS = 6; // a member's link; the Watch page gets fresh ones each time it opens (and if one runs out)
const RETRY_MS = 10 * 60e3; // a failed upload is tried again after this long
const TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' };

function createStorage({
  db,
  settings,
  env = process.env,
  keepRounds,
  getMovie,
  convertedPath,
  mediaPath,
  isFile,
  isReady,
  CONVERT_DIR,
  onChange = () => {},
  r2Options = {},
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS stored_videos (
  movie_id    INTEGER PRIMARY KEY,
  prefix      TEXT NOT NULL,              -- where its files are in the bucket: vhs-time/m<id>-<random>/
  source      TEXT NOT NULL,              -- which prepared files it's a copy of (a new preparation means a new copy)
  status      TEXT NOT NULL,              -- uploading | ready | failed
  progress    REAL NOT NULL DEFAULT 0,
  error       TEXT NOT NULL DEFAULT '',
  bytes       INTEGER NOT NULL DEFAULT 0,
  files       TEXT NOT NULL DEFAULT '{}', -- { single: 'video.mp4', levels: ['v1080.mp4', ...] }
  updated_at  INTEGER NOT NULL
)`);

  // ── settings ── (each can come from .env instead, and then can't be changed in the app)
  const ENV = {
    account: 'R2_ACCOUNT_ID',
    bucket: 'R2_BUCKET',
    accessKey: 'R2_ACCESS_KEY_ID',
    secret: 'R2_SECRET_ACCESS_KEY',
  };
  const fromEnv = (k) => String(env[ENV[k]] || '').trim();
  function config() {
    const s = settings.get('storage', {}) || {};
    const c = {
      enabled: fromEnv('account') ? true : !!s.enabled,
      account: fromEnv('account') || s.account || '',
      bucket: fromEnv('bucket') || s.bucket || '',
      accessKey: fromEnv('accessKey') || s.accessKey || '',
      secret: fromEnv('secret') || settings.getSecret('storage.secret') || '',
    };
    let endpoint = '';
    try {
      endpoint = endpointOf(c.account);
    } catch {
      /* shown in Settings */
    }
    return { ...c, endpoint, complete: !!(endpoint && c.bucket && c.accessKey && c.secret) };
  }
  let client = null,
    clientFor = '';
  function r2() {
    const c = config();
    if (!c.complete) return null;
    const id = [c.endpoint, c.bucket, c.accessKey, c.secret].join('|');
    if (id !== clientFor) {
      client = createR2(
        { endpoint: c.endpoint, bucket: c.bucket, accessKey: c.accessKey, secretKey: c.secret },
        r2Options,
      );
      clientFor = id;
    }
    return client;
  }
  const on = () => config().enabled && !!r2();

  function view() {
    const c = config();
    const rows = db.prepare('SELECT s.*, m.title FROM stored_videos s LEFT JOIN movies m ON m.id = s.movie_id').all();
    return {
      enabled: c.enabled,
      account: c.account,
      bucket: c.bucket,
      accessKey: c.accessKey,
      hasSecret: !!c.secret,
      fromEnv: {
        account: !!fromEnv('account'),
        bucket: !!fromEnv('bucket'),
        accessKey: !!fromEnv('accessKey'),
        secret: !!fromEnv('secret'),
      },
      origin: c.endpoint,
      stored: rows.map((r) => ({
        title: r.title || 'Removed movie',
        status: r.status,
        progress: r.progress,
        error: r.error,
        bytes: r.bytes,
      })),
      last: lastRun,
    };
  }

  function save(b) {
    const prev = settings.get('storage', {}) || {};
    const next = { ...prev };
    if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
    for (const k of ['account', 'bucket', 'accessKey'])
      if (typeof b[k] === 'string' && !fromEnv(k)) next[k] = b[k].trim().slice(0, 200);
    if (next.account) endpointOf(next.account); // throws a message for the admin
    if (next.bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(next.bucket))
      throw new Error('A bucket name is 3 to 63 lowercase letters, numbers and dashes, as shown in R2');
    if (typeof b.secret === 'string' && b.secret.trim() && !fromEnv('secret'))
      settings.setSecret('storage.secret', b.secret.trim().slice(0, 200));
    if (b.clearSecret === true && !fromEnv('secret')) settings.setSecret('storage.secret', '');
    if (
      next.enabled &&
      !(
        endpointOf(next.account || fromEnv('account')) &&
        (next.bucket || fromEnv('bucket')) &&
        (next.accessKey || fromEnv('accessKey')) &&
        (fromEnv('secret') || settings.getSecret('storage.secret'))
      )
    )
      throw new Error(
        'To switch video storage on, fill in the account ID, the bucket, the access key ID and the secret',
      );
    settings.set('storage', next);
    setTimeout(() => sync().catch(() => {}), 0);
  }

  // ── keeping the bucket in step ──
  const sourceOf = (m) => `${m.file}|${m.play_file || ''}|${m.hls_dir || ''}`;
  /** The movies the club can watch now: the same rounds cleanup keeps (this round's and the last, by default). */
  function wanted() {
    if (!config().enabled) return [];
    const ids = db
      .prepare('SELECT movie_id FROM weeks ORDER BY id DESC LIMIT ?')
      .all(keepRounds)
      .map((r) => r.movie_id)
      .filter(Boolean);
    return ids.map((id) => getMovie(id)).filter((m) => m && m.used && isReady(m));
  }
  function filesOf(m) {
    const single = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
    const out = [];
    if (single && isFile(single)) {
      const ext = path.extname(single).toLowerCase();
      out.push({ abs: single, name: `video${ext}`, type: TYPES[ext] || 'video/mp4', single: true });
    }
    if (m.hls_dir) {
      let names = [];
      try {
        names = fs.readdirSync(path.join(CONVERT_DIR, m.hls_dir));
      } catch {
        /* none */
      }
      for (const n of names.filter((n) => /^v\d+\.mp4$/.test(n)).sort())
        out.push({ abs: path.join(CONVERT_DIR, m.hls_dir, n), name: n, type: 'video/mp4' });
    }
    return out;
  }

  let running = null;
  let lastRun = null;
  /** One pass of keeping the bucket in step. Runs one at a time; a second call while one runs waits for it. */
  function sync({ force = false } = {}) {
    if (running) return running;
    running = (async () => {
      const store = r2();
      if (!store) return;
      const want = wanted();
      const wantIds = new Map(want.map((m) => [m.id, m]));
      // what's no longer needed goes first, so space is freed before anything new goes up
      for (const row of db.prepare('SELECT * FROM stored_videos').all()) {
        const m = wantIds.get(row.movie_id);
        if (m && row.source === sourceOf(m) && row.status !== 'failed') continue;
        if (
          m &&
          row.status === 'failed' &&
          row.source === sourceOf(m) &&
          !force &&
          Date.now() - row.updated_at < RETRY_MS
        )
          continue;
        try {
          await store.delPrefix(row.prefix);
          db.prepare('DELETE FROM stored_videos WHERE movie_id = ?').run(row.movie_id);
        } catch (e) {
          console.warn(`Video storage: couldn't delete an old copy (${e.message}). Trying again later.`);
        }
      }
      for (const m of want) {
        if (db.prepare('SELECT 1 FROM stored_videos WHERE movie_id = ?').get(m.id)) continue;
        await uploadMovie(store, m);
      }
      lastRun = { at: new Date().toISOString() };
    })()
      .catch((e) => {
        lastRun = { at: new Date().toISOString(), error: e.message };
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  async function uploadMovie(store, m) {
    const files = filesOf(m);
    if (!files.length) return;
    const prefix = `vhs-time/m${m.id}-${crypto.randomBytes(4).toString('hex')}/`;
    const total = files.reduce((n, f) => n + fs.statSync(f.abs).size, 0);
    db.prepare(
      "INSERT OR REPLACE INTO stored_videos (movie_id, prefix, source, status, progress, error, bytes, files, updated_at) VALUES (?, ?, ?, 'uploading', 0, '', ?, '{}', ?)",
    ).run(m.id, prefix, sourceOf(m), total, Date.now());
    onChange();
    console.log(`Video storage: uploading "${m.title}" (${(total / 1e9).toFixed(1)} GB).`);
    let done = 0,
      shown = 0;
    try {
      for (const f of files) {
        const size = fs.statSync(f.abs).size;
        await store.upload(prefix + f.name, f.abs, f.type, (frac) => {
          const p = (done + size * frac) / total;
          db.prepare('UPDATE stored_videos SET progress = ?, updated_at = ? WHERE movie_id = ?').run(
            p,
            Date.now(),
            m.id,
          );
          if (p - shown >= 0.02) {
            shown = p;
            onChange();
          }
        });
        done += size;
      }
      const single = files.find((f) => f.single);
      db.prepare(
        "UPDATE stored_videos SET status = 'ready', progress = 1, files = ?, updated_at = ? WHERE movie_id = ?",
      ).run(
        JSON.stringify({
          single: single ? single.name : null,
          levels: files.filter((f) => !f.single).map((f) => f.name),
        }),
        Date.now(),
        m.id,
      );
      console.log(`Video storage: "${m.title}" is in storage.`);
    } catch (e) {
      db.prepare("UPDATE stored_videos SET status = 'failed', error = ?, updated_at = ? WHERE movie_id = ?").run(
        String(e.message).slice(0, 300),
        Date.now(),
        m.id,
      );
      console.warn(`Video storage: couldn't upload "${m.title}": ${e.message}`);
      store.delPrefix(prefix).catch(() => {}); // whatever got up
    }
    onChange();
  }

  // ── links for players ──
  const storedRow = (movieId) => {
    if (!on()) return null;
    const row = db.prepare("SELECT * FROM stored_videos WHERE movie_id = ? AND status = 'ready'").get(Number(movieId));
    const m = row && getMovie(row.movie_id);
    return row && m && row.source === sourceOf(m) ? { ...row, files: JSON.parse(row.files || '{}') } : null;
  };
  /** Signed links for a member's player: the single file, and (with quality levels) the master playlist on the server. */
  function linksFor(m, hours = LINK_HOURS) {
    const row = storedRow(m.id);
    if (!row) return null;
    const store = r2();
    return {
      single: row.files.single ? store.link(row.prefix + row.files.single, hours * 3600) : null,
      master: row.files.levels && row.files.levels.length && m.hls_dir ? `/storage/${m.id}/master.m3u8` : null,
      expiresAt: new Date(Date.now() + hours * 3600e3).toISOString(),
    };
  }
  /** A signed link to the single file, for a TV (good for `seconds`), or null when this movie isn't in storage. */
  function singleLink(m, seconds) {
    const row = storedRow(m.id);
    return row && row.files.single
      ? r2().link(row.prefix + row.files.single, Math.max(60, Math.min(seconds, 12 * 3600)))
      : null;
  }
  /** A quality level's playlist with its video file's name replaced by a signed link (the master playlist is as is). */
  function playlist(m, name) {
    const row = storedRow(m.id);
    if (!row || !m.hls_dir || !/^(master|v\d+)\.m3u8$/.test(name)) return null;
    let text;
    try {
      text = fs.readFileSync(path.join(CONVERT_DIR, m.hls_dir, name), 'utf8');
    } catch {
      return null;
    }
    if (name === 'master.m3u8') return text;
    const store = r2();
    const links = new Map();
    return text.replace(/\bv\d+\.mp4\b/g, (file) => {
      if (!row.files.levels.includes(file)) return file;
      if (!links.has(file)) links.set(file, store.link(row.prefix + file, LINK_HOURS * 3600));
      return links.get(file);
    });
  }
  /** The bucket's address, for the pages' security policy (players may load video from it, and Settings can check it). */
  const origin = () => {
    const c = config();
    return c.complete ? c.endpoint : '';
  };

  /**
   * Settings > Video storage > Check: upload, read back and link a small file, with what's typed in (blanks: what's
   * saved). The browser then opens the link, which checks the bucket's CORS policy lets the club's pages in.
   */
  async function test(draft = {}) {
    const c = config();
    const pick = (k) => (fromEnv(k) ? c[k] : typeof draft[k] === 'string' && draft[k].trim() ? draft[k].trim() : c[k]);
    const account = pick('account'),
      bucket = pick('bucket'),
      accessKey = pick('accessKey'),
      secret = fromEnv('secret') ? c.secret : (typeof draft.secret === 'string' && draft.secret.trim()) || c.secret;
    const endpoint = endpointOf(account);
    if (!endpoint || !bucket || !accessKey || !secret)
      throw new Error('Fill in the account ID, the bucket, the access key ID and the secret first');
    const store = createR2({ endpoint, bucket, accessKey, secretKey: secret }, r2Options);
    const key = 'vhs-time/check.txt';
    const body = `VHS Time storage check ${new Date().toISOString()}`;
    await store.put(key, Buffer.from(body), 'text/plain');
    const back = await store.get(key);
    if (back !== body)
      throw new Error("R2 accepted the file but gave back something else. Check the bucket's settings");
    return { ok: true, link: store.link(key, 300), expect: body };
  }

  /** A quality's average download rate (bytes a second): its file's size over the movie's length. For the Streams estimate. */
  function bytesPerSec(m, level, duration) {
    const row = storedRow(m.id);
    if (!row || !(duration > 60)) return 0;
    const name = /^\d{3,4}p$/.test(level || '') ? `v${parseInt(level, 10)}.mp4` : null;
    let abs = null;
    if (name && row.files.levels.includes(name) && m.hls_dir) abs = path.join(CONVERT_DIR, m.hls_dir, name);
    else if (row.files.single) abs = m.play_file ? convertedPath(m.play_file) : mediaPath(m.file);
    try {
      return abs ? fs.statSync(abs).size / duration : 0;
    } catch {
      return 0;
    }
  }
  /** Is this movie's video coming from storage? (For counting it on the Streams page by estimate.) */
  const isStored = (movieId) => !!storedRow(movieId);

  const timer = setInterval(() => sync().catch(() => {}), 60e3);
  timer.unref();
  return { config, view, save, sync, linksFor, singleLink, playlist, origin, test, isStored, bytesPerSec, on };
}

module.exports = { createStorage };
