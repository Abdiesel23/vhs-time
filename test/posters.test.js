// Posters through the app: only known poster hosts are fetched, each poster once, and old copies are cleaned up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  os = require('os'),
  path = require('path');
const { createPosterCache } = require('../src/posters');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posters-'));
let fetches = 0;
const image = (type, size = 1000) => ({
  ok: true,
  headers: { get: () => type },
  arrayBuffer: async () => new Uint8Array(size).fill(7).buffer,
});
const fetchImpl = async (url) => {
  fetches++;
  await new Promise((r) => setTimeout(r, 20));
  if (url.includes('notimage')) return image('text/html');
  if (url.includes('huge')) return image('image/jpeg', 6 * 1024 * 1024);
  if (url.includes('missing'))
    return { ok: false, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new ArrayBuffer(0) };
  return image(url.endsWith('.png') ? 'image/png' : 'image/jpeg');
};
const posters = createPosterCache({ dir, fetchImpl });
const TMDB = 'https://image.tmdb.org/t/p/w342/abc.jpg';

test("pages get the app's own address, and only for known poster hosts", () => {
  assert.equal(posters.local(TMDB), `/img/poster?u=${encodeURIComponent(TMDB)}`);
  assert.equal(posters.local('https://m.media-amazon.com/images/M/x.jpg').startsWith('/img/poster?u='), true);
  assert.equal(posters.local('/poster/7'), '/poster/7', 'a poster saved in the media folder stays as it is');
  for (const u of [
    'http://image.tmdb.org/t/p/x.jpg',
    'https://evil.example.com/x.jpg',
    'https://image.tmdb.org.evil.com/x.jpg',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '',
    null,
  ])
    assert.equal(posters.local(u), null, String(u));
});

test('a poster is fetched once, even when asked for twice at the same moment', async () => {
  const [a, b] = await Promise.all([posters.get(TMDB), posters.get(TMDB)]);
  assert.equal(fetches, 1);
  assert.equal(a.file, b.file);
  assert.equal(a.type, 'image/jpeg');
  await posters.get(TMDB);
  assert.equal(fetches, 1, 'kept copy used');
  const png = await posters.get('https://image.tmdb.org/t/p/w342/p.png');
  assert.equal(png.type, 'image/png');
});

test('anything that is not a reasonable image from a known host is refused', async () => {
  for (const u of [
    'https://evil.example.com/x.jpg',
    'https://image.tmdb.org/t/p/notimage.jpg',
    'https://image.tmdb.org/t/p/huge.jpg',
    'https://image.tmdb.org/t/p/missing.jpg',
  ])
    await assert.rejects(posters.get(u), /poster/i, u);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.part')), 'no half-written files');
});

test('the clean-up removes copies unused for 30 days', async () => {
  const { file } = await posters.get('https://image.tmdb.org/t/p/w342/old.jpg');
  const old = new Date(Date.now() - 31 * 864e5);
  fs.utimesSync(file, old, old);
  posters.prune();
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync((await posters.get(TMDB)).file), true, 'recent copies stay');
});
