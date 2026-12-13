// server.js: Radarr alerts reach admins only (never the club's Discord channel, which members read), the page may only
// connect, send forms and set its base address to this site, the big subtitle upload is only read for a signed-in
// admin, and the Unraid template restarts the app after a crash.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { call, addUser, ROOT, bodyReads } = require('./helpers/harness');

test("Radarr alerts aren't posted to Discord", () => {
  // The Radarr section of server.js (from its heading to the next one) never posts to Discord.
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const start = src.indexOf('// ───────────────────────── Radarr ─');
  const end = src.indexOf('// ─────────────────────────', start + 10);
  assert.ok(start > 0 && end > start);
  const section = src.slice(start, end);
  assert.match(section, /notifyAdmins/, 'this is the section with the alerts');
  assert.ok(!/discord\.post\(/.test(section), 'no Discord posts');
});

test('the page may only connect, send forms and set its base address to this site', async () => {
  const bo = addUser('Bo');
  const r = await call(bo, 'GET', '/api/state');
  const csp = r.headers['Content-Security-Policy'];
  const rule = (name) => (csp.match(new RegExp(`${name} ([^;]+)`)) || [])[1];
  assert.equal(rule('connect-src'), "'self' wss://movies.example.com", 'no ws: or wss: to anywhere');
  assert.equal(rule('form-action'), "'self'");
  assert.equal(rule('base-uri'), "'self'");
  assert.equal(rule('frame-ancestors'), "'none'");
});

test('the subtitle upload is refused before reading it, unless the sender is a signed-in admin', async () => {
  const path_ = '/api/movies/1/subs/upload';
  const bigReads = () => bodyReads.filter((r) => r.path === path_ && r.limit === '8mb').length;
  assert.equal((await call(null, 'POST', path_, { big: 'x' })).status, 401);
  assert.equal((await call(addUser('Cy'), 'POST', path_, { big: 'x' })).status, 403);
  assert.equal(bigReads(), 0, 'neither upload was read');
  const ann = addUser('Ann', { admin: true });
  assert.notEqual((await call(ann, 'POST', path_, {})).status, 401, 'an admin gets through to the route');
  assert.equal(bigReads(), 1, "the admin's upload is read");
});

test('the Unraid template restarts the app after a crash', () => {
  const xml = fs.readFileSync(path.join(ROOT, 'templates', 'vhs-time.xml'), 'utf8');
  assert.match(xml, /<ExtraParams>[^<]*--restart=unless-stopped[^<]*<\/ExtraParams>/);
});
