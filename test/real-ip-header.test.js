// REAL_IP_HEADER names the header the proxy fills in; nothing else is trusted for the visitor's address.
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = 'x-real-ip';
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

(async () => {
  const ann = addUser('Ann', { admin: true });
  const visitor = async (headers) => (await call(ann, 'GET', '/api/admin/status', null, headers)).body.visitor;
  let v = await visitor({ 'x-real-ip': '198.51.100.7', 'cf-connecting-ip': '1.2.3.4', 'cf-ray': 'abc' });
  assert.equal(v.ip, '198.51.100.7', 'the named header wins');
  assert.equal(v.viaCloudflare, true);
  assert.equal(v.cloudflareAddr, false);
  v = await visitor({ 'x-real-ip': '172.68.10.20' });
  assert.equal(v.cloudflareAddr, true, 'a Cloudflare address is spotted');
  v = await visitor({ 'x-real-ip': '2606:4700:10::1' });
  assert.equal(v.cloudflareAddr, true);
  v = await visitor({ 'x-real-ip': 'junk' });
  assert.equal(v.ip, '203.0.113.5', 'a bad header falls back to the connection');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
