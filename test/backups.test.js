// Settings > Backups: a copy of what a fresh install needs, saved in the backups folder on the server. Nothing is
// downloaded, media and converted copies stay out, only the newest few are kept, and a cut-off backup never looks
// finished.
process.env.BACKUP_MAX_COUNT = '3';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { call, addUser, db, tmp, ROOT } = require('./helpers/harness');
const { createBackups, explain } = require(path.join(ROOT, 'src', 'backup.js'));
const { spawnSync } = require('child_process');

const DATA = path.join(tmp, 'data');
const BACKUPS = path.join(DATA, 'backups'); // the default: a backups folder in the data folder
const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const folders = () =>
  fs.existsSync(BACKUPS)
    ? fs
        .readdirSync(BACKUPS)
        .filter((n) => n.startsWith('vhs-time-'))
        .sort()
    : [];

test('only admins can save a backup, and nothing can be downloaded', async () => {
  assert.equal((await call(bo, 'POST', '/api/admin/backups')).status, 403);
  assert.equal((await call(ann, 'GET', '/api/admin/backup')).status, 404, 'the old download is gone');
  assert.equal((await call(ann, 'GET', '/api/admin/backups')).status, 404, 'no way to fetch a backup');
  assert.deepEqual(folders(), []);
});

test('a backup holds the database, its keys and the restore steps, and nothing else', async () => {
  // things that must stay out: movies, converted copies, the poster cache
  fs.mkdirSync(path.join(DATA, 'converted'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'converted', '1-1.mp4'), 'video');
  fs.mkdirSync(path.join(DATA, 'posters'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'posters', 'p.jpg'), 'img');
  fs.writeFileSync(path.join(DATA, '.vapid.json'), '{"publicKey":"x","privateKey":"y"}');
  for (const f of ['.vapid.json', '.settings.key']) fs.chmodSync(path.join(DATA, f), 0o664); // looser than they should be

  const r = await call(ann, 'POST', '/api/admin/backups');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [name] = folders();
  assert.match(name, /^vhs-time-\d{4}-\d\d-\d\d-\d{6}$/);
  const dir = path.join(BACKUPS, name);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.settings.key', '.vapid.json', 'RESTORE.txt', 'club.db']);
  for (const f of ['club.db', '.settings.key', '.vapid.json', 'RESTORE.txt'])
    assert.equal(fs.statSync(path.join(dir, f)).mode & 0o007, 0, `${f}: no access for others`);
  assert.equal(
    fs.readFileSync(path.join(dir, '.settings.key'), 'utf8'),
    fs.readFileSync(path.join(DATA, '.settings.key'), 'utf8'),
  );

  // a complete database: it opens, and the members are in it
  const copy = new DatabaseSync(path.join(dir, 'club.db'), { readOnly: true });
  assert.deepEqual(
    copy
      .prepare('SELECT username FROM users ORDER BY username')
      .all()
      .map((u) => u.username),
    ['Ann', 'Bo'],
  );
  copy.close();
  assert.match(fs.readFileSync(path.join(dir, 'RESTORE.txt'), 'utf8'), /docker compose down[\s\S]*\.env/);

  // the reply and Settings list it, without the server's folder path
  assert.equal(r.body.backup.name, name);
  const s = (await call(ann, 'GET', '/api/admin/settings')).body.backups;
  assert.deepEqual(s.limits, { count: 3, totalMB: null });
  assert.deepEqual(
    s.list.map((b) => b.name),
    [name],
  );
  assert.ok(!JSON.stringify(s).includes(tmp), "the server's folders aren't shown");
});

test('only the newest backups are kept, and other files in the folder are left alone', async () => {
  fs.writeFileSync(path.join(BACKUPS, 'my-notes.txt'), 'mine');
  fs.mkdirSync(path.join(BACKUPS, 'vhs-time-old-by-hand'));
  for (let i = 0; i < 4; i++) assert.equal((await call(ann, 'POST', '/api/admin/backups')).status, 200);
  const kept = folders().filter((n) => /\d{6}(-\d+)?$/.test(n));
  assert.equal(kept.length, 3);
  assert.ok(fs.existsSync(path.join(BACKUPS, 'my-notes.txt')));
  assert.ok(fs.existsSync(path.join(BACKUPS, 'vhs-time-old-by-hand')));
});

test('a backup that fails, or is cut off by a restart, never looks finished', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  const failing = createBackups({
    db: {
      prepare: () => ({
        all: () => [{ quick_check: 'ok' }], // healthy: it's the copy itself that fails
        run: () => {
          throw new Error('disk full');
        },
      }),
    },
    dataDir: DATA,
    backupDir: dir,
  });
  assert.throws(() => failing.make(), /disk full/);
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing left behind');

  fs.mkdirSync(path.join(dir, '.unfinished-vhs-time-2026-01-01-000000'));
  fs.writeFileSync(path.join(dir, '.unfinished-vhs-time-2026-01-01-000000', 'club.db'), 'half');
  assert.equal(failing.sweepUnfinished(), 1);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('backups refuse to live where the app deletes files on its own', () => {
  const b = (backupDir) =>
    createBackups({ db, dataDir: DATA, backupDir, avoid: [path.join(DATA, 'converted'), path.join(tmp, 'media')] });
  assert.match(b(DATA).problem, /is the data folder/);
  assert.match(b(path.join(DATA, 'converted', 'bk')).problem, /inside a folder the app cleans up/);
  assert.match(b(path.join(tmp, 'media')).problem, /inside a folder the app cleans up/);
  assert.equal(b(BACKUPS).problem, '');
  assert.throws(
    () => b(DATA).make(),
    (e) => e.status === 409,
  );
});

test('newest first, even past ten in one second or across days, and a new one is never the one removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  let now = new Date(Date.UTC(2026, 11, 7, 21, 0, 0)); // named by the club's clock: UTC here (no CLUB_TIMEZONE)
  const b = createBackups({ db, dataDir: DATA, backupDir: dir, maxCount: 3, clock: () => now });
  const made = [];
  for (let i = 0; i < 12; i++) made.push(b.make().backup.name); // all in the same second
  assert.deepEqual(
    b.list().map((x) => x.name),
    ['vhs-time-2026-12-07-210000-12', 'vhs-time-2026-12-07-210000-11', 'vhs-time-2026-12-07-210000-10'],
  );
  now = new Date(Date.UTC(2026, 11, 8, 9, 5, 7)); // next day, no number
  const next = b.make().backup.name;
  assert.equal(next, 'vhs-time-2026-12-08-090507');
  assert.equal(b.list()[0].name, next);
  assert.equal(b.list().length, 3);
});

test('the default backups folder is "backups" in the data folder', () => {
  const { BACKUP_DIR } = require(path.join(ROOT, 'src', 'config.js'));
  assert.equal(BACKUP_DIR, BACKUPS);
  const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /- \$\{BACKUP_PATH:-\$\{DATA_PATH:-\.\/data\}\/backups\}:\/backups/);
});

test('failures are explained in words an admin can act on', () => {
  const e = (code, message = '') => Object.assign(new Error(message), { code });
  assert.match(explain(e('EACCES')), /isn't allowed to write in the backups folder.*BACKUP_PATH/);
  assert.match(explain(e('EPERM')), /isn't allowed to write/);
  assert.match(explain(e('SQLITE_CANTOPEN', 'unable to open database file')), /isn't allowed to write/);
  assert.match(explain(e('ENOSPC')), /enough free space/);
  assert.match(explain(e('SQLITE_FULL', 'database or disk is full')), /enough free space/);
  assert.match(explain(e('EROFS')), /read-only.*:ro/);
  assert.match(explain(e('ENOTDIR')), /points at a file/);
  assert.match(explain(e('EIO', 'i/o error')), /couldn't be saved: i\/o error/);
});

test('a folder the app may not write to: refused with the reason, before and when pressing', () => {
  // A folder that's there but locked, like one Docker made as root. Root can write anywhere, so as root (this
  // workspace) the check runs as another user; as an ordinary user (GitHub's tests) the folder is simply read-only.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locked-'));
  fs.chmodSync(dir, 0o755);
  const locked = path.join(dir, 'b');
  fs.mkdirSync(locked, { mode: 0o755 });
  const asRoot = process.getuid && process.getuid() === 0;
  if (!asRoot) fs.chmodSync(locked, 0o555);
  const [uid, gid] = asRoot ? [65534, 65534] : [process.getuid(), process.getgid()];
  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const { createBackups } = require(${JSON.stringify(path.join(ROOT, 'src', 'backup.js'))});
    const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE t (a)');
    ${asRoot ? 'process.setgid(65534); process.setuid(65534);' : ''}
    const b = createBackups({ db, dataDir: ${JSON.stringify(os.tmpdir())}, backupDir: ${JSON.stringify(locked)} });
    let made = 'saved';
    try { b.make(); } catch (e) { made = e.message; }
    console.log(JSON.stringify({ check: b.check(), made }));`;
  try {
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    const why = new RegExp(`\\(user ${uid}:${gid}\\) isn't allowed to write in the backups folder`);
    assert.match(out.check, why);
    assert.match(out.made, why);
    assert.deepEqual(fs.readdirSync(locked), [], 'nothing was made');
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('when saving fails, the reply says why and Settings shows it', async () => {
  // the backups folder replaced by a file, so nothing can be saved in it
  const moved = `${BACKUPS}-moved`;
  fs.renameSync(BACKUPS, moved);
  fs.writeFileSync(BACKUPS, 'not a folder');
  try {
    const r = await call(ann, 'POST', '/api/admin/backups');
    assert.equal(r.status, 500);
    assert.match(r.body.error, /points at a file, not a folder/);
    const s = (await call(ann, 'GET', '/api/admin/settings')).body.backups;
    assert.match(s.problem, /points at a file, not a folder/, 'Settings warns before anyone presses');
  } finally {
    fs.rmSync(BACKUPS);
    fs.renameSync(moved, BACKUPS);
  }
  const ok = await call(ann, 'POST', '/api/admin/backups');
  assert.equal(ok.status, 200);
  assert.equal((await call(ann, 'GET', '/api/admin/settings')).body.backups.problem, '');
  assert.equal(typeof ok.body.removed, 'number');
});
