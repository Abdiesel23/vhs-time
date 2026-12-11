'use strict';
// Every setting the server reads from the environment (.env). Defaults are in .env.example and docs/configuration.md.
const path = require('path');
const schedule = require('./schedule');

const PORT = Number(process.env.PORT) || 3000;
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, '..', 'media'));
const CLUB_NAME = process.env.CLUB_NAME || 'VHS Time';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const COOKIE_SECURE = process.env.COOKIE_SECURE
  ? process.env.COOKIE_SECURE === 'true'
  : PUBLIC_URL.startsWith('https://');
const SESSION_HOURS = Math.max(1, Number(process.env.SESSION_HOURS) || 12); // short on purpose: removing someone in Authentik cuts them off within this window
const INTERVAL_DAYS = Math.max(1, Math.round(Number(process.env.CLUB_INTERVAL_DAYS) || 14)); // a movie every two weeks
const PROVIDER_NAME = process.env.OIDC_PROVIDER_NAME || 'Authentik';
// Where a member who leaves the club is sent to delete their sign-in account too (e.g. an Authentik unenrollment
// flow). Optional; only a web address is accepted.
const LEAVE_URL = /^https?:\/\/\S+$/i.test((process.env.LEAVE_URL || '').trim()) ? process.env.LEAVE_URL.trim() : '';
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
const CLUB_TZ = schedule.validZone(process.env.CLUB_TIMEZONE || '') ? process.env.CLUB_TIMEZONE : 'UTC';
const WATCH_HOUR = Math.min(23, Math.max(0, Math.round(Number(process.env.WATCH_NIGHT_HOUR || 21))));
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
const ENV_MAX_HEIGHT =
  String(process.env.FFMPEG_MAX_HEIGHT ?? '').trim() === '' ? 1080 : Number(process.env.FFMPEG_MAX_HEIGHT);
// The main movie library, mounted read-only, so Radarr can copy movies the library already has (optional)
const LIBRARY_DIR = path.resolve(process.env.LIBRARY_DIR || '/library');
// Behind a reverse proxy: TRUST_PROXY=true trusts one hop (e.g. Nginx Proxy Manager); a number trusts that many.
const TRUST_PROXY = /^\d+$/.test(process.env.TRUST_PROXY || '')
  ? Number(process.env.TRUST_PROXY)
  : process.env.TRUST_PROXY === 'true'
    ? 1
    : 0;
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
const AUTO_CLEANUP = (process.env.AUTO_CLEANUP || 'true').toLowerCase() !== 'false';
const KEEP_ROUNDS = Math.max(1, Math.round(Number(process.env.KEEP_ROUNDS) || 2));
// Settings > Backups saves here (BACKUP_PATH on the server; /backups in the container): "backups" in the data folder
// unless BACKUP_PATH says otherwise.
const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));
// Limits for Settings > Backups: how many to keep, and how much space they may take up in all (in MB). Blank or left
// out means no limit. When a new backup goes over one, the oldest are deleted first. KEEP_BACKUPS is the old name.
function backupLimit(name, oldName) {
  const raw = String(process.env[name] ?? (oldName && process.env[oldName]) ?? '').trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    console.error(`${name} must be a whole number of 1 or more (it's "${raw}"), or left out for no limit.`);
    process.exit(1);
  }
  return Number(raw);
}
const BACKUP_MAX_COUNT = backupLimit('BACKUP_MAX_COUNT', 'KEEP_BACKUPS');
const BACKUP_MAX_TOTAL_MB = backupLimit('BACKUP_MAX_TOTAL_MB');
// Email every admin about each backup, saved or failed (manual or scheduled). Yes unless set to no.
const BACKUP_EMAIL_ADMINS = (() => {
  const raw = String(process.env.BACKUP_EMAIL_ADMINS || '')
    .trim()
    .toLowerCase();
  if (!raw || ['yes', 'true', '1', 'on'].includes(raw)) return true;
  if (['no', 'false', '0', 'off'].includes(raw)) return false;
  console.error(`BACKUP_EMAIL_ADMINS must be yes or no (it's "${process.env.BACKUP_EMAIL_ADMINS}").`);
  process.exit(1);
})();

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
  ADMIN_GROUP,
  ADMIN_EMAILS,
  ALLOWED_EMAILS,
  OPEN_PROVIDER,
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
