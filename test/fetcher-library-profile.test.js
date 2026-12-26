// A movie already on your own Radarr list (outside the VHS Time folder) without a file: the club's download uses the
// club's quality profile, then the movie goes back on its own profile. And every club download is checked as it starts:
// too big, or a disc image, and it's cancelled, blocked, and searched again.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { db } = require('./helpers/harness');
const { createFetcher } = require('../src/fetcher');

const CLUB = 5,
  ANY = 1;
function fakeRadarr(rm, extra = {}) {
  const r = {
    updates: [],
    dropped: [],
    searches: 0,
    queueItems: [],
    enabled: () => true,
    config: () => ({
      rootFolder: '/vhs',
      libraryPath: '/movies',
      useLibrary: true,
      profileId: CLUB,
      maxSizeGB: 16,
      fallbackProfileId: null,
      retrySearchHours: 6,
      alertAfterHours: 12,
    }),
    byTmdb: async () => rm,
    movie: async () => {
      if (r.gone) throw Object.assign(new Error('gone'), { status: 404 });
      return { ...rm };
    },
    profiles: async () => [
      { id: ANY, name: 'Any' },
      { id: CLUB, name: 'VHS Time' },
    ],
    queue: async () => r.queueItems,
    dropFromQueue: async (id, blocklist) => r.dropped.push({ id, blocklist }),
    remove: async () => {},
    search: async () => (r.searches++, { id: 1 }),
    command: async () => ({ status: 'completed' }),
    history: async () => [],
    refreshDownloads: async () => {},
    update: async (m) => {
      r.updates.push({ profile: m.qualityProfileId, monitored: m.monitored });
      Object.assign(rm, { qualityProfileId: m.qualityProfileId, monitored: m.monitored });
    },
    ...extra,
  };
  return r;
}
const movie = (title) =>
  Number(
    db
      .prepare('INSERT INTO movies (title, year, tmdb_id, used) VALUES (?, 2015, ?, 1)')
      .run(title, Math.floor(Math.random() * 1e9)).lastInsertRowid,
  );
const fetcherWith = (radarr) => {
  db.prepare('DELETE FROM fetches').run(); // each test looks at its own movie only
  return createFetcher({
    db,
    radarr,
    mediaDir: os.tmpdir(),
    libraryDir: os.tmpdir(),
    getMovie: (id) => db.prepare('SELECT * FROM movies WHERE id = ?').get(id),
    attach() {},
    log: { warn() {}, log() {} },
  });
};
const fetchRow = (id) => db.prepare('SELECT * FROM fetches WHERE movie_id = ?').get(id);

test("a movie on your own list (profile Any, unmonitored) is searched with the club's profile, and says so", async () => {
  const rm = {
    id: 20,
    title: 'Mad Max',
    path: '/movies/Mad Max (2015)',
    hasFile: false,
    qualityProfileId: ANY,
    monitored: false,
  };
  const r = fakeRadarr(rm);
  const id = movie('Mad Max');
  await fetcherWith(r).start(id);
  assert.deepEqual(r.updates, [{ profile: CLUB, monitored: true }]);
  assert.equal(r.searches, 1);
  assert.deepEqual(JSON.parse(fetchRow(id).restore), { profileId: ANY, monitored: false });
  assert.match(fetchRow(id).note, /club's profile for now \(it goes back to "Any" afterwards\)/);
});

test('stopped: it goes back on its own profile, and its download is left to Radarr', async () => {
  const rm = {
    id: 21,
    title: 'Heat',
    path: '/movies/Heat (1995)',
    hasFile: false,
    qualityProfileId: ANY,
    monitored: true,
  };
  const r = fakeRadarr(rm);
  const f = fetcherWith(r);
  const id = movie('Heat');
  await f.start(id);
  r.queueItems = [
    {
      id: 99,
      title: 'Heat.1995.1080p.BluRay.x264',
      size: 9e9,
      sizeleft: 5e9,
      status: 'downloading',
      quality: { quality: { name: 'Bluray-1080p' } },
    },
  ];
  await f.stop(id);
  assert.deepEqual(r.updates.at(-1), { profile: ANY, monitored: true });
  assert.deepEqual(r.dropped, [], 'nothing cancelled in your library');
  assert.equal(fetchRow(id).restore, null);
});

test('failed: put back too; and once the file is in, the next check puts it back', async () => {
  const rm = {
    id: 22,
    title: 'Ran',
    path: '/movies/Ran (1985)',
    hasFile: false,
    qualityProfileId: ANY,
    monitored: true,
  };
  const r = fakeRadarr(rm);
  const f = fetcherWith(r);
  const id = movie('Ran');
  await f.start(id);
  // the club's download is over (here: done) but the profile couldn't be put back yet (Radarr was down)
  db.prepare("UPDATE fetches SET status = 'done' WHERE movie_id = ?").run(id);
  await f.tick();
  assert.deepEqual(r.updates.at(-1), { profile: ANY, monitored: true });
  assert.equal(fetchRow(id).restore, null);
});

test('a movie removed from Radarr meanwhile: nothing to put back, and no error loop', async () => {
  const rm = {
    id: 23,
    title: 'Brazil',
    path: '/movies/Brazil (1985)',
    hasFile: false,
    qualityProfileId: ANY,
    monitored: true,
  };
  const r = fakeRadarr(rm);
  const f = fetcherWith(r);
  const id = movie('Brazil');
  await f.start(id);
  r.gone = true;
  await f.stop(id);
  assert.equal(fetchRow(id).restore, null);
});

test('already on the club profile: left as it is, nothing to put back', async () => {
  const rm = {
    id: 24,
    title: 'Alien',
    path: '/movies/Alien (1979)',
    hasFile: false,
    qualityProfileId: CLUB,
    monitored: true,
  };
  const r = fakeRadarr(rm);
  const id = movie('Alien');
  await fetcherWith(r).start(id);
  assert.deepEqual(r.updates, []);
  assert.equal(fetchRow(id).restore, null);
});

for (const [what, item] of [
  [
    'Radarr calls it BR-DISK',
    { title: 'Mad.Max.Fury.Road.2015.3D.1080p.Blu-ray.AVC', size: 14e9, quality: { quality: { name: 'BR-DISK' } } },
  ],
  [
    'its name says it is a whole disc',
    { title: 'Mad.Max.2015.COMPLETE.BLURAY-GRP', size: 12e9, quality: { quality: { name: 'Bluray-1080p' } } },
  ],
  ['it is an ISO', { title: 'Mad Max 2015 1080p ISO', size: 8e9, quality: { quality: { name: 'Bluray-1080p' } } }],
]) {
  test(`a disc image is cancelled, blocked and searched again (${what}), on your own list's movies too`, async () => {
    const rm = {
      id: 30,
      title: 'Mad Max',
      path: '/movies/Mad Max (2015)',
      hasFile: false,
      qualityProfileId: ANY,
      monitored: true,
    };
    const r = fakeRadarr(rm);
    const f = fetcherWith(r);
    const id = movie('Mad Max');
    await f.start(id);
    r.queueItems = [{ id: 77, status: 'downloading', sizeleft: item.size, ...item }];
    await f.tick();
    assert.deepEqual(r.dropped, [{ id: 77, blocklist: true }]);
    assert.equal(r.searches, 2);
    assert.match(fetchRow(id).note, /disc image/);
  });
}

test("the size limit applies to your own list's movies too; a normal rip is left to download", async () => {
  const rm = {
    id: 31,
    title: 'Dune',
    path: '/movies/Dune (2021)',
    hasFile: false,
    qualityProfileId: ANY,
    monitored: true,
  };
  const r = fakeRadarr(rm);
  const f = fetcherWith(r);
  const id = movie('Dune');
  await f.start(id);
  r.queueItems = [
    {
      id: 78,
      title: 'Dune.2021.1080p.BluRay.REMUX.AVC.TrueHD.Atmos.7.1',
      size: 38e9,
      sizeleft: 38e9,
      status: 'downloading',
      quality: { quality: { name: 'Remux-1080p' } },
    },
  ];
  await f.tick();
  assert.deepEqual(r.dropped, [{ id: 78, blocklist: true }]);
  assert.match(fetchRow(id).note, /38\.0 GB is over the 16 GB limit/);
  r.dropped = [];
  r.queueItems = [
    {
      id: 79,
      title: 'Dune.2021.1080p.BluRay.x264.Atmos',
      size: 12e9,
      sizeleft: 6e9,
      status: 'downloading',
      quality: { quality: { name: 'Bluray-1080p' } },
    },
  ];
  await f.tick();
  assert.deepEqual(r.dropped, []);
  assert.equal(fetchRow(id).status, 'downloading');
});

test("Radarr's file is a disc image: it's turned away with what to do, not a vague error", async () => {
  const rm = {
    id: 32,
    title: 'Mad Max',
    path: '/vhs/Mad Max (2015)',
    hasFile: true,
    movieFile: { path: '/vhs/Mad Max (2015)/Mad.Max.2015.3D.iso' },
    qualityProfileId: CLUB,
    monitored: true,
  };
  const id = movie('Mad Max');
  await fetcherWith(fakeRadarr(rm)).start(id);
  const f = fetchRow(id);
  assert.equal(f.status, 'failed');
  assert.match(f.error, /disc image \(Mad\.Max\.2015\.3D\.iso\).*mark its download as failed/);
});
