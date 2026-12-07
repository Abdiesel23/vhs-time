// A movie's file from attach to playable, on the paths the other tests don't reach: refusing a bad or duplicate file,
// a file that can't be converted (and what members are told), a Radarr file converted and swapped in so only one copy
// is kept, the watch room opening once it's ready, and the sweep of leftover converted files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
const { call, addUser, db, tmp } = require('./helpers/harness');

const MEDIA = path.join(tmp, 'media'),
  CONVERTED = path.join(tmp, 'data', 'converted');
const movie = (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id);
const week = () => db.prepare('SELECT * FROM weeks ORDER BY id DESC LIMIT 1').get();
const until = async (fn, what, ms = 90_000) => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const addMovie = (title, file, extra = '') =>
  Number(
    db
      .prepare(`INSERT INTO movies (tmdb_id, title, file, used${extra ? ', fetched' : ''}) VALUES (?, ?, ?, 1${extra})`)
      .run(Math.floor(Math.random() * 1e6), title, file).lastInsertRowid,
  );

const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
db.prepare('UPDATE users SET active = 1').run();

fs.mkdirSync(path.join(MEDIA, 'radarr'), { recursive: true });
// h264 + aac in an .mkv: browsers can't open the container, so it's repackaged as .mp4
execFileSync('ffmpeg', [
  '-y',
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=d=2:s=320x180:r=24',
  '-f',
  'lavfi',
  '-i',
  'sine=d=2',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-shortest',
  path.join(MEDIA, 'radarr', 'Good Movie.mkv'),
]);
fs.writeFileSync(path.join(MEDIA, 'junk.mkv'), 'not really a video');

test('a file outside the media folder, or one already in use, is refused', async () => {
  const id = addMovie('Nothing Yet', null);
  const outside = await call(ann, 'PUT', `/api/movies/${id}`, { file: '../../etc/passwd' });
  assert.equal(outside.status, 400);
  assert.match(outside.body.error, /Choose a video file/);
  addMovie('Has Junk', 'junk.mkv');
  const dup = await call(ann, 'PUT', `/api/movies/${id}`, { file: 'junk.mkv' });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /already attached to "Has Junk"/);
});

test("a file that can't be converted fails, and only admins see why", async () => {
  const id = addMovie('Broken', null);
  db.prepare(
    "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('awaiting', 'Drama', ?, ?, ?)",
  ).run(bo.id, id, new Date().toISOString());
  fs.copyFileSync(path.join(MEDIA, 'junk.mkv'), path.join(MEDIA, 'broken.mkv'));
  const r = await call(ann, 'PUT', `/api/movies/${id}`, { file: 'broken.mkv' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => movie(id).prep_status === 'failed', 'the failure');
  assert.ok(movie(id).prep_error, 'the reason is kept');
  assert.equal(week().status, 'awaiting', 'the watch room stays closed');
  const asAdmin = (await call(ann, 'GET', '/api/state')).body.week.movie.prep;
  const asMember = (await call(bo, 'GET', '/api/state')).body.week.movie.prep;
  assert.equal(asAdmin.error, movie(id).prep_error);
  assert.equal(asMember.error, 'The video could not be prepared. An admin has been told.');
});

test('a Radarr file is converted, swapped in for the original, and the watch room opens', async () => {
  db.prepare("UPDATE weeks SET status = 'done' WHERE id = ?").run(week().id);
  // leftovers in the converted folder: an old one nothing refers to goes, a recent one stays (a job may own it)
  fs.mkdirSync(CONVERTED, { recursive: true });
  const old = path.join(CONVERTED, 'leftover-old.mp4'),
    recent = path.join(CONVERTED, 'leftover-recent.mp4');
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(recent, 'x');
  const twoDaysAgo = (Date.now() - 2 * 864e5) / 1000;
  fs.utimesSync(old, twoDaysAgo, twoDaysAgo);

  const id = addMovie('Good Movie', 'radarr/Good Movie.mkv', ', 1');
  db.prepare(
    "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('awaiting', 'Action', ?, ?, ?)",
  ).run(bo.id, id, new Date().toISOString());
  const r = await call(ann, 'POST', `/api/movies/${id}/prepare`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until(() => week().status === 'watching', 'the watch room to open');

  const m = movie(id);
  assert.equal(m.prep_status, 'ready');
  assert.equal(m.file, 'radarr/Good Movie.mp4', 'the converted file took the original name');
  assert.equal(m.play_file, null);
  assert.ok(fs.existsSync(path.join(MEDIA, 'radarr', 'Good Movie.mp4')));
  assert.ok(!fs.existsSync(path.join(MEDIA, 'radarr', 'Good Movie.mkv')), 'the original is gone');

  assert.ok(!fs.existsSync(old), 'the old leftover was swept');
  assert.ok(fs.existsSync(recent), 'the recent leftover stays');

  const s = (await call(bo, 'GET', '/api/state')).body;
  assert.equal(s.week.status, 'watching');
  assert.equal(s.week.movie.hasFile, true);
  assert.equal(s.week.movie.prep.status, 'ready');
  if (m.hls_dir) assert.ok(s.week.movie.hls && s.week.movie.hls.levels.length, 'quality levels are offered');
  const chat = db.prepare("SELECT body FROM chat WHERE week_id = ? AND kind = 'system'").all(week().id);
  assert.ok(
    chat.some((c) => /Press play when you're ready/.test(c.body)),
    'the room was opened',
  );
});
