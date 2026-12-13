// Subtitle files saved in UTF-16 (some Windows tools do) are accepted and shown properly, in either byte order.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, db } = require('./helpers/harness');
const { hasTimings } = require('../src/subtitles');

const SRT = '1\r\n00:00:01,000 --> 00:00:03,000\r\nCafé crème — naïve\r\n';
const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SRT, 'utf16le')]);
const be = Buffer.from(le.subarray(2)).swap16();
const beFile = Buffer.concat([Buffer.from([0xfe, 0xff]), be]);

test('UTF-16 files are recognised as subtitles, either way round; other files are not', () => {
  assert.equal(hasTimings(le), true);
  assert.equal(hasTimings(beFile), true);
  assert.equal(hasTimings(Buffer.from(SRT)), true, 'UTF-8 as before');
  assert.equal(hasTimings(Buffer.from('not subtitles')), false);
});

test('a UTF-16 file next to the video plays with the right accents, and one can be uploaded', async () => {
  const ann = addUser('Ann', { admin: true });
  const media = process.env.MEDIA_DIR;
  fs.mkdirSync(path.join(media, 'Amelie (2001)'), { recursive: true });
  fs.writeFileSync(path.join(media, 'Amelie (2001)', 'Amelie.mp4'), 'video');
  const id = Number(
    db
      .prepare(
        "INSERT INTO movies (tmdb_id, title, year, file, used, prep_status) VALUES (194, 'Amelie', 2001, ?, 1, 'ready')",
      )
      .run('Amelie (2001)/Amelie.mp4').lastInsertRowid,
  );
  fs.writeFileSync(path.join(media, 'Amelie (2001)', 'Amelie.en.srt'), le);
  let vtt = (await call(ann, 'GET', `/subs/${id}`)).body;
  assert.match(String(vtt), /^WEBVTT\n\n1\n00:00:01\.000 --> 00:00:03\.000\nCafé crème — naïve\n$/);

  const up = await call(ann, 'POST', `/api/movies/${id}/subs/upload`, {
    name: 'amelie.srt',
    data: beFile.toString('base64'),
  });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  vtt = (await call(ann, 'GET', `/subs/${id}`)).body;
  assert.match(String(vtt), /Café crème — naïve/);
});
