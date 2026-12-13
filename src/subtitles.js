'use strict';
// Subtitles from OpenSubtitles.com (their REST API, v1). Admins search by the movie's TMDB (or IMDb) id, the closest matches come
// first, and the chosen file is saved next to the video so the player and Chromecast pick it up.
//
// Needs a free OpenSubtitles.com account: an API key (Profile > API consumers) and, recommended, the account's username
// and password. Downloads count against that account (about 20 a day on a free account). The key and login can be set
// in .env (OPENSUBTITLES_API_KEY, OPENSUBTITLES_USERNAME, OPENSUBTITLES_PASSWORD) or in the app (Settings > Subtitles),
// where the key and password are stored encrypted.
const fs = require('fs');
const { announcedTooBig, dropBody, readUpTo } = require('./read-limit');

const API = 'https://api.opensubtitles.com/api/v1';
const UA = 'VHS Time v1.0';
const MAX_BYTES = 5 * 1024 * 1024;

/** Whether a subtitle file has timings ("-->"), in UTF-8, the old Windows encoding, or UTF-16 (either byte order). */
function hasTimings(buf) {
  const b = Buffer.from(buf || []);
  if (b.toString('latin1').includes('-->')) return true;
  const le = b[0] === 0xff && b[1] === 0xfe,
    be = b[0] === 0xfe && b[1] === 0xff;
  return (le || be) && new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(b).includes('-->');
}

/** OpenSubtitles' file hash: the size plus the 64-bit little-endian sums of the first and last 64 KB. Exact-match lookups. */
function osHash(file) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    if (size < 131072) return null;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    let h = BigInt(size);
    const MASK = (1n << 64n) - 1n;
    for (const pos of [0, size - 65536]) {
      fs.readSync(fd, buf, 0, 65536, pos);
      for (let i = 0; i < 65536; i += 8) h = (h + buf.readBigUInt64LE(i)) & MASK;
    }
    return h.toString(16).padStart(16, '0');
  } catch {
    return null;
  } finally {
    if (fd !== undefined)
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
  }
}

const STOP = new Set([
  'the',
  'a',
  'an',
  'and',
  'of',
  'srt',
  'sub',
  'subs',
  'mkv',
  'mp4',
  'avi',
  'eng',
  'english',
  'en',
]);
const tokens = (s) =>
  new Set(
    String(s || '')
      .toLowerCase()
      .replace(/\.[a-z0-9]{2,4}$/, '')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2 && !STOP.has(t)),
  );
/** How alike two release names are, 0 to 1 (shared words such as BluRay, 1080p, x264 and the release group). */
function similarity(a, b) {
  const A = tokens(a),
    B = tokens(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both += 1;
  return both / (A.size + B.size - both);
}

// Where a release came from. Subtitles made for the same kind of source (a Blu-ray, a streaming WEB release, a DVD, a TV
// recording) nearly always line up with any release of that kind; across kinds the timing can drift.
const FAMILIES = [
  ['Blu-ray', ['bluray', 'blu', 'bdrip', 'brrip', 'bdremux', 'remux', 'bd25', 'bd50', 'bdmv']],
  ['WEB', ['web', 'webdl', 'webrip', 'amzn', 'nf', 'dsnp', 'hmax', 'atvp', 'itunes', 'hulu', 'pcok', 'max']],
  ['DVD', ['dvd', 'dvdrip', 'dvd5', 'dvd9']],
  ['TV', ['hdtv', 'pdtv']],
];
function sourceOf(name) {
  const words = new Set(
    String(name || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/),
  );
  for (const [fam, list] of FAMILIES) if (list.some((w) => words.has(w))) return fam;
  return null;
}
/**
 * For automatic downloads: the closest subtitle that is safe to use without anyone checking, or null.
 * Safe means OpenSubtitles knows this exact file, or it was made for the same kind of source as the video.
 * Machine-translated and "foreign parts only" subtitles are never picked.
 */
function autoPick(results, fileName) {
  const ok = (results || []).filter((r) => !r.foreignOnly && !r.machine);
  const exact = ok.find((r) => r.hashMatch);
  if (exact) return { ...exact, reason: 'OpenSubtitles knows this exact file' };
  const src = sourceOf(fileName);
  if (!src) return null; // can't tell what the video is: don't guess
  const same = ok.find((r) => sourceOf(r.release) === src || sourceOf(r.fileName) === src);
  return same ? { ...same, reason: `made for a ${src} release, like your file` } : null;
}

/** Turn the API's results into a short list, closest match first. `fileName` is the video's file name. */
function rank(data, fileName) {
  const out = [];
  for (const d of data || []) {
    const a = d.attributes || {};
    const f = (a.files || [])[0];
    if (!f || !f.file_id) continue;
    const release = a.release || f.file_name || '';
    const sim = fileName ? Math.max(similarity(release, fileName), similarity(f.file_name, fileName)) : 0;
    const downloads = Number(a.download_count) || 0;
    let score = sim * 40 + Math.log10(downloads + 1) * 3 + (a.from_trusted ? 5 : 0) + (Number(a.ratings) || 0) * 0.5;
    if (a.moviehash_match) score += 100;
    if (a.foreign_parts_only) score -= 40;
    if (a.machine_translated) score -= 30;
    if (a.ai_translated) score -= 20;
    if (a.hearing_impaired) score -= 2;
    const why = [];
    if (a.moviehash_match) why.push('Matches your file exactly');
    else if (sim >= 0.5) why.push('Same release as your file');
    else if (sim >= 0.25) why.push('Similar release');
    if (a.from_trusted) why.push('Trusted uploader');
    if (a.hearing_impaired) why.push('SDH (includes sound descriptions)');
    if (a.foreign_parts_only) why.push('Foreign-language parts only');
    if (a.machine_translated || a.ai_translated) why.push('Machine translated');
    out.push({
      fileId: f.file_id,
      release: release.slice(0, 200),
      fileName: String(f.file_name || '').slice(0, 200),
      language: a.language || '',
      downloads,
      hashMatch: !!a.moviehash_match,
      hearingImpaired: !!a.hearing_impaired,
      foreignOnly: !!a.foreign_parts_only,
      machine: !!(a.machine_translated || a.ai_translated),
      trusted: !!a.from_trusted,
      fps: Number(a.fps) || null,
      uploaded: a.upload_date || null,
      score: Math.round(score * 10) / 10,
      why,
    });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 30);
}

function createSubtitles({ settings, fetchFn = (...a) => fetch(...a), log = console }) {
  const env = (k) => String(process.env[k] || '').trim();
  const apiKey = () => env('OPENSUBTITLES_API_KEY') || settings.getSecret('subs.key') || '';
  const username = () => env('OPENSUBTITLES_USERNAME') || settings.get('subs.user', '') || '';
  const password = () => env('OPENSUBTITLES_PASSWORD') || settings.getSecret('subs.pass') || '';
  const configured = () => !!apiKey();
  let session = null; // { token, base, until }
  let quota = settings.get('subs.quota', null); // { remaining, resetAt, at }

  function view() {
    return {
      configured: configured(),
      hasApiKey: !!apiKey(),
      username: username(),
      hasPassword: !!password(),
      keyFromEnv: !!env('OPENSUBTITLES_API_KEY'),
      userFromEnv: !!env('OPENSUBTITLES_USERNAME'),
      passFromEnv: !!env('OPENSUBTITLES_PASSWORD'),
      quota,
      auto: settings.get('subs.auto', true) !== false,
    };
  }
  function save(b = {}) {
    if (typeof b.apiKey === 'string' && b.apiKey.trim() && !env('OPENSUBTITLES_API_KEY'))
      settings.setSecret('subs.key', b.apiKey.trim().slice(0, 200));
    if (typeof b.username === 'string' && !env('OPENSUBTITLES_USERNAME'))
      settings.set('subs.user', b.username.trim().slice(0, 100));
    if (typeof b.password === 'string' && b.password && !env('OPENSUBTITLES_PASSWORD'))
      settings.setSecret('subs.pass', b.password.slice(0, 200));
    if (typeof b.auto === 'boolean') settings.set('subs.auto', b.auto);
    session = null;
  }

  async function call(method, url, { body, token } = {}) {
    const res = await fetchFn(url, {
      method,
      headers: {
        'Api-Key': apiKey(),
        'User-Agent': UA,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const msg =
        (data && (data.message || (Array.isArray(data.errors) && data.errors.join(' ')))) || res.statusText || '';
      const e = new Error(
        res.status === 401 || res.status === 403
          ? `OpenSubtitles turned the request down (${res.status}): check the API key${username() ? ', username and password' : ''}. ${msg}`.trim()
          : res.status === 406 || res.status === 429
            ? `OpenSubtitles download limit reached. ${msg}`.trim()
            : `OpenSubtitles said ${res.status}${msg ? `: ${msg}` : ''}`,
      );
      e.status = res.status;
      throw e;
    }
    return data || {};
  }

  /** Signs in with the account when a username and password are set (more downloads a day). */
  async function login(force = false) {
    if (!username() || !password()) return null;
    if (!force && session && session.until > Date.now()) return session;
    const d = await call('POST', `${API}/login`, { body: { username: username(), password: password() } });
    if (!d.token) throw new Error("OpenSubtitles didn't accept the username and password");
    const host = /^[a-z0-9.-]+\.opensubtitles\.com$/i.test(String(d.base_url || ''))
      ? d.base_url
      : 'api.opensubtitles.com';
    session = { token: d.token, base: `https://${host}/api/v1`, until: Date.now() + 12 * 3600e3 };
    return session;
  }

  async function search({ tmdbId, imdbId, lang = 'en', hash = null, fileName = '' }) {
    if (!configured())
      throw Object.assign(new Error('Add your OpenSubtitles API key in Settings > Subtitles first'), { status: 400 });
    // parameters in alphabetical order and lower case, as the API asks (otherwise it redirects)
    const q = new URLSearchParams();
    const imdbNum = !tmdbId && /^tt\d+$/.test(String(imdbId || '')) ? String(Number(String(imdbId).slice(2))) : ''; // the API wants it without "tt" and leading zeros
    if (imdbNum) q.set('imdb_id', imdbNum);
    q.set('languages', lang);
    if (hash) q.set('moviehash', hash);
    if (!imdbNum) q.set('tmdb_id', String(tmdbId));
    q.set('type', 'movie');
    const d = await call('GET', `${API}/subtitles?${q}`);
    return rank(d.data, fileName);
  }

  async function download(fileId) {
    if (!configured())
      throw Object.assign(new Error('Add your OpenSubtitles API key in Settings > Subtitles first'), { status: 400 });
    let s = await login();
    const ask = (sess) =>
      call('POST', `${sess ? sess.base : API}/download`, {
        body: { file_id: Number(fileId), sub_format: 'srt' },
        token: sess && sess.token,
      });
    let d;
    try {
      d = await ask(s);
    } catch (e) {
      if (e.status === 401 && s) {
        s = await login(true);
        d = await ask(s);
      } else throw e;
    }
    quota = {
      remaining: Number.isFinite(Number(d.remaining)) ? Number(d.remaining) : null,
      resetAt: d.reset_time_utc || null,
      at: new Date().toISOString(),
    };
    settings.set('subs.quota', quota);
    let link;
    try {
      link = new URL(d.link);
    } catch {
      throw new Error("OpenSubtitles didn't send a download link");
    }
    if (link.protocol !== 'https:' || !/(^|\.)opensubtitles\.(com|org)$/i.test(link.hostname))
      throw new Error('OpenSubtitles sent an unexpected download address');
    const res = await fetchFn(link.href, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      dropBody(res);
      throw new Error(`Couldn't download the subtitle file (${res.status})`);
    }
    const tooBig = "The subtitle file is over 5 MB, so it isn't a normal subtitle file. Choose another.";
    if (announcedTooBig(res, MAX_BYTES)) throw new Error(tooBig); // checked before downloading (see read-limit.js)
    const buf = await readUpTo(res, MAX_BYTES);
    if (!buf) throw new Error(tooBig);
    if (!buf.length) throw new Error('The subtitle file was empty');
    return { buf, remaining: quota.remaining, resetAt: quota.resetAt, fileName: d.file_name || '' };
  }

  /** Checks the key (and login, if set) and reports the day's downloads. */
  async function test() {
    if (!configured()) throw new Error('Add the API key first');
    const s = await login(true);
    if (s) {
      const d = await call('GET', `${s.base}/infos/user`, { token: s.token });
      const u = d.data || {};
      quota = {
        remaining: Number(u.remaining_downloads ?? u.allowed_downloads ?? NaN),
        resetAt: null,
        at: new Date().toISOString(),
      };
      if (!Number.isFinite(quota.remaining)) quota.remaining = null;
      settings.set('subs.quota', quota);
      return { ok: true, signedIn: true, level: u.level || '', remaining: quota.remaining };
    }
    await call('GET', `${API}/infos/formats`);
    return { ok: true, signedIn: false, remaining: null };
  }

  /** For "Test": try the typed key and login, and put the old ones back if OpenSubtitles turns them down. */
  async function tryTyped(b, check) {
    const before = {
      key: settings.getSecret('subs.key'),
      user: settings.get('subs.user', ''),
      pass: settings.getSecret('subs.pass'),
      auto: settings.get('subs.auto', true),
      quota,
    };
    save(b);
    try {
      return await check();
    } catch (e) {
      settings.setSecret('subs.key', before.key || '');
      settings.set('subs.user', before.user || '');
      settings.setSecret('subs.pass', before.pass || '');
      settings.set('subs.auto', before.auto);
      quota = before.quota;
      throw e;
    }
  }

  const autoOn = () => configured() && settings.get('subs.auto', true) !== false;
  return { configured, autoOn, view, save, tryTyped, search, download, test };
}

module.exports = { createSubtitles, osHash, rank, similarity, autoPick, sourceOf, hasTimings };
