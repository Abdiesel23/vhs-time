process.env.AUTO_CLEANUP = 'false';
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
const { call, addUser } = require('./helpers/harness');
(async () => {
  const ann = addUser('Ann', { admin: true });
  const bob = addUser('Bob');
  await call(ann, 'PUT', '/api/admin/settings', { movieInfo: { omdbKey: 'secret-omdb-key' } });
  assert.equal((await call(bob, 'GET', '/api/admin/backup')).status, 403, 'members cannot download backups');
  const r = await call(ann, 'GET', '/api/admin/backup');
  assert.equal(r.status, 200);
  assert.equal(r.headers['Content-Type'], 'application/zip');
  assert.match(r.headers['Content-Disposition'], /vhs-time-backup-\d{4}-\d\d-\d\d\.zip/);
  const out = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bk-'));
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'b.zip'), r.body);
  // unpack with a real unzip tool (python's zipfile) to prove the file is valid
  execFileSync(
    'python3',
    [
      '-c',
      `import zipfile; z = zipfile.ZipFile('${out}/b.zip'); assert z.testzip() is None; z.extractall('${out}/x'); print(sorted(z.namelist()))`,
    ],
    { stdio: 'inherit' },
  );
  const names = fs.readdirSync(path.join(out, 'x')).sort();
  assert.ok(names.includes('club.db') && names.includes('.settings.key') && names.includes('RESTORE.txt'));
  assert.deepEqual(
    fs.readFileSync(path.join(out, 'x', '.settings.key')),
    fs.readFileSync(path.join(process.env.DATA_DIR, '.settings.key')),
    'the key is the real one',
  );
  // the database copy is complete and readable
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(path.join(out, 'x', 'club.db'));
  assert.equal(copy.prepare("SELECT COUNT(*) n FROM users WHERE username IN ('Ann','Bob')").get().n, 2);
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.ok(copy.prepare("SELECT value FROM settings WHERE key = 'movies.omdbKey'").get(), 'saved settings are in it');
  copy.close();
  assert.match(fs.readFileSync(path.join(out, 'x', 'RESTORE.txt'), 'utf8'), /docker compose down/);
  // the Settings page shows when it was made
  const s = (await call(ann, 'GET', '/api/admin/settings')).body;
  assert.equal(s.backup.last.by, 'Ann');
  assert.ok(s.backup.last.bytes > 1000);
  // a restored copy works as the app's database: start a second app on it and see the members and the decrypted key
  const fresh = fs.mkdtempSync(path.join(require('os').tmpdir(), 'restore-'));
  for (const n of ['club.db', '.settings.key']) fs.copyFileSync(path.join(out, 'x', n), path.join(fresh, n));
  const check = execFileSync('node', [
    '-e',
    `
    const { DatabaseSync } = require('node:sqlite');
    const { createSettings } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'settings.js'))});
    const d = new DatabaseSync('${fresh}/club.db');
    const wrap = { prepare: (q) => { const st = d.prepare(q); return { get: (...a) => st.get(...a), run: (...a) => st.run(...a), all: (...a) => st.all(...a) }; }, exec: (q) => d.exec(q) };
    const st = createSettings(wrap, { dataDir: '${fresh}' });
    console.log(st.getSecret('movies.omdbKey'));`,
  ])
    .toString()
    .trim();
  assert.equal(check, 'secret-omdb-key', 'saved API keys decrypt on the restored install');
  // healthz
  assert.equal((await call(null, 'GET', '/healthz')).body, 'ok');
  console.log('backup tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
