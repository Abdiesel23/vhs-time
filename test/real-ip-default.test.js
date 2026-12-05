// Without REAL_IP_HEADER, a CF-Connecting-IP header sent by anyone is ignored.
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = '';
const assert = require('node:assert/strict');
const { call, addUser } = require('./helpers/harness');

(async () => {
  const ann = addUser('Ann', { admin: true });
  const v = (await call(ann, 'GET', '/api/admin/status', null, { 'cf-connecting-ip': '1.2.3.4' })).body.visitor;
  assert.equal(v.ip, '203.0.113.5');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
