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
  ['OIDC_ADMIN_GROUP', ADMIN_GROUP],
]
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length) {
  console.error(
    `Sign-in goes through ${PROVIDER_NAME}, so these settings are required in your .env file: ${missing.join(', ')}. See the README.`,
  );
  process.exit(1);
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
};
