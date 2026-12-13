'use strict';
// Every setting the server reads from the environment (.env). Defaults are in .env.example and docs/configuration.md.
const path = require('path');
const schedule = require('./schedule');

// A setting that's there but can't be understood is never swapped for a default without a word (a typo in
// AUTO_CLEANUP must not leave cleanup on, nor one in CLUB_TIMEZONE move every deadline). Each one is noted here, and
// the app refuses to start, listing them all, at the end of this file.
const problems = [];
const raw = (name) => String(process.env[name] ?? '').trim();
/** yes or no, in any of the usual spellings and any case. Blank: the default. */
function yesNo(name, fallback) {
  const v = raw(name).toLowerCase();
  if (!v) return fallback;
  if (['yes', 'true', '1', 'on'].includes(v)) return true;
  if (['no', 'false', '0', 'off'].includes(v)) return false;
  problems.push(`${name} must be yes or no (it's "${raw(name)}").`);
  return fallback;
}
/** A whole number from min to max. Blank: the default. */
function wholeNumber(name, fallback, min, max, example) {
  const v = raw(name);
  if (!v) return fallback;
  if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) {
    problems.push(
      `${name} must be a whole number from ${min} to ${max} (it's "${v}")${example ? `, for example ${example}` : ''}.`,
    );
    return fallback;
  }
  return Number(v);
}

const PORT = wholeNumber('PORT', 3000, 0, 65535, '3000');
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, '..', 'media'));
const CLUB_NAME = process.env.CLUB_NAME || 'VHS Time';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
// The club's own address, as members open it: http(s), a host, and nothing after it (the app runs at the root of
// its address, not in a sub-folder). Sign-in sends people back here, so a wrong one breaks it in confusing ways.
if (PUBLIC_URL) {
  let u = null;
  try {
    u = new URL(PUBLIC_URL);
  } catch {
    /* noted below */
  }
  if (!u || !/^https?:$/.test(u.protocol) || !u.hostname)
    problems.push(
      `PUBLIC_URL must be the club's web address, starting with https:// (it's "${PUBLIC_URL}"), for example https://movies.example.com.`,
    );
  else if (u.pathname !== '/' || u.search || u.hash)
    problems.push(
      `PUBLIC_URL must be just the address, with nothing after it (it's "${PUBLIC_URL}"): the app runs at the root of its own address, for example https://movies.example.com.`,
    );
}
const COOKIE_SECURE = yesNo('COOKIE_SECURE', PUBLIC_URL.startsWith('https://'));
const SESSION_HOURS = wholeNumber('SESSION_HOURS', 12, 1, 8760, '12'); // short on purpose: removing someone in Authentik cuts them off within this window
const INTERVAL_DAYS = wholeNumber('CLUB_INTERVAL_DAYS', 14, 1, 365, '14'); // a movie every two weeks
const PROVIDER_NAME = process.env.OIDC_PROVIDER_NAME || 'Authentik';
// Where a member who leaves the club is sent to delete their sign-in account too (e.g. an Authentik unenrollment
// flow). Optional; only a web address is accepted.
const LEAVE_URL = /^https?:\/\/\S+$/i.test(raw('LEAVE_URL')) ? raw('LEAVE_URL') : '';
if (raw('LEAVE_URL') && !LEAVE_URL)
  problems.push(`LEAVE_URL must be a web address starting with https:// (it's "${raw('LEAVE_URL')}").`);
// Optional: the provider's own sign-out page. Sign out signs out of the club, then sends the browser there (on a shared
// computer, the provider would otherwise let the next person straight back in). The app never contacts it itself.
const OIDC_SIGNOUT_URL = /^https?:\/\/\S+$/i.test(raw('OIDC_SIGNOUT_URL')) ? raw('OIDC_SIGNOUT_URL') : '';
if (raw('OIDC_SIGNOUT_URL') && !OIDC_SIGNOUT_URL)
  problems.push(
    `OIDC_SIGNOUT_URL must be a web address starting with https:// (it's "${raw('OIDC_SIGNOUT_URL')}"). For Authentik: https://<your authentik address>/flows/-/default/invalidation/`,
  );
const ADMIN_GROUP = (process.env.OIDC_ADMIN_GROUP || '').trim();
// Lists of email addresses (separated by commas or spaces, any case), for sign-in providers that don't send groups.
// ADMIN_EMAILS are admins; ALLOWED_EMAILS may join (admins always may). Only verified addresses count.
const emailList = (v) => [
  ...new Set(
    String(v || '')
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter(Boolean),
  ),
];
const ADMIN_EMAILS = emailList(process.env.ADMIN_EMAILS);
const ALLOWED_EMAILS = emailList(process.env.ALLOWED_EMAILS);
// Providers where anyone in the world can make an account. With these, the club must say who may join.
const OPEN_PROVIDER =
  /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|gitlab\.com)(\/|$)/i.test(
    String(process.env.OIDC_ISSUER || '').trim(),
  );
// Suggested watch night: alternates Thursday / Friday at this hour, in the club's time zone.
const CLUB_TZ = !raw('CLUB_TIMEZONE') ? 'UTC' : schedule.validZone(raw('CLUB_TIMEZONE')) ? raw('CLUB_TIMEZONE') : 'UTC';
if (raw('CLUB_TIMEZONE') && CLUB_TZ !== raw('CLUB_TIMEZONE'))
  problems.push(
    `CLUB_TIMEZONE must be a time zone name like America/New_York or Europe/London, with an underscore for spaces (it's "${raw('CLUB_TIMEZONE')}"). The full list: https://en.wikipedia.org/wiki/List_of_tz_database_time_zones`,
  );
const WATCH_HOUR = wholeNumber('WATCH_NIGHT_HOUR', 21, 0, 23, '21 for 9 PM');
const STARTED = Date.now();
const VIDEO_EXT = new Set([
  '.mp4',
  '.m4v',
  '.webm',
  '.mov',
  '.mkv',
  '.ogv',
  '.avi',
  '.ts',
  '.m2ts',
  '.mts',
  '.wmv',
  '.mpg',
  '.mpeg',
  '.flv',
  '.vob',
]); // anything ffmpeg can read; it is converted if needed
const REACTIONS = ['😂', '😮', '😢', '👏', '❤️', '🔥', '😱', '🍿'];
const APP_VERSION = require('../package.json').version;

const missing = [
  ['OIDC_ISSUER', process.env.OIDC_ISSUER],
  ['OIDC_CLIENT_ID', process.env.OIDC_CLIENT_ID],
  ['OIDC_CLIENT_SECRET', process.env.OIDC_CLIENT_SECRET],
  ['PUBLIC_URL', PUBLIC_URL],
]
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) {
  console.error(
    `Sign-in goes through ${PROVIDER_NAME}, so these settings are required in your .env file: ${missing.join(', ')}. See the README.`,
  );
  process.exit(1);
}
// The sign-in provider should be reached over HTTPS. The app trusts the identity the provider hands back because nobody
// can tamper with it on the way (the OIDC spec allows this only over TLS), and members type their password on its page.
// Plain http is allowed for testing, but every page then shows a warning (see insecureSignIn in routes/public.js), so it
// isn't practical for a real club.
const OIDC_INSECURE = !/^https:\/\//i.test(String(process.env.OIDC_ISSUER).trim());
if (OIDC_INSECURE)
  console.warn(
    `Warning: OIDC_ISSUER isn't https:// ("${String(process.env.OIDC_ISSUER).trim()}"), so sign-in isn't encrypted: passwords and the identity the provider sends back can be read or changed on the way. Fine for testing; every page shows a warning until OIDC_ISSUER is the provider's https:// address.`,
  );
// Who may join and who is an admin. With a group (Authentik, Authelia, Pocket ID), the provider decides who exists.
// Without one, or with a provider anyone can sign up to (Google...), the app refuses to start until both email lists
// are set, so a club is never open to everyone with an account there.
{
  const notEmail = [...ADMIN_EMAILS, ...ALLOWED_EMAILS].filter((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  const why = OPEN_PROVIDER
    ? 'anyone can make an account with this sign-in provider'
    : 'OIDC_ADMIN_GROUP is not set, so the provider says nothing about who belongs to the club';
  let problem = '';
  if (notEmail.length) problem = `These don't look like email addresses: ${notEmail.join(', ')}.`;
  else if ((OPEN_PROVIDER || !ADMIN_GROUP) && (!ADMIN_EMAILS.length || !ALLOWED_EMAILS.length))
    problem = `Set ADMIN_EMAILS and ALLOWED_EMAILS in your .env file: ${why}. Without them, the app won't start.`;
  if (problem) {
    console.error(`${problem} See docs/authentication.md, "Who may join".`);
    process.exit(1);
  }
}
const CONVERT_DIR = path.resolve(process.env.CONVERT_DIR || path.join(DATA_DIR, 'converted'));
// Size limits for what gets streamed (admin Settings > Video quality). Defaults: 1080p, 6 Mbps.
const ENV_MAX_HEIGHT = wholeNumber('FFMPEG_MAX_HEIGHT', 1080, 0, 4320, '1080 (0 keeps the original size)');
// The main movie library, mounted read-only, so Radarr can copy movies the library already has (optional)
const LIBRARY_DIR = path.resolve(process.env.LIBRARY_DIR || '/library');
// Behind a reverse proxy: TRUST_PROXY=true trusts one hop (e.g. Nginx Proxy Manager); a number trusts that many.
// Off: no (or blank). Yes, true, on: one proxy. Any other number counts that many.
const TRUST_PROXY = /^\d+$/.test(raw('TRUST_PROXY')) ? Number(raw('TRUST_PROXY')) : yesNo('TRUST_PROXY', false) ? 1 : 0;
/**
 * The visitor's real internet address. Behind a reverse proxy (TRUST_PROXY), it comes from X-Forwarded-For. A proxy
 * that puts the address in its own header can be named with REAL_IP_HEADER, for example:
 *   x-real-ip         Nginx Proxy Manager, which sets it after checking the request really came through Cloudflare
 *   cf-connecting-ip  straight from Cloudflare (a tunnel, or the orange cloud with nothing re-checking it in between)
 * The header is only read when both are set: anyone can send any header, so it must be one the proxy overwrites.
 */
const REAL_IP_HEADER = String(process.env.REAL_IP_HEADER || '')
  .trim()
  .toLowerCase();
if (REAL_IP_HEADER === 'x-forwarded-for')
  console.warn(
    `REAL_IP_HEADER=x-forwarded-for is ignored: its first address is whatever the visitor sends. Behind Nginx Proxy Manager, use REAL_IP_HEADER=x-real-ip instead. Behind another proxy, leave REAL_IP_HEADER empty and set TRUST_PROXY to the number of proxies in front of the app (${TRUST_PROXY || 'it is off'} now): TRUST_PROXY=2 for Cloudflare's orange cloud plus Caddy, Traefik or nginx. See docs/reverse-proxy.md.`,
  );
const AUTO_CLEANUP = yesNo('AUTO_CLEANUP', true);
const KEEP_ROUNDS = wholeNumber('KEEP_ROUNDS', 2, 1, 100, '2');
// Settings > Backups saves here (BACKUP_PATH on the server; /backups in the container): "backups" in the data folder
// unless BACKUP_PATH says otherwise.
const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));
// Limits for Settings > Backups: how many to keep, and how much space they may take up in all (in MB). Blank or left
// out means no limit. When a new backup goes over one, the oldest are deleted first. KEEP_BACKUPS is the old name.
function backupLimit(name, oldName) {
  const raw = String(process.env[name] ?? (oldName && process.env[oldName]) ?? '').trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    problems.push(`${name} must be a whole number of 1 or more (it's "${raw}"), or left out for no limit.`);
    return null;
  }
  return Number(raw);
}
const BACKUP_MAX_COUNT = backupLimit('BACKUP_MAX_COUNT', 'KEEP_BACKUPS');
const BACKUP_MAX_TOTAL_MB = backupLimit('BACKUP_MAX_TOTAL_MB');
// Email every admin about each backup, saved or failed (manual or scheduled). Yes unless set to no.
const BACKUP_EMAIL_ADMINS = yesNo('BACKUP_EMAIL_ADMINS', true);

if (problems.length) {
  console.error(
    `${problems.length === 1 ? 'A setting needs fixing' : `${problems.length} settings need fixing`} before the app can start:\n${problems.map((p) => `  - ${p}`).join('\n')}\nChange ${problems.length === 1 ? 'it' : 'them'} in .env (or the Unraid template), then start the app again. docs/configuration.md lists every setting.`,
  );
  process.exit(1);
}

module.exports = {
  PORT,
  MEDIA_DIR,
  CLUB_NAME,
  DATA_DIR,
  PUBLIC_URL,
  COOKIE_SECURE,
  SESSION_HOURS,
  INTERVAL_DAYS,
  PROVIDER_NAME,
  LEAVE_URL,
  OIDC_SIGNOUT_URL,
  ADMIN_GROUP,
  ADMIN_EMAILS,
  ALLOWED_EMAILS,
  OPEN_PROVIDER,
  OIDC_INSECURE,
  CLUB_TZ,
  WATCH_HOUR,
  STARTED,
  VIDEO_EXT,
  REACTIONS,
  APP_VERSION,
  CONVERT_DIR,
  ENV_MAX_HEIGHT,
  LIBRARY_DIR,
  TRUST_PROXY,
  REAL_IP_HEADER,
  AUTO_CLEANUP,
  KEEP_ROUNDS,
  BACKUP_DIR,
  BACKUP_MAX_COUNT,
  BACKUP_MAX_TOTAL_MB,
  BACKUP_EMAIL_ADMINS,
};
