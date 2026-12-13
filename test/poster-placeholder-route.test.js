// A poster that can't be fetched shows "Movie poster unavailable" instead of a broken image; an address that isn't a
// poster at all is still just "not found".
const test = require('node:test');
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

const bo = addUser('Bo');
const realFetch = globalThis.fetch;
test.after(() => (globalThis.fetch = realFetch));

test("the movie database can't be reached: the placeholder picture, kept for an hour only", async () => {
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  const r = await call(bo, 'GET', `/img/poster?u=${encodeURIComponent('https://image.tmdb.org/t/p/w342/gone.jpg')}`);
  assert.equal(r.status, 200);
  assert.match(String(r.headers['content-type']), /image\/svg\+xml/);
  assert.equal(r.headers['Cache-Control'], 'private, max-age=3600');
  assert.match(String(r.file), /no-poster\.svg$/, 'the placeholder picture is what is sent');
});

test('not a poster address: still refused', async () => {
  const r = await call(bo, 'GET', `/img/poster?u=${encodeURIComponent('https://evil.example.com/x.jpg')}`);
  assert.equal(r.status, 404);
});
