// Posters: one that announces it's over 5 MB isn't downloaded at all; one that turns out bigger stops downloading at
// 5 MB; and a poster that can't be had shows the "Movie poster unavailable" picture instead of a broken image.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ReadableStream } = require('node:stream/web');
const { createPosterCache } = require('../src/posters');

const MB = 1024 * 1024;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vhs-posters-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const URL_ = (n) => `https://image.tmdb.org/t/p/w342/${n}.jpg`;

// a reply whose body arrives in 1 MB pieces; counts how much was actually read
function reply({ size, announce }) {
  const stats = { read: 0, cancelled: false };
  let sent = 0;
  const body = new ReadableStream(
    {
      pull(c) {
        if (sent >= size) return c.close();
        const n = Math.min(MB, size - sent);
        sent += n;
        stats.read += n;
        c.enqueue(new Uint8Array(n));
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  ); // nothing is sent until it's asked for
  const headers = { 'content-type': 'image/jpeg', ...(announce ? { 'content-length': String(announce) } : {}) };
  return { stats, res: { ok: true, status: 200, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, body } };
}

test('announced as over 5 MB: refused before any of it is downloaded', async () => {
  const r = reply({ size: 50 * MB, announce: 50 * MB });
  const p = createPosterCache({ dir, fetchImpl: async () => r.res });
  await assert.rejects(p.get(URL_('huge')), /No poster/);
  assert.equal(r.stats.read, 0);
  assert.equal(r.stats.cancelled, true);
});

test('bigger than it says (or says nothing): the download stops just past 5 MB', async () => {
  const r = reply({ size: 50 * MB });
  const p = createPosterCache({ dir, fetchImpl: async () => r.res });
  await assert.rejects(p.get(URL_('liar')), /No poster/);
  assert.ok(r.stats.read <= 7 * MB, `read ${r.stats.read / MB} MB`);
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => !f.endsWith('.part')),
    [],
    'nothing kept',
  );
});

test('a normal poster is kept', async () => {
  const r = reply({ size: 200 * 1024, announce: 200 * 1024 });
  const p = createPosterCache({ dir, fetchImpl: async () => r.res });
  const got = await p.get(URL_('fine'));
  assert.equal(fs.statSync(got.file).size, 200 * 1024);
});
