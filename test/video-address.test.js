// The direct video address: video straight from the server on a second address (around Cloudflare), opened with a
// pass that works for one member, one movie and one sign-in. That address answers the video and TV links only.
process.env.AUTO_CLEANUP = 'false';
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = 'x-real-ip';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { call, addUser, db, ROOT } = require('./helpers/harness');
const { cleanVideoUrl } = require(path.join(ROOT, 'src', 'video-address.js'));
const { sha } = require(path.join(ROOT, 'src', 'web.js'));

const admin = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const VIDEO = 'https://video.example.com';
const onVideo = { host: 'video.example.com' };

for (const f of ['heat.mp4', 'notyet.mp4'])
  fs.writeFileSync(path.join(process.env.MEDIA_DIR, f), Buffer.alloc(50_000, 1));
const movie = (title, used, file, extra = '') =>
  Number(
    db
      .prepare(
        `INSERT INTO movies (tmdb_id, title, year, used, file, prep_status${extra ? ', hls_dir' : ''}) VALUES (?, ?, 1995, ?, ?, 'ready'${extra ? ', ?' : ''})`,
      )
      .run(...[Math.floor(Math.random() * 1e9), title, used ? 1 : 0, file, ...(extra ? [extra] : [])]).lastInsertRowid,
  );
// the quality levels' files, as video preparation leaves them
const hlsDir = 'hls-heat';
fs.mkdirSync(path.join(process.env.DATA_DIR, 'converted', hlsDir), { recursive: true });
for (const f of ['master.m3u8', 'v1080.m3u8', 'v1080.mp4'])
  fs.writeFileSync(
    path.join(process.env.DATA_DIR, 'converted', hlsDir, f),
    f.endsWith('mp4') ? Buffer.alloc(9000) : '#EXTM3U\n',
  );
const heat = movie('Heat', true, 'heat.mp4', hlsDir);
const unpicked = movie('Not Yet', false, 'notyet.mp4');
db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(heat);

const newPass = async (who = bo, id = heat) => (await call(who, 'POST', `/api/video/${id}/pass`, {})).body;
const open = (base, name = 'video.mp4', from = '198.51.100.7') =>
  call(null, 'GET', `${base.replace(VIDEO, '')}/${name}`, null, { ...onVideo, 'x-real-ip': from });

test('the address in Settings must be just an address, on https, and not the club’s own', () => {
  const club = 'https://movies.example.com';
  assert.equal(cleanVideoUrl('', club), '');
  assert.equal(cleanVideoUrl('video.example.com/', club), VIDEO, 'https:// is added, the slash dropped');
  assert.equal(cleanVideoUrl('https://video.example.com:8443', club), 'https://video.example.com:8443');
  for (const bad of [
    'https://movies.example.com',
    'http://video.example.com',
    'https://video.example.com/v',
    'ftp://x.com',
    'https://u:p@video.example.com',
  ])
    assert.throws(() => cleanVideoUrl(bad, club), /video address/, bad);
});

test('with no address set, the Watch page gets no pass and plays from the club’s own address', async () => {
  assert.deepEqual(await newPass(), { base: null });
  assert.equal((await call(bo, 'GET', '/api/state')).body.videoUrl, '');
  const csp = (await call(bo, 'GET', '/api/state')).headers['Content-Security-Policy'];
  assert.match(csp, /media-src 'self' blob:;/);
});

test('only an admin can set it, and a bad one is refused', async () => {
  assert.equal((await call(bo, 'PUT', '/api/admin/settings', { videoUrl: VIDEO })).status, 403);
  const bad = await call(admin, 'PUT', '/api/admin/settings', { videoUrl: 'https://movies.example.com' });
  assert.equal(bad.status, 400);
  const ok = await call(admin, 'PUT', '/api/admin/settings', { videoUrl: 'video.example.com' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.videoAddress.url, VIDEO);
  assert.equal((await call(bo, 'GET', '/api/state')).body.videoUrl, VIDEO, 'members get it with the page state');
});

test('the club’s pages let the player reach the video address', async () => {
  const csp = (await call(bo, 'GET', '/api/state')).headers['Content-Security-Policy'];
  assert.match(csp, new RegExp(`media-src 'self' blob: ${VIDEO};`));
  assert.match(csp, new RegExp(`connect-src 'self'[^;]* ${VIDEO};`));
});

test('a pass opens the movie, its quality levels, and nothing else', async () => {
  const r = await newPass();
  assert.match(r.base, new RegExp(`^${VIDEO}/v/[A-Za-z0-9_-]{43}$`));
  const v = await open(r.base);
  assert.equal(v.status, 200);
  assert.equal(path.basename(v.file), 'heat.mp4');
  assert.equal(v.headers['Access-Control-Allow-Origin'], 'https://movies.example.com', 'only the club may fetch it');
  for (const name of ['master.m3u8', 'v1080.m3u8', 'v1080.mp4'])
    assert.equal((await open(r.base, name)).status, 200, name);
  for (const name of ['../club.db', 'subs.vtt', 'v1080.mp4.bak', 'index.html'])
    assert.equal((await open(r.base, name)).status, 404, name);
  assert.equal((await open(`${VIDEO}/v/${'A'.repeat(43)}`)).status, 404, 'a made-up pass');
});

test('the pass is stored only as a hash, tied to the sign-in', async () => {
  const r = await newPass();
  const pass = r.base.split('/v/')[1];
  const row = db.prepare('SELECT * FROM video_passes WHERE hash = ?').get(sha(pass));
  assert.ok(row);
  assert.equal(row.session, sha(bo.token));
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM video_passes').all()).includes(pass), false);
});

test('signing out ends the pass straight away', async () => {
  const carl = addUser('Carl');
  const r = await newPass(carl);
  assert.equal((await open(r.base)).status, 200);
  await call(carl, 'POST', '/api/logout', {});
  assert.equal((await open(r.base)).status, 404);
});

test('a member gets no pass for a movie the club hasn’t picked; an admin does', async () => {
  assert.equal((await call(bo, 'POST', `/api/video/${unpicked}/pass`, {})).status, 404);
  const r = await newPass(admin, unpicked);
  assert.equal((await open(r.base)).status, 200);
});

test('a pass used from too many places has been shared, and is switched off', async () => {
  const r = await newPass();
  for (const from of ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.4'])
    assert.equal((await open(r.base, 'video.mp4', from)).status, 200, from);
  assert.equal((await open(r.base, 'video.mp4', '198.51.100.5')).status, 404);
  assert.equal((await open(r.base, 'video.mp4', '198.51.100.1')).status, 404, 'and it stays off');
});

test('the video address serves the video and TV links only, never the club’s pages', async () => {
  assert.equal((await call(bo, 'GET', '/api/state', null, onVideo)).status, 404);
  assert.equal((await call(null, 'GET', '/', null, onVideo)).status, 404);
  assert.equal((await call(null, 'GET', '/auth/login', null, onVideo)).status, 404);
  const check = await call(null, 'GET', '/v/check', null, onVideo);
  assert.deepEqual(check.body, { vhsVideo: true, throughCloudflare: false });
  const viaCf = await call(null, 'GET', '/v/check', null, { ...onVideo, 'cf-ray': '8abc-EWR' });
  assert.equal(viaCf.body.throughCloudflare, true, 'the Settings check can tell Cloudflare is still in the way');
  assert.equal((await call(bo, 'GET', '/api/state')).status, 200, 'the club’s own address is unchanged');
});

test('TV links point at the video address too', async () => {
  const r = (await call(bo, 'POST', `/api/cast/${heat}`, { device: 'TV' })).body;
  assert.ok(r.url.startsWith(`${VIDEO}/cast/`), r.url);
  const pass = r.url.split('/cast/')[1].split('/')[0];
  assert.equal(
    (await call(null, 'GET', `/cast/${pass}/video.mp4`, null, { ...onVideo, 'x-real-ip': '198.51.100.9' })).status,
    200,
  );
});

test('removing a member deletes their passes', async () => {
  const dee = addUser('Dee');
  await newPass(dee);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM video_passes WHERE user_id = ?').get(dee.id).n > 0);
  assert.equal((await call(admin, 'DELETE', `/api/members/${dee.id}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM video_passes WHERE user_id = ?').get(dee.id).n, 0);
});

test('clearing the address puts video back on the club’s own address', async () => {
  assert.equal((await call(admin, 'PUT', '/api/admin/settings', { videoUrl: '' })).status, 200);
  assert.deepEqual(await newPass(), { base: null });
  assert.equal(
    (await call(null, 'GET', '/v/check', null, onVideo)).status,
    200,
    'no longer a video address: an ordinary request',
  );
});
