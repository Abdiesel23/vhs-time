// Shortcuts (symlinks) in the media folder are followed to where they really lead: one into the media folder or the
// movie library works; one to anywhere else (the data folder, the key files) is treated as if the file weren't there,
// so it can't be listed, attached, streamed or read as subtitles.
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const LIB = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-library-'));
process.env.LIBRARY_DIR = LIB;
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser, db } = require('./helpers/harness');

const MEDIA = process.env.MEDIA_DIR;
const DATA = process.env.DATA_DIR;
const ann = addUser('Ann', { admin: true });
const bo = addUser('Bo');
fs.mkdirSync(path.join(MEDIA, 'sub'), { recursive: true });
fs.writeFileSync(path.join(MEDIA, 'sub', 'real.mp4'), Buffer.alloc(5000, 1));
fs.writeFileSync(path.join(LIB, 'from-library.mp4'), Buffer.alloc(5000, 2));
fs.writeFileSync(path.join(DATA, '.settings.key'), 'f'.repeat(64));
fs.symlinkSync(path.join(MEDIA, 'sub', 'real.mp4'), path.join(MEDIA, 'inside.mp4'));
fs.symlinkSync(path.join(LIB, 'from-library.mp4'), path.join(MEDIA, 'library.mp4'));
fs.symlinkSync(path.join(DATA, '.settings.key'), path.join(MEDIA, 'evil.mp4'));
fs.symlinkSync(DATA, path.join(MEDIA, 'data-folder')); // a whole folder outside

const movie = (title, n) =>
  Number(
    db.prepare('INSERT INTO movies (tmdb_id, title, year, used) VALUES (?, ?, 2000, 1)').run(1000 + n, title)
      .lastInsertRowid,
  );
const attach = (id, file) => call(ann, 'PUT', `/api/movies/${id}`, { file });

test('the file list shows shortcuts that stay inside, and hides ones that lead out', async () => {
  const files = (await call(ann, 'GET', '/api/admin/files')).body.videos.map((v) => v.file);
  for (const f of ['inside.mp4', 'library.mp4', 'sub/real.mp4']) assert.ok(files.includes(f), f);
  assert.ok(!files.includes('evil.mp4'), 'the shortcut to the key file is not listed');
  assert.ok(!files.some((f) => f.startsWith('data-folder')), 'nothing through the shortcut to the data folder');
});

test('a shortcut into the media folder or the library can be attached; one that leads out cannot', async () => {
  assert.equal((await attach(movie('Inside', 1), 'inside.mp4')).status, 200);
  assert.equal((await attach(movie('Library', 2), 'library.mp4')).status, 200);
  const r = await attach(movie('Evil', 3), 'evil.mp4');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Choose a video file from the media folder/);
  assert.equal((await attach(movie('Through', 4), 'data-folder/.settings.key.mp4')).status, 400);
});

test('a file that becomes a shortcut out after attaching is not streamed, and fake subtitles are never read', async () => {
  // attached as a real file, then swapped for a shortcut to the key file (and a "subtitles" shortcut put next to it)
  fs.writeFileSync(path.join(MEDIA, 'swapped.mp4'), Buffer.alloc(5000, 3));
  const id = movie('Swapped', 5);
  assert.equal((await attach(id, 'swapped.mp4')).status, 200);
  db.prepare("UPDATE movies SET prep_status = 'ready', play_file = NULL WHERE id = ?").run(id);
  db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(id);
  fs.unlinkSync(path.join(MEDIA, 'swapped.mp4'));
  fs.symlinkSync(path.join(DATA, '.settings.key'), path.join(MEDIA, 'swapped.mp4'));
  fs.symlinkSync(path.join(DATA, '.settings.key'), path.join(MEDIA, 'swapped.srt'));
  const video = await call(bo, 'GET', `/stream/${id}`);
  assert.notEqual(video.status, 200, 'not streamed');
  assert.ok(!String(video.body).includes('ffff'), 'the key is not sent');
  const subs = await call(bo, 'GET', `/subs/${id}`);
  assert.notEqual(subs.status, 200, 'the shortcut is not read as subtitles');
  assert.ok(!String(subs.body).includes('ffff'));
});

test('next to a genuine video, a subtitle file that is a shortcut out is never read', async () => {
  fs.writeFileSync(path.join(MEDIA, 'genuine.mp4'), Buffer.alloc(5000, 4));
  fs.symlinkSync(path.join(DATA, '.settings.key'), path.join(MEDIA, 'genuine.en.srt'));
  const id = movie('Genuine', 6);
  assert.equal((await attach(id, 'genuine.mp4')).status, 200);
  db.prepare("UPDATE movies SET prep_status = 'ready', play_file = NULL, subs_file = NULL WHERE id = ?").run(id);
  db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(id);
  assert.equal((await call(bo, 'GET', `/stream/${id}`)).status, 200, 'the video itself plays');
  const subs = await call(bo, 'GET', `/subs/${id}`);
  assert.equal(subs.status, 404, 'no subtitles: the shortcut is ignored');
  assert.ok(!String(subs.body).includes('ffff'));

  // a genuine subtitle file next to it is still used
  fs.unlinkSync(path.join(MEDIA, 'genuine.en.srt'));
  fs.writeFileSync(path.join(MEDIA, 'genuine.en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  const real = await call(bo, 'GET', `/subs/${id}`);
  assert.equal(real.status, 200);
  assert.match(String(real.body), /WEBVTT[\s\S]*Hello/);
});
