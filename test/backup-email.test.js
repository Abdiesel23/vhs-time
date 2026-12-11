// Every admin gets an email about each backup attempt: saved (with its name and size) or failed (with the reason),
// from the button or the schedule. Members don't. BACKUP_EMAIL_ADMINS=no turns it off (backup-email-off.test.js).
process.env.SMTP_HOST = 'smtp.example.com';
process.env.SMTP_USER = 'club@example.com';
process.env.SMTP_PASSWORD = 'app password';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { spawnSync } = require('child_process');
const { call, addUser, db, sent, tmp, ROOT, tick } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
addUser('Cy', { admin: true });
addUser('Bo'); // a member, who isn't emailed
db.prepare("UPDATE users SET contact_email = lower(username) || '@example.com', notify_email = 1").run();
const BACKUPS = path.join(tmp, 'data', 'backups');
const backupMail = () => sent.filter((m) => /backup/i.test(String(m.subject)));
const textOf = (m) => String(m.text);

test('a backup from Settings: every admin is told it was saved, members are not', async () => {
  sent.length = 0;
  const r = await call(ann, 'POST', '/api/admin/backups');
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 50));
  const mail = backupMail();
  assert.deepEqual(mail.map((m) => m.to).sort(), ['ann@example.com', 'cy@example.com']);
  const m = mail[0];
  assert.match(m.subject, /backup saved$/);
  assert.match(textOf(m), new RegExp(`Backup: ${r.body.backup.name} \\(\\d+(\\.\\d)? (KB|MB)\\)`));
  assert.match(textOf(m), /Started by: Ann, from Settings/);
  assert.match(textOf(m), /Backups on the server now: 1, /);
  assert.match(textOf(m), /BACKUP_EMAIL_ADMINS in the server's \.env file/, 'says how to turn these off');
  assert.ok(
    !/Choose which admin emails you get in Settings/.test(textOf(m)),
    "not the usual footer: Settings can't turn these off",
  );
});

test('a failed backup: every admin is told it failed, and why', async () => {
  sent.length = 0;
  const moved = `${BACKUPS}-moved`;
  fs.renameSync(BACKUPS, moved);
  fs.writeFileSync(BACKUPS, 'not a folder');
  try {
    assert.equal((await call(ann, 'POST', '/api/admin/backups')).status, 500);
  } finally {
    fs.rmSync(BACKUPS);
    fs.renameSync(moved, BACKUPS);
  }
  await new Promise((res) => setTimeout(res, 50));
  const mail = backupMail();
  assert.equal(mail.length, 2);
  assert.match(mail[0].subject, /backup FAILED$/);
  assert.match(textOf(mail[0]), /Nothing was saved\./);
  assert.match(textOf(mail[0]), /Why: BACKUP_PATH points at a file, not a folder\./);
  assert.match(textOf(mail[0]), /Started by: Ann, from Settings/);
});

test('a scheduled backup is reported too', async () => {
  sent.length = 0;
  let mailed = [];
  for (let i = 0; i < 3 && !mailed.length; i++) {
    const d = new Date();
    await call(ann, 'POST', '/api/admin/backups/schedule', {
      schedule: `${d.getUTCMinutes()} ${d.getUTCHours()} * * *`,
    });
    await tick(20_000);
    await new Promise((res) => setTimeout(res, 50));
    mailed = backupMail();
  }
  assert.equal(mailed.length, 2);
  assert.match(textOf(mailed[0]), /Started by: the backup schedule/);
});

test('removed to stay within the limits: said in the email', async () => {
  // a tiny size limit, through a second copy of the server's backup service with the same email hook
  const { createBackups } = require(path.join(ROOT, 'src', 'backup.js'));
  const told = [];
  const b = createBackups({
    db,
    dataDir: path.join(tmp, 'data'),
    backupDir: fs.mkdtempSync(path.join(tmp, 'lim-')),
    maxBytes: 1,
    onResult: (r) => told.push(r),
  });
  b.make('Ann');
  b.make('Ann');
  assert.equal(told.length, 2);
  assert.equal(told[1].ok, true);
  assert.equal(told[1].by, 'Ann');
  assert.equal(told[1].removed.length, 1);
  assert.equal(told[1].tooBig, true);
});

test('reading the setting: yes unless it says no; anything else stops the start', () => {
  const base = {
    PATH: process.env.PATH,
    PUBLIC_URL: 'https://m.example.com',
    OIDC_ISSUER: 'https://auth.example.com/',
    OIDC_CLIENT_ID: 'x',
    OIDC_CLIENT_SECRET: 'y',
    OIDC_ADMIN_GROUP: 'a',
  };
  const read = (v) => {
    const env = { ...base, ...(v === undefined ? {} : { BACKUP_EMAIL_ADMINS: v }) };
    const r = spawnSync(
      process.execPath,
      ['-e', `console.log(require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}).BACKUP_EMAIL_ADMINS)`],
      { env, encoding: 'utf8' },
    );
    return r.status === 0 ? r.stdout.trim() : r.stderr;
  };
  for (const v of [undefined, '', 'yes', 'YES', 'true', '1', 'on']) assert.equal(read(v), 'true', String(v));
  for (const v of ['no', 'No', 'false', '0', 'off']) assert.equal(read(v), 'false', v);
  assert.match(read('sometimes'), /BACKUP_EMAIL_ADMINS must be yes or no \(it's "sometimes"\)/);
});
