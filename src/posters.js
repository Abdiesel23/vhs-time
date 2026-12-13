'use strict';
// Movie posters, served by the app itself: the server fetches each poster once from the movie database's image
// servers and keeps a copy, so members' browsers only ever talk to the club's own address (TMDB, Amazon and the like
// never see who's browsing). Only known poster hosts are fetched, so this can't be used to reach anywhere else.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { announcedTooBig, dropBody, readUpTo } = require('./read-limit');

const HOSTS = [
  'image.tmdb.org', // TMDB, and Radarr's posters
  'm.media-amazon.com', // OMDb
  'ia.media-imdb.com',
  'assets.fanart.tv', // some Radarr posters
];
const MAX_BYTES = 5 * 1024 * 1024;
const KEEP_DAYS = 30; // a copy nobody has looked at for this long is deleted
const MAX_TOTAL = 300 * 1024 * 1024; // and the oldest go first past this size
const TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/**
 * @param {object} o
 * @param {string} o.dir where the copies are kept
 * @param {typeof fetch} [o.fetchImpl]
 * @param {string[]} [o.hosts] the hosts posters may come from
 */
function createPosterCache({ dir, fetchImpl = fetch, hosts = HOSTS }) {
  fs.mkdirSync(dir, { recursive: true });
  const pending = new Map();

  /** Whether this address is a poster the app may fetch. */
  function allowed(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && hosts.includes(u.hostname);
    } catch {
      return false;
    }
  }

  /** The address the page uses for a poster: the app's own, or nothing (never the outside one). */
  function local(url) {
    if (!url) return null;
    if (url.startsWith('/')) return url; // already the app's own (a poster saved in the media folder)
    return allowed(url) ? `/img/poster?u=${encodeURIComponent(url)}` : null;
  }

  const fileFor = (url) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);

  /** The kept copy of a poster, fetching it the first time: { file, type }. Throws if it can't be had. */
  async function get(url) {
    if (!allowed(url)) throw Object.assign(new Error('Not a poster address'), { status: 404 });
    const base = path.join(dir, fileFor(url));
    for (const [type, ext] of Object.entries(TYPES)) {
      const file = base + ext;
      if (fs.existsSync(file)) {
        const st = fs.statSync(file);
        if (Date.now() - st.mtimeMs > 864e5) fs.utimesSync(file, new Date(), new Date()); // still in use
        return { file, type };
      }
    }
    if (pending.has(base)) return pending.get(base);
    const job = (async () => {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
      const type = String(res.headers.get('content-type') || '')
        .split(';')[0]
        .trim();
      const noPoster = () => Object.assign(new Error('No poster'), { status: 404 });
      if (!res.ok || !TYPES[type]) {
        dropBody(res);
        throw noPoster();
      }
      if (announcedTooBig(res, MAX_BYTES)) throw noPoster(); // too big: see read-limit.js
      const body = await readUpTo(res, MAX_BYTES);
      if (!body || !body.length) throw noPoster();
      const file = base + TYPES[type];
      fs.writeFileSync(`${file}.part`, body);
      fs.renameSync(`${file}.part`, file);
      return { file, type };
    })().finally(() => pending.delete(base));
    pending.set(base, job);
    return job;
  }

  /** The hourly clean-up: copies unused for 30 days, then the oldest while over the size cap. */
  function prune(at = Date.now()) {
    const files = fs
      .readdirSync(dir)
      .map((f) => {
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        return { p, mtime: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => a.mtime - b.mtime);
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files)
      if (at - f.mtime > KEEP_DAYS * 864e5 || total > MAX_TOTAL || f.p.endsWith('.part')) {
        fs.rmSync(f.p, { force: true });
        total -= f.size;
      }
  }

  return { local, get, prune, allowed };
}

module.exports = { createPosterCache, HOSTS };
