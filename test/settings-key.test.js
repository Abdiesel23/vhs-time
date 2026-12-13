// The key that encrypts passwords saved in Settings: made only when there's none and never replaced; a damaged or
// unreadable one stops the app with a message (it isn't quietly used, or swapped for a new one); and saved passwords
// the key can't unlock are listed, instead of silently reading as empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { call, addUser } = require('./helpers/harness'); // sets SETTINGS_KEY to nothing; loads the app for the status test
const { createSettings, SettingsKeyError } = require('../src/settings');

delete process.env.SETTINGS_KEY;
const freshDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  return db;
};
const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-key-'));
const keyFile = (dir) => path.join(dir, '.settings.key');

test('the key file is made when there is none, owner-only, and used again next time', () => {
  const dir = freshDir();
  const db = freshDb();
  createSettings(db, { dataDir: dir }).setSecret('mail.pass', 'hunter2');
  const text = fs.readFileSync(keyFile(dir), 'utf8');
  assert.match(text, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(keyFile(dir)).mode & 0o777, 0o600);
  assert.equal(createSettings(db, { dataDir: dir }).getSecret('mail.pass'), 'hunter2', 'the same key next start');
  assert.equal(fs.readFileSync(keyFile(dir), 'utf8'), text, 'not replaced');
});

for (const [what, body, why] of [
  ['empty', '', /damaged \(empty\)/],
  ['cut short', 'ab12cd', /damaged \(not a whole key\)/],
  ['not a key at all', 'hello world'.repeat(6), /damaged \(not a whole key\)/],
]) {
  test(`a key file that is ${what} stops the app with a message, and is left as it is`, () => {
    const dir = freshDir();
    fs.writeFileSync(keyFile(dir), body);
    assert.throws(
      () => createSettings(freshDb(), { dataDir: dir }),
      (e) =>
        e instanceof SettingsKeyError &&
        why.test(e.message) &&
        /Put back \.settings\.key from a backup/.test(e.message),
    );
    assert.equal(fs.readFileSync(keyFile(dir), 'utf8'), body, 'untouched');
  });
}

test("a key file that can't be read stops the app, and is never replaced with a new key", () => {
  const dir = freshDir();
  fs.mkdirSync(keyFile(dir)); // a folder where the file should be: reading it fails (as it would without permission)
  assert.throws(
    () => createSettings(freshDb(), { dataDir: dir }),
    (e) => e instanceof SettingsKeyError && /Can't read the settings key.*EISDIR.*It wasn't replaced/.test(e.message),
  );
  assert.ok(fs.statSync(keyFile(dir)).isDirectory(), 'nothing written in its place');
});

test('with SETTINGS_KEY, no key file is made', () => {
  const dir = freshDir();
  process.env.SETTINGS_KEY = 'a long random string for this test';
  try {
    const s = createSettings(freshDb(), { dataDir: dir });
    s.setSecret('radarr.key', 'abc');
    assert.equal(s.getSecret('radarr.key'), 'abc');
    assert.equal(fs.existsSync(keyFile(dir)), false);
  } finally {
    delete process.env.SETTINGS_KEY;
  }
});

test("saved passwords the key can't unlock are listed, by name", () => {
  const db = freshDb();
  const before = createSettings(db, { key: crypto.randomBytes(32) });
  before.setSecret('mail.pass', 'hunter2');
  before.setSecret('discord.webhook', 'https://discord.com/api/webhooks/1/x');
  before.set('club.name', 'not a secret');
  assert.deepEqual(before.lockedSecrets(), []);
  const after = createSettings(db, { key: crypto.randomBytes(32) }); // the key changed
  assert.equal(after.getSecret('mail.pass'), '', 'as before, it reads as empty...');
  assert.deepEqual(after.lockedSecrets().sort(), ['Discord webhook', 'email password'], '...but now says so');
});

test('the Settings status card is told (nothing locked here)', async () => {
  const st = (await call(addUser('Ann', { admin: true }), 'GET', '/api/admin/status')).body;
  assert.deepEqual(st.lockedSecrets, []);
  assert.match(st.lockedSecretsAdvice, /Put back the old \.settings\.key or SETTINGS_KEY/);
});
