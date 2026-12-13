// The background worker (public/sw.js): tapping a notification only ever opens a page of the club's own site, and the
// offline page's Try again works under the app's security rules (a plain link, no inline script).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORIGIN = 'https://movies.example.com';
function worker() {
  const handlers = {};
  const opened = [];
  const self = {
    location: new URL(ORIGIN + '/sw.js'),
    addEventListener: (type, fn) => (handlers[type] = fn),
    clients: { matchAll: async () => [], openWindow: async (u) => opened.push(u), claim: async () => {} },
    registration: {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8'), {
    self,
    URL,
    caches: {},
    fetch,
  });
  const tap = async (url) => {
    let job;
    handlers.notificationclick({ notification: { close() {}, data: { url } }, waitUntil: (p) => (job = p) });
    await job;
    return opened.pop();
  };
  return { tap };
}

test("a notification's page on the club's own site is opened", async () => {
  const w = worker();
  assert.equal(await w.tap('/'), ORIGIN + '/');
  assert.equal(await w.tap('/#/watch'), ORIGIN + '/#/watch');
});

test('an address on another site, or not an address, opens the club instead', async () => {
  const w = worker();
  for (const url of ['https://evil.net/x', `${ORIGIN}@evil.net/x`, `${ORIGIN}.evil.net/x`, 'http://[bad'])
    assert.equal(await w.tap(url), ORIGIN + '/', url);
});

test('the offline page has no inline script (the security rules would block it) and Try again is a link', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'offline.html'), 'utf8');
  assert.doesNotMatch(html, /\son\w+=|<script/i);
  assert.match(html, /<a class="btn" href="\/">Try again<\/a>/);
  assert.match(html, /Can't reach VHS Time right now/);
});
