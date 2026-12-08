// Nothing piles up: leftovers of failed, cancelled or interrupted work are removed, even with automatic cleanup of old
// movies switched off, and nothing that's in use (or being made right now) is touched.
process.env.AUTO_CLEANUP = 'false'; // the case where leftovers used to stay forever
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path'),
  { execFileSync } = require('child_process');
const { db, tmp, ROOT, tick } = require('./helpers/harness');
const { createVideos } = require(path.join(ROOT, 'src', 'videos.js'));
const { createTranscoder } = require(path.join(ROOT, 'src', 'transcode.js'));

const CONVERTED = path.join(tmp, 'data', 'converted');
const twoDaysAgo = (Date.now() - 2 * 864e5) / 1000;
const put = (name, old = true) => {
  const f = path.join(CONVERTED, name);
  if (name.endsWith('-hls')) fs.mkdirSync(f, { recursive: true });
  else fs.writeFileSync(f, 'x');
  if (old) fs.utimesSync(f, twoDaysAgo, twoDaysAgo);
  return f;
};

test('leftover converted files go even when old movies are kept, but not ones in use or being made', () => {
  fs.mkdirSync(CONVERTED, { recursive: true });
  db.prepare(
    "INSERT INTO movies (tmdb_id, title, file, used, play_file, hls_dir) VALUES (1, 'Kept', 'k.mkv', 1, ?, ?)",
  ).run('3-100.mp4', '3-100-hls');
  const files = {
    leftover: put('5-100.mp4'), // a failed job's file
    leftoverDir: put('5-100-hls'), // and its quality levels
    inUse: put('3-100.mp4'),
    inUseDir: put('3-100-hls'),
    running: put('7-200.mp4'), // the job running now: its files can look old while it works
    recent: put('6-300.mp4', false), // less than a day old: might still be wanted
  };
  const noop = () => {};
  const videos = createVideos({
    db,
    settings: { get: (_k, d) => d, set: noop },
    transcoder: { status: () => ({ activeId: 7, queued: 0 }), cancel: noop, remove: noop },
    subtitles: {},
    radarr: { config: () => ({}) },
    posters: {},
    broadcastState: noop,
    pushStateSoon: noop,
    onPlayable: noop,
    currentWeek: () => null,
  });
  assert.deepEqual(videos.cleanupOldMovies(), [], 'no old movies removed: automatic cleanup is off');
  assert.ok(!fs.existsSync(files.leftover) && !fs.existsSync(files.leftoverDir), 'the leftovers went');
  for (const k of ['inUse', 'inUseDir', 'running', 'recent']) assert.ok(fs.existsSync(files[k]), `${k} stays`);
});

test("a conversion cancelled while its subtitles are pulled out leaves nothing and doesn't report back", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-'));
  const src = path.join(dir, 'movie.mkv');
  fs.writeFileSync(path.join(dir, 'subs.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHello\n');
  // a movie with a subtitle track, in a container that needs repackaging (so there's a converted file to clean up)
  // prettier-ignore
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=d=2:s=320x180:r=24', '-f', 'lavfi',
    '-i', 'sine=d=2', '-i', path.join(dir, 'subs.srt'), '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'srt', '-shortest', src]);
  // ffmpeg as usual, except that pulling out subtitles waits a moment and says when it starts
  const marker = path.join(dir, 'subs-started');
  const slow = path.join(dir, 'ffmpeg-slow.sh');
  fs.writeFileSync(slow, `#!/bin/sh\ncase "$*" in *webvtt*) touch "${marker}"; sleep 1.5;; esac\nexec ffmpeg "$@"\n`);
  fs.chmodSync(slow, 0o755);

  const out = path.join(dir, 'out');
  const t = createTranscoder({ ffmpeg: slow, outDir: out, log: { info() {}, warn() {}, error() {}, log() {} } });
  let reported = null;
  t.submit(42, src, '.mkv', { onDone: (r) => (reported = r), onFail: (e) => (reported = { failed: e }) });
  const started = Date.now();
  while (!fs.existsSync(marker)) {
    if (Date.now() - started > 60_000) throw new Error('subtitles never started');
    await new Promise((r) => setTimeout(r, 20));
  }
  t.cancel(42);
  await new Promise((r) => setTimeout(r, 2500)); // the subtitle step finishes in the background
  assert.equal(reported, null, 'a cancelled job reports nothing');
  assert.deepEqual(fs.existsSync(out) ? fs.readdirSync(out) : [], [], 'and leaves no files');
});

test("each movie's automatic-subtitles note is forgotten once its file is gone; the on/off switch stays", async () => {
  const withFile = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, file, used) VALUES (2, 'Has file', 'h.mkv', 1)").run()
      .lastInsertRowid,
  );
  const gone = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, used) VALUES (3, 'Gone', 1)").run().lastInsertRowid,
  );
  for (const k of ['subs.auto', `subs.auto.${withFile}`, `subs.auto.${gone}`, 'subs.auto.999'])
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, '{"result":"none"}');
  await tick(3600e3);
  const keys = db
    .prepare("SELECT key FROM settings WHERE key LIKE 'subs.auto%' ORDER BY key")
    .all()
    .map((r) => r.key);
  assert.deepEqual(keys, ['subs.auto', `subs.auto.${withFile}`]);
});

test("the database's journal file is kept small", () => {
  // the same setting the app's database gets: the file shrinks back to this size after a big write
  db.pragma('journal_size_limit = 16777216');
  assert.equal(db.pragma('journal_size_limit')[0].journal_size_limit, 16777216);
  assert.match(
    fs.readFileSync(path.join(ROOT, 'src', 'db.js'), 'utf8'),
    /db\.pragma\('journal_size_limit = 16777216'\)/,
  );
});
