// Two safety rules when getting a movie through Radarr:
//  - attaching a file by hand during a download cancels it WITHOUT Radarr deleting files (the attached file may be in
//    Radarr's folder for the movie); stopping for other reasons still cleans the download up.
//  - a copy from the library only starts if the media folder's disk has room for it plus 2 GB.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { db } = require('./helpers/harness');
const { createFetcher } = require('../src/fetcher');

function radarrFake(rm, removed) {
  return {
    enabled: () => true,
    config: () => ({ rootFolder: '/vhs', libraryPath: '/movies', useLibrary: true, profileId: 1 }),
    byTmdb: async () => rm,
    movie: async () => rm,
    queue: async () => [],
    dropFromQueue: async () => {},
    remove: async (id, deleteFiles) => removed.push({ id, deleteFiles }),
    search: async () => ({ id: 1 }),
    update: async () => {},
  };
}
const movie = (title) =>
  Number(
    db
      .prepare('INSERT INTO movies (title, year, tmdb_id, used) VALUES (?, 2001, ?, 1)')
      .run(title, Math.floor(Math.random() * 1e9)).lastInsertRowid,
  );
const fetcherWith = (radarr, extra = {}) =>
  createFetcher({
    db,
    radarr,
    mediaDir: extra.mediaDir || os.tmpdir(),
    libraryDir: extra.libraryDir || os.tmpdir(),
    getMovie: (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id),
    attach() {},
    log: { warn() {}, log() {} },
    ...extra,
  });

test('a file attached by hand: the download stops, and Radarr keeps its files', async () => {
  const removed = [];
  const f = fetcherWith(radarrFake({ id: 7, path: '/vhs/Movie (2001)', hasFile: false }, removed));
  const id = movie('Kept');
  await f.start(id);
  assert.equal(f.isActive(id), true, 'searching');
  await f.stop(id, { keepFiles: true });
  assert.deepEqual(removed, [{ id: 7, deleteFiles: false }]);
});

test('stopped for another reason (Stop, or the pick changed): the download is cleaned up', async () => {
  const removed = [];
  const f = fetcherWith(radarrFake({ id: 8, path: '/vhs/Other (2001)', hasFile: false }, removed));
  const id = movie('Cleaned');
  await f.start(id);
  await f.stop(id);
  assert.deepEqual(removed, [{ id: 8, deleteFiles: true }]);
});

test('the attach route stops the download without deleting files', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'library.js'), 'utf8');
  assert.match(src, /fetcher\.stop\(m\.id, \{ keepFiles: true \}\)/);
});

test("a library copy that wouldn't fit doesn't start, and says how much space it needs", async () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-lib-'));
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-media-'));
  fs.writeFileSync(path.join(lib, 'Big.mkv'), Buffer.alloc(1000));
  const rm = { id: 9, title: 'Big', path: '/movies/Big', hasFile: true, movieFile: { path: '/movies/Big.mkv' } };
  const attached = [];
  const f = fetcherWith(radarrFake(rm, []), {
    mediaDir: media,
    libraryDir: lib,
    attach: (id, rel) => attached.push(rel),
    freeSpace: () => 1.5e9, // under the 2 GB to spare
  });
  const id = movie('Big');
  await f.start(id);
  const r = db.prepare('SELECT * FROM fetches WHERE movie_id = ?').get(id);
  assert.equal(r.status, 'failed');
  assert.match(
    r.error,
    /Not enough free space in the media folder to copy "Big": it needs 2\.0 GB .* and 1\.5 GB is free/,
  );
  assert.deepEqual(fs.readdirSync(media), [], 'nothing was written');
  assert.deepEqual(attached, []);

  // with room, the same copy goes ahead
  const ok = fetcherWith(radarrFake(rm, []), {
    mediaDir: media,
    libraryDir: lib,
    attach: (i, rel) => attached.push(rel),
    freeSpace: () => 50e9,
  });
  db.prepare('DELETE FROM fetches WHERE movie_id = ?').run(id);
  await ok.start(id);
  assert.equal(db.prepare('SELECT status FROM fetches WHERE movie_id = ?').get(id).status, 'done');
  assert.deepEqual(attached, ['Big (2001)/Big.mkv']);
  for (const d of [lib, media]) fs.rmSync(d, { recursive: true, force: true });
});
