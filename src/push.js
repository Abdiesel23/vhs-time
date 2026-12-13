'use strict';
// Web Push (phone and browser notifications), built on Node's own crypto: no outside service or account.
//
// How it works: on first start the app makes a key pair (VAPID) and keeps it in the data folder. When a member
// turns notifications on, their browser hands us an address at its push service (Google, Apple, Mozilla or
// Microsoft) plus two keys. To notify them we encrypt the message for that browser (RFC 8291, aes128gcm), sign a
// short token with our key (RFC 8292), and POST it to that address. The push service can't read the message.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');

// Only the browser vendors' push services: the server never POSTs to an address a member could choose freely.
const PUSH_HOSTS = [
  /(^|\.)googleapis\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
];
function pushHostOk(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** Whether a saved key file holds a usable private key. */
function usable(k) {
  try {
    if (!k || !k.jwk || !k.jwk.d || !k.jwk.x || !k.jwk.y) return false;
    crypto.createPrivateKey({ key: k.jwk, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/**
 * The app's notification key (VAPID), from the data folder. A new one is only ever made when the file isn't there
 * (first start): every phone and browser signs up with this key, so a new one cuts them all off until they sign up
 * again (pages do that on their own, see public/js/notifications.js). A damaged file is set aside and replaced; one
 * that can't be read is left alone and notifications stay off (null) until that's fixed.
 */
function loadKeys(dataDir, log = console) {
  const file = path.join(dataDir, '.vapid.json');
  const make = () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const k = { jwk: privateKey.export({ format: 'jwk' }), created: new Date().toISOString() };
    try {
      fs.writeFileSync(file, JSON.stringify(k), { mode: 0o600, flag: 'wx' }); // wx: never over an existing file
      return k;
    } catch (e) {
      if (e.code === 'EEXIST') return loadKeys(dataDir, log); // made at the same moment by something else
      log.error(
        `Phone notifications are off: can't create ${file} (${e.code}). Check that the data folder is writable.`,
      );
      return null;
    }
  };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return make(); // first start
    log.error(
      `Phone notifications are off: can't read the notification key, ${file} (${e.code}). Check that the app's user (PUID) owns it. It wasn't replaced: a new key would cut off every phone and browser that turned notifications on.`,
    );
    return null;
  }
  let k = null;
  try {
    k = JSON.parse(text);
  } catch {
    /* damaged */
  }
  if (usable(k)) return k;
  const aside = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.renameSync(file, aside);
  } catch (e) {
    log.error(
      `Phone notifications are off: the notification key, ${file}, is damaged and can't be moved aside (${e.code}).`,
    );
    return null;
  }
  log.warn(
    `The notification key, ${file}, was damaged, so a new one was made (the old file is kept as ${path.basename(aside)}). Phones and browsers sign up again by themselves the next time members open the club; until then they get no notifications.`,
  );
  return make();
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/**
 * Encrypt a message for one browser (RFC 8291 + RFC 8188, a single aes128gcm record).
 * `test` lets the tests fix the server key and salt; normal sends make fresh ones every time.
 */
function encrypt(payload, p256dh, authSecret, test = {}) {
  const uaPublic = unb64u(p256dh);
  const auth = unb64u(authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('Bad browser key');
  if (auth.length < 16) throw new Error('Bad browser auth secret');
  const ecdh = crypto.createECDH('prime256v1');
  if (test.asPrivate) ecdh.setPrivateKey(unb64u(test.asPrivate));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = test.salt ? unb64u(test.salt) : crypto.randomBytes(16);

  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(
    0,
    16,
  );
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

/** The signed token that proves the message comes from this app (RFC 8292, ES256). */
function vapidHeader(keys, endpoint, subject, nowSec = Math.floor(Date.now() / 1000)) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKey(keys)}`;
}

const publicKey = (keys) => b64u(Buffer.concat([Buffer.from([4]), unb64u(keys.jwk.x), unb64u(keys.jwk.y)]));

function createPush({ db, dataDir, subject, log = console, fetchFn = (...a) => fetch(...a) }) {
  const keys = loadKeys(dataDir, log); // null: notifications are off (the log said why)
  const OFF = 'Phone notifications are off on the server. An admin can find out why in the container log.';
  // Apple wants a mailto: or https: contact; a plain http or localhost address is refused, so fall back to a mailto.
  const sub = /^https:\/\/[^/]*\.[^/]+/i.test(subject || '') ? subject : 'mailto:admin@example.com';
  let lastResult = null;

  const MAX_PER_MEMBER = 10;
  function save(userId, s, device = '') {
    if (!keys) throw Object.assign(new Error(OFF), { status: 503 });
    const endpoint = String((s && s.endpoint) || '');
    const p256dh = String((s && s.keys && s.keys.p256dh) || '');
    const auth = String((s && s.keys && s.keys.auth) || '');
    if (endpoint.length > 1000 || !pushHostOk(endpoint))
      throw Object.assign(new Error("This browser's notification service isn't supported"), { status: 400 });
    if (unb64u(p256dh).length !== 65 || unb64u(auth).length < 16 || p256dh.length > 200 || auth.length > 100)
      throw Object.assign(new Error('Bad notification keys'), { status: 400 });
    const at = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO push_subs (endpoint, user_id, p256dh, auth, device, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device`,
      ).run(endpoint, userId, p256dh, auth, String(device).slice(0, 80), at);
      // keep the newest few per member (old phones and browsers)
      db.prepare(
        `DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id = ? ORDER BY created_at DESC LIMIT ${MAX_PER_MEMBER})`,
      ).run(userId, userId);
    })();
  }
  const remove = (userId, endpoint) =>
    db.prepare('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').run(userId, String(endpoint || '')).changes;
  const count = (userId) => db.prepare('SELECT COUNT(*) n FROM push_subs WHERE user_id = ?').get(userId).n;

  async function sendOne(row, msg) {
    const body = encrypt(JSON.stringify(msg), row.p256dh, row.auth);
    const res = await fetchFn(row.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidHeader(keys, row.endpoint, sub),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(msg.ttl || 24 * 3600),
        Urgency: msg.urgency || 'normal',
        ...(msg.tag
          ? {
              Topic: String(msg.tag)
                .replace(/[^A-Za-z0-9_-]/g, '')
                .slice(0, 32),
            }
          : {}),
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404 || res.status === 410) {
      // the browser unsubscribed or the app was removed
      db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(row.endpoint);
      return 'gone';
    }
    if (!res.ok) throw new Error(`push service said ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`);
    db.prepare('UPDATE push_subs SET last_ok_at = ? WHERE endpoint = ?').run(new Date().toISOString(), row.endpoint);
    return 'sent';
  }

  /** Notify these members on every device they turned notifications on. Never throws; returns counts. */
  async function send(userIds, msg) {
    const ids = [...new Set((userIds || []).map(Number).filter(Boolean))];
    if (!ids.length || !keys) return { sent: 0, failed: 0, gone: 0 };
    const rows = db
      .prepare(
        `SELECT p.*, u.username FROM push_subs p JOIN users u ON u.id = p.user_id WHERE p.user_id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids);
    const out = { sent: 0, failed: 0, gone: 0 };
    const payload = {
      title: String(msg.title || '').slice(0, 120),
      body: String(msg.body || '').slice(0, 400),
      url: msg.url || '/',
      tag: msg.tag || undefined,
    };
    await Promise.all(
      rows.map(async (r) => {
        try {
          out[await sendOne(r, { ...payload, ttl: msg.ttl, urgency: msg.urgency })] += 1;
        } catch (e) {
          out.failed += 1;
          log.warn && log.warn(`Notification to ${r.username} failed: ${e.message}`);
        }
      }),
    );
    if (rows.length) lastResult = { at: new Date().toISOString(), ...out };
    return out;
  }

  return {
    publicKey: () => (keys ? publicKey(keys) : null),
    save,
    remove,
    count,
    send,
    last: () => lastResult,
    on: () => !!keys,
  };
}

module.exports = { createPush, encrypt, vapidHeader, pushHostOk, publicKey, loadKeys };
