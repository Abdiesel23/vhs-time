// Backup limits from .env: how many to keep (BACKUP_MAX_COUNT) and how much space they may take up (BACKUP_MAX_TOTAL_MB).
// Blank or left out means no limit. Over a limit, the oldest go first, and the backup just made is never deleted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const ROOT = path.resolve(__dirname, '..');
const { createBackups } = require(path.join(ROOT, 'src', 'backup.js'));

// ── reading the settings ──
const BASE = {
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_ISSUER: 'https://auth.example.com/application/o/vhs-time/',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'admins',
};
function start(env) {
  const r = spawnSync(
    process.execPath,
    [
      '-e',
      `const c = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}); console.log(JSON.stringify([c.BACKUP_MAX_COUNT, c.BACKUP_MAX_TOTAL_MB]))`,
    ],
    { env: { PATH: process.env.PATH, ...BASE, ...env }, encoding: 'utf8' },
  );
  return r.status === 0 ? JSON.parse(r.stdout) : { error: r.stderr };
}

test('left out or blank: no limit', () => {
  assert.deepEqual(start({}), [null, null]);
  assert.deepEqual(start({ BACKUP_MAX_COUNT: '', BACKUP_MAX_TOTAL_MB: '  ' }), [null, null]);
});

test('set: the numbers, and the old KEEP_BACKUPS name still works for the count', () => {
  assert.deepEqual(start({ BACKUP_MAX_COUNT: '20', BACKUP_MAX_TOTAL_MB: '500' }), [20, 500]);
  assert.deepEqual(start({ KEEP_BACKUPS: '5' }), [5, null]);
  assert.deepEqual(start({ KEEP_BACKUPS: '5', BACKUP_MAX_COUNT: '20' }), [20, null], 'the new name wins');
});

test('a typo stops the start with the reason, instead of quietly meaning "no limit"', () => {
  for (const [k, v] of [
    ['BACKUP_MAX_COUNT', 'twenty'],
    ['BACKUP_MAX_COUNT', '0'],
    ['BACKUP_MAX_TOTAL_MB', '500MB'],
    ['BACKUP_MAX_TOTAL_MB', '-5'],
  ]) {
    const r = start({ [k]: v });
    assert.ok(r.error, `${k}=${v} started`);
    assert.match(r.error, new RegExp(`${k} must be a whole number of 1 or more \\(it's "${v}"\\)`));
  }
});

// ── keeping within them ──
function club() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (a); INSERT INTO t VALUES (randomblob(40000))'); // each backup is about 40 KB
  return db;
}
function service(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lim-'));
  let t = new Date(2026, 11, 10, 20, 0, 0).getTime();
  const b = createBackups({
    db: club(),
    dataDir: os.tmpdir(),
    backupDir: dir,
    clock: () => new Date((t += 60_000)),
    ...opts,
  });
  return { b, dir };
}

test('no limit: every backup is kept', () => {
  const { b } = service({});
  for (let i = 0; i < 8; i++) b.make();
  assert.equal(b.list().length, 8);
  assert.deepEqual(b.view().limits, { count: null, totalMB: null });
});

test('a count limit: the oldest go first', () => {
  const { b } = service({ maxCount: 3 });
  const made = [];
  for (let i = 0; i < 5; i++) made.push(b.make().backup.name);
  assert.deepEqual(
    b.list().map((x) => x.name),
    made.slice(2).reverse(),
  );
});

test('a size limit: the oldest go first until all of them fit', () => {
  const probe = service({});
  const one = probe.b.make().backup.bytes;
  const { b } = service({ maxBytes: Math.floor(one * 2.5) });
  const made = [];
  let last;
  for (let i = 0; i < 5; i++) {
    last = b.make();
    made.push(last.backup.name);
  }
  assert.deepEqual(
    b.list().map((x) => x.name),
    made.slice(3).reverse(),
    'two fit in two and a half',
  );
  assert.equal(last.tooBig, false);
  assert.ok(b.view().used <= one * 2.5);
  assert.equal(last.removed.length, 1, 'each new backup pushed out one old one');
});

test('both limits at once: whichever is stricter', () => {
  const probe = service({});
  const one = probe.b.make().backup.bytes;
  const { b } = service({ maxCount: 4, maxBytes: one * 10 });
  for (let i = 0; i < 6; i++) b.make();
  assert.equal(b.list().length, 4, 'the count is stricter here');
  const tight = service({ maxCount: 4, maxBytes: Math.floor(one * 1.5) });
  for (let i = 0; i < 6; i++) tight.b.make();
  assert.equal(tight.b.list().length, 1, 'the size is stricter here');
});

test('a backup bigger than the size limit on its own is kept, and says so', () => {
  const { b } = service({ maxBytes: 1024 });
  b.make();
  const r = b.make();
  assert.equal(r.tooBig, true);
  assert.deepEqual(
    b.list().map((x) => x.name),
    [r.backup.name],
    'the new one stays; the older one went',
  );
});

test("other things in the backups folder don't count and are never deleted", () => {
  const { b, dir } = service({ maxCount: 1, maxBytes: 1024 * 1024 });
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x'.repeat(5000));
  fs.mkdirSync(path.join(dir, 'vhs-time-old-by-hand'));
  for (let i = 0; i < 3; i++) b.make();
  assert.ok(fs.existsSync(path.join(dir, 'notes.txt')));
  assert.ok(fs.existsSync(path.join(dir, 'vhs-time-old-by-hand')));
  assert.equal(b.list().length, 1);
});

test('Settings shows the limits and the space used', () => {
  const { b } = service({ maxCount: 20, maxBytes: 500 * 1024 * 1024 });
  b.make();
  b.make();
  const v = b.view();
  assert.deepEqual(v.limits, { count: 20, totalMB: 500 });
  assert.equal(v.used, v.list[0].bytes + v.list[1].bytes);
});
