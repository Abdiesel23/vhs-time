// The subtitles' language, taken from the file's name ("Movie.de.srt"), reaches the page so the player and the TV can
// label the track by it. No language in the name: none (the page then says "Subtitles", English, as before).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');

const ann = addUser('Ann', { admin: true });
const media = process.env.MEDIA_DIR;
fs.mkdirSync(path.join(media, 'M (2001)'), { recursive: true });
fs.writeFileSync(path.join(media, 'M (2001)', 'M.mp4'), 'video');
const id = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status) VALUES (1, 'M', 2001, 'M (2001)/M.mp4', 1, 'ready')",
    )
    .run().lastInsertRowid,
);
db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('watching', 'Drama', ?, ?)").run(ann.id, id);
const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHallo\n').toString('base64');
const movie = async () => (await call(ann, 'GET', '/api/state')).body.week.movie;

test('no subtitles: nothing to label', async () => {
  const m = await movie();
  assert.equal(m.hasSubs, false);
  assert.equal(m.subsLang, null);
});

test('German subtitles uploaded: the page is told "de"', async () => {
  const r = await call(ann, 'POST', `/api/movies/${id}/subs/upload`, { name: 'm.srt', data: SRT, lang: 'de' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(fs.existsSync(path.join(media, 'M (2001)', 'M.de.srt')));
  const m = await movie();
  assert.equal(m.hasSubs, true);
  assert.equal(m.subsLang, 'de');
});

test('a file with no language in its name: none, so the page keeps its English "Subtitles"', async () => {
  fs.mkdirSync(path.join(media, 'N (2002)'), { recursive: true });
  fs.writeFileSync(path.join(media, 'N (2002)', 'N.mp4'), 'video');
  fs.writeFileSync(path.join(media, 'N (2002)', 'N.srt'), Buffer.from(SRT, 'base64')); // put there by hand
  const other = Number(
    db
      .prepare(
        "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status) VALUES (2, 'N', 2002, 'N (2002)/N.mp4', 1, 'ready')",
      )
      .run().lastInsertRowid,
  );
  db.prepare("UPDATE weeks SET status = 'done'").run();
  db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('watching', 'Drama', ?, ?)").run(
    ann.id,
    other,
  );
  const m = await movie();
  assert.equal(m.id, other);
  assert.equal(m.hasSubs, true);
  assert.equal(m.subsLang, null);
});
