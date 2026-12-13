// Cleanup never deletes, from a media folder that looks like someone's main movie library (more than 20 videos the club
// isn't using, however small the library), a movie that was attached by hand: only the app's own copies, and what it downloaded or copied in itself. The status card
// says so. A club-only media folder is cleaned up as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');

const media = process.env.MEDIA_DIR;
const ann = addUser('Ann', { admin: true });
const put = (rel) => {
  fs.mkdirSync(path.dirname(path.join(media, rel)), { recursive: true });
  fs.writeFileSync(path.join(media, rel), 'video');
};
const there = (rel) => fs.existsSync(path.join(media, rel));
const movie = (title, rel, fetched) =>
  Number(
    db
      .prepare(
        'INSERT INTO movies (tmdb_id, title, year, file, fetched, used, prep_status) VALUES (?, ?, 2000, ?, ?, 1, ?)',
      )
      .run(Math.floor(Math.random() * 1e9), title, rel, fetched ? 1 : 0, 'ready').lastInsertRowid,
  );
const round = (movieId, status = 'done') =>
  db
    .prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES (?, 'Drama', ?, ?)")
    .run(status, ann.id, movieId);
// cleanup runs when a round ends: this round's movie, then finish it (the round after it is the new vote)
async function finishARound() {
  put(`Club/Current ${Date.now()}/c.mkv`);
  round(movie('Current', `Club/Current ${Date.now()}/c.mkv`, false), 'watching');
  const r = await call(ann, 'POST', '/api/week/finish');
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const fileOf = (id) => db.prepare('SELECT file FROM movies WHERE id = ?').get(id).file;

test('a small main library (25 movies) in the media folder: hand-attached movies are kept on disk', async () => {
  // someone's library, Plex-style: a folder per movie with the video, an .nfo and a poster
  const lib = path.join(media, 'Library');
  for (let i = 0; i < 25; i++) {
    const d = path.join(lib, `Movie ${i} (2000)`);
    fs.mkdirSync(d, { recursive: true });
    for (const f of [`Movie ${i}.mkv`, 'movie.nfo', 'poster.jpg']) fs.writeFileSync(path.join(d, f), '');
  }

  put('Library/Old Favourite (1999)/Old Favourite.mkv');
  put('Club/Downloaded (2001)/Downloaded.mkv');
  const byHand = movie('Old Favourite', 'Library/Old Favourite (1999)/Old Favourite.mkv', false);
  const fetched = movie('Downloaded', 'Club/Downloaded (2001)/Downloaded.mkv', true);
  round(byHand);
  round(fetched);
  await finishARound(); // keeps this round's movie and the new vote: both older movies go
  assert.ok(there('Library/Old Favourite (1999)/Old Favourite.mkv'), 'the library movie is still there');
  assert.equal(fileOf(byHand), null, "but it's no longer linked to the club movie");
  assert.ok(!there('Club/Downloaded (2001)/Downloaded.mkv'), 'what the app downloaded itself is removed');
  const st = (await call(ann, 'GET', '/api/admin/status')).body.cleanup;
  assert.equal(st.last.sharedMedia, true);
  fs.rmSync(lib, { recursive: true, force: true });
});

test('a club-only media folder, with a few files waiting to be attached: cleaned up as before', async () => {
  // dropped in ahead of time, not attached yet: 18, plus the attached ones, is over 20 videos, but only 18 unused
  for (let i = 0; i < 18; i++) put(`Club/Waiting ${i}/w.mkv`);
  put('Club/Hand (2005)/Hand.mkv');
  const byHand = movie('Hand', 'Club/Hand (2005)/Hand.mkv', false);
  db.prepare("UPDATE weeks SET status = 'done'").run();
  round(byHand);
  await finishARound();
  assert.ok(!there('Club/Hand (2005)/Hand.mkv'));
  assert.equal((await call(ann, 'GET', '/api/admin/status')).body.cleanup.last.sharedMedia, false);
});
