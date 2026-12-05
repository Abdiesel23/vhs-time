process.env.AUTO_CLEANUP = 'false';
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
const { call, addUser, db, tmp } = require('./helpers/harness');
const media = path.join(tmp, 'media'),
  conv = path.join(process.env.DATA_DIR, 'converted');
const until = async (fn, ms = 60000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
};
const video = (rel, d = 3) => {
  const f = path.join(media, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=d=${d}:s=1280x720:r=24`,
    '-f',
    'lavfi',
    '-i',
    `sine=d=${d}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    f,
  ]);
  return f;
};
const convFiles = () => (fs.existsSync(conv) ? fs.readdirSync(conv) : []);
(async () => {
  const ann = addUser('Ann', { admin: true });
  const pick = async (title, rel, fetched) => {
    db.prepare("UPDATE weeks SET status = 'done'").run();
    const mid = Number(
      db
        .prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, 2016, 1)')
        .run(Math.floor(Math.random() * 1e6), title).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO weeks (status, genre, picker_id, movie_id, picked_at) VALUES ('awaiting', 'Drama', ?, ?, datetime('now'))",
    ).run(ann.id, mid);
    assert.equal((await call(ann, 'PUT', `/api/movies/${mid}`, { file: rel })).status, 200);
    if (fetched) db.prepare('UPDATE movies SET fetched = 1 WHERE id = ?').run(mid);
    return mid;
  };
  // 1. a file the app fetched (Radarr/library copy), already prepared, with subtitles beside it: all of it goes
  const f1 = video('Arrival (2016)/Arrival (2016) Bluray-1080p.mp4');
  const m1 = await pick('Arrival', 'Arrival (2016)/Arrival (2016) Bluray-1080p.mp4', true);
  await until(() => db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(m1).prep_status === 'ready');
  fs.writeFileSync(
    path.join(media, 'Arrival (2016)/Arrival (2016) Bluray-1080p.en.srt'),
    '1\n00:00:01,000 --> 00:00:02,000\nhi\n',
  );
  const made = db.prepare('SELECT play_file, hls_dir FROM movies WHERE id = ?').get(m1);
  assert.ok(made.hls_dir && convFiles().includes(made.hls_dir), 'quality levels were made');
  // the week's movie must be ready but still "awaiting"? startWatching moved it on; put it back the way an admin finds it
  db.prepare("UPDATE weeks SET status = 'awaiting' WHERE movie_id = ?").run(m1);
  let r = await call(ann, 'POST', '/api/week/unpick');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(!fs.existsSync(f1), 'the fetched video is deleted');
  assert.ok(!fs.existsSync(path.join(media, 'Arrival (2016)')), 'its folder (with the subtitles) is gone');
  assert.ok(
    !convFiles().includes(made.hls_dir) && !(made.play_file && convFiles().includes(made.play_file)),
    'converted copies are gone',
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM movies WHERE id = ?').get(m1).n, 0);

  // 2. a file someone put there by hand: the video stays, the app's converted copies go
  const f2 = video('Heat (1995).mp4');
  const m2 = await pick('Heat', 'Heat (1995).mp4', false);
  await until(() => db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(m2).prep_status === 'ready');
  const made2 = db.prepare('SELECT hls_dir FROM movies WHERE id = ?').get(m2);
  db.prepare("UPDATE weeks SET status = 'awaiting' WHERE movie_id = ?").run(m2);
  r = await call(ann, 'POST', '/api/week/unpick');
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(fs.existsSync(f2), 'a hand-placed video is left alone');
  assert.ok(!convFiles().includes(made2.hls_dir), 'but its converted copies are removed');

  // 3. changed while still converting: the conversion is stopped and leaves nothing behind
  const f3 = video('Long (2001)/Long (2001) WEBRip-1080p.mp4', 40);
  const m3 = await pick('Long', 'Long (2001)/Long (2001) WEBRip-1080p.mp4', true);
  await new Promise((res) => setTimeout(res, 700)); // conversion under way
  assert.equal(db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(m3).prep_status, 'preparing');
  r = await call(ann, 'POST', '/api/week/unpick');
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 2500));
  assert.ok(!fs.existsSync(f3), 'fetched video deleted');
  assert.deepEqual(
    convFiles().filter((f) => f.startsWith(`${m3}-`)),
    [],
    'nothing half-made is left in the converted folder',
  );

  // the next pick still prepares normally (the queue isn't stuck)
  video('Next (2010) Bluray-1080p.mp4');
  const m4 = await pick('Next', 'Next (2010) Bluray-1080p.mp4', false);
  await until(() => db.prepare('SELECT prep_status FROM movies WHERE id = ?').get(m4).prep_status === 'ready');
  console.log('change-the-pick cleanup tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
