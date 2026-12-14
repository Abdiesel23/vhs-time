// The page's scripts are served under a tag made from their contents (/js/<tag>/main.js), so after an update no cache
// can hand out an old module next to new ones (an old home.js with a new main.js stopped the page: a blank screen).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, ROOT } = require('./helpers/harness');

const JS = path.join(ROOT, 'public', 'js');
let tag;

test('the page loads main.js from a folder named by the scripts tag', async () => {
  const r = await call(null, 'GET', '/');
  assert.equal(r.status, 200);
  assert.equal(r.headers['Cache-Control'], 'no-cache', 'the page itself is always checked');
  const m = /src="\/js\/([0-9a-f]{10})\/main\.js"/.exec(r.body);
  assert.ok(m, 'main.js is under a tag');
  tag = m[1];
  assert.doesNotMatch(r.body, /src="\/js\/main\.js/, 'no untagged address left');
});

test('every module under the current tag: the right file, kept for a year', async () => {
  for (const name of fs.readdirSync(JS).filter((f) => f.endsWith('.js'))) {
    const r = await call(null, 'GET', `/js/${tag}/${name}`);
    assert.equal(r.file, path.join(JS, name), name);
    assert.equal(r.headers['Cache-Control'], 'public, max-age=31536000, immutable', name);
  }
});

test('an older tag (a page opened before an update) gets the current files, checked again each time', async () => {
  const r = await call(null, 'GET', '/js/0123456789/home.js');
  assert.equal(r.file, path.join(JS, 'home.js'));
  assert.equal(r.headers['Cache-Control'], 'no-cache');
});

test('only module files from the js folder: nothing else, and no way out of it', async () => {
  for (const p of [
    `/js/${tag}/..%2F..%2Fserver.js`,
    `/js/${tag}/../style.css`,
    `/js/${tag}/nope.js`,
    `/js/${tag}/main.js.map`,
    `/js/${tag}/Main.JS`,
    '/js/bad tag!/main.js',
  ]) {
    const r = await call(null, 'GET', p);
    assert.ok(!r.file || r.file.startsWith(JS + path.sep), `${p} -> ${r.file}`);
    assert.notEqual(r.headers['Cache-Control'], 'public, max-age=31536000, immutable', p);
  }
});

test('modules load each other by relative names, so the tag reaches every one of them', () => {
  const bad = [];
  for (const name of fs.readdirSync(JS).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(JS, name), 'utf8');
    for (const m of src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm))
      if (!/^\.\/[a-z0-9-]+\.js$/.test(m[1])) bad.push(`${name}: ${m[1]}`);
    if (/\bimport\s*\(/.test(src)) bad.push(`${name}: loads a module later (import()), which would need the tag too`);
    if (/['"`]\/js\//.test(src)) bad.push(`${name}: names a /js/ address directly`);
  }
  assert.deepEqual(bad, []);
});
