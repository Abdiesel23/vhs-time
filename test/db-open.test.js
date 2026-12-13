// When the database can't be opened at start, the app stops with a message naming the file, the reason and what to
// do, instead of a stack trace; and it never repairs, deletes or replaces club.db.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { openErrorMessage } = require('../src/db-errors');
const ROOT = path.resolve(__dirname, '..');
const ROOT_USER = process.getuid && process.getuid() === 0;

/** Starts db.js on its own (with the test stand-in for better-sqlite3) with this data folder. */
function openDb(dataDir) {
  return spawnSync(
    process.execPath,
    [
      '-r',
      path.join(__dirname, 'helpers', 'sqlite-standin.js'),
      '-e',
      `require(${JSON.stringify(path.join(ROOT, 'src', 'db.js'))}); console.log('opened')`,
    ],
    { env: { PATH: process.env.PATH, DATA_DIR: dataDir, VHS_SQLITE_STANDIN: '1' }, encoding: 'utf8' },
  );
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-db-'));

test('a working data folder opens (and a new one is set up)', () => {
  const dir = tmp();
  const r = openDb(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /opened/);
  assert.ok(fs.existsSync(path.join(dir, 'club.db')));
  assert.equal(openDb(dir).status, 0, 'and opens again');
});

test('a damaged club.db stops the app with a message, and is left exactly as it was', () => {
  const dir = tmp();
  const file = path.join(dir, 'club.db');
  const junk = 'this is not a database, just some text '.repeat(200);
  fs.writeFileSync(file, junk);
  const r = openDb(dir);
  assert.equal(r.status, 1);
  assert.match(
    r.stderr,
    new RegExp(`Can't open the club's database, ${file.replace(/[.\\/]/g, '\\$&')}: the file is damaged`),
  );
  assert.match(r.stderr, /Restore club\.db from a backup/);
  assert.ok(!/\n\s+at /.test(r.stderr), 'no stack trace');
  assert.equal(fs.readFileSync(file, 'utf8'), junk, 'untouched');
});

test("a data folder that isn't there and can't be made says so", () => {
  const blocker = path.join(tmp(), 'a-file');
  fs.writeFileSync(blocker, 'x');
  const r = openDb(path.join(blocker, 'data')); // a folder can't be made inside a file
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the data folder, .*a-file\/data, isn't there and couldn't be made/);
  assert.match(r.stderr, /Check the Data path on the Unraid template, or DATA_PATH in \.env/);
});

test('a data folder the app may not write to says so', { skip: ROOT_USER && 'root may write anywhere' }, () => {
  const dir = tmp();
  fs.chmodSync(dir, 0o555);
  try {
    const r = openDb(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the app isn't allowed to write there/);
    assert.match(r.stderr, /owns the data folder/);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});

test('each kind of failure from the real database library gets its own advice', () => {
  const at = { file: '/data/club.db', dir: os.tmpdir() };
  const msg = (e) => openErrorMessage(Object.assign(new Error(e.message || 'x'), e), at);
  assert.match(msg({ code: 'SQLITE_FULL', message: 'database or disk is full' }), /the disk is full.*Free up space/);
  assert.match(msg({ code: 'ENOSPC', message: 'no space left on device' }), /the disk is full/);
  assert.match(msg({ code: 'SQLITE_NOTADB', message: 'file is not a database' }), /the file is damaged/);
  assert.match(msg({ code: 'SQLITE_CORRUPT', message: 'database disk image is malformed' }), /the file is damaged/);
  assert.match(
    msg({ code: 'SQLITE_READONLY', message: 'attempt to write a readonly database' }),
    /isn't allowed to write there/,
  );
  assert.match(msg({ code: 'EACCES', message: 'permission denied' }), /isn't allowed to write there/);
  assert.match(
    msg({ code: 'SQLITE_IOERR', message: 'disk I/O error' }),
    /^Can't open the club's database, \/data\/club\.db: disk I\/O error\. Nothing was changed/,
  );
  for (const m of [msg({ code: 'SQLITE_FULL' }), msg({ code: 'SQLITE_IOERR' })]) assert.match(m, /Nothing was changed/);
});
