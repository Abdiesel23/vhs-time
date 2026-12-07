'use strict';
// Helpers for requests and responses: errors, rate limits, cookies, and the visitor's address.
const crypto = require('crypto');
const net = require('net');
const { PUBLIC_URL, REAL_IP_HEADER, TRUST_PROXY } = require('./config');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
// Express 5's res.status() throws unless it gets a whole number from 100 to 999, so anything else becomes a 500
const httpStatus = (s) => (Number.isInteger(s) && s >= 100 && s <= 999 ? s : 500);
const err = (res, status, msg) => res.status(httpStatus(status)).json({ error: msg });
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); // async route wrapper
const now = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* a malformed cookie is skipped */
    }
  }
  return out;
}
// simple in-memory rate limiter
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = (req.user ? `u${req.user.id}` : clientIp(req)) + '|' + req.path; // per member once signed in, so a shared Wi-Fi isn't one bucket
    const t = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < t) {
      h = { count: 0, reset: t + windowMs };
      hits.set(key, h);
    }
    if (++h.count > max) return err(res, 429, 'Too many attempts. Try again in a few minutes');
    next();
  };
}
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of hits) if (v.reset < t) hits.delete(k);
}, 60_000).unref();
function clientIp(req) {
  if (TRUST_PROXY && REAL_IP_HEADER) {
    const v = String(req.get(REAL_IP_HEADER) || '')
      .split(',')[0]
      .trim();
    if (net.isIP(v)) return v.replace(/^::ffff:/, '');
  }
  return String(req.ip || '').replace(/^::ffff:/, '');
}
// Telling visitors apart without keeping their address: a keyed hash whose key exists only while the app runs, so
// a tag can't be turned back into an address, and nothing that holds one outlives a restart.
const TAG_KEY = crypto.randomBytes(32);
/** A short tag standing for the visitor's address (same address, same tag, until the app restarts). */
const addressTag = (req) => crypto.createHmac('sha256', TAG_KEY).update(clientIp(req)).digest('hex').slice(0, 16);

// Cloudflare's own addresses (cloudflare.com/ips): seeing one of these means the app is told about Cloudflare, not the visitor
const CF_V4 = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];
const v4num = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
const cloudflareIp = (ip) =>
  net.isIPv4(ip)
    ? CF_V4.some((c) => {
        const [base, bits] = c.split('/');
        const size = 2 ** (32 - Number(bits));
        return Math.floor(v4num(ip) / size) === Math.floor(v4num(base) / size);
      })
    : /^(2400:cb00|2606:4700|2803:f800|2405:b500|2405:8100|2c0f:f248|2a06:98c[0-7]):/i.test(ip);
const privateIp = (ip) =>
  /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) ||
  /^(::1$|f[cd]|fe80:)/i.test(ip);
/**
 * Requests that change something must come from the club's own pages. Browsers always say which site a request came
 * from (the Origin header), so a page on another site, even a subdomain of yours, can't make a signed-in member's
 * browser vote, change settings or anything else behind their back. (Requests with no Origin aren't from another
 * site's page: browsers send it for every cross-site request.) The same goes for live connections.
 */
const PUBLIC_ORIGIN = (() => {
  try {
    return new URL(PUBLIC_URL).origin;
  } catch {
    return '';
  }
})();
function fromOurSite(origin, host) {
  if (!origin) return true;
  if (origin === 'null') return false;
  try {
    const o = new URL(origin);
    return o.origin === PUBLIC_ORIGIN || (!!host && o.host === host);
  } catch {
    return false;
  }
}

module.exports = {
  HttpError,
  err,
  ah,
  now,
  sha,
  parseCookies,
  rateLimit,
  clientIp,
  addressTag,
  cloudflareIp,
  privateIp,
  fromOurSite,
  httpStatus,
};
