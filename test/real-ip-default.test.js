// Without REAL_IP_HEADER, a CF-Connecting-IP header sent by anyone is ignored.
process.env.TRUST_PROXY = 'true';
process.env.REAL_IP_HEADER = '';
const assert = require('node:assert/strict');
const path = require('path');
const { ROOT } = require('./helpers/harness');
const { clientIp } = require(path.join(ROOT, 'src', 'web.js'));

assert.equal(
  clientIp({ ip: '203.0.113.5', get: (h) => ({ 'cf-connecting-ip': '1.2.3.4' })[h.toLowerCase()] }),
  '203.0.113.5',
);
process.exit(0);
