// One viewer stays one stream on the live Streams page when their device switches to a fresh private IPv6 address
// mid-movie (a normal privacy feature). Two different homes are still two streams.
Object.assign(process.env, {
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_ISSUER: 'https://auth.example.com/app/',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'admins',
});
const test = require('node:test');
const assert = require('node:assert/strict');
const { meter, meterResponse } = require('../src/stream-meter');

const fakeReq = (ip) => ({ ip, headers: {}, socket: { remoteAddress: ip }, get: () => '' });
const fakeRes = () => ({ write() {}, end() {} });
const info = { userId: 7, username: 'Bo', movieId: 3, title: 'Heat', kind: 'browser', device: 'Chrome on Mac' };
const send = (ip, bytes) => {
  const res = fakeRes();
  meterResponse(fakeReq(ip), res, info);
  res.end(Buffer.alloc(bytes));
};
const bosStreams = () => [...meter.streams.values()].filter((s) => s.userId === 7);

test('a fresh private address in the same home: still one stream', () => {
  meter.streams.clear();
  send('2001:db8:1234:5678:a1b2:c3d4:e5f6:1111', 1000);
  send('2001:db8:1234:5678:9999:8888:7777:2222', 500); // a few hours later, new private address
  assert.equal(bosStreams().length, 1);
  assert.equal(bosStreams()[0].bytes, 1500);
});

test('another home (different network): a separate stream', () => {
  meter.streams.clear();
  send('2001:db8:1234:5678::1', 1000);
  send('2001:db8:aaaa:bbbb::1', 1000);
  assert.equal(bosStreams().length, 2);
});

test('no address is kept, only a tag', () => {
  meter.streams.clear();
  send('2001:db8:1234:5678::1', 10);
  assert.doesNotMatch(JSON.stringify([...meter.streams.keys()]), /2001|db8/);
});
