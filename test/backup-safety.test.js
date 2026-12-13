// Backups: a damaged database is never backed up (and then no older backup is removed), the key files in a backup are
// readable by the app's user only (also after a restart's folder fix), the restore steps fit the Unraid template and
// Compose alike, and backups are named by the club's clock, like the schedule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { db, ROOT } = require('./helpers/harness');
const { createBackups, explain } = require(path.join(ROOT, 'src', 'backup.js'));
const { fixFolders } = require(path.join(ROOT, 'src', 'folders.js'));

const freshDirs = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-safe-'));
  const data = path.join(base, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, '.settings.key'), 'a'.repeat(64), { mode: 0o600 });
  fs.writeFileSync(path.join(data, '.vapid.json'), '{}', { mode: 0o600 });
  return { data, backups: path.join(base, 'backups') };
};
const quiet = { log() {}, error() {} };
const mode = (p) => fs.statSync(p).mode & 0o777;

test('a damaged database is not backed up, no older backup is removed, and admins are told', () => {
  const { data, backups } = freshDirs();
  const results = [];
  let t = Date.UTC(2026, 11, 1, 12);
  const opts = {
    dataDir: data,
    backupDir: backups,
    maxCount: 1,
    clock: () => new Date((t += 60_000)),
    log: quiet,
    onResult: (r) => results.push(r),
  };
  const good = createBackups({ db, ...opts }).make('Ann').backup.name;

  // the same database, but its health check finds damage
  const damaged = {
    prepare: (sql) =>
      /quick_check/.test(sql)
        ? { all: () => [{ quick_check: '*** in database main ***\nPage 7: btree page is damaged' }] }
        : db.prepare(sql),
  };
  const b = createBackups({ db: damaged, ...opts });
  assert.throws(
    () => b.make('the backup schedule'),
    (e) => /The club's database is damaged, so it wasn't backed up, and no older backup was removed/.test(e.message),
  );
  assert.deepEqual(fs.readdirSync(backups), [good], 'the good backup is still there, and nothing was added');
  const last = results.pop();
  assert.equal(last.ok, false);
  assert.match(last.error, /database is damaged/, 'the backup email to admins says so');
});

test("SQLite's own damage errors get the same advice", () => {
  for (const msg of ['database disk image is malformed', 'file is not a database']) {
    assert.match(explain(Object.assign(new Error(msg), { code: 'SQLITE_CORRUPT' })), /database is damaged/);
  }
  assert.match(
    explain(Object.assign(new Error('x'), { code: 'ENOSPC' })),
    /enough free space/,
    'other errors unchanged',
  );
});

test("the key files in a backup are readable by the app's user only, and stay so after a restart", () => {
  const { data, backups } = freshDirs();
  const name = createBackups({ db, dataDir: data, backupDir: backups, log: quiet }).make().backup.name;
  const dir = path.join(backups, name);
  assert.equal(mode(path.join(dir, '.settings.key')), 0o600);
  assert.equal(mode(path.join(dir, '.vapid.json')), 0o600);
  assert.equal(mode(path.join(dir, 'club.db')), 0o640, 'the database copy: user and group, as before');

  // a restart's folder fix: the keys are kept to the app's user, inside backups too
  fs.chmodSync(path.join(dir, '.settings.key'), 0o664); // as an older version left them
  fixFolders({
    own: [path.dirname(data)],
    secretNames: ['.settings.key', '.vapid.json'],
    uid: process.getuid(),
    gid: process.getgid(),
    log: { warn() {} },
  });
  assert.equal(mode(path.join(dir, '.settings.key')), 0o600);
  assert.equal(mode(path.join(dir, '.vapid.json')), 0o600);
  assert.equal(mode(path.join(dir, 'club.db')), 0o660, 'other files: owner and group, as before');
});

test('the restore steps fit the Unraid template and Compose, and say to copy the keys as root', () => {
  const { data, backups } = freshDirs();
  const name = createBackups({ db, dataDir: data, backupDir: backups, log: quiet }).make().backup.name;
  const text = fs.readFileSync(path.join(backups, name, 'RESTORE.txt'), 'utf8');
  assert.match(text, /Unraid template: Docker tab, click the vhs-time icon, Stop\./);
  assert.match(text, /Docker Compose: +docker compose down/);
  assert.match(text, /the Data path on the Unraid template, or DATA_PATH in \.env/);
  assert.match(text, /copy them as root/);
  assert.match(text, /Unraid template: Docker tab, Start\./);
});

test("backups are named by the club's clock, like the schedule", () => {
  const { data, backups } = freshDirs();
  const at = new Date(Date.UTC(2026, 11, 13, 5, 0, 7)); // midnight in New York
  const ny = createBackups({
    db,
    dataDir: data,
    backupDir: backups,
    tz: 'America/New_York',
    clock: () => at,
    log: quiet,
  });
  assert.equal(ny.make().backup.name, 'vhs-time-2026-12-13-000007');
  const utc = createBackups({ db, dataDir: data, backupDir: backups + '-utc', clock: () => at, log: quiet });
  assert.equal(utc.make().backup.name, 'vhs-time-2026-12-13-050007');
});
