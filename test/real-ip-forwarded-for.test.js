// REAL_IP_HEADER=x-forwarded-for is ignored (its first address is whatever the visitor sends): the address comes from
// TRUST_PROXY, which reads X-Forwarded-For from the end. The log says so at start.
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = 'X-Forwarded-For';
const assert = require('node:assert/strict');
const path = require('path');
const warned = [];
const realWarn = console.warn;
console.warn = (...a) => warned.push(a.join(' '));
const { ROOT } = require('./helpers/harness');
console.warn = realWarn;
const { clientIp } = require(path.join(ROOT, 'src', 'web.js'));

// What Express gives as req.ip with one trusted proxy: the address that proxy added, at the end.
const req = { ip: '198.51.100.7', get: (h) => ({ 'x-forwarded-for': '6.6.6.6, 198.51.100.7' })[h.toLowerCase()] };
assert.equal(clientIp(req), '198.51.100.7', "not the visitor's own first entry");
assert.ok(
  warned.some((w) =>
    /REAL_IP_HEADER=x-forwarded-for is ignored.*set TRUST_PROXY to the number of proxies in front of the app \(1 now/.test(
      w,
    ),
  ),
  warned.join('\n'),
);
(async () => {
  // the status card is told the header is ignored, and doesn't present it as the one in use
  const { call, addUser } = require('./helpers/harness');
  const ann = addUser('Ann', { admin: true });
  const v = (await call(ann, 'GET', '/api/admin/status')).body.visitor;
  assert.equal(v.ignoredHeader, true);
  assert.equal(v.realIpHeader, '');
  console.log('ok');
})();
