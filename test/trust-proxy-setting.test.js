// TRUST_PROXY: yes (true, on) trusts one proxy, a number trusts that many (2 for Cloudflare's orange cloud plus a
// proxy), no or blank is off. Anything else stops the app (see config-values.test.js). A number is on, so a header named in REAL_IP_HEADER is read with it too.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');

function trustProxy(value) {
  const env = {
    PATH: process.env.PATH,
    PUBLIC_URL: 'https://movies.example.com',
    OIDC_ISSUER: 'https://auth.example.com/app/',
    OIDC_CLIENT_ID: 'x',
    OIDC_CLIENT_SECRET: 'y',
    OIDC_ADMIN_GROUP: 'admins',
    REAL_IP_HEADER: 'x-real-ip',
  };
  if (value !== undefined) env.TRUST_PROXY = value;
  const script = `
    const { TRUST_PROXY } = require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))});
    const { clientIp } = require(${JSON.stringify(path.join(ROOT, 'src', 'web.js'))});
    const ip = clientIp({ ip: '10.0.0.2', get: (h) => (h.toLowerCase() === 'x-real-ip' ? '198.51.100.7' : undefined) });
    console.log(JSON.stringify({ TRUST_PROXY, ip }));`;
  const r = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('a number of proxies counts as on, and is used as that number', () => {
  assert.deepEqual(trustProxy('2'), { TRUST_PROXY: 2, ip: '198.51.100.7' });
  assert.deepEqual(trustProxy('3'), { TRUST_PROXY: 3, ip: '198.51.100.7' });
  assert.deepEqual(trustProxy('true'), { TRUST_PROXY: 1, ip: '198.51.100.7' });
});

test('off or missing means off (the named header is then not trusted); yes means one proxy', () => {
  for (const v of ['false', 'no', 'Off', '', undefined])
    assert.deepEqual(trustProxy(v), { TRUST_PROXY: 0, ip: '10.0.0.2' }, String(v));
  for (const v of ['yes', 'True', 'ON']) assert.deepEqual(trustProxy(v), { TRUST_PROXY: 1, ip: '198.51.100.7' }, v);
});
