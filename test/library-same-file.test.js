// Saving a movie's file unchanged in the Library does nothing (nobody's playback stops for a needless re-preparation);
// only a file whose preparation failed is tried again. A different file is attached as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const media = process.env.MEDIA_DIR;
for (const f of ['Heat/heat.mp4', 'Heat/heat-remux.mp4']) {
  fs.mkdirSync(path.join(media, path.dirname(f)), { recursive: true });
  fs.writeFileSync(path.join(media, f), 'video');
}
const id = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status, play_file, prep_note) VALUES (949, 'Heat', 1995, 'Heat/heat.mp4', 1, 'ready', '949-1.mp4', 'Converted for the browser')",
    )
    .run().lastInsertRowid,
);
const movie = () => db.prepare('SELECT * FROM movies WHERE id = ?').get(id);

test('the same file, already ready: nothing changes', async () => {
  const r = await call(ann, 'PUT', `/api/movies/${id}`, { file: 'Heat/heat.mp4' });
  assert.equal(r.status, 200);
  assert.equal(movie().prep_status, 'ready');
  assert.equal(movie().play_file, '949-1.mp4', 'the prepared copy is kept, so playback carries on');
});

test('the same file after its preparation failed: tried again', async () => {
  db.prepare("UPDATE movies SET prep_status = 'failed', prep_error = 'x' WHERE id = ?").run(id);
  await call(ann, 'PUT', `/api/movies/${id}`, { file: 'Heat/heat.mp4' });
  assert.notEqual(movie().prep_status, 'failed');
});

test('a different file: attached and prepared, as before', async () => {
  db.prepare("UPDATE movies SET prep_status = 'ready', play_file = '949-1.mp4' WHERE id = ?").run(id);
  await call(ann, 'PUT', `/api/movies/${id}`, { file: 'Heat/heat-remux.mp4' });
  assert.equal(movie().file, 'Heat/heat-remux.mp4');
  assert.equal(movie().play_file, null, 'the old prepared copy is let go');
});
