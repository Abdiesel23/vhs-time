// A TV link works from at most 2 places, and a place is a home's network: its IPv4 address, or its IPv6 /64. So a TV
// that uses both, or whose IPv6 address changes during the movie, keeps playing; a link passed to another home is still
// switched off. And a link only opens the prepared MP4 and the subtitles, nothing else.
process.env.AUTO_CLEANUP = 'false';
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = 'x-real-ip';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const { call, addUser, db, ROOT } = require('./helpers/harness');
const { networkOf } = require(path.join(ROOT, 'src', 'web.js'));

const bo = addUser('Bo');
fs.writeFileSync(path.join(process.env.MEDIA_DIR, 'heat.mp4'), Buffer.alloc(100_000, 1));
const heat = Number(
  db
    .prepare(
      "INSERT INTO movies (tmdb_id, title, year, used, file, prep_status) VALUES (9, 'Heat', 1995, 1, 'heat.mp4', 'ready')",
    )
    .run().lastInsertRowid,
);
db.prepare("INSERT INTO weeks (status, movie_id, picked_at) VALUES ('watching', ?, datetime('now'))").run(heat);

const newLink = async () => (await call(bo, 'POST', `/api/cast/${heat}`, { device: 'Living room' })).body.pass;
const play = (pass, from, name = 'video.mp4') =>
  call(null, 'GET', `/cast/${pass}/${name}`, null, { 'x-real-ip': from });

test("one home's addresses count as one network, however they're written", () => {
  const home = '2001:db8:abcd:12::/64';
  for (const ip of ['2001:db8:abcd:12:a1b2:c3d4:e5f6:789', '2001:db8:abcd:12::1', '2001:0DB8:ABCD:0012:ffff::9'])
    assert.equal(networkOf(ip), home, ip);
  assert.notEqual(networkOf('2001:db8:abcd:13::1'), home, 'the next network along is another home');
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7', 'IPv4: the address itself');
});

test('a TV using IPv4 and IPv6, with its IPv6 address changing, keeps playing; another home switches it off', async () => {
  const pass = await newLink();
  for (const from of [
    '198.51.100.40', // the home's IPv4 address
    '2001:db8:abcd:12:1111:2222:3333:4444', // the TV over IPv6
    '198.51.100.40',
    '2001:db8:abcd:12:9999:8888:7777:6666', // a few hours later, a new IPv6 address (same home)
    '2001:db8:abcd:12::5',
  ])
    assert.equal((await play(pass, from)).status, 200, `still playing from ${from}`);
  assert.equal(db.prepare('SELECT revoked FROM cast_passes WHERE user_id = ?').get(bo.id).revoked, 0);

  assert.equal((await play(pass, '203.0.113.99')).status, 404, "another home's IPv4: a third place");
  assert.equal((await play(pass, '198.51.100.40')).status, 404, 'and it stays off');
});

test("another home's IPv6 network is a third place too", async () => {
  const pass = await newLink();
  assert.equal((await play(pass, '198.51.100.41')).status, 200);
  assert.equal((await play(pass, '2001:db8:aaaa:1::2')).status, 200);
  assert.equal((await play(pass, '2001:db8:bbbb:1::2')).status, 404);
});

test('a link opens the prepared MP4 and the subtitles only', async () => {
  const pass = await newLink();
  assert.equal((await play(pass, '198.51.100.42')).status, 200);
  for (const name of ['index.m3u8', 'v720.mp4', 'v1080.mp4', 'master.m3u8', 'video.mp4.bak'])
    assert.equal((await play(pass, '198.51.100.42', name)).status, 404, name);
});
