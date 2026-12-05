const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path'),
  { execFileSync } = require('child_process');
// a fake OpenSubtitles
const calls = [];
let mode = {};
const SRT = (t) => Buffer.from(`1\n00:00:01,000 --> 00:00:03,000\n${t}\n`);
global.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  calls.push({
    url: String(url),
    method: opts.method || 'GET',
    headers: opts.headers || {},
    body: opts.body ? JSON.parse(opts.body) : null,
  });
  const json = (status, b) => ({
    ok: status < 300,
    status,
    statusText: '',
    json: async () => b,
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  if (u.pathname === '/api/v1/login')
    return opts.body && JSON.parse(opts.body).password === 'pw'
      ? json(200, { token: 'TOK', base_url: 'vip-api.opensubtitles.com' })
      : json(401, { message: 'Invalid username/password' });
  if (u.pathname === '/api/v1/infos/user')
    return json(200, { data: { level: 'Sub leecher', remaining_downloads: 19 } });
  if (u.pathname === '/api/v1/subtitles')
    return json(200, {
      data: [
        {
          attributes: {
            release: 'Arrival.2016.720p.HDTV.x264-OTHER',
            download_count: 90000,
            language: 'en',
            files: [{ file_id: 11, file_name: 'a.srt' }],
          },
        },
        {
          attributes: {
            release: 'Arrival.2016.1080p.BluRay.x264-SPARKS',
            download_count: 3000,
            language: 'en',
            from_trusted: true,
            files: [{ file_id: 22, file_name: 'b.srt' }],
          },
        },
        {
          attributes: {
            release: 'Arrival 2016 forced',
            download_count: 99999,
            language: 'en',
            foreign_parts_only: true,
            files: [{ file_id: 33, file_name: 'c.srt' }],
          },
        },
        {
          attributes: {
            release: 'Arrival.2016.WEBRip',
            download_count: 50,
            language: 'en',
            moviehash_match: true,
            files: [{ file_id: 44, file_name: 'd.srt' }],
          },
        },
        {
          attributes: {
            release: 'Arrival machine',
            download_count: 70000,
            language: 'en',
            machine_translated: true,
            files: [{ file_id: 55, file_name: 'e.srt' }],
          },
        },
        { attributes: { release: 'no files' } },
      ],
    });
  if (u.pathname === '/api/v1/download') {
    if (mode.limit) return json(406, { message: 'You have downloaded your allowed 20 subtitles for 24h' });
    const id = JSON.parse(opts.body).file_id;
    return json(200, {
      link: mode.evil ? 'https://evil.example.com/x.srt' : `https://www.opensubtitles.com/download/${id}.srt`,
      file_name: `${id}.srt`,
      remaining: 18,
      reset_time_utc: '2026-12-02T00:00:00Z',
    });
  }
  if (u.hostname === 'www.opensubtitles.com') {
    const id = u.pathname.split('/').pop();
    const b = SRT(`line from ${id}`);
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  }
  return json(404, {});
};
const { call, addUser, db, tmp } = require('./helpers/harness');
const media = path.join(tmp, 'media');
(async () => {
  const ann = addUser('Ann', { admin: true }),
    bob = addUser('Bob');
  // a movie with a video file in a Radarr-style folder (big enough for the file hash)
  const rel = 'Arrival (2016)/Arrival (2016) Bluray-1080p.mkv';
  fs.mkdirSync(path.join(media, 'Arrival (2016)'), { recursive: true });
  fs.writeFileSync(path.join(media, rel), require('crypto').randomBytes(300000));
  const mid = Number(
    db
      .prepare(
        "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status) VALUES (329865, 'Arrival', 2016, ?, 1, 'ready')",
      )
      .run(rel).lastInsertRowid,
  );
  const sidecars = () =>
    fs
      .readdirSync(path.join(media, 'Arrival (2016)'))
      .filter((f) => /\.(srt|vtt)$/.test(f))
      .sort();

  // not set up yet; admins only
  let r = await call(ann, 'GET', `/api/movies/${mid}/subs`);
  assert.equal(r.status, 200);
  assert.equal(r.body.has, false);
  assert.equal(r.body.canAdd, true);
  assert.equal(r.body.search.configured, false);
  assert.equal((await call(bob, 'GET', `/api/movies/${mid}/subs`)).status, 403);
  r = await call(ann, 'GET', `/api/movies/${mid}/subs/search?lang=en`);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /API key/);

  // save the login in Settings: secrets aren't sent back
  r = await call(ann, 'PUT', '/api/admin/settings', {
    subtitles: { apiKey: 'KEY123', username: 'annie', password: 'pw' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.subtitles.hasApiKey, true);
  assert.equal(r.body.subtitles.username, 'annie');
  assert.equal(r.body.subtitles.hasPassword, true);
  assert.ok(
    !JSON.stringify(r.body).includes('KEY123') && !JSON.stringify(r.body).includes('"pw"'),
    'secrets stay on the server',
  );
  // saving the form again with empty key/password keeps them
  await call(ann, 'PUT', '/api/admin/settings', { subtitles: { apiKey: '', username: 'annie', password: '' } });
  assert.equal((await call(ann, 'GET', '/api/admin/settings')).body.subtitles.hasPassword, true);
  r = await call(ann, 'POST', '/api/admin/subtitles/test', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, true);
  assert.equal(r.body.remaining, 19);

  // search: right headers and parameters, closest match first
  calls.length = 0;
  r = await call(ann, 'GET', `/api/movies/${mid}/subs/search?lang=en`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sc = calls.find((c) => c.url.includes('/subtitles'));
  assert.equal(sc.headers['Api-Key'], 'KEY123');
  assert.match(sc.headers['User-Agent'], /VHS Time/);
  const q = new URL(sc.url).searchParams;
  assert.deepEqual([...q.keys()], ['languages', 'moviehash', 'tmdb_id', 'type'], 'alphabetical, as the API asks');
  const hash = execFileSync('python3', [
    '-c',
    `
import struct,os,sys
f=sys.argv[1];s=os.path.getsize(f);h=s
with open(f,'rb') as x:
  for p in (0,s-65536):
    x.seek(p);b=x.read(65536)
    for i in range(0,65536,8): h=(h+struct.unpack('<Q',b[i:i+8])[0])&0xFFFFFFFFFFFFFFFF
print('%016x'%h)`,
    path.join(media, rel),
  ])
    .toString()
    .trim();
  assert.equal(q.get('moviehash'), hash, 'file hash matches an independent implementation');
  assert.equal(r.body.hashUsed, true);
  const ids = r.body.results.map((x) => x.fileId);
  assert.deepEqual(ids.slice(0, 2), [44, 22], 'exact file match first, then the same release');
  assert.ok(
    ids.indexOf(33) > ids.indexOf(11) && ids.indexOf(55) > ids.indexOf(11),
    'foreign-only and machine-translated sink below normal ones',
  );
  assert.equal(ids.length, 5, 'a result with no file is skipped');
  assert.ok(r.body.results[0].why.includes('Matches your file exactly'));
  assert.ok(r.body.results[1].why.includes('Same release as your file'));
  assert.equal((await call(ann, 'GET', `/api/movies/${mid}/subs/search?lang=../x`)).status, 400);

  // download: signs in, uses the account's server, saves next to the video
  calls.length = 0;
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, {
    fileId: 22,
    lang: 'en',
    release: 'Arrival.2016.1080p.BluRay.x264-SPARKS',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.remaining, 18);
  assert.equal(r.body.has, true);
  assert.equal(r.body.source, 'file');
  const dl = calls.find((c) => c.url.includes('/download') && c.method === 'POST');
  assert.equal(dl.url, 'https://vip-api.opensubtitles.com/api/v1/download');
  assert.equal(dl.headers.Authorization, 'Bearer TOK');
  assert.deepEqual(dl.body, { file_id: 22, sub_format: 'srt' });
  assert.deepEqual(sidecars(), ['Arrival (2016) Bluray-1080p.en.srt']);
  assert.match(r.body.note, /OpenSubtitles: Arrival\.2016\.1080p\.BluRay/);
  r = await call(ann, 'GET', `/subs/${mid}`);
  assert.equal(r.status, 200);
  assert.match(r.body, /^WEBVTT/);
  assert.match(r.body, /line from 22/);
  r = await call(ann, 'GET', '/api/movies');
  assert.equal(r.body.find((m) => m.id === mid).subs.has, true);

  // replace: the old file goes, only the new one stays
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 44, lang: 'en' });
  assert.equal(r.status, 200);
  assert.deepEqual(sidecars(), ['Arrival (2016) Bluray-1080p.en.srt']);
  assert.match((await call(ann, 'GET', `/subs/${mid}`)).body, /line from 44/);
  // a Spanish one replaces it too (one subtitle track per movie)
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 11, lang: 'es' });
  assert.deepEqual(sidecars(), ['Arrival (2016) Bluray-1080p.es.srt']);

  // safety: an odd download address is refused; the daily limit is explained
  mode = { evil: true };
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 11 });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /unexpected download address/);
  mode = { limit: true };
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 11 });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /download limit/);
  mode = {};
  assert.equal((await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 'x' })).status, 400);
  assert.equal((await call(bob, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 11 })).status, 403);

  // upload your own
  const b64 = (s) => Buffer.from(s).toString('base64');
  assert.equal(
    (
      await call(ann, 'POST', `/api/movies/${mid}/subs/upload`, {
        name: 'x.txt',
        data: b64('1\n00:00:01,000 --> 00:00:02,000\nhi'),
      })
    ).status,
    400,
  );
  assert.equal(
    (await call(ann, 'POST', `/api/movies/${mid}/subs/upload`, { name: 'x.srt', data: b64('not subtitles at all') }))
      .status,
    400,
  );
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/upload`, {
    name: 'My Subs.vtt',
    data: b64('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\ncafé'),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sidecars(), ['Arrival (2016) Bluray-1080p.en.vtt']);
  assert.equal(r.body.note, 'Uploaded: My Subs.vtt');
  assert.match((await call(ann, 'GET', `/subs/${mid}`)).body, /café/);

  // delete: nothing left, including subtitles pulled out of the video
  fs.mkdirSync(path.join(process.env.DATA_DIR, 'converted'), { recursive: true });
  fs.writeFileSync(
    path.join(process.env.DATA_DIR, 'converted', 'inside.vtt'),
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\ninside',
  );
  db.prepare("UPDATE movies SET subs_file = 'inside.vtt' WHERE id = ?").run(mid);
  r = await call(ann, 'DELETE', `/api/movies/${mid}/subs`);
  assert.equal(r.status, 200);
  assert.equal(r.body.has, false);
  assert.deepEqual(sidecars(), []);
  assert.equal((await call(ann, 'GET', `/subs/${mid}`)).status, 404);
  assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, 'converted', 'inside.vtt')));

  // the original video was deleted after conversion (folder and all): adding subtitles still works
  fs.rmSync(path.join(media, 'Arrival (2016)'), { recursive: true });
  r = await call(ann, 'POST', `/api/movies/${mid}/subs/download`, { fileId: 22 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sidecars(), ['Arrival (2016) Bluray-1080p.en.srt']);
  r = await call(ann, 'GET', `/api/movies/${mid}/subs/search?lang=en`);
  assert.equal(r.status, 200);
  assert.equal(r.body.hashUsed, false, 'no hash without the original');

  // a movie without a file
  const m2 = Number(
    db.prepare("INSERT INTO movies (tmdb_id, title, year, used) VALUES (1, 'Heat', 1995, 1)").run().lastInsertRowid,
  );
  assert.equal((await call(ann, 'GET', `/api/movies/${m2}/subs`)).body.canAdd, false);
  assert.equal((await call(ann, 'POST', `/api/movies/${m2}/subs/download`, { fileId: 22 })).status, 400);
  // a path trick in the file name can't write outside the media folder
  db.prepare("UPDATE movies SET file = '../../etc/x.mkv' WHERE id = ?").run(m2);
  assert.equal(
    (
      await call(ann, 'POST', `/api/movies/${m2}/subs/upload`, {
        name: 'a.srt',
        data: b64('1\n00:00:01,000 --> 00:00:02,000\nx'),
      })
    ).status,
    400,
  );
  // a wrong password is reported clearly
  await call(ann, 'PUT', '/api/admin/settings', { subtitles: { password: 'nope' } });
  r = await call(ann, 'POST', '/api/admin/subtitles/test', {});
  assert.equal(r.status, 400);
  assert.match(r.body.error, /check the API key, username and password/);
  console.log('subtitle tests passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
