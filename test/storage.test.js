// Video storage on Cloudflare R2: prepared videos are copied to a bucket and played from there with signed links, and
// the bucket is kept in step with the club (this round's and last round's movies only). R2 is stood in for by a small
// in-memory S3 that answers the calls the app makes.
process.env.AUTO_CLEANUP = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');

// ── a pretend R2 ──
const bucket = new Map(); // key -> Buffer
const uploads = new Map(); // upload id -> Map(part -> Buffer)
const calls = [];
let refuse = null; // a status to answer everything with (a bad key, say)
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const [, name, ...rest] = u.pathname.split('/');
  const key = decodeURIComponent(rest.join('/'));
  const q = u.searchParams;
  const method = opts.method || 'GET';
  calls.push({ method, key, query: Object.fromEntries(q), auth: (opts.headers || {}).Authorization || '' });
  const reply = (status, text = '', headers = {}) =>
    new Response(method === 'HEAD' || status === 204 ? null : text, { status, headers });
  if (u.host !== '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com' || name !== 'club-videos')
    return reply(404, '<Error><Code>NoSuchBucket</Code></Error>');
  if (refuse)
    return reply(refuse, `<Error><Code>${refuse === 403 ? 'InvalidAccessKeyId' : 'InternalError'}</Code></Error>`);
  if (!/^AWS4-HMAC-SHA256 Credential=AKEY\//.test(calls.at(-1).auth))
    return reply(403, '<Error><Code>AccessDenied</Code></Error>');
  const body = opts.body ? Buffer.from(opts.body) : Buffer.alloc(0);
  if (method === 'POST' && q.has('uploads')) {
    const id = `up${uploads.size + 1}`;
    uploads.set(id, new Map());
    return reply(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
  }
  if (method === 'PUT' && q.has('partNumber')) {
    uploads.get(q.get('uploadId')).set(Number(q.get('partNumber')), body);
    return reply(200, '', { etag: `"p${q.get('partNumber')}"` });
  }
  if (method === 'POST' && q.has('uploadId')) {
    const parts = uploads.get(q.get('uploadId'));
    bucket.set(key, Buffer.concat([...parts.keys()].sort((a, b) => a - b).map((n) => parts.get(n))));
    return reply(200, '<CompleteMultipartUploadResult></CompleteMultipartUploadResult>');
  }
  if (method === 'DELETE' && q.has('uploadId')) return reply(204);
  if (method === 'PUT') {
    bucket.set(key, body);
    return reply(200, '', { etag: '"x"' });
  }
  if (method === 'GET' && !key) {
    const keys = [...bucket.keys()].filter((k) => k.startsWith(q.get('prefix') || ''));
    return reply(
      200,
      `<ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`,
    );
  }
  if (method === 'GET')
    return bucket.has(key)
      ? reply(200, bucket.get(key).toString())
      : reply(404, '<Error><Code>NoSuchKey</Code></Error>');
  if (method === 'DELETE') {
    bucket.delete(key);
    return reply(204);
  }
  return reply(400);
};

const { call, addUser, db, ROOT, tick } = require('./helpers/harness');
const { createR2, sign, endpointOf } = require(path.join(ROOT, 'src', 'r2.js'));

const admin = addUser('Ann', { admin: true });
const bo = addUser('Bo');
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const R2 = `https://${ACCOUNT}.r2.cloudflarestorage.com`;
const CONVERTED = path.join(process.env.DATA_DIR, 'converted');

const movie = (title, file, hlsDir) => {
  fs.writeFileSync(path.join(process.env.MEDIA_DIR, file), Buffer.alloc(40_000, 7));
  if (hlsDir) {
    fs.mkdirSync(path.join(CONVERTED, hlsDir), { recursive: true });
    fs.writeFileSync(
      path.join(CONVERTED, hlsDir, 'master.m3u8'),
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv720.m3u8\n',
    );
    fs.writeFileSync(
      path.join(CONVERTED, hlsDir, 'v720.m3u8'),
      '#EXTM3U\n#EXT-X-MAP:URI="v720.mp4",BYTERANGE="800@0"\n#EXTINF:6,\n#EXT-X-BYTERANGE:9000@800\nv720.mp4\n',
    );
    fs.writeFileSync(path.join(CONVERTED, hlsDir, 'v720.mp4'), Buffer.alloc(30_000, 3));
  }
  return Number(
    db
      .prepare(
        `INSERT INTO movies (tmdb_id, title, year, used, file, prep_status, hls_dir, hls_levels) VALUES (?, ?, 1990, 1, ?, 'ready', ?, ?)`,
      )
      .run(Math.floor(Math.random() * 1e9), title, file, hlsDir || null, hlsDir ? '[720]' : null).lastInsertRowid,
  );
};
const heat = movie('Heat', 'heat.mp4', 'hls-heat');
const alien = movie('Alien', 'alien.mp4');
const round = (id) =>
  db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(id);
round(alien);
round(heat);
const settle = async () => {
  await tick(60_000);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  await tick(60_000);
};
const where = async (who = bo, id = heat) => (await call(who, 'POST', `/api/video/${id}/pass`, {})).body;

test('requests are signed the way Amazon S3 (and so R2) expects: the published example signatures', () => {
  const k = {
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    date: new Date('2013-05-24T00:00:00Z'),
  };
  const host = 'examplebucket.s3.amazonaws.com';
  // "Example: GET Object" (Authorization header) and the presigned URL example, from Amazon's Signature Version 4 docs
  const h = sign({
    ...k,
    method: 'GET',
    host,
    path: '/test.txt',
    headers: { Range: 'bytes=0-9' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  });
  assert.equal(h.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  const l = sign({ ...k, method: 'GET', host, path: '/test.txt', link: 86400 });
  assert.equal(l.signature, 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
});

test('the account ID becomes R2’s address; anything else is refused with a message', () => {
  assert.equal(endpointOf(ACCOUNT.toUpperCase()), R2);
  assert.equal(endpointOf(`${R2}/`), R2);
  for (const bad of ['nope', 'http://x.r2.cloudflarestorage.com', `${R2}/bucket`])
    assert.throws(() => endpointOf(bad), /account ID/);
});

test('a big file goes up in parts, put back together in order; a part that fails is tried again', async () => {
  const store = createR2(
    { endpoint: R2, bucket: 'club-videos', accessKey: 'AKEY', secretKey: 's' },
    { partBytes: 10_000 },
  );
  const file = path.join(process.env.MEDIA_DIR, 'big.bin');
  fs.writeFileSync(file, Buffer.from(Array.from({ length: 25_000 }, (_, i) => i % 251)));
  let failOnce = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (failOnce && /partNumber=2/.test(url)) {
      failOnce = false;
      throw new Error('connection reset');
    }
    return real(url, opts);
  };
  const seen = [];
  try {
    await store.upload('t/big.bin', file, 'video/mp4', (f) => seen.push(f));
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(bucket.get('t/big.bin'), fs.readFileSync(file));
  assert.deepEqual(
    seen.map((f) => Math.round(f * 100)),
    [40, 80, 100],
  );
  assert.equal(calls.filter((c) => c.query.partNumber).length, 3, 'the failed part was sent again (it never arrived)');
  bucket.delete('t/big.bin');
});

test('with storage off, nothing changes: no links, no uploads, no extra address in the page policy', async () => {
  assert.deepEqual(await where(), { base: null });
  assert.equal((await call(bo, 'GET', '/api/state')).body.videoStorage, false);
  await settle();
  assert.equal(bucket.size, 0);
  assert.doesNotMatch(
    (await call(bo, 'GET', '/api/state')).headers['Content-Security-Policy'],
    /r2\.cloudflarestorage/,
  );
});

test('only an admin sets it up; it can’t be switched on half filled in, and the secret is never sent back', async () => {
  const s = { enabled: true, account: ACCOUNT, bucket: 'club-videos', accessKey: 'AKEY', secret: '' };
  assert.equal((await call(bo, 'PUT', '/api/admin/settings', { storage: s })).status, 403);
  const half = await call(admin, 'PUT', '/api/admin/settings', { storage: s });
  assert.equal(half.status, 400);
  assert.match(half.body.error, /secret/);
  assert.equal(
    (await call(admin, 'PUT', '/api/admin/settings', { storage: { ...s, bucket: 'Bad_Name' } })).status,
    400,
  );
  const ok = await call(admin, 'PUT', '/api/admin/settings', { storage: { ...s, secret: 'SHHH-secret' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.storage.hasSecret, true);
  assert.doesNotMatch(JSON.stringify(ok.body), /SHHH/);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM settings').all()), /SHHH/, 'kept encrypted');
});

test('the check puts a file in the bucket, reads it back, and hands the browser a link to try', async () => {
  assert.equal((await call(bo, 'POST', '/api/admin/storage/test', {})).status, 403);
  const r = await call(admin, 'POST', '/api/admin/storage/test', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.link.startsWith(`${R2}/club-videos/vhs-time/check.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256`));
  assert.match(r.body.link, /X-Amz-Expires=300&/);
  refuse = 403;
  const bad = await call(admin, 'POST', '/api/admin/storage/test', {});
  refuse = null;
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /refused the key/);
});

test('this round’s and last round’s movies are uploaded, quality levels too', async () => {
  await settle();
  const keys = [...bucket.keys()].filter((k) => !k.endsWith('check.txt')).sort();
  assert.equal(keys.length, 3, keys.join());
  assert.ok(keys.some((k) => /^vhs-time\/m\d+-[0-9a-f]{8}\/video\.mp4$/.test(k)));
  assert.ok(keys.some((k) => k.endsWith('/v720.mp4')));
  const heatKey = keys.find((k) => k.startsWith(`vhs-time/m${heat}-`) && k.endsWith('video.mp4'));
  assert.deepEqual(bucket.get(heatKey), fs.readFileSync(path.join(process.env.MEDIA_DIR, 'heat.mp4')));
  const view = (await call(admin, 'GET', '/api/admin/settings')).body.storage;
  assert.deepEqual(
    view.stored.map((r) => r.status),
    ['ready', 'ready'],
  );
  assert.equal((await call(bo, 'GET', '/api/state')).body.videoStorage, true);
});

test('a member’s player gets signed links to storage; the levels’ playlists point at R2', async () => {
  const r = await where();
  assert.ok(r.storage, JSON.stringify(r));
  assert.ok(r.storage.single.startsWith(`${R2}/club-videos/vhs-time/m${heat}-`));
  assert.match(r.storage.single, /X-Amz-Expires=21600&/, 'good for 6 hours');
  assert.equal(r.storage.master, `/storage/${heat}/master.m3u8`);
  const master = await call(bo, 'GET', `/storage/${heat}/master.m3u8`);
  assert.match(master.body, /^v720\.m3u8$/m, 'the master playlist is as is');
  const level = await call(bo, 'GET', `/storage/${heat}/v720.m3u8`);
  assert.equal(level.status, 200);
  const links = level.body.match(/https:\/\/\S+?(?="|\n)/g);
  assert.equal(links.length, 2);
  assert.equal(new Set(links).size, 1, 'one link per file');
  assert.ok(links[0].startsWith(`${R2}/club-videos/vhs-time/m${heat}-`) && links[0].includes('/v720.mp4?'));
  assert.equal((await call(null, 'GET', `/storage/${heat}/v720.m3u8`)).status, 401, 'playlists need a sign-in');
  assert.equal((await call(bo, 'GET', `/storage/${heat}/../x.m3u8`)).status, 404);
  const csp = (await call(bo, 'GET', '/api/state')).headers['Content-Security-Policy'];
  assert.match(csp, new RegExp(`media-src 'self' blob: ${R2};`));
  assert.match(csp, new RegExp(`connect-src 'self'[^;]* ${R2};`));
});

test('a TV link sends the TV on to storage', async () => {
  const c = (await call(bo, 'POST', `/api/cast/${heat}`, { device: 'Living room' })).body;
  const pass = c.url.split('/cast/')[1].split('/')[0];
  const r = await call(null, 'GET', `/cast/${pass}/video.mp4`);
  assert.equal(r.status, 302);
  assert.ok(r.headers.location.startsWith(`${R2}/club-videos/vhs-time/m${heat}-`));
  await call(admin, 'POST', '/api/admin/cast/revoke-all', {});
  assert.equal((await call(null, 'GET', `/cast/${pass}/video.mp4`)).status, 404, 'a revoked link still stops');
});

test('storage viewers show on the Streams page, estimated from their position reports', async () => {
  const report = (seconds) =>
    call(
      bo,
      'PUT',
      `/api/movies/${heat}/position`,
      { seconds, via: 'storage', level: '720p', duration: 600 },
      { 'user-agent': 'iPhone Safari/605' },
    );
  await report(100);
  const realNow = Date.now;
  Date.now = () => realNow() + 10_000; // ten seconds later
  let s;
  try {
    await report(110);
    s = (await call(admin, 'GET', '/api/admin/streams')).body;
  } finally {
    Date.now = realNow;
  }
  const mine = s.streams.find((x) => x.estimated);
  assert.ok(mine, JSON.stringify(s.streams));
  assert.match(mine.quality, /720p · from storage, estimated/);
  assert.ok(mine.bytes > 0 && mine.bps > 0, 'counted something');
  assert.ok(mine.bytes <= 30_000, 'no more than 10 seconds’ worth of a 600-second, 30 KB file');
  assert.equal(s.totalBps, 0, 'not part of what this server sent');
});

test('a new round: the movie from two rounds back is deleted from storage', async () => {
  const third = movie('Ran', 'ran.mp4');
  round(third);
  await settle();
  const ids = [...bucket.keys()].filter((k) => !k.endsWith('check.txt')).map((k) => Number(/m(\d+)-/.exec(k)[1]));
  assert.ok(!ids.includes(alien), 'Alien is gone');
  assert.ok(ids.includes(heat) && ids.includes(third));
  assert.equal((await where(bo, alien)).storage, null);
});

test('a movie prepared again is uploaded again, and the old copy deleted', async () => {
  const before = [...bucket.keys()].find((k) => k.startsWith(`vhs-time/m${heat}-`));
  fs.writeFileSync(path.join(process.env.MEDIA_DIR, 'heat2.mp4'), Buffer.alloc(41_000, 8));
  db.prepare("UPDATE movies SET file = 'heat2.mp4' WHERE id = ?").run(heat);
  assert.equal((await where()).storage, null, 'the old copy is never handed out for the new file');
  await settle();
  const now = [...bucket.keys()].filter((k) => k.startsWith(`vhs-time/m${heat}-`));
  assert.ok(now.length && !now.includes(before));
  assert.equal(bucket.get(now.find((k) => k.endsWith('video.mp4'))).length, 41_000);
});

test('a failed upload shows in Settings and is tried again', async () => {
  const fourth = movie('Brazil', 'brazil.mp4');
  refuse = 500;
  round(fourth);
  await settle();
  let row = (await call(admin, 'GET', '/api/admin/settings')).body.storage.stored.find((r) => r.title === 'Brazil');
  assert.equal(row.status, 'failed');
  assert.match(row.error, /R2 upload failed/);
  assert.equal((await where(bo, fourth)).storage, null, 'plays from the server meanwhile');
  refuse = null;
  assert.equal((await call(admin, 'POST', '/api/admin/storage/sync', {})).status, 200);
  await settle();
  row = (await call(admin, 'GET', '/api/admin/settings')).body.storage.stored.find((r) => r.title === 'Brazil');
  assert.equal(row.status, 'ready');
});

test('switching storage off stops the links and empties the bucket', async () => {
  const ok = await call(admin, 'PUT', '/api/admin/settings', { storage: { enabled: false } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await where(), { base: null });
  await settle();
  assert.deepEqual(
    [...bucket.keys()].filter((k) => !k.endsWith('check.txt')),
    [],
  );
});
