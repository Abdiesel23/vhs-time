// Pages don't each look at the disk: after a change, every open page refreshes at once, so a movie's disk checks
// (video there? subtitles? quality levels?) are looked up once and shared. Changes still show straight away.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');

const media = process.env.MEDIA_DIR;
const members = Array.from({ length: 10 }, (_, i) => addUser(`M${i}`, { admin: i === 0 }));
const admin = members[0];
const folder = path.join(media, 'Heat (1995)');
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, 'Heat (1995).mp4'), 'video');
const movieId = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status) VALUES (949, 'Heat', 1995, ?, 1, 'ready')",
    )
    .run('Heat (1995)/Heat (1995).mp4').lastInsertRowid,
);
db.prepare("INSERT INTO weeks (status, genre, picker_id, movie_id) VALUES ('watching', 'Crime', ?, ?)").run(
  admin.id,
  movieId,
);

// count how often the movie's folder is listed (the subtitle check)
const realReaddir = fs.readdirSync;
let listings = 0;
fs.readdirSync = function (p, ...rest) {
  if (String(p) === folder) listings++;
  return realReaddir.call(this, p, ...rest);
};
test.after(() => (fs.readdirSync = realReaddir));
const everyoneRefreshes = () => Promise.all(members.map((m) => call(m, 'GET', '/api/state')));

test('ten members refreshing at once: the folder is looked at once, not ten times', async () => {
  listings = 0;
  const pages = await everyoneRefreshes();
  assert.ok(pages.every((p) => p.status === 200 && p.body.week.movie.hasSubs === false));
  assert.equal(listings, 1);
});

test('subtitles added through the app show on every page straight away', async () => {
  const up = await call(admin, 'POST', `/api/movies/${movieId}/subs/upload`, {
    name: 'heat.srt',
    data: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n').toString('base64'),
  });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const pages = await everyoneRefreshes();
  assert.ok(pages.every((p) => p.body.week.movie.hasSubs === true));
});

test("a change to the movie's details (say, its file) is never answered from the old look", async () => {
  fs.writeFileSync(path.join(folder, 'Heat v2.mp4'), 'video');
  db.prepare('UPDATE movies SET file = ? WHERE id = ?').run('Heat (1995)/Heat v2.mp4', movieId);
  listings = 0;
  await call(admin, 'GET', '/api/state');
  assert.equal(listings, 1, 'looked again');
});
