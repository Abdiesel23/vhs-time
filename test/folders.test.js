// entry.js's folder fixing (src/folders.js): the secret key files stay readable by the app only, a mapped folder that
// looks shared is left alone (and only counted as far as needed), the app's own folders are always fixed, and links
// are never followed. Owner changes are checked when the tests run as root (as in the container).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fixFolders, countUpTo } = require('../src/folders');

const ROOT_USER = process.getuid && process.getuid() === 0;
const me = { uid: process.getuid(), gid: process.getgid() };
const mode = (p) => fs.lstatSync(p).mode & 0o7777;
const quiet = { warn: () => {} };
function tree() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-folders-'));
  const mk = (rel, m = 0o644, body = 'x') => {
    const p = path.join(base, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    fs.chmodSync(p, m);
    return p;
  };
  return { base, mk };
}

test('the secret key files are kept readable by the app only', () => {
  const { base, mk } = tree();
  const key = mk('data/.settings.key', 0o600);
  const vapid = mk('data/.vapid.json', 0o664); // already loosened by an older version
  const db = mk('data/club.db', 0o644);
  fixFolders({ own: [path.join(base, 'data')], secrets: [key, vapid], ...me, log: quiet });
  assert.equal(mode(key), 0o600, 'not given to the group');
  assert.equal(mode(vapid), 0o600, 'tightened back');
  assert.equal(mode(db), 0o664, 'other files: owner and group can write, as before');
});

test('a mapped folder that looks shared is left as it is, with a warning', () => {
  const { base, mk } = tree();
  for (let i = 0; i < 30; i++) mk(`library/film${i}/film${i}.mkv`, 0o644);
  const warned = [];
  const r = fixFolders({
    shared: [path.join(base, 'library')],
    ...me,
    limit: 20,
    log: { warn: (m) => warned.push(m) },
  });
  assert.deepEqual(r.skipped, [path.join(base, 'library')]);
  assert.equal(mode(path.join(base, 'library/film0/film0.mkv')), 0o644, 'untouched');
  assert.equal(warned.length, 1);
  assert.match(warned[0], /holds more than 20 files and folders, so it looks like a folder shared/);
});

test("a mapped folder that's VHS Time's alone is fixed", () => {
  const { base, mk } = tree();
  const f = mk('media/heat.mkv', 0o644);
  const r = fixFolders({ shared: [path.join(base, 'media')], ...me, limit: 20, log: quiet });
  assert.deepEqual(r.skipped, []);
  assert.equal(mode(f), 0o664);
});

test("the app's own folders are always fixed, however many files they hold", () => {
  const { base, mk } = tree();
  for (let i = 0; i < 30; i++) mk(`data/converted/1/seg${i}.ts`, 0o644);
  // a backups folder inside the data folder counts as the app's own, even when also listed as mapped
  for (let i = 0; i < 30; i++) mk(`data/backups/b${i}.tar`, 0o644);
  const r = fixFolders({
    own: [path.join(base, 'data')],
    shared: [path.join(base, 'data/backups')],
    ...me,
    limit: 20,
    log: quiet,
  });
  assert.deepEqual(r.skipped, []);
  assert.equal(mode(path.join(base, 'data/converted/1/seg29.ts')), 0o664);
  assert.equal(mode(path.join(base, 'data/backups/b29.tar')), 0o664);
});

test('counting a huge folder stops just past the limit', () => {
  const { base, mk } = tree();
  for (let i = 0; i < 50; i++) mk(`big/f${i}`);
  assert.equal(countUpTo(path.join(base, 'big'), 10), 11);
  assert.equal(countUpTo(path.join(base, 'big'), 100), 50);
});

test('links are never followed out of the folders', () => {
  const { base, mk } = tree();
  const outside = mk('elsewhere/private.txt', 0o640);
  const outsideDir = path.join(base, 'elsewhere');
  fs.chmodSync(outsideDir, 0o700);
  fs.mkdirSync(path.join(base, 'media'));
  fs.symlinkSync(outsideDir, path.join(base, 'media', 'dirlink'));
  fs.symlinkSync(outside, path.join(base, 'media', 'filelink'));
  fixFolders({ shared: [path.join(base, 'media')], ...me, log: quiet });
  assert.equal(mode(outsideDir), 0o700, 'the folder a link points to is untouched');
  assert.equal(mode(outside), 0o640, 'the file a link points to is untouched');
});

test('as root: owners become PUID:PGID, but not in a folder left alone', { skip: !ROOT_USER && 'not root' }, () => {
  const { base, mk } = tree();
  const ours = mk('media/heat.mkv');
  for (let i = 0; i < 30; i++) mk(`library/f${i}.mkv`);
  fixFolders({
    shared: [path.join(base, 'media'), path.join(base, 'library')],
    uid: 99,
    gid: 100,
    limit: 20,
    log: quiet,
  });
  assert.equal(fs.statSync(ours).uid, 99);
  assert.equal(fs.statSync(ours).gid, 100);
  assert.equal(fs.statSync(path.join(base, 'library/f0.mkv')).uid, 0, 'untouched');
});

test('PUID=0 warns that the whole app runs as root', { skip: !ROOT_USER && 'not root' }, () => {
  const { spawnSync } = require('child_process');
  // config.js stops the app straight after (no sign-in settings), which is all this needs
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'entry.js')], {
    env: { PATH: process.env.PATH, PUID: '0', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-root-')) },
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.match(r.stderr, /Warning: PUID=0, so the whole app runs as root/);
});
