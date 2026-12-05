process.env.AUTO_CLEANUP = 'false';
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
const { calls, setMode } = require('./helpers/fake-opensubtitles-auto');
const { autoPick, sourceOf } = require(path.join(__dirname, '..', 'src', 'subtitles.js'));
// the matching rule on its own
assert.equal(sourceOf('Arrival (2016) Bluray-1080p.mkv'), 'Blu-ray');
assert.equal(sourceOf('Arrival.2016.1080p.WEB-DL.DDP5.1'), 'WEB');
assert.equal(sourceOf('Arrival (2016) WEBRip-1080p.mkv'), 'WEB');
assert.equal(sourceOf('Arrival.2016.BDRip.x264'), 'Blu-ray');
assert.equal(sourceOf('Arrival (2016).mkv'), null);
const R = (o) => ({ fileId: 1, release: '', fileName: '', hashMatch: false, foreignOnly: false, machine: false, ...o });
assert.equal(
  autoPick(
    [
      R({ fileId: 1, release: 'Arrival.2016.720p.HDTV' }),
      R({ fileId: 2, release: 'Arrival.2016.1080p.BluRay.x264-SPARKS' }),
    ],
    'Arrival (2016) Bluray-1080p.mkv',
  ).fileId,
  2,
  'same source wins over a higher-ranked different one',
);
assert.equal(
  autoPick([R({ release: 'Arrival.2016.WEBRip' })], 'Arrival (2016) Bluray-1080p.mkv'),
  null,
  'different source: skipped',
);
assert.equal(
  autoPick([R({ fileId: 9, release: 'Arrival.2016.WEBRip', hashMatch: true })], 'Arrival (2016) Bluray-1080p.mkv')
    .fileId,
  9,
  'exact file match always',
);
assert.equal(
  autoPick(
    [R({ release: 'Arrival.2016.BluRay', machine: true }), R({ release: 'Arrival.2016.BluRay', foreignOnly: true })],
    'Arrival (2016) Bluray-1080p.mkv',
  ),
  null,
  'never machine or foreign-only',
);
assert.equal(
  autoPick([R({ release: 'Arrival.2016.BluRay' })], 'Arrival (2016).mkv'),
  null,
  "unknown source: don't guess",
);
assert.equal(autoPick([], 'Arrival (2016) Bluray-1080p.mkv'), null, 'nothing found');

const { call, addUser, db, tmp } = require('./helpers/harness');
const media = path.join(tmp, 'media');
const until = async (fn, ms = 60000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
};
const video = (name) => {
  const f = path.join(media, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=d=4:s=640x360:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=d=4',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    f,
  ]);
  return name;
};
let tmdb = 100;
const movie = (title) =>
  Number(
    db.prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, 2016, 1)').run(tmdb++, title)
      .lastInsertRowid,
  );
const subsOf = (dir) =>
  fs.existsSync(path.join(media, dir))
    ? fs.readdirSync(path.join(media, dir)).filter((f) => /\.(srt|vtt)$/.test(f))
    : [];
const attach = async (ann, id, rel) => {
  const r = await call(ann, 'PUT', `/api/movies/${id}`, { file: rel });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(id).prep_status === 'ready');
  await new Promise((r) => setTimeout(r, 600));
};
(async () => {
  const ann = addUser('Ann', { admin: true });
  // not set up: nothing is fetched
  const m0 = movie('NoKey');
  await attach(ann, m0, video('NoKey (2016)/NoKey (2016) Bluray-1080p.mp4'));
  assert.deepEqual(subsOf('NoKey (2016)'), []);
  assert.ok(!calls.some((c) => c.url.includes('/subtitles')), 'no OpenSubtitles calls without a key');
  await call(ann, 'PUT', '/api/admin/settings', { subtitles: { apiKey: 'KEY123', username: 'annie', password: 'pw' } });
  assert.equal((await call(ann, 'GET', '/api/admin/settings')).body.subtitles.auto, true, 'on by default');

  // a Blu-ray file, no exact match: the Blu-ray subtitle is added
  setMode({ noHash: true });
  const m1 = movie('Arrival');
  await attach(ann, m1, video('Arrival (2016)/Arrival (2016) Bluray-1080p.mp4'));
  await until(() => subsOf('Arrival (2016)').length === 1);
  assert.deepEqual(subsOf('Arrival (2016)'), ['Arrival (2016) Bluray-1080p.en.srt']);
  let r = await call(ann, 'GET', `/api/movies/${m1}/subs`);
  assert.match(r.body.note, /OpenSubtitles \(automatic\): Arrival\.2016\.1080p\.BluRay\.x264-SPARKS/);
  const search = calls.filter((c) => c.url.includes('/subtitles')).pop();
  assert.equal(new URL(search.url).searchParams.get('languages'), 'en');
  assert.match(new URL(search.url).searchParams.get('moviehash'), /^[0-9a-f]{16}$/, 'the file fingerprint is sent');

  // a file whose source can't be told, no exact match: skipped, and the Library says why
  const m2 = movie('Plain');
  calls.length = 0;
  await attach(ann, m2, video('Plain (2016)/Plain (2016).mp4'));
  await until(() => calls.some((c) => c.url.includes('/subtitles')));
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(subsOf('Plain (2016)'), []);
  assert.ok(!calls.some((c) => c.url.includes('/download')), 'nothing downloaded');
  r = await call(ann, 'GET', `/api/movies/${m2}/subs`);
  assert.match(r.body.auto, /No close enough English match/);
  r = await call(ann, 'GET', '/api/movies');
  assert.match(r.body.find((x) => x.id === m2).subs.auto, /No close enough/);

  // OpenSubtitles knows the exact file: that one, even from a different source
  setMode({});
  const m3 = movie('Exact');
  await attach(ann, m3, video('Exact (2016)/Exact (2016) Bluray-1080p.mp4'));
  await until(() => subsOf('Exact (2016)').length === 1);
  assert.match((await call(ann, 'GET', `/api/movies/${m3}/subs`)).body.note, /WEBRip/);

  // no results at all: skipped quietly
  setMode({ results: [] });
  const m4 = movie('Nothing');
  calls.length = 0;
  await attach(ann, m4, video('Nothing (2016)/Nothing (2016) WEBRip-1080p.mp4'));
  await until(() => calls.some((c) => c.url.includes('/subtitles')));
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(subsOf('Nothing (2016)'), []);

  // already has subtitles: nothing is fetched; Prepare again doesn't change them
  setMode({ noHash: true });
  calls.length = 0;
  r = await call(ann, 'POST', `/api/movies/${m1}/prepare`);
  if (r.status === 404) r = await call(ann, 'POST', `/api/admin/movies/${m1}/prepare`);
  await new Promise((res) => setTimeout(res, 2500));
  assert.ok(!calls.some((c) => c.url.includes('/download')), 'no download when subtitles exist');

  // switched off: nothing is fetched
  await call(ann, 'PUT', '/api/admin/settings', { subtitles: { auto: false } });
  assert.equal((await call(ann, 'GET', '/api/admin/settings')).body.subtitles.auto, false);
  const m5 = movie('Off');
  calls.length = 0;
  await attach(ann, m5, video('Off (2016)/Off (2016) Bluray-1080p.mp4'));
  await new Promise((res) => setTimeout(res, 800));
  assert.ok(!calls.some((c) => c.url.includes('/subtitles')));
  assert.deepEqual(subsOf('Off (2016)'), []);

  // a failure (the daily limit) is recorded, and the movie is still ready
  await call(ann, 'PUT', '/api/admin/settings', { subtitles: { auto: true } });
  setMode({ noHash: true, limit: true });
  const m6 = movie('Limit');
  await attach(ann, m6, video('Limit (2016)/Limit (2016) Bluray-1080p.mp4'));
  await until(() => calls.some((c) => c.url.includes('/download')));
  await new Promise((res) => setTimeout(res, 500));
  r = await call(ann, 'GET', `/api/movies/${m6}/subs`);
  assert.match(r.body.auto, /download limit/);
  assert.equal(db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(m6).prep_status, 'ready');
  console.log('automatic subtitle tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
