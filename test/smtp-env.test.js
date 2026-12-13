// Mail settings from .env (or the Unraid template):
//  - the password keeps its spaces, unless it's one of Google's grouped app passwords (the same rule as Settings)
//  - settings that can't be understood don't stop the app: email stays off, and the log and Settings say what's wrong
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mailFromEnv, createNotifier } = require('../src/notify');

const BASE = { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'club@example.com' };
const noSettings = { get: (_k, d) => d, getSecret: () => '', hasSecret: () => false, set() {}, setSecret() {} };

test('passwords: Google app passwords lose their spaces, any other password keeps them', () => {
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD: 'abcd efgh ijkl mnop' }).pass, 'abcdefghijklmnop');
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD: 'correct horse battery' }).pass, 'correct horse battery');
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD: ' leading and trailing ' }).pass, ' leading and trailing ');
});

test('a password file keeps spaces too, losing only its final line break', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-smtp-')), 'pass');
  fs.writeFileSync(f, 'my mail pass\n');
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD_FILE: f }).pass, 'my mail pass');
  fs.rmSync(path.dirname(f), { recursive: true });
});

test('good settings: no problems, ports and yes/no read as before', () => {
  const m = mailFromEnv({ ...BASE, SMTP_PASSWORD: 'p', SMTP_PORT: '465' });
  assert.deepEqual(m.problems, []);
  assert.equal(m.config.secure, true, '465 means SSL/TLS when SMTP_SECURE is left out');
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD: 'p', SMTP_SECURE: 'No' }).config.secure, false);
  assert.equal(mailFromEnv({ ...BASE, SMTP_PASSWORD: 'p' }).config.port, 587);
});

test("settings that can't be understood are each named, and the app doesn't guess", () => {
  const m = mailFromEnv({
    ...BASE,
    SMTP_PORT: '58 7',
    SMTP_SECURE: 'ture',
    SMTP_PASSWORD_FILE: '/nowhere/smtp-pass',
  });
  assert.equal(m.problems.length, 3);
  assert.match(m.problems[0], /^SMTP_PASSWORD_FILE \(\/nowhere\/smtp-pass\) can't be read: the file is not there\.$/);
  assert.match(m.problems[1], /^SMTP_PORT is "58 7": it must be a number from 1 to 65535/);
  assert.match(m.problems[2], /^SMTP_SECURE is "ture": use yes or no/);
});

test('with a problem the app still starts: email is off, the log says why, and sending explains it', async () => {
  const errors = [];
  const n = createNotifier({
    settings: noSettings,
    env: { ...BASE, SMTP_PASSWORD: 'p', SMTP_PORT: 'smtp' },
    log: { warn() {}, log() {}, error: (m) => errors.push(m) },
    makeTransport: () => ({ sendMail: async () => assert.fail('nothing is sent') }),
  });
  assert.equal(n.emailReady(), false);
  assert.equal(n.envProblems().length, 1);
  assert.match(errors.join('\n'), /Email is off: an SMTP setting needs fixing in \.env[\s\S]*SMTP_PORT is "smtp"/);
  await assert.rejects(
    n.sendEmail('a@example.com', { subject: 'Hi', text: 'Hi' }),
    /Email is off until the SMTP settings in \.env are fixed: SMTP_PORT is "smtp"/,
  );
});
