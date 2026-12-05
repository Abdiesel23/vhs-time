'use strict';
// Small key/value store for admin-editable settings. Secrets (the SMTP password) are encrypted at rest
// with AES-256-GCM. The key comes from SETTINGS_KEY if set, otherwise a random key file kept in the data folder.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function loadKey(dataDir, envKey) {
  if (envKey) return crypto.createHash('sha256').update(String(envKey)).digest();
  const file = path.join(dataDir, '.settings.key');
  try {
    return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  } catch {
    /* create below */
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 });
  return key;
}

function createSettings(db, { dataDir, key } = {}) {
  const k = key || loadKey(dataDir, process.env.SETTINGS_KEY);
  const getRaw = db.prepare('SELECT value FROM settings WHERE key = ?');
  const putRaw = db.prepare(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );

  const get = (name, fallback = null) => {
    const r = getRaw.get(name);
    if (!r) return fallback;
    try {
      return JSON.parse(r.value);
    } catch {
      return fallback;
    }
  };
  const set = (name, value) => {
    putRaw.run(name, JSON.stringify(value));
  };

  function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
  }
  function decrypt(blob) {
    const [v, iv, tag, ct] = String(blob || '').split(':');
    if (v !== 'v1' || !iv || !tag || !ct) return '';
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
    } catch {
      return '';
    } // wrong key or tampered
  }
  const setSecret = (name, plain) => set(name, plain ? encrypt(plain) : '');
  const getSecret = (name) => decrypt(get(name, ''));
  const hasSecret = (name) => Boolean(getSecret(name));

  return { get, set, setSecret, getSecret, hasSecret };
}

module.exports = { createSettings };
