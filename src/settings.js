'use strict';
// Small key/value store for admin-editable settings. Secrets (the SMTP password) are encrypted at rest
// with AES-256-GCM. The key comes from SETTINGS_KEY if set, otherwise a random key file kept in the data folder.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** A problem with the key file that stops the app at start, with a message saying what to do. */
class SettingsKeyError extends Error {}

// What each saved secret is, in words, for messages.
const SECRET_NAMES = {
  'mail.pass': 'email password',
  'discord.webhook': 'Discord webhook',
  'radarr.key': 'Radarr API key',
  'movies.tmdbKey': 'TMDB key',
  'movies.omdbKey': 'OMDb key',
  'subs.key': 'subtitles API key',
  'subs.pass': 'subtitles password',
};

// The key file is made only when there is none, and never replaced: a new key would lock every saved password away for
// good. One that can't be read, or isn't a whole key (empty, cut short), stops the app with a message instead.
function loadKey(dataDir, envKey) {
  if (envKey) return crypto.createHash('sha256').update(String(envKey)).digest();
  const file = path.join(dataDir, '.settings.key');
  const fix = `Put back .settings.key from a backup (the backup's README says how), or, if there's none, delete ${file} and enter the passwords saved in Settings again.`;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT')
      throw new SettingsKeyError(
        `Can't read the settings key, ${file} (${e.code}). Check that the app's user (PUID) owns it. It wasn't replaced: a new key would lock the saved passwords away for good.`,
      );
    const key = crypto.randomBytes(32);
    try {
      fs.writeFileSync(file, key.toString('hex'), { mode: 0o600, flag: 'wx' }); // wx: never over an existing file
      return key;
    } catch (w) {
      if (w.code === 'EEXIST') return loadKey(dataDir, envKey); // made at the same moment by something else
      throw new SettingsKeyError(
        `Can't create the settings key, ${file} (${w.code}). Check that the data folder is writable.`,
      );
    }
  }
  const hex = text.trim();
  if (!/^[0-9a-f]{64}$/i.test(hex))
    throw new SettingsKeyError(
      `The settings key, ${file}, is damaged (${hex ? 'not a whole key' : 'empty'}), so the passwords saved in Settings can't be unlocked. ${fix}`,
    );
  return Buffer.from(hex, 'hex');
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

  /**
   * Saved secrets that can't be unlocked with this key (it changed: a database restored without its .settings.key, a
   * new or different SETTINGS_KEY, a deleted key file). They'd otherwise just read as empty, with no word why.
   */
  function lockedSecrets() {
    const out = [];
    for (const r of db.prepare('SELECT key, value FROM settings').all()) {
      let v;
      try {
        v = JSON.parse(r.value);
      } catch {
        continue;
      }
      if (typeof v === 'string' && v.startsWith('v1:') && !decrypt(v)) out.push(SECRET_NAMES[r.key] || r.key);
    }
    return out;
  }

  return { get, set, setSecret, getSecret, hasSecret, lockedSecrets };
}

/** What to do about locked secrets, for the log and the Settings status card. */
const lockedSecretsAdvice =
  'The key that encrypts them changed: a database restored without its .settings.key, a new or different SETTINGS_KEY, or a deleted key file. Put back the old .settings.key or SETTINGS_KEY, or enter them again in Settings (or in .env).';

module.exports = { createSettings, SettingsKeyError, lockedSecretsAdvice };
