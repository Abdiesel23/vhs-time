// The sign-in cookie, over HTTPS: named "__Host-vhs_session", which browsers only accept from this exact site (never a
// subdomain), and preferred over a "vhs_session" cookie (the old name, which keeps working until it ends). The name
// from before 1.2 (mc_session) is no longer read. Runs a whole sign-in, with a stand-in for the provider.
const test = require('node:test');
const assert = require('node:assert/strict');

const ISS = 'https://auth.example.com/app/';
let nonce = '';
const reply = (body) => ({ ok: true, status: 200, json: async () => body });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.includes('/.well-known/openid-configuration'))
    return reply({ issuer: ISS, authorization_endpoint: `${ISS}authorize/`, token_endpoint: `${ISS}token/` });
  if (url === `${ISS}token/`) {
    const claims = { iss: ISS, aud: 'x', sub: 'sub-zed', nonce, exp: Math.floor(Date.now() / 1000) + 300 };
    return reply({ id_token: `${b64({ alg: 'RS256' })}.${b64({ ...claims, preferred_username: 'Zed' })}.sig` });
  }
  throw new Error(`unexpected fetch ${url}`);
};
const { call } = require('./helpers/harness');

let token = '';
test('signing in sets a __Host- cookie, Secure and for the whole site, and clears the old name', async () => {
  const start = await call(null, 'GET', '/auth/login');
  assert.equal(start.status, 302);
  const auth = new URL(start.headers.location);
  nonce = auth.searchParams.get('nonce');
  const state = auth.searchParams.get('state');
  const done = await call(null, 'GET', `/auth/callback?code=c1&state=${state}`, null, { cookie: `mc_oidc=${state}` });
  assert.equal(done.status, 302, JSON.stringify(done.body));
  const set = (done.cookies || []).find((c) => c.name === '__Host-vhs_session');
  assert.ok(set, 'the __Host- cookie is set');
  assert.equal(set.opts.secure, true);
  assert.equal(set.opts.path, '/');
  assert.equal(set.opts.domain, undefined, 'a __Host- cookie may not name a domain');
  assert.equal(set.opts.httpOnly, true);
  assert.ok(!(done.cookies || []).some((c) => c.name === 'vhs_session'), 'not under the old name');
  assert.ok(
    (done.cleared || []).some((c) => c.name === 'vhs_session'),
    'an old-name cookie is cleared',
  );
  token = set.value;
});

const state = (cookie) => call(null, 'GET', '/api/state', null, { cookie });
test('the __Host- cookie wins over a planted vhs_session cookie, in either order', async () => {
  for (const cookie of [
    `vhs_session=planted; __Host-vhs_session=${token}`,
    `__Host-vhs_session=${token}; vhs_session=planted`,
  ]) {
    const r = await state(cookie);
    assert.equal(r.status, 200, cookie);
    assert.equal(r.body.me.username, 'Zed');
  }
});

test('the old vhs_session name still works on its own (members signed in before stay signed in)', async () => {
  assert.equal((await state(`vhs_session=${token}`)).status, 200);
});

test('the pre-1.2 cookie name is no longer read', async () => {
  assert.equal((await state(`mc_session=${token}`)).status, 401);
});

test('signing out clears the __Host- cookie with the settings it needs, and the old name', async () => {
  const out = await call(null, 'POST', '/api/logout', null, { cookie: `__Host-vhs_session=${token}` });
  const host = (out.cleared || []).find((c) => c.name === '__Host-vhs_session');
  assert.ok(host, 'cleared');
  assert.equal(host.opts.secure, true, 'browsers ignore a __Host- removal without Secure');
  assert.equal(host.opts.path, '/');
  assert.ok((out.cleared || []).some((c) => c.name === 'vhs_session'));
  assert.equal((await state(`__Host-vhs_session=${token}`)).status, 401, 'the session is gone');
});
