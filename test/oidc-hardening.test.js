// Sign-in hardening: an http:// provider works but is flagged (log and a warning on every page), its settings document
// must be readable and name the same issuer, and sign-in error pages show plain words (details go to the log).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const { call } = require('./helpers/harness');
const ROOT = path.resolve(__dirname, '..');
const { createOidc } = require(path.join(ROOT, 'src', 'oidc.js'));

const BASE_ENV = {
  PUBLIC_URL: 'https://movies.example.com',
  OIDC_CLIENT_ID: 'x',
  OIDC_CLIENT_SECRET: 'y',
  OIDC_ADMIN_GROUP: 'admins',
};
function start(issuer) {
  const r = spawnSync(
    process.execPath,
    ['-e', `console.log(require(${JSON.stringify(path.join(ROOT, 'src', 'config.js'))}).OIDC_INSECURE)`],
    { env: { PATH: process.env.PATH, ...BASE_ENV, OIDC_ISSUER: issuer }, encoding: 'utf8' },
  );
  return { started: r.status === 0, insecure: r.stdout.trim() === 'true', log: r.stderr };
}

test('an http:// issuer starts, flagged as insecure with a warning in the log; https:// is not flagged', () => {
  for (const issuer of ['http://192.168.1.10:9000/application/o/vhs-time/', 'HTTP://auth.example.com']) {
    const r = start(issuer);
    assert.ok(r.started, r.log);
    assert.equal(r.insecure, true, issuer);
    assert.match(r.log, /Warning: OIDC_ISSUER isn't https:\/\/.*sign-in isn't encrypted/);
  }
  const ok = start('https://auth.example.com/application/o/vhs-time/');
  assert.ok(ok.started, ok.log);
  assert.equal(ok.insecure, false);
  assert.equal(ok.log.includes('Warning'), false);
});

test('the page is told whether to show the warning', async () => {
  assert.equal((await call(null, 'GET', '/api/config')).body.insecureSignIn, false); // the test setup uses https
});

function oidcWith(discovery) {
  return createOidc({
    issuer: 'https://auth.example.com/application/o/vhs-time/',
    clientId: 'vhs',
    clientSecret: 's',
    redirectUri: 'https://movies.example.com/auth/callback',
    fetchImpl: async () => discovery,
  });
}
const doc = (issuer) => ({
  ok: true,
  status: 200,
  json: async () => ({ issuer, authorization_endpoint: `${issuer}authorize/`, token_endpoint: `${issuer}token/` }),
});

test("the provider's settings must name the issuer the app was given (a trailing slash may differ)", async () => {
  await oidcWith(doc('https://auth.example.com/application/o/vhs-time/')).begin();
  await oidcWith(doc('https://auth.example.com/application/o/vhs-time')).begin();
  await assert.rejects(
    oidcWith(doc('https://auth.example.com/application/o/other-app/')).begin(),
    /calls itself https:\/\/auth\.example\.com\/application\/o\/other-app\/\. Set OIDC_ISSUER to/,
  );
});

test('a web page instead of the settings document gets a message saying so', async () => {
  const page = { ok: true, status: 200, json: async () => JSON.parse('<!doctype html>') };
  await assert.rejects(oidcWith(page).begin(), /didn't return the provider's OpenID settings.*Check OIDC_ISSUER/);
  const notObject = { ok: true, status: 200, json: async () => 'hello' };
  await assert.rejects(oidcWith(notObject).begin(), /didn't return the provider's OpenID settings/);
});

test('text in a sign-in link is never shown on the page; it goes to the log on one line', async (t) => {
  const logged = [];
  t.mock.method(console, 'warn', (...a) => logged.push(a.join(' ')));
  const lure = 'Your account is locked. Email your password to help@evil.example';
  const r = await call(
    null,
    'GET',
    `/auth/callback?error=server_error&error_description=${encodeURIComponent(lure + '\nFAKE LOG LINE')}`,
  );
  assert.equal(r.status, 403);
  assert.ok(!r.body.includes('evil.example'), 'the link text is not on the page');
  assert.match(r.body, /didn&#39;t finish the sign-in\. If you run this club, the container log says why\./);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /locked\. Email your password to help@evil\.example FAKE LOG LINE/);
  assert.ok(!logged[0].includes('\n'), 'one line in the log');

  const cancelled = await call(null, 'GET', '/auth/callback?error=access_denied&error_description=whatever');
  assert.match(cancelled.body, /Sign-in was cancelled, or your .* account doesn&#39;t have access to this club\./);
  assert.ok(!cancelled.body.includes('whatever'));
});
